export interface RedactionBox {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  source: "native_face_api" | "ycbcr_cluster" | "upper_guard";
}

interface DetectedFaceLike {
  boundingBox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

interface FaceDetectorLike {
  detect: (
    image: HTMLCanvasElement | HTMLVideoElement
  ) => Promise<DetectedFaceLike[]>;
}

interface WindowWithFaceDetector extends Window {
  FaceDetector?: new (options?: {
    fastMode?: boolean;
    maxDetectedFaces?: number;
  }) => FaceDetectorLike;
}

interface TrackedBox {
  id: number;
  current: RedactionBox;
  target: RedactionBox;
  lastSeenMs: number;
}

export interface FaceShieldDetectOptions {
  enabled?: boolean;
  includeUpperGuardWhenEmpty?: boolean;
}

const DETECT_W = 96;
const DETECT_H = 54;
const GRID_COLS = 24;
const GRID_ROWS = 14;
const UPPER_SCAN_RATIO = 0.72;
const SKIN_CELL_THRESHOLD = 0.36;
const MIN_CLUSTER_ASPECT = 0.55;
const MAX_CLUSTER_ASPECT = 1.75;
const MIN_CLUSTER_AREA_RATIO = 0.012;
const MAX_CLUSTER_AREA_RATIO = 0.28;
const MIN_CLUSTER_DENSITY = 0.4;
const MAX_TRACKED_FACES = 6;

const NATIVE_DETECT_INTERVAL_MS = 140;
const YCBCR_DETECT_INTERVAL_MS = 75;
const NATIVE_FRESHNESS_MS = 500;
const HOLD_WINDOW_MS = 400;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function hasNativeFaceDetectorApi(): boolean {
  if (typeof window === "undefined") return false;
  const win = window as WindowWithFaceDetector;
  return "FaceDetector" in window && typeof win.FaceDetector === "function";
}

export function getDetectorEngineLabel(): string {
  return hasNativeFaceDetectorApi()
    ? "Native FaceDetector + YCbCr Shield"
    : "Cross-Browser YCbCr Vision Shield (Safari/Firefox Ready)";
}

function expandFaceBox(
  rawX: number,
  rawY: number,
  rawW: number,
  rawH: number,
  canvasW: number,
  canvasH: number,
  label: string,
  source: RedactionBox["source"]
): RedactionBox {
  // Expand by ~25% padding (slightly more at top for forehead/hair coverage)
  const padX = rawW * 0.16;
  const padTop = rawH * 0.22;
  const padBottom = rawH * 0.14;

  const x = clamp(rawX - padX, 0, canvasW);
  const y = clamp(rawY - padTop, 0, canvasH);
  const right = clamp(rawX + rawW + padX, 0, canvasW);
  const bottom = clamp(rawY + rawH + padBottom, 0, canvasH);

  return {
    x,
    y,
    width: Math.max(0, right - x),
    height: Math.max(0, bottom - y),
    label,
    source,
  };
}

function computeIoU(a: RedactionBox, b: RedactionBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const interW = Math.max(0, x2 - x1);
  const interH = Math.max(0, y2 - y1);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;

  const unionArea = a.width * a.height + b.width * b.height - interArea;
  return unionArea > 0 ? interArea / unionArea : 0;
}

function isCenterInside(inner: RedactionBox, outer: RedactionBox): boolean {
  const cx = inner.x + inner.width / 2;
  const cy = inner.y + inner.height / 2;
  return (
    cx >= outer.x &&
    cx <= outer.x + outer.width &&
    cy >= outer.y &&
    cy <= outer.y + outer.height
  );
}

function boxesMatchForTrack(a: RedactionBox, b: RedactionBox): boolean {
  if (computeIoU(a, b) >= 0.14) return true;
  const acx = a.x + a.width / 2;
  const acy = a.y + a.height / 2;
  const bcx = b.x + b.width / 2;
  const bcy = b.y + b.height / 2;
  const dist = Math.hypot(acx - bcx, acy - bcy);
  const maxSpan = Math.max(a.width, a.height, b.width, b.height);
  return dist <= maxSpan * 0.85;
}

export class CrossBrowserFaceShield {
  private nativeDetector: FaceDetectorLike | null = null;
  private nativeDetectBusy = false;
  private lastNativeDetectMs = -Infinity;
  private lastNativeResultMs = -Infinity;
  private nativeBoxes: RedactionBox[] = [];

  private ycbcrCanvas: HTMLCanvasElement | null = null;
  private ycbcrCtx: CanvasRenderingContext2D | null = null;
  private lastYcbcrDetectMs = -Infinity;
  private ycbcrBoxes: RedactionBox[] = [];

  private tracks: TrackedBox[] = [];
  private nextTrackId = 1;
  private lastFrameMs = 0;

  constructor() {
    if (hasNativeFaceDetectorApi()) {
      const win = window as WindowWithFaceDetector;
      if (typeof win.FaceDetector === "function") {
        try {
          this.nativeDetector = new win.FaceDetector({
            fastMode: true,
            maxDetectedFaces: MAX_TRACKED_FACES,
          });
        } catch {
          this.nativeDetector = null;
        }
      }
    }
  }

  public isNativeDetectorActive(): boolean {
    return this.nativeDetector !== null;
  }

  public getEngineLabel(): string {
    return this.nativeDetector !== null
      ? "Native FaceDetector + YCbCr Shield"
      : "Cross-Browser YCbCr Vision Shield (Safari/Firefox Ready)";
  }

  public reset(): void {
    this.nativeBoxes = [];
    this.ycbcrBoxes = [];
    this.tracks = [];
    this.lastNativeDetectMs = -Infinity;
    this.lastNativeResultMs = -Infinity;
    this.lastYcbcrDetectMs = -Infinity;
    this.lastFrameMs = 0;
  }

  /**
   * Preserves simulated mirror/bystander PII guards in Demo Mode.
   */
  public preserveDemoBoxes(demoBoxes: RedactionBox[]): RedactionBox[] {
    return demoBoxes.map((box) => ({ ...box }));
  }

  /**
   * Detects and smoothly tracks face redaction boxes on a live camera canvas.
   * Combines native FaceDetector (when available) with a zero-dependency
   * YCbCr skin-chrominance cluster detector so iOS Safari, Firefox, and all
   * browsers perform real on-device face tracking without CDN/WASM downloads.
   */
  public detect(
    sourceCanvas: HTMLCanvasElement,
    nowMs: number,
    options: FaceShieldDetectOptions = {}
  ): RedactionBox[] {
    const enabled = options.enabled ?? true;
    const includeUpperGuardWhenEmpty =
      options.includeUpperGuardWhenEmpty ?? true;

    if (!enabled) {
      return [];
    }

    const canvasW = sourceCanvas.width;
    const canvasH = sourceCanvas.height;
    if (canvasW <= 0 || canvasH <= 0) {
      return [];
    }

    // 1. Trigger asynchronous native FaceDetector pass if supported
    if (
      this.nativeDetector &&
      !this.nativeDetectBusy &&
      nowMs - this.lastNativeDetectMs >= NATIVE_DETECT_INTERVAL_MS
    ) {
      this.nativeDetectBusy = true;
      this.lastNativeDetectMs = nowMs;
      const detector = this.nativeDetector;

      detector
        .detect(sourceCanvas)
        .then((faces) => {
          this.nativeBoxes = faces
            .filter((f) => f.boundingBox.width > 4 && f.boundingBox.height > 4)
            .slice(0, MAX_TRACKED_FACES)
            .map((f) =>
              expandFaceBox(
                f.boundingBox.x,
                f.boundingBox.y,
                f.boundingBox.width,
                f.boundingBox.height,
                canvasW,
                canvasH,
                "FACE REDACTED",
                "native_face_api"
              )
            );
          this.lastNativeResultMs = performance.now();
          this.reconcileTracks(this.lastNativeResultMs);
        })
        .catch(() => {
          // YCbCr vision shield continues uninterrupted
        })
        .finally(() => {
          this.nativeDetectBusy = false;
        });
    }

    // 2. Run fast cross-browser YCbCr skin-chrominance cluster detector
    if (nowMs - this.lastYcbcrDetectMs >= YCBCR_DETECT_INTERVAL_MS) {
      this.lastYcbcrDetectMs = nowMs;
      this.ycbcrBoxes = this.detectYcbcrFaceClusters(
        sourceCanvas,
        canvasW,
        canvasH
      );
      this.reconcileTracks(nowMs);
    }

    // 3. Apply temporal smoothing (EMA) + 400ms hold window
    const dtMs =
      this.lastFrameMs > 0 ? clamp(nowMs - this.lastFrameMs, 8, 100) : 16.6;
    this.lastFrameMs = nowMs;
    const alpha = 1 - Math.exp(-(dtMs / 1000) * 14);

    const activeTracks: TrackedBox[] = [];
    for (const track of this.tracks) {
      if (nowMs - track.lastSeenMs > HOLD_WINDOW_MS) {
        continue;
      }
      track.current.x += (track.target.x - track.current.x) * alpha;
      track.current.y += (track.target.y - track.current.y) * alpha;
      track.current.width +=
        (track.target.width - track.current.width) * alpha;
      track.current.height +=
        (track.target.height - track.current.height) * alpha;
      track.current.label = track.target.label;
      track.current.source = track.target.source;
      activeTracks.push(track);
    }
    this.tracks = activeTracks;

    const smoothedFaces: RedactionBox[] = this.tracks.map((t) => ({
      x: Math.round(t.current.x),
      y: Math.round(t.current.y),
      width: Math.round(t.current.width),
      height: Math.round(t.current.height),
      label: t.current.label,
      source: t.current.source,
    }));

    // 4. Optional narrow upper-edge privacy guard if no faces are detected yet
    if (smoothedFaces.length === 0 && includeUpperGuardWhenEmpty) {
      return [
        {
          x: 12,
          y: 10,
          width: Math.max(0, canvasW - 24),
          height: Math.round(canvasH * 0.14),
          label: "PII REDACTED · UPPER GUARD",
          source: "upper_guard",
        },
      ];
    }

    return smoothedFaces;
  }

  private ensureYcbcrContext(): CanvasRenderingContext2D | null {
    if (typeof document === "undefined") return null;
    if (!this.ycbcrCanvas) {
      const c = document.createElement("canvas");
      c.width = DETECT_W;
      c.height = DETECT_H;
      this.ycbcrCanvas = c;
      this.ycbcrCtx = c.getContext("2d", { willReadFrequently: true });
    }
    return this.ycbcrCtx;
  }

  private detectYcbcrFaceClusters(
    sourceCanvas: HTMLCanvasElement,
    canvasW: number,
    canvasH: number
  ): RedactionBox[] {
    const ctx = this.ensureYcbcrContext();
    if (!ctx) return [];

    let data: Uint8ClampedArray;
    try {
      ctx.drawImage(sourceCanvas, 0, 0, DETECT_W, DETECT_H);
      data = ctx.getImageData(0, 0, DETECT_W, DETECT_H).data;
    } catch {
      return [];
    }

    const totalCells = GRID_COLS * GRID_ROWS;
    const cellSkin = new Uint16Array(totalCells);
    const cellTotal = new Uint16Array(totalCells);

    // Restrict scan to upper 72% of frame so lower tabletop hands are not flagged
    const maxScanY = Math.round(DETECT_H * UPPER_SCAN_RATIO);

    for (let py = 0; py < maxScanY; py++) {
      const gridRow = Math.min(
        GRID_ROWS - 1,
        Math.floor((py * GRID_ROWS) / DETECT_H)
      );
      const rowOffset = py * DETECT_W;

      for (let px = 0; px < DETECT_W; px++) {
        const gridCol = Math.min(
          GRID_COLS - 1,
          Math.floor((px * GRID_COLS) / DETECT_W)
        );
        const cellIdx = gridRow * GRID_COLS + gridCol;
        cellTotal[cellIdx] += 1;

        const pixIdx = (rowOffset + px) * 4;
        const r = data[pixIdx];
        const g = data[pixIdx + 1];
        const b = data[pixIdx + 2];

        // ITU-R BT.601 RGB -> YCbCr skin chrominance bounds
        const yVal = 0.299 * r + 0.587 * g + 0.114 * b;
        const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
        const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

        if (
          yVal > 60 &&
          cb >= 77 &&
          cb <= 127 &&
          cr >= 133 &&
          cr <= 173
        ) {
          cellSkin[cellIdx] += 1;
        }
      }
    }

    const skinMask = new Uint8Array(totalCells);
    for (let i = 0; i < totalCells; i++) {
      if (cellTotal[i] > 0 && cellSkin[i] / cellTotal[i] >= SKIN_CELL_THRESHOLD) {
        skinMask[i] = 1;
      }
    }

    const visited = new Uint8Array(totalCells);
    const queue = new Int16Array(totalCells);
    const cellW = canvasW / GRID_COLS;
    const cellH = canvasH / GRID_ROWS;
    const frameArea = canvasW * canvasH;

    const candidates: Array<{ box: RedactionBox; area: number }> = [];

    for (let row = 0; row < GRID_ROWS; row++) {
      for (let col = 0; col < GRID_COLS; col++) {
        const startIdx = row * GRID_COLS + col;
        if (skinMask[startIdx] === 0 || visited[startIdx] === 1) continue;

        let head = 0;
        let tail = 0;
        queue[tail++] = startIdx;
        visited[startIdx] = 1;

        let minCol = col;
        let maxCol = col;
        let minRow = row;
        let maxRow = row;
        let cellCount = 0;

        while (head < tail) {
          const curr = queue[head++];
          const r = Math.floor(curr / GRID_COLS);
          const c = curr - r * GRID_COLS;
          cellCount += 1;

          if (c < minCol) minCol = c;
          if (c > maxCol) maxCol = c;
          if (r < minRow) minRow = r;
          if (r > maxRow) maxRow = r;

          // 4-connected neighbors
          if (c > 0) {
            const left = curr - 1;
            if (skinMask[left] === 1 && visited[left] === 0) {
              visited[left] = 1;
              queue[tail++] = left;
            }
          }
          if (c + 1 < GRID_COLS) {
            const right = curr + 1;
            if (skinMask[right] === 1 && visited[right] === 0) {
              visited[right] = 1;
              queue[tail++] = right;
            }
          }
          if (r > 0) {
            const up = curr - GRID_COLS;
            if (skinMask[up] === 1 && visited[up] === 0) {
              visited[up] = 1;
              queue[tail++] = up;
            }
          }
          if (r + 1 < GRID_ROWS) {
            const down = curr + GRID_COLS;
            if (skinMask[down] === 1 && visited[down] === 0) {
              visited[down] = 1;
              queue[tail++] = down;
            }
          }
        }

        const spanCols = maxCol - minCol + 1;
        const spanRows = maxRow - minRow + 1;
        const density = cellCount / (spanCols * spanRows);
        if (density < MIN_CLUSTER_DENSITY) continue;

        const rawX = minCol * cellW;
        const rawY = minRow * cellH;
        const rawW = spanCols * cellW;
        const rawH = spanRows * cellH;

        const aspect = rawW / rawH;
        const areaRatio = (rawW * rawH) / frameArea;

        if (
          aspect < MIN_CLUSTER_ASPECT ||
          aspect > MAX_CLUSTER_ASPECT ||
          areaRatio < MIN_CLUSTER_AREA_RATIO ||
          areaRatio > MAX_CLUSTER_AREA_RATIO
        ) {
          continue;
        }

        const expanded = expandFaceBox(
          rawX,
          rawY,
          rawW,
          rawH,
          canvasW,
          canvasH,
          "FACE REDACTED",
          "ycbcr_cluster"
        );
        candidates.push({
          box: expanded,
          area: expanded.width * expanded.height,
        });
      }
    }

    candidates.sort((a, b) => b.area - a.area);
    return candidates.slice(0, MAX_TRACKED_FACES).map((c) => c.box);
  }

  private reconcileTracks(nowMs: number): void {
    const nativeFresh =
      nowMs - this.lastNativeResultMs <= NATIVE_FRESHNESS_MS
        ? this.nativeBoxes
        : [];

    // Prefer native FaceDetector boxes when overlapping with YCbCr detections
    const merged: RedactionBox[] = [...nativeFresh];
    for (const yBox of this.ycbcrBoxes) {
      const overlapsNative = merged.some(
        (nBox) =>
          computeIoU(nBox, yBox) >= 0.2 ||
          isCenterInside(yBox, nBox) ||
          isCenterInside(nBox, yBox)
      );
      if (!overlapsNative) {
        merged.push(yBox);
      }
    }

    const candidates = merged.slice(0, MAX_TRACKED_FACES);
    const matchedTrackIds = new Set<number>();

    for (const candidate of candidates) {
      let bestTrack: TrackedBox | null = null;
      let bestScore = -1;

      for (const track of this.tracks) {
        if (matchedTrackIds.has(track.id)) continue;
        if (!boxesMatchForTrack(track.target, candidate)) continue;

        const iou = computeIoU(track.target, candidate);
        if (iou > bestScore) {
          bestScore = iou;
          bestTrack = track;
        }
      }

      if (bestTrack) {
        bestTrack.target = { ...candidate };
        bestTrack.lastSeenMs = nowMs;
        matchedTrackIds.add(bestTrack.id);
      } else {
        this.tracks.push({
          id: this.nextTrackId++,
          current: { ...candidate },
          target: { ...candidate },
          lastSeenMs: nowMs,
        });
      }
    }
  }
}
