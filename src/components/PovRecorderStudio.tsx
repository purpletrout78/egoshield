"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import QRCode from "qrcode";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Brain,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Copy,
  Cpu,
  EyeOff,
  FileKey,
  Film,
  Loader2,
  Lock,
  MapPinOff,
  MicOff,
  Network,
  QrCode,
  RotateCcw,
  ScanFace,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Square,
  Upload,
  Video,
  X,
  XCircle,
} from "lucide-react";
import {
  buildSubmissionAuthMessage,
  signCanonicalPayload,
  stripPrivateJwkFields,
} from "@/lib/auth-signature";
import { encryptVideoBlob } from "@/lib/crypto";
import { getDemoMediaForTask } from "@/lib/demo-media";
import {
  CrossBrowserFaceShield,
  getDetectorEngineLabel,
  type RedactionBox,
} from "@/lib/face-shield";
import {
  evaluateHardwareTier,
  type HardwareCapabilities,
} from "@/lib/hardware-tier";
import { wrapAesKeyWithLabPublicKey } from "@/lib/lab-keys";
import {
  connectNymMixnet,
  getNymClientInfo,
  sendMetadataViaNym,
  type NymConnectionState,
} from "@/lib/nym-client";
import {
  ensureKeyringAuthKeys,
  generateShieldedKeyring,
} from "@/lib/privacy-wallet";
import {
  BNB_USD_RATE,
  loadKeyring,
  saveKeyring,
  submitRecordToBackend,
  uploadEncryptedClip,
} from "@/lib/store";
import type {
  AiVerificationResult,
  PovTask,
  PrivacyChecklist,
  QaMetrics,
  SubmissionRecord,
} from "@/types/egoshield";

interface PovRecorderStudioProps {
  task: PovTask;
}

type InputMode = "demo" | "camera";

interface EncryptionResult {
  encryptedBlob: Blob;
  contentCommitmentSha256: string;
  encryptionIvHex: string;
  encryptionKeyFingerprint: string;
  rawKeyBase64: string;
}

const CANVAS_W = 960;
const CANVAS_H = 540;
const SAMPLE_W = 384;
const SAMPLE_H = 216;
const SAMPLE_JPEG_QUALITY = 0.76;
const MAX_SAMPLED_FRAMES = 4;
const MIN_DEMO_DURATION_SEC = 3;

function getAiProviderBadge(mode: AiVerificationResult["mode"]): {
  label: string;
  classes: string;
} {
  if (mode === "gemini_vision") {
    return {
      label: "Gemini Vision Live",
      classes: "border-cyan-500/40 bg-cyan-500/15 text-cyan-300",
    };
  }
  if (mode === "openai_vision") {
    return {
      label: "OpenAI Vision Live",
      classes: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
    };
  }
  return {
    label: "On-Device QA",
    classes: "border-amber-500/40 bg-amber-500/15 text-amber-300",
  };
}

function formatTimer(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = Math.floor(totalSeconds % 60);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function calculatePayoutUsd(
  durationSec: number,
  ratePerMinUsd: number,
  payoutMultiplier = 1.0
): number {
  const raw = (durationSec / 60) * ratePerMinUsd * payoutMultiplier;
  return Number(Math.max(0.05, raw).toFixed(2));
}

function getHardwareTierBadge(capabilities: HardwareCapabilities): {
  shortLabel: string;
  classes: string;
} {
  if (capabilities.tier === "robotics_grade") {
    return {
      shortLabel: "Robotics-Grade · 1.0×",
      classes: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
    };
  }
  if (capabilities.tier === "standard_capture") {
    return {
      shortLabel: "Standard Capture · 0.85×",
      classes: "border-amber-500/40 bg-amber-500/15 text-amber-300",
    };
  }
  return {
    shortLabel: "Sample POV · 1.0×",
    classes: "border-cyan-500/40 bg-cyan-500/15 text-cyan-300",
  };
}

function truncateNymAddress(address: string): string {
  if (address.length <= 26) return address;
  return `${address.slice(0, 12)}…${address.slice(-10)}`;
}

function truncateGatewayId(gatewayId: string): string {
  if (gatewayId.length <= 18) return gatewayId;
  return `${gatewayId.slice(0, 8)}…${gatewayId.slice(-6)}`;
}

function drawCoverMedia(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement | HTMLImageElement,
  srcW: number,
  srcH: number
): void {
  if (srcW <= 0 || srcH <= 0) return;
  const scale = Math.max(CANVAS_W / srcW, CANVAS_H / srcH);
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  const dx = (CANVAS_W - drawW) / 2;
  const dy = (CANVAS_H - drawH) / 2;
  ctx.drawImage(source, dx, dy, drawW, drawH);
}

function pixelateRegion(
  ctx: CanvasRenderingContext2D,
  offscreen: HTMLCanvasElement,
  offCtx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  pixelSize = 14
): void {
  const rx = Math.max(0, Math.floor(x));
  const ry = Math.max(0, Math.floor(y));
  const rw = Math.min(CANVAS_W - rx, Math.ceil(w));
  const rh = Math.min(CANVAS_H - ry, Math.ceil(h));
  if (rw <= 2 || rh <= 2) return;

  const smallW = Math.max(2, Math.floor(rw / pixelSize));
  const smallH = Math.max(2, Math.floor(rh / pixelSize));

  if (offscreen.width !== smallW || offscreen.height !== smallH) {
    offscreen.width = smallW;
    offscreen.height = smallH;
  }

  offCtx.imageSmoothingEnabled = true;
  offCtx.clearRect(0, 0, smallW, smallH);
  offCtx.drawImage(ctx.canvas, rx, ry, rw, rh, 0, 0, smallW, smallH);

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(offscreen, 0, 0, smallW, smallH, rx, ry, rw, rh);
  ctx.restore();
}

function drawRedactionHud(
  ctx: CanvasRenderingContext2D,
  box: RedactionBox
): void {
  const { x, y, width: w, height: h, label } = box;
  const corner = Math.min(18, w * 0.25, h * 0.25);

  ctx.save();
  ctx.fillStyle = "rgba(16, 185, 129, 0.12)";
  ctx.fillRect(x, y, w, h);

  ctx.strokeStyle = "rgba(16, 185, 129, 0.55)";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 4]);
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);

  ctx.strokeStyle = "#10b981";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y + corner);
  ctx.lineTo(x, y);
  ctx.lineTo(x + corner, y);
  ctx.moveTo(x + w - corner, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + corner);
  ctx.moveTo(x, y + h - corner);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x + corner, y + h);
  ctx.moveTo(x + w - corner, y + h);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w, y + h - corner);
  ctx.stroke();

  ctx.font = "700 11px ui-monospace, SFMono-Regular, Menlo, monospace";
  const textWidth = ctx.measureText(label).width;
  const pillW = textWidth + 16;
  const pillH = 20;
  const pillX = Math.max(4, Math.min(CANVAS_W - pillW - 4, x));
  const pillY = y >= pillH + 6 ? y - pillH - 4 : y + 6;

  ctx.fillStyle = "rgba(6, 78, 59, 0.92)";
  ctx.fillRect(pillX, pillY, pillW, pillH);
  ctx.strokeStyle = "#10b981";
  ctx.lineWidth = 1;
  ctx.strokeRect(pillX, pillY, pillW, pillH);

  ctx.fillStyle = "#ecfdf5";
  ctx.fillText(label, pillX + 8, pillY + 14);
  ctx.restore();
}

/**
 * Draws a subtle upper-edge horizon guard pill for photorealistic Sample POV clips
 * that already have zero faces — keeping hands and chore details 100% crisp for AI QA.
 */
function drawDemoHorizonGuard(ctx: CanvasRenderingContext2D): void {
  ctx.save();

  // Ultra-subtle top horizon strip (zero blur over hands/workspace)
  const topGrad = ctx.createLinearGradient(0, 0, 0, 26);
  topGrad.addColorStop(0, "rgba(6, 78, 59, 0.36)");
  topGrad.addColorStop(1, "rgba(6, 78, 59, 0)");
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, CANVAS_W, 26);

  // Subtle emerald upper horizon hairline
  ctx.strokeStyle = "rgba(16, 185, 129, 0.55)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(16, 6);
  ctx.lineTo(CANVAS_W - 16, 6);
  ctx.stroke();

  // Clean centered horizon guard pill
  const label = "PII SHIELD ACTIVE · ZERO FACES";
  ctx.font = "700 11px ui-monospace, SFMono-Regular, Menlo, monospace";
  const textWidth = ctx.measureText(label).width;
  const pillW = textWidth + 32;
  const pillH = 24;
  const pillX = Math.round((CANVAS_W - pillW) / 2);
  const pillY = 12;

  ctx.fillStyle = "rgba(6, 78, 59, 0.86)";
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, pillH, 999);
  ctx.fill();

  ctx.strokeStyle = "rgba(16, 185, 129, 0.72)";
  ctx.lineWidth = 1;
  ctx.stroke();

  // Emerald active indicator dot
  ctx.fillStyle = "#34d399";
  ctx.beginPath();
  ctx.arc(pillX + 13, pillY + pillH / 2, 3.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#ecfdf5";
  ctx.fillText(label, pillX + 22, pillY + 15.5);

  ctx.restore();
}

export default function PovRecorderStudio({ task }: PovRecorderStudioProps) {
  const demoMedia = useMemo(() => getDemoMediaForTask(task), [task]);

  // Input & privacy controls
  const [inputMode, setInputMode] = useState<InputMode>("demo");
  const [cameraNotice, setCameraNotice] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);

  // Desktop -> Mobile QR Handoff state
  const [isDesktopDevice, setIsDesktopDevice] = useState(false);
  const [showMobileQrModal, setShowMobileQrModal] = useState(false);
  const [mobileCaptureUrl, setMobileCaptureUrl] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copiedMobileLink, setCopiedMobileLink] = useState(false);

  const [faceRedactionEnabled, setFaceRedactionEnabled] = useState(true);
  const [audioStripped, setAudioStripped] = useState(true);
  const [nymMixnetRouted, setNymMixnetRouted] = useState(true);
  const [privacySettingsOpen, setPrivacySettingsOpen] = useState(false);
  const [cryptoProofOpen, setCryptoProofOpen] = useState(false);

  // Nym Mixnet client state
  const [nymState, setNymState] = useState<NymConnectionState>("idle");
  const [nymAddress, setNymAddress] = useState<string | null>(null);
  const [nymGatewayId, setNymGatewayId] = useState<string | null>(null);
  const [nymIsLive, setNymIsLive] = useState(false);
  const [nymErrorNote, setNymErrorNote] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Live telemetry & hardware readiness
  const [motionScore, setMotionScore] = useState(0);
  const [redactedRegionsCount, setRedactedRegionsCount] = useState(0);
  const [detectorEngineLabel, setDetectorEngineLabel] = useState<string>(
    "Cross-Browser YCbCr Vision Shield (Safari/Firefox Ready)"
  );
  const [hardwareCapabilities, setHardwareCapabilities] =
    useState<HardwareCapabilities>(() =>
      evaluateHardwareTier({
        mode: "demo",
        track: null,
        imuLiveSamples: 0,
      })
    );

  // Recording state
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [recordedUrl, setRecordedUrl] = useState<string | null>(null);
  const [recordedMimeType, setRecordedMimeType] = useState<string>("video/webm");
  const [recordedDurationSec, setRecordedDurationSec] = useState(0);
  const [recordedMotionScore, setRecordedMotionScore] = useState(0);
  const [recordedRedactedCount, setRecordedRedactedCount] = useState(0);
  const [recordedPayoutMultiplier, setRecordedPayoutMultiplier] = useState(1.0);

  // Encryption, AI verification & submission state
  const [verifierInfo, setVerifierInfo] = useState<{
    configured: boolean;
    provider: AiVerificationResult["mode"];
  } | null>(null);
  const [sampledFrames, setSampledFrames] = useState<string[]>([]);
  const [aiVerification, setAiVerification] =
    useState<AiVerificationResult | null>(null);
  const [isEncrypting, setIsEncrypting] = useState(false);
  const [encryptionResult, setEncryptionResult] =
    useState<EncryptionResult | null>(null);
  const [encryptionError, setEncryptionError] = useState<string | null>(null);
  const [submitStepLabel, setSubmitStepLabel] = useState<string>(
    "Routing commitment via Nym Mixnet..."
  );
  const [submittedRecord, setSubmittedRecord] =
    useState<SubmissionRecord | null>(null);

  // Refs for canvas loop & media streams
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const demoVideoRef = useRef<HTMLVideoElement | null>(null);
  const demoPosterImgRef = useRef<HTMLImageElement | null>(null);
  const lastDemoPlayRetryMsRef = useRef<number>(0);

  const cameraStreamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedMimeTypeRef = useRef<string>("video/webm");
  const chunksRef = useRef<Blob[]>([]);
  const rafRef = useRef<number | null>(null);
  const recordStartMsRef = useRef<number>(0);

  // Offscreen helpers
  const pixelateCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const motionCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevMotionFrameRef = useRef<Uint8ClampedArray | null>(null);
  const smoothedMotionRef = useRef<number>(0);
  const lastMotionSampleMsRef = useRef<number>(0);
  const sampledFramesRef = useRef<string[]>([]);
  const nextSampleSecRef = useRef<number>(0.5);
  const finalSnapshotTakenRef = useRef<boolean>(false);

  // Cross-browser FaceShield & hardware telemetry refs
  const faceShieldRef = useRef<CrossBrowserFaceShield | null>(null);
  const activeVideoTrackRef = useRef<MediaStreamTrack | null>(null);
  const imuSamplesRef = useRef<number>(0);
  const hardwareCapabilitiesRef =
    useRef<HardwareCapabilities>(hardwareCapabilities);

  // Refs mirroring reactive state for the RAF loop
  const inputModeRef = useRef<InputMode>(inputMode);
  const faceRedactionRef = useRef(faceRedactionEnabled);
  const isRecordingRef = useRef(isRecording);
  const motionAccumulatorRef = useRef<{ sum: number; count: number; max: number }>({
    sum: 0,
    count: 0,
    max: 0,
  });
  const maxRedactedDuringRecRef = useRef(0);

  useEffect(() => {
    inputModeRef.current = inputMode;
    prevMotionFrameRef.current = null;
    smoothedMotionRef.current = 0;
  }, [inputMode]);

  useEffect(() => {
    faceRedactionRef.current = faceRedactionEnabled;
  }, [faceRedactionEnabled]);

  useEffect(() => {
    isRecordingRef.current = isRecording;
  }, [isRecording]);

  useEffect(() => {
    hardwareCapabilitiesRef.current = hardwareCapabilities;
  }, [hardwareCapabilities]);

  // Preload fallback poster image for photorealistic Sample POV Video
  useEffect(() => {
    if (typeof window === "undefined") return;
    const img = new window.Image();
    img.src = demoMedia.posterUrl;
    demoPosterImgRef.current = img;
  }, [demoMedia.posterUrl]);

  // Ensure Sample POV Video plays cleanly whenever active
  useEffect(() => {
    const demoVid = demoVideoRef.current;
    if (!demoVid) return;

    if (inputMode !== "demo") {
      demoVid.pause();
      return;
    }

    const tryPlay = () => {
      demoVid.muted = true;
      void demoVid.play().catch(() => {
        // Browser may require gesture; will retry on Start Recording
      });
    };

    tryPlay();
    demoVid.addEventListener("loadeddata", tryPlay);
    demoVid.addEventListener("canplay", tryPlay);

    return () => {
      demoVid.removeEventListener("loadeddata", tryPlay);
      demoVid.removeEventListener("canplay", tryPlay);
    };
  }, [inputMode, demoMedia.videoUrl]);

  const refreshHardwareCapabilities = useCallback(
    (modeOverride?: InputMode) => {
      const mode = modeOverride ?? inputModeRef.current;
      const next = evaluateHardwareTier({
        mode,
        track: mode === "camera" ? activeVideoTrackRef.current : null,
        imuLiveSamples: imuSamplesRef.current,
      });

      setHardwareCapabilities((prev) => {
        if (
          prev.tier === next.tier &&
          prev.width === next.width &&
          prev.height === next.height &&
          prev.frameRate === next.frameRate &&
          prev.facingMode === next.facingMode &&
          prev.imuAvailable === next.imuAvailable &&
          (prev.imuLiveSamples > 0) === (next.imuLiveSamples > 0)
        ) {
          return prev;
        }
        return next;
      });
    },
    []
  );

  // Initialize CrossBrowserFaceShield, passive devicemotion listener, Nym singleton & AI verifier probe
  useEffect(() => {
    let cancelled = false;
    const info = getNymClientInfo();
    setNymState(info.state);
    setNymAddress(info.selfAddress);
    setNymGatewayId(info.gatewayId);
    setNymIsLive(info.isLiveMixnet);

    void fetch("/api/verify-clip")
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as {
          configured: boolean;
          provider: AiVerificationResult["mode"];
        };
      })
      .then((data) => {
        if (!cancelled && data) {
          setVerifierInfo(data);
        }
      })
      .catch(() => {
        // Ignore status probe failure
      });

    if (typeof window === "undefined") {
      return () => {
        cancelled = true;
      };
    }

    if (!faceShieldRef.current) {
      faceShieldRef.current = new CrossBrowserFaceShield();
    }
    setDetectorEngineLabel(getDetectorEngineLabel());
    refreshHardwareCapabilities();

    const hasNumericReading = (value: number | null | undefined): boolean =>
      typeof value === "number" && Number.isFinite(value);

    const handleDeviceMotion = (event: DeviceMotionEvent) => {
      const hasReading =
        hasNumericReading(event.acceleration?.x) ||
        hasNumericReading(event.acceleration?.y) ||
        hasNumericReading(event.acceleration?.z) ||
        hasNumericReading(event.accelerationIncludingGravity?.x) ||
        hasNumericReading(event.accelerationIncludingGravity?.y) ||
        hasNumericReading(event.accelerationIncludingGravity?.z) ||
        hasNumericReading(event.rotationRate?.alpha) ||
        hasNumericReading(event.rotationRate?.beta) ||
        hasNumericReading(event.rotationRate?.gamma);

      if (!hasReading) return;
      const wasZero = imuSamplesRef.current === 0;
      imuSamplesRef.current += 1;
      if (wasZero) {
        refreshHardwareCapabilities();
      }
    };

    try {
      window.addEventListener("devicemotion", handleDeviceMotion, {
        passive: true,
      });
    } catch {
      // Passive IMU listener optional on restricted contexts
    }

    return () => {
      cancelled = true;
      try {
        window.removeEventListener("devicemotion", handleDeviceMotion);
      } catch {
        // Ignore cleanup failure
      }
    };
  }, [refreshHardwareCapabilities]);

  const captureRedactedSampleFrame = useCallback((): string | null => {
    const srcCanvas = canvasRef.current;
    if (!srcCanvas) return null;

    try {
      if (!sampleCanvasRef.current) {
        const sc = document.createElement("canvas");
        sc.width = SAMPLE_W;
        sc.height = SAMPLE_H;
        sampleCanvasRef.current = sc;
      }
      const sc = sampleCanvasRef.current;
      const scCtx = sc.getContext("2d");
      if (!scCtx) return null;

      scCtx.drawImage(srcCanvas, 0, 0, SAMPLE_W, SAMPLE_H);
      return sc.toDataURL("image/jpeg", SAMPLE_JPEG_QUALITY);
    } catch {
      return null;
    }
  }, []);

  const handleConnectNym = async () => {
    setNymState("connecting");
    setNymErrorNote(null);
    const result = await connectNymMixnet(8000);
    setNymState(result.state);
    setNymAddress(result.isLiveMixnet ? result.selfAddress : null);
    setNymGatewayId(result.gatewayId);
    setNymIsLive(result.isLiveMixnet);
    setNymErrorNote(result.error ?? null);
  };

  // Detect desktop vs mobile, handle `?mode=camera` from scanned QR code, and generate local QR image
  useEffect(() => {
    if (typeof window === "undefined") return;
    const isMobileUa =
      /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
        navigator.userAgent
      );
    const desktop = !isMobileUa && window.innerWidth >= 768;
    setIsDesktopDevice(desktop);

    const searchParams = new URLSearchParams(window.location.search);
    if (!desktop && searchParams.get("mode") === "camera") {
      setInputMode("camera");
    } else if (desktop && searchParams.get("mode") === "camera") {
      setShowMobileQrModal(true);
    }

    const url = `${window.location.origin}/record/${encodeURIComponent(
      task.id
    )}?mode=camera`;
    setMobileCaptureUrl(url);

    let cancelled = false;
    void QRCode.toDataURL(url, {
      width: 240,
      margin: 2,
      color: { dark: "#09090b", light: "#ffffff" },
    })
      .then((dataUrl) => {
        if (!cancelled) setQrDataUrl(dataUrl);
      })
      .catch(() => {
        // Fallback silently if canvas QR generation fails
      });

    return () => {
      cancelled = true;
    };
  }, [task.id]);

  const handleSelectMyCamera = () => {
    if (isDesktopDevice && inputMode !== "camera") {
      setShowMobileQrModal(true);
      return;
    }
    setInputMode("camera");
  };

  const handleCopyMobileCaptureUrl = async () => {
    if (!mobileCaptureUrl) return;
    try {
      await navigator.clipboard.writeText(mobileCaptureUrl);
      setCopiedMobileLink(true);
      window.setTimeout(() => setCopiedMobileLink(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const stopCameraStream = useCallback(() => {
    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((track) => track.stop());
      cameraStreamRef.current = null;
    }
    activeVideoTrackRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    faceShieldRef.current?.reset();
    setCameraReady(false);
  }, []);

  // Handle switching between My Camera and Sample POV Video mode
  useEffect(() => {
    let cancelled = false;
    let delayedSettingsTimer: number | null = null;

    if (inputMode !== "camera") {
      stopCameraStream();
      refreshHardwareCapabilities("demo");
      return;
    }

    refreshHardwareCapabilities("camera");

    async function startCamera() {
      setCameraNotice(null);
      setCameraReady(false);

      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== "function"
      ) {
        if (!cancelled) {
          setCameraNotice(
            "Camera access isn't available in this browser context. Switched to Sample POV Video."
          );
          setInputMode("demo");
        }
        return;
      }

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: "environment",
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        cameraStreamRef.current = stream;
        activeVideoTrackRef.current = stream.getVideoTracks()[0] ?? null;
        faceShieldRef.current?.reset();

        const vid = videoRef.current;
        if (vid) {
          vid.srcObject = stream;
          await vid.play();
        }
        if (cancelled) return;

        setCameraReady(true);
        refreshHardwareCapabilities("camera");

        delayedSettingsTimer = window.setTimeout(() => {
          if (!cancelled) {
            refreshHardwareCapabilities("camera");
          }
        }, 600);
      } catch {
        if (!cancelled) {
          setCameraNotice(
            "Camera permission denied or no camera detected — switched to Sample POV Video so you can test the full capture & private payout flow."
          );
          setInputMode("demo");
        }
      }
    }

    void startCamera();

    return () => {
      cancelled = true;
      if (delayedSettingsTimer !== null) {
        window.clearTimeout(delayedSettingsTimer);
      }
      stopCameraStream();
    };
  }, [inputMode, stopCameraStream, refreshHardwareCapabilities]);

  // Main real-time canvas rendering & privacy shield loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    if (!pixelateCanvasRef.current) {
      pixelateCanvasRef.current = document.createElement("canvas");
    }
    if (!motionCanvasRef.current) {
      const mc = document.createElement("canvas");
      mc.width = 64;
      mc.height = 24;
      motionCanvasRef.current = mc;
    }

    const pixCanvas = pixelateCanvasRef.current;
    const pixCtx = pixCanvas.getContext("2d");
    const motCanvas = motionCanvasRef.current;
    const motCtx = motCanvas.getContext("2d", { willReadFrequently: true });

    const renderFrame = (nowMs: number) => {
      let activeBoxes: RedactionBox[] = [];
      let liveVideoFrameReady = false;

      if (inputModeRef.current === "camera") {
        const vid = videoRef.current;
        if (vid && vid.readyState >= 2 && vid.videoWidth > 0) {
          drawCoverMedia(ctx, vid, vid.videoWidth, vid.videoHeight);
          liveVideoFrameReady = true;

          // Cross-browser on-device face shield (Native FaceDetector + YCbCr vision cluster)
          if (faceRedactionRef.current) {
            if (!faceShieldRef.current) {
              faceShieldRef.current = new CrossBrowserFaceShield();
            }
            activeBoxes = faceShieldRef.current.detect(canvas, nowMs, {
              enabled: true,
              includeUpperGuardWhenEmpty: true,
            });
          }
        } else {
          ctx.fillStyle = "#09090b";
          ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
          ctx.fillStyle = "#a1a1aa";
          ctx.font = "600 18px system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.fillText("Starting your camera...", CANVAS_W / 2, CANVAS_H / 2);
          ctx.textAlign = "left";
        }
      } else {
        // Photorealistic task-specific Sample POV Video
        const demoVid = demoVideoRef.current;
        const posterImg = demoPosterImgRef.current;

        if (demoVid && demoVid.readyState >= 2 && demoVid.videoWidth > 0) {
          drawCoverMedia(ctx, demoVid, demoVid.videoWidth, demoVid.videoHeight);
          liveVideoFrameReady = !demoVid.paused;

          if (
            demoVid.paused &&
            nowMs - lastDemoPlayRetryMsRef.current > 1200
          ) {
            lastDemoPlayRetryMsRef.current = nowMs;
            void demoVid.play().catch(() => {
              // Retry silently until gesture unlocks playback
            });
          }
        } else if (
          posterImg &&
          posterImg.complete &&
          posterImg.naturalWidth > 0
        ) {
          drawCoverMedia(
            ctx,
            posterImg,
            posterImg.naturalWidth,
            posterImg.naturalHeight
          );
        } else {
          ctx.fillStyle = "#09090b";
          ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
          ctx.fillStyle = "#a1a1aa";
          ctx.font = "600 16px system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(
            "Loading sample POV video...",
            CANVAS_W / 2,
            CANVAS_H / 2
          );
          ctx.textAlign = "left";
        }
      }

      // Compute real-time hand/scene motion score on the lower 2/3 workspace (~6 Hz)
      if (
        motCtx &&
        liveVideoFrameReady &&
        nowMs - lastMotionSampleMsRef.current > 160
      ) {
        lastMotionSampleMsRef.current = nowMs;
        const srcY = Math.floor(CANVAS_H / 3);
        const srcH = CANVAS_H - srcY;
        motCtx.drawImage(canvas, 0, srcY, CANVAS_W, srcH, 0, 0, 64, 24);
        const frameData = motCtx.getImageData(0, 0, 64, 24).data;

        if (prevMotionFrameRef.current) {
          const prev = prevMotionFrameRef.current;
          let diffSum = 0;
          const totalPixels = 64 * 24;
          for (let i = 0; i < frameData.length; i += 4) {
            const lumA =
              frameData[i] * 0.299 +
              frameData[i + 1] * 0.587 +
              frameData[i + 2] * 0.114;
            const lumB =
              prev[i] * 0.299 + prev[i + 1] * 0.587 + prev[i + 2] * 0.114;
            diffSum += Math.abs(lumA - lumB);
          }
          const avgDiff = diffSum / totalPixels;
          const rawScore = Math.min(100, Math.round(avgDiff * 11));
          const smoothed =
            smoothedMotionRef.current > 0
              ? Math.round(smoothedMotionRef.current * 0.4 + rawScore * 0.6)
              : rawScore;
          smoothedMotionRef.current = smoothed;
          setMotionScore(smoothed);

          if (isRecordingRef.current) {
            motionAccumulatorRef.current.sum += smoothed;
            motionAccumulatorRef.current.count += 1;
            if (smoothed > motionAccumulatorRef.current.max) {
              motionAccumulatorRef.current.max = smoothed;
            }
          }
        }
        prevMotionFrameRef.current = new Uint8ClampedArray(frameData);
      }

      // Apply on-canvas privacy shield BEFORE encoding & frame sampling
      let currentRedactedCount = 0;
      if (faceRedactionRef.current) {
        if (inputModeRef.current === "camera" && pixCtx) {
          for (const box of activeBoxes) {
            pixelateRegion(
              ctx,
              pixCanvas,
              pixCtx,
              box.x,
              box.y,
              box.width,
              box.height,
              14
            );
            drawRedactionHud(ctx, box);
            currentRedactedCount += 1;
          }
        } else if (inputModeRef.current === "demo") {
          // Subtle upper-edge horizon guard pill (zero blur over hands or chore!)
          drawDemoHorizonGuard(ctx);
          currentRedactedCount = 0;
        }
      }

      setRedactedRegionsCount(currentRedactedCount);
      if (
        isRecordingRef.current &&
        currentRedactedCount > maxRedactedDuringRecRef.current
      ) {
        maxRedactedDuringRecRef.current = currentRedactedCount;
      }

      // Subtle bottom-left EgoShield on-canvas status pill
      ctx.save();
      const watermarkText = faceRedactionRef.current
        ? "● EGOSHIELD PRIVACY SHIELD ACTIVE"
        : "▲ PRIVACY SHIELD PAUSED";
      ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
      const wmW = ctx.measureText(watermarkText).width + 20;
      ctx.fillStyle = "rgba(9, 9, 11, 0.72)";
      ctx.beginPath();
      ctx.roundRect(14, CANVAS_H - 36, wmW, 24, 6);
      ctx.fill();
      ctx.fillStyle = faceRedactionRef.current ? "#34d399" : "#f87171";
      ctx.fillText(watermarkText, 24, CANVAS_H - 20);
      ctx.restore();

      // Sample up to 4 redacted JPEG frames (384×216) for AI chore verification
      if (
        isRecordingRef.current &&
        sampledFramesRef.current.length < MAX_SAMPLED_FRAMES
      ) {
        const recElapsedSec =
          (performance.now() - recordStartMsRef.current) / 1000;
        if (recElapsedSec >= nextSampleSecRef.current) {
          const snapshot = captureRedactedSampleFrame();
          if (snapshot) {
            sampledFramesRef.current = [...sampledFramesRef.current, snapshot];
            setSampledFrames(sampledFramesRef.current);
          }
          nextSampleSecRef.current = recElapsedSec + 1.2;
        }
      }

      rafRef.current = requestAnimationFrame(renderFrame);
    };

    rafRef.current = requestAnimationFrame(renderFrame);

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [captureRedactedSampleFrame]);

  // Recording elapsed timer
  useEffect(() => {
    if (!isRecording) return;
    const interval = window.setInterval(() => {
      const secs = (performance.now() - recordStartMsRef.current) / 1000;
      setElapsedSec(secs);
    }, 200);
    return () => window.clearInterval(interval);
  }, [isRecording]);

  // Clean up object URL and recorder on unmount
  useEffect(() => {
    return () => {
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      stopCameraStream();
    };
  }, [stopCameraStream]);

  useEffect(() => {
    return () => {
      if (recordedUrl) {
        URL.revokeObjectURL(recordedUrl);
      }
    };
  }, [recordedUrl]);

  const startRecording = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // Ensure photorealistic Sample POV Video is playing cleanly on user gesture
    if (inputMode === "demo" && demoVideoRef.current) {
      demoVideoRef.current.muted = true;
      void demoVideoRef.current.play().catch(() => {
        // ignore
      });
    }

    // Reset previous clip state
    if (recordedUrl) {
      URL.revokeObjectURL(recordedUrl);
    }
    setRecordedBlob(null);
    setRecordedUrl(null);
    setSampledFrames([]);
    setAiVerification(null);
    setEncryptionResult(null);
    setEncryptionError(null);
    setSubmittedRecord(null);
    setCryptoProofOpen(false);

    chunksRef.current = [];
    sampledFramesRef.current = [];
    nextSampleSecRef.current = 0.5;
    finalSnapshotTakenRef.current = false;
    motionAccumulatorRef.current = { sum: 0, count: 0, max: 0 };
    maxRedactedDuringRecRef.current =
      inputMode === "camera" && faceRedactionEnabled
        ? Math.max(1, redactedRegionsCount)
        : 0;

    // Capture canvas stream at 24fps with ZERO audio tracks
    const stream = canvas.captureStream(24);
    const preferredTypes = [
      "video/webm;codecs=vp9",
      "video/webm;codecs=vp8",
      "video/webm",
      "video/mp4",
    ];
    const mimeType =
      typeof MediaRecorder !== "undefined" &&
      typeof MediaRecorder.isTypeSupported === "function"
        ? preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) ?? ""
        : "";

    let recorder: MediaRecorder;
    if (mimeType) {
      try {
        recorder = new MediaRecorder(stream, {
          mimeType,
          videoBitsPerSecond: 2_500_000,
        });
      } catch {
        try {
          recorder = new MediaRecorder(stream, { mimeType });
        } catch {
          recorder = new MediaRecorder(stream);
        }
      }
    } else {
      recorder = new MediaRecorder(stream);
    }

    const activeMimeType = mimeType || recorder.mimeType || "video/webm";
    recordedMimeTypeRef.current = activeMimeType;
    setRecordedMimeType(activeMimeType);

    recorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) {
        chunksRef.current.push(ev.data);
      }
    };

    recorder.onstop = () => {
      if (!finalSnapshotTakenRef.current && sampledFramesRef.current.length < 2) {
        finalSnapshotTakenRef.current = true;
        const finalSnap = captureRedactedSampleFrame();
        if (finalSnap) {
          sampledFramesRef.current = [...sampledFramesRef.current, finalSnap];
          setSampledFrames(sampledFramesRef.current);
        }
      }

      const finalDuration = Math.max(
        0.5,
        (performance.now() - recordStartMsRef.current) / 1000
      );
      const finalMimeType =
        mimeType ||
        recorder.mimeType ||
        chunksRef.current[0]?.type ||
        recordedMimeTypeRef.current ||
        "video/webm";
      recordedMimeTypeRef.current = finalMimeType;
      setRecordedMimeType(finalMimeType);

      const blob = new Blob(chunksRef.current, {
        type: finalMimeType,
      });
      const url = URL.createObjectURL(blob);

      const avgMotion =
        motionAccumulatorRef.current.count > 0
          ? Math.round(
              motionAccumulatorRef.current.sum /
                motionAccumulatorRef.current.count
            )
          : smoothedMotionRef.current || motionScore;

      setRecordedDurationSec(Number(finalDuration.toFixed(1)));
      setRecordedMotionScore(
        Math.max(
          avgMotion,
          motionAccumulatorRef.current.max > 0 ? avgMotion : motionScore
        )
      );
      setRecordedRedactedCount(maxRedactedDuringRecRef.current);
      setRecordedPayoutMultiplier(
        hardwareCapabilitiesRef.current.payoutMultiplier
      );
      setRecordedBlob(blob);
      setRecordedUrl(url);
      setIsRecording(false);
    };

    recordStartMsRef.current = performance.now();
    setElapsedSec(0);
    recorderRef.current = recorder;
    recorder.start(250);
    setIsRecording(true);
  };

  const stopRecording = () => {
    if (!finalSnapshotTakenRef.current && sampledFramesRef.current.length < 2) {
      finalSnapshotTakenRef.current = true;
      const finalSnap = captureRedactedSampleFrame();
      if (finalSnap) {
        sampledFramesRef.current = [...sampledFramesRef.current, finalSnap];
        setSampledFrames(sampledFramesRef.current);
      }
    }
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }
  };

  const resetStudio = () => {
    if (recordedUrl) {
      URL.revokeObjectURL(recordedUrl);
    }
    sampledFramesRef.current = [];
    finalSnapshotTakenRef.current = false;
    setSampledFrames([]);
    setAiVerification(null);
    setRecordedBlob(null);
    setRecordedUrl(null);
    recordedMimeTypeRef.current = "video/webm";
    setRecordedMimeType("video/webm");
    setRecordedDurationSec(0);
    setRecordedMotionScore(0);
    setRecordedRedactedCount(0);
    setRecordedPayoutMultiplier(
      hardwareCapabilitiesRef.current.payoutMultiplier
    );
    setElapsedSec(0);
    setEncryptionResult(null);
    setEncryptionError(null);
    setSubmittedRecord(null);
    setCryptoProofOpen(false);
  };

  const qaChecks = useMemo(() => {
    const durationOk = recordedDurationSec >= MIN_DEMO_DURATION_SEC;
    const redactionOk = faceRedactionEnabled;
    const audioOk = audioStripped;
    const motionOk = recordedMotionScore > 0;
    const allPassed = durationOk && redactionOk && audioOk && motionOk;
    return {
      durationOk,
      redactionOk,
      audioOk,
      motionOk,
      allPassed,
    };
  }, [
    recordedDurationSec,
    faceRedactionEnabled,
    audioStripped,
    recordedMotionScore,
  ]);

  const handleEncryptAndVerify = async () => {
    if (!recordedBlob) return;
    setIsEncrypting(true);
    setEncryptionError(null);
    try {
      let framesToVerify = sampledFramesRef.current;
      if (framesToVerify.length === 0) {
        const fallbackSnap = captureRedactedSampleFrame();
        if (fallbackSnap) {
          framesToVerify = [fallbackSnap];
          sampledFramesRef.current = framesToVerify;
          setSampledFrames(framesToVerify);
        }
      }

      const verifyPromise: Promise<AiVerificationResult> = fetch(
        "/api/verify-clip",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            taskTitle: task.title,
            taskDescription: task.description,
            category: task.category,
            durationSec: recordedDurationSec,
            motionScore: recordedMotionScore,
            redactedRegionsCount: recordedRedactedCount,
            frames: framesToVerify,
            isDemoMode: inputMode === "demo",
          }),
        }
      )
        .then(async (res) => {
          if (!res.ok) {
            throw new Error(`AI verifier returned HTTP ${res.status}`);
          }
          return (await res.json()) as AiVerificationResult;
        })
        .catch(() => ({
          verified: qaChecks.allPassed,
          matchesTask: qaChecks.allPassed,
          piiSafe: faceRedactionEnabled && audioStripped,
          confidence: qaChecks.allPassed ? 78 : 25,
          detectedAction: qaChecks.allPassed
            ? `${task.category} POV manipulation`
            : "Unverified chore sequence",
          reason:
            "AI verification API unreachable; evaluated via on-device motion and privacy checks.",
          mode: "heuristic_fallback" as const,
        }));

      const [encResult, aiResult] = await Promise.all([
        encryptVideoBlob(recordedBlob),
        verifyPromise,
      ]);
      setEncryptionResult(encResult);
      setAiVerification(aiResult);
    } catch (err) {
      setEncryptionError(
        err instanceof Error
          ? err.message
          : "Web Crypto encryption failed in this browser context."
      );
    } finally {
      setIsEncrypting(false);
    }
  };

  const handleSubmitToPayroll = async () => {
    if (!recordedBlob || !encryptionResult || isSubmitting) return;
    if (aiVerification && !aiVerification.verified) return;

    setIsSubmitting(true);
    try {
      let activeKeyring = loadKeyring();
      if (!activeKeyring || !activeKeyring.payAddress) {
        activeKeyring = await generateShieldedKeyring();
      }
      const upgradedKeyring = await ensureKeyringAuthKeys(activeKeyring);
      saveKeyring(upgradedKeyring);

      const submissionId = `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

      setSubmitStepLabel("Uploading AES-256-GCM ciphertext...");
      let encryptedClipUrl: string | undefined;
      try {
        const uploaded = await uploadEncryptedClip(
          submissionId,
          encryptionResult.encryptedBlob
        );
        encryptedClipUrl = uploaded.url;
      } catch {
        // Proceed gracefully even if remote encrypted blob upload fails
      }

      let nymRouting: SubmissionRecord["nymRouting"] | undefined;
      if (nymMixnetRouted) {
        setSubmitStepLabel("Verifying 3-hop Nym Sphinx round-trip...");
        if (nymState === "idle") {
          setNymState("connecting");
        }
        nymRouting = await sendMetadataViaNym({
          type: "egoshield_pov_commit",
          taskId: task.id,
          commitment: encryptionResult.contentCommitmentSha256,
          durationSec: recordedDurationSec,
        });
        const info = getNymClientInfo();
        setNymState(info.state);
        setNymAddress(info.selfAddress);
        setNymGatewayId(info.gatewayId ?? nymRouting.gatewayId ?? null);
        setNymIsLive(info.isLiveMixnet);
      }

      const payoutUsd = calculatePayoutUsd(
        recordedDurationSec,
        task.ratePerMinUsd,
        recordedPayoutMultiplier
      );
      const payoutBnbEstimate = Number((payoutUsd / BNB_USD_RATE).toFixed(6));

      const privacyChecklist: PrivacyChecklist = {
        faceRedactionEnabled,
        audioStripped,
        exifMetadataRemoved: true,
        clientSideEncrypted: true,
        nymMixnetRouted,
      };

      const failedReasons: string[] = [];
      if (!qaChecks.durationOk) {
        failedReasons.push(`Clip shorter than ${MIN_DEMO_DURATION_SEC}s demo gate`);
      }
      if (!qaChecks.redactionOk) failedReasons.push("Face redaction was disabled");
      if (!qaChecks.audioOk) failedReasons.push("Audio stripping disabled");
      if (!qaChecks.motionOk) failedReasons.push("No hand/scene motion detected");

      const qa: QaMetrics = {
        durationSec: recordedDurationSec,
        motionScore: recordedMotionScore,
        redactedRegionsCount: recordedRedactedCount,
        passed: qaChecks.allPassed,
        notes: qaChecks.allPassed
          ? "Passed automated local privacy & hand-motion QA checks."
          : `Flagged: ${failedReasons.join("; ")}.`,
      };

      setSubmitStepLabel(
        "Wrapping AES-256 key with Lab RSA-OAEP-256 public key..."
      );
      const wrappedKey = await wrapAesKeyWithLabPublicKey(
        encryptionResult.rawKeyBase64
      );

      const record: SubmissionRecord = {
        id: submissionId,
        taskId: task.id,
        taskTitle: task.title,
        labAlias: task.labAlias,
        createdAt: new Date().toISOString(),
        durationSec: recordedDurationSec,
        payoutUsd,
        payoutBnbEstimate,
        videoSizeBytes: recordedBlob.size,
        encryptedSizeBytes: encryptionResult.encryptedBlob.size,
        contentCommitmentSha256: encryptionResult.contentCommitmentSha256,
        encryptionIvHex: encryptionResult.encryptionIvHex,
        encryptionKeyFingerprint: encryptionResult.encryptionKeyFingerprint,
        wrappedKeyBase64: wrappedKey.wrappedKeyBase64,
        keyWrapAlgorithm: wrappedKey.algorithm,
        labKeyFingerprint: wrappedKey.labKeyFingerprint,
        keyEscrowed: true,
        encryptedClipUrl,
        clipMimeType: recordedMimeTypeRef.current || recordedMimeType,
        privacyChecklist,
        qa,
        aiVerification: aiVerification ?? undefined,
        status: "pending_payout",
        contributorPayAddress: upgradedKeyring.payAddress,
        contributorAuthPublicKeyJwk: stripPrivateJwkFields(
          upgradedKeyring.authPublicKeyJwk!
        ),
        nymRouting,
      };

      const authTimestamp = Date.now();
      const authMessage = buildSubmissionAuthMessage({
        submissionId,
        taskId: task.id,
        contentCommitmentSha256: encryptionResult.contentCommitmentSha256,
        contributorPayAddress: upgradedKeyring.payAddress,
        authTimestamp,
      });
      const authSignatureBase64 = await signCanonicalPayload(
        authMessage,
        upgradedKeyring.authPrivateKeyJwk!
      );

      setSubmitStepLabel("Syncing commitment to shared payroll...");
      await submitRecordToBackend(record, {
        authTimestamp,
        authSignatureBase64,
      });
      const sanitizedLocalRecord: SubmissionRecord = {
        ...record,
        wrappedKeyBase64: undefined,
        keyEscrowed: true,
      };
      setSubmittedRecord(sanitizedLocalRecord);
    } catch (err) {
      setEncryptionError(
        err instanceof Error
          ? err.message
          : "Failed to wrap AES-256 key or submit encrypted clip."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  // Derived consumer UX state
  const activeStep: 1 | 2 | 3 = submittedRecord
    ? 3
    : encryptionResult && (!aiVerification || aiVerification.verified)
      ? 3
      : recordedBlob
        ? 2
        : 1;

  const activePayoutMultiplier =
    recordedBlob && !isRecording
      ? recordedPayoutMultiplier
      : hardwareCapabilities.payoutMultiplier;
  const livePayoutUsd = calculatePayoutUsd(
    isRecording ? elapsedSec : recordedDurationSec,
    task.ratePerMinUsd,
    activePayoutMultiplier
  );
  const recordedPayoutUsd = calculatePayoutUsd(
    recordedDurationSec,
    task.ratePerMinUsd,
    recordedPayoutMultiplier
  );

  const tierBadge = getHardwareTierBadge(hardwareCapabilities);
  const clipContainerLabel = recordedMimeType.toLowerCase().includes("mp4")
    ? "MP4"
    : "WebM";

  const privacySummaryLine = [
    faceRedactionEnabled && audioStripped && nymMixnetRouted
      ? "Privacy Shield Active"
      : "Privacy Shield Custom",
    faceRedactionEnabled ? "Faces Blurred" : "Face Blur Off",
    audioStripped ? "Audio Muted" : "Audio On",
    nymMixnetRouted ? "IP Hidden" : "Direct IP",
  ].join(" · ");

  const allShieldProtectionsOn =
    faceRedactionEnabled && audioStripped && nymMixnetRouted;

  const steps = [
    { number: 1 as const, label: "Capture" },
    { number: 2 as const, label: "AI Quality Check" },
    { number: 3 as const, label: "Private Payout" },
  ];

  // Shared technical privacy & hardware drawer (for reviewers & power users)
  const technicalSettingsPanel = (
    <div className="space-y-3 border-t border-zinc-800/80 pt-3.5">
      {/* Toggle 1: Face / Upper-Frame Privacy Shield */}
      <div className="flex items-start justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
            <EyeOff className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span>Face &amp; Horizon Shield</span>
          </div>
          <p className="text-[11px] leading-relaxed text-zinc-400">
            Blurs detected faces on live camera and enforces zero-face horizon
            guard before encoding.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={faceRedactionEnabled}
          disabled={isRecording}
          onClick={() => setFaceRedactionEnabled((v) => !v)}
          className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
            faceRedactionEnabled ? "bg-emerald-500" : "bg-zinc-700"
          } disabled:opacity-50`}
        >
          <span
            className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
              faceRedactionEnabled ? "translate-x-5" : "translate-x-0"
            }`}
          />
        </button>
      </div>

      {/* Toggle 2: Audio Stripper */}
      <div className="flex items-start justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
            <MicOff className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span>Zero-Audio Track Stripper</span>
          </div>
          <p className="text-[11px] leading-relaxed text-zinc-400">
            Records video-only{" "}
            <code className="text-zinc-300">canvas.captureStream(24)</code> with
            0 audio tracks.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={audioStripped}
          disabled={isRecording}
          onClick={() => setAudioStripped((v) => !v)}
          className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
            audioStripped ? "bg-emerald-500" : "bg-zinc-700"
          } disabled:opacity-50`}
        >
          <span
            className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
              audioStripped ? "translate-x-5" : "translate-x-0"
            }`}
          />
        </button>
      </div>

      {/* Always-ON: EXIF / GPS Stripper */}
      <div className="flex items-start justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
            <MapPinOff className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span>EXIF &amp; GPS Scrubbing</span>
          </div>
          <p className="text-[11px] leading-relaxed text-zinc-400">
            Strips GPS, device model, and timestamps automatically on re-encode.
          </p>
        </div>
        <span className="mt-0.5 shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
          AUTO
        </span>
      </div>

      {/* Toggle 3: Nym Mixnet Metadata Shield */}
      <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
              <Network className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>Nym Mixnet IP Shield</span>
            </div>
            <p className="text-[11px] leading-relaxed text-zinc-400">
              3-hop Sphinx routing hides contributor IP &amp; upload timing.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={nymMixnetRouted}
            disabled={isRecording}
            onClick={() => setNymMixnetRouted((v) => !v)}
            className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
              nymMixnetRouted ? "bg-amber-500" : "bg-zinc-700"
            } disabled:opacity-50`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                nymMixnetRouted ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        {nymMixnetRouted && (
          <div className="mt-3 space-y-2 border-t border-zinc-800/80 pt-2.5 font-mono text-[11px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {nymState === "connected" && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  Connected · Live WASM
                </span>
              )}
              {nymState === "connecting" && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[10px] font-semibold text-amber-300">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Connecting...
                </span>
              )}
              {nymState === "unreachable" && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[10px] font-semibold text-amber-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                  Gateway Blocked by Network
                </span>
              )}
              {nymState === "idle" && (
                <button
                  type="button"
                  onClick={handleConnectNym}
                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[10px] font-semibold text-amber-300 transition hover:bg-amber-500/25"
                >
                  <Network className="h-3 w-3" />
                  Connect Nym Gateway
                </button>
              )}
              {nymState === "unreachable" && (
                <button
                  type="button"
                  onClick={handleConnectNym}
                  className="text-[10px] text-zinc-400 underline decoration-zinc-600 underline-offset-2 hover:text-zinc-200"
                >
                  Retry
                </button>
              )}
            </div>

            <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-2.5 py-2 text-[10px] text-zinc-300">
              <div className="font-semibold text-amber-300">
                3-Hop Sphinx Route
              </div>
              <div className="mt-0.5 text-zinc-400">
                Client → Mix1 → Mix2 → Mix3 → Gateway
              </div>
              {nymIsLive && nymGatewayId && (
                <div
                  className="mt-1 truncate text-zinc-400"
                  title={nymGatewayId}
                >
                  <span className="text-zinc-500">Gateway ID: </span>
                  <span className="text-emerald-300">
                    {truncateGatewayId(nymGatewayId)}
                  </span>
                </div>
              )}
              {nymIsLive && nymAddress && (
                <div
                  className="mt-0.5 truncate text-zinc-400"
                  title={nymAddress}
                >
                  <span className="text-zinc-500">Nym Addr: </span>
                  <span className="text-zinc-300">
                    {truncateNymAddress(nymAddress)}
                  </span>
                </div>
              )}
              {nymState === "unreachable" && (
                <p className="mt-1 text-[10px] leading-relaxed text-zinc-500">
                  {nymErrorNote
                    ? "Network blocked validator.nymtech.net; EgoShield still stores zero contributor IP addresses."
                    : "Gateway unreachable on this network; zero contributor IP is logged."}
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Hardware Tier & Vision Detector Diagnostics */}
      <div className="min-w-0 space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${tierBadge.classes}`}
          >
            <Cpu className="h-3 w-3 shrink-0" />
            {tierBadge.shortLabel}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700/80 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-300">
            {hardwareCapabilities.width > 0 && hardwareCapabilities.height > 0
              ? `${hardwareCapabilities.width}×${hardwareCapabilities.height}${
                  hardwareCapabilities.frameRate > 0
                    ? ` · ${hardwareCapabilities.frameRate}fps`
                    : ""
                }`
              : inputMode === "camera"
                ? "Detecting stream..."
                : "960×540 · 24fps"}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${
              hardwareCapabilities.imuLiveSamples > 0
                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                : "border-zinc-700/80 bg-zinc-900 text-zinc-400"
            }`}
          >
            <Compass className="h-3 w-3 shrink-0" />
            {hardwareCapabilities.imuLiveSamples > 0 ? "IMU Live" : "No Gyro"}
          </span>
        </div>
        <div className="flex items-center gap-1.5 font-mono text-[10px] text-emerald-300/90">
          <ScanFace className="h-3 w-3 shrink-0" />
          <span className="truncate">{detectorEngineLabel}</span>
        </div>
        <p className="text-[11px] leading-relaxed text-zinc-500">
          {hardwareCapabilities.summary}
        </p>
      </div>
    </div>
  );

  // Shared Cryptographic Proof expandable drawer (for judges & technical inspection)
  const renderCryptoProofDrawer = (proof: {
    sha256: string;
    ivHex: string;
    keyFingerprint: string;
    encryptedSizeBytes: number;
    submissionId?: string;
    keyWrapAlgorithm?: SubmissionRecord["keyWrapAlgorithm"];
    labKeyFingerprint?: string;
    nymRouting?: SubmissionRecord["nymRouting"];
  }) => {
    const gatewayToDisplay =
      proof.nymRouting?.gatewayId ?? (nymIsLive ? nymGatewayId : null);
    const nymAddrToDisplay =
      proof.nymRouting?.isLiveMixnet && proof.nymRouting.mixnetAddress
        ? proof.nymRouting.mixnetAddress
        : nymIsLive
          ? nymAddress
          : null;

    return (
      <div className="min-w-0 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/80">
        <button
          type="button"
          onClick={() => setCryptoProofOpen((prev) => !prev)}
          aria-expanded={cryptoProofOpen}
          className="flex min-h-[42px] w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-zinc-300 transition hover:bg-zinc-900/70 hover:text-zinc-100"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Lock className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span className="truncate">
              Cryptographic Proof (AES-256 + Nym)
            </span>
          </span>
          {cryptoProofOpen ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-zinc-400" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-zinc-400" />
          )}
        </button>

        {cryptoProofOpen && (
          <div className="space-y-2 border-t border-zinc-800/90 px-3.5 py-3 font-mono text-[11px] text-zinc-300">
            <div className="flex flex-wrap items-center justify-between gap-2 text-emerald-400">
              <span className="font-semibold">AES-256-GCM CIPHERTEXT</span>
              <span>
                {formatBytes(proof.encryptedSizeBytes)} · {clipContainerLabel}
              </span>
            </div>

            {proof.submissionId && (
              <div className="min-w-0 truncate">
                <span className="text-zinc-500">Submission ID: </span>
                <span className="text-zinc-200">{proof.submissionId}</span>
              </div>
            )}

            <div className="min-w-0 truncate" title={proof.sha256}>
              <span className="text-zinc-500">SHA-256: </span>
              <span>{proof.sha256}</span>
            </div>
            <div className="min-w-0 truncate" title={proof.ivHex}>
              <span className="text-zinc-500">96-bit IV: </span>
              <span>{proof.ivHex}</span>
            </div>
            <div className="min-w-0 truncate" title={proof.keyFingerprint}>
              <span className="text-zinc-500">Key Fingerprint: </span>
              <span>{proof.keyFingerprint}</span>
            </div>
            <div className="min-w-0 truncate">
              <span className="text-zinc-500">Key Wrap Custody: </span>
              <span className="text-emerald-300">
                {proof.keyWrapAlgorithm ?? "RSA-OAEP-256"}
                {proof.labKeyFingerprint
                  ? ` · Lab Key ${proof.labKeyFingerprint}`
                  : " (2048-bit Lab PubKey)"}
              </span>
            </div>

            <div className="space-y-1 border-t border-zinc-800/80 pt-2">
              <div className="min-w-0 truncate">
                <span className="text-zinc-500">Sphinx Hops: </span>
                <span className="text-zinc-200">
                  {nymMixnetRouted
                    ? `${proof.nymRouting?.hops ?? 3}-Hop (Client → Mix1 → Mix2 → Mix3 → Gateway)`
                    : "Disabled (direct)"}
                </span>
              </div>

              <div
                className="min-w-0 truncate"
                title={gatewayToDisplay ?? undefined}
              >
                <span className="text-zinc-500">Nym Gateway ID: </span>
                <span
                  className={
                    gatewayToDisplay ? "text-emerald-300" : "text-zinc-400"
                  }
                >
                  {gatewayToDisplay
                    ? truncateGatewayId(gatewayToDisplay)
                    : proof.nymRouting && !proof.nymRouting.isLiveMixnet
                      ? "Blocked by network (Zero IP logged)"
                      : nymMixnetRouted
                        ? "Assigned on mixnet dispatch"
                        : "N/A"}
                </span>
              </div>

              {nymAddrToDisplay && (
                <div className="min-w-0 truncate" title={nymAddrToDisplay}>
                  <span className="text-zinc-500">Nym Address: </span>
                  <span className="text-zinc-300">
                    {truncateNymAddress(nymAddrToDisplay)}
                  </span>
                </div>
              )}

              {proof.nymRouting && (
                <div className="pt-1">
                  {proof.nymRouting.sphinxEchoVerified ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                      <CheckCircle2 className="h-3 w-3 shrink-0" />
                      Sphinx Round-Trip Verified · {proof.nymRouting.latencyMs}
                      ms
                    </span>
                  ) : proof.nymRouting.isLiveMixnet &&
                    proof.nymRouting.packetSent ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-300">
                      <Network className="h-3 w-3 shrink-0" />
                      Sent via Nym Gateway · {proof.nymRouting.latencyMs}ms
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      Zero Contributor IP Logged (Nym Gateway Blocked)
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Hidden video element for Live Camera source */}
      <video
        ref={videoRef}
        playsInline
        muted
        className="hidden"
        aria-hidden="true"
      />

      {/* Hidden video element for real task-specific photorealistic Sample POV Video */}
      <video
        ref={demoVideoRef}
        src={demoMedia.videoUrl}
        poster={demoMedia.posterUrl}
        loop
        muted
        playsInline
        autoPlay
        preload="auto"
        className="hidden"
        aria-hidden="true"
      />

      {/* 3-Step Minute-Style Progress Bar */}
      <nav
        aria-label="Capture progress"
        className="rounded-2xl border border-zinc-800/90 bg-zinc-900/75 px-3 py-2.5 sm:px-5 sm:py-3"
      >
        <ol className="grid grid-cols-3 items-center gap-1.5 sm:gap-4">
          {steps.map((step, index) => {
            const isDone =
              step.number < activeStep ||
              (step.number === 3 && submittedRecord !== null);
            const isCurrent = step.number === activeStep && !isDone;
            const hasRejectedAlert =
              step.number === 2 &&
              isCurrent &&
              aiVerification !== null &&
              !aiVerification.verified;

            return (
              <li
                key={step.number}
                className="flex min-w-0 items-center gap-1.5 sm:gap-2.5"
              >
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold transition sm:h-7 sm:w-7 ${
                    isDone
                      ? "bg-emerald-500 text-zinc-950"
                      : hasRejectedAlert
                        ? "bg-red-500/20 text-red-300 ring-1 ring-red-500/60"
                        : isCurrent
                          ? "bg-emerald-500/20 text-emerald-300 ring-2 ring-emerald-500/60"
                          : "border border-zinc-700 bg-zinc-950 text-zinc-500"
                  }`}
                >
                  {isDone ? (
                    <Check className="h-3.5 w-3.5 stroke-[2.5]" />
                  ) : (
                    step.number
                  )}
                </span>
                <span
                  className={`truncate text-[11px] font-semibold sm:text-xs ${
                    isDone
                      ? "text-emerald-300"
                      : hasRejectedAlert
                        ? "text-red-300"
                        : isCurrent
                          ? "text-zinc-100"
                          : "text-zinc-500"
                  }`}
                >
                  {step.label}
                </span>
                {index < steps.length - 1 && (
                  <span
                    className={`ml-auto hidden h-px flex-1 sm:block ${
                      isDone ? "bg-emerald-500/50" : "bg-zinc-800"
                    }`}
                  />
                )}
              </li>
            );
          })}
        </ol>
      </nav>

      {/* Main Studio Grid: Viewfinder & Record Bar + Clean Privacy Sidebar */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Mode Toggle, 16:9 Viewfinder & Big Minute-Style Record Bar */}
        <div className="min-w-0 space-y-3 lg:col-span-8">
          {/* Compact Mode Switch (Desktop: Sample POV + Film on Phone QR · Mobile: My Camera + Sample POV) */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              {isDesktopDevice ? (
                <>
                  <div className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 shadow-sm sm:text-sm">
                    <Film className="h-4 w-4 shrink-0" />
                    <span>Sample POV Video</span>
                  </div>
                  <button
                    type="button"
                    disabled={isRecording}
                    onClick={() => setShowMobileQrModal(true)}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-50 sm:text-sm"
                  >
                    <QrCode className="h-4 w-4 shrink-0" />
                    <span>Film on Phone (QR)</span>
                  </button>
                </>
              ) : (
                <div className="grid w-full grid-cols-2 gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/80 p-1 sm:inline-flex sm:w-auto">
                  <button
                    type="button"
                    disabled={isRecording}
                    onClick={handleSelectMyCamera}
                    className={`inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition sm:text-sm ${
                      inputMode === "camera"
                        ? "bg-emerald-500 text-zinc-950 shadow-sm"
                        : "text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-100"
                    } disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    <Camera className="h-4 w-4 shrink-0" />
                    <span className="truncate">My Camera</span>
                  </button>
                  <button
                    type="button"
                    disabled={isRecording}
                    onClick={() => {
                      setCameraNotice(null);
                      setInputMode("demo");
                    }}
                    className={`inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition sm:text-sm ${
                      inputMode === "demo"
                        ? "bg-emerald-500 text-zinc-950 shadow-sm"
                        : "text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-100"
                    } disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    <Film className="h-4 w-4 shrink-0" />
                    <span className="truncate">Sample POV Video</span>
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {verifierInfo && (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] font-medium ${
                    getAiProviderBadge(verifierInfo.provider).classes
                  }`}
                >
                  <Brain className="h-3.5 w-3.5 shrink-0" />
                  {getAiProviderBadge(verifierInfo.provider).label}
                </span>
              )}
              {inputMode === "camera" && cameraReady && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  Camera Live
                </span>
              )}
            </div>
          </div>

          {cameraNotice && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 sm:text-sm">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <p className="min-w-0">{cameraNotice}</p>
            </div>
          )}

          {/* 16:9 Live POV Viewfinder */}
          <div className="relative overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl">
            <canvas
              ref={canvasRef}
              width={CANVAS_W}
              height={CANVAS_H}
              className="block aspect-video w-full bg-zinc-950 object-cover"
            />

            {/* Top-left REC / Mode Pill */}
            <div className="pointer-events-none absolute left-2 top-2 flex items-center gap-1.5 sm:left-3 sm:top-3">
              {isRecording ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-red-600/95 px-2.5 py-1 font-mono text-[11px] font-bold text-white shadow sm:px-3 sm:text-xs">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-white" />
                  REC {formatTimer(elapsedSec)}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-700/80 bg-zinc-950/80 px-2.5 py-1 font-mono text-[10px] font-semibold text-zinc-200 backdrop-blur sm:text-xs">
                  {inputMode === "demo" ? (
                    <>
                      <Film className="h-3 w-3 text-emerald-400" />
                      <span>SAMPLE POV</span>
                    </>
                  ) : (
                    <>
                      <Camera className="h-3 w-3 text-emerald-400" />
                      <span>MY CAMERA</span>
                    </>
                  )}
                </span>
              )}
            </div>

            {/* Top-right Live Privacy Shield Pill */}
            <div className="pointer-events-none absolute right-2 top-2 sm:right-3 sm:top-3">
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono text-[10px] font-semibold backdrop-blur sm:text-xs ${
                  faceRedactionEnabled
                    ? "border border-emerald-500/40 bg-emerald-950/80 text-emerald-300"
                    : "border border-red-500/40 bg-red-950/80 text-red-300"
                }`}
              >
                <EyeOff className="h-3 w-3 shrink-0" />
                {!faceRedactionEnabled
                  ? "Shield Off"
                  : inputMode === "demo"
                    ? "Zero Faces"
                    : `${redactedRegionsCount} Masked`}
              </span>
            </div>

            {/* Subtle bottom-right sample caption when in Sample POV Video mode */}
            {inputMode === "demo" && !isRecording && (
              <div className="pointer-events-none absolute bottom-2.5 right-2.5 hidden max-w-[55%] truncate rounded-md bg-zinc-950/75 px-2.5 py-1 text-[11px] text-zinc-300 backdrop-blur sm:block">
                {demoMedia.caption}
              </div>
            )}
          </div>

          {/* Big, Clear Minute-Style Record / Stop & Live Earnings Bar */}
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/85 p-3.5 sm:p-4">
            <div className="flex flex-col gap-3.5 sm:flex-row sm:items-center sm:justify-between">
              {/* Live Earnings Counter & Motion Pill */}
              <div className="flex items-center justify-between gap-4 sm:justify-start">
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                    {isRecording ? "Live Earnings" : "Est. Earnings"}
                  </div>
                  <div className="mt-0.5 flex items-baseline gap-2">
                    <span className="font-mono text-2xl font-bold tracking-tight text-emerald-400">
                      ${livePayoutUsd.toFixed(2)}
                    </span>
                    <span className="font-mono text-xs text-zinc-400">
                      {formatTimer(isRecording ? elapsedSec : recordedDurationSec)}
                    </span>
                  </div>
                </div>

                <div className="h-8 w-px bg-zinc-800" />

                <div className="min-w-[104px]">
                  <div className="flex items-center justify-between gap-1 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                    <span>Hand Motion</span>
                    <span className="font-mono text-zinc-300">
                      {motionScore}
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-zinc-800">
                    <div
                      className={`h-full rounded-full transition-all duration-150 ${
                        motionScore >= 15 ? "bg-emerald-500" : "bg-amber-400"
                      }`}
                      style={{ width: `${Math.min(100, motionScore)}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Primary Record / Stop Button */}
              {!isRecording ? (
                <button
                  type="button"
                  onClick={startRecording}
                  className="inline-flex min-h-[52px] w-full shrink-0 items-center justify-center gap-2.5 rounded-xl bg-emerald-500 px-6 py-3 text-base font-bold text-zinc-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400 active:scale-[0.99] sm:w-auto"
                >
                  <Video className="h-5 w-5 shrink-0" />
                  <span>
                    {recordedBlob ? "Record New Clip" : "Start Recording"}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={stopRecording}
                  className="inline-flex min-h-[52px] w-full shrink-0 items-center justify-center gap-2.5 rounded-xl bg-red-500 px-6 py-3 text-base font-bold text-white shadow-lg shadow-red-500/25 transition hover:bg-red-400 active:scale-[0.99] sm:w-auto"
                >
                  <Square className="h-4 w-4 shrink-0 fill-current" />
                  <span>Stop Recording · {formatTimer(elapsedSec)}</span>
                </button>
              )}
            </div>

            <p className="mt-3 border-t border-zinc-800/80 pt-2.5 text-xs text-zinc-400">
              {isRecording ? (
                <span className="text-zinc-200">
                  Capturing hands-only POV clip… record at least{" "}
                  <strong className="text-emerald-300">
                    {MIN_DEMO_DURATION_SEC} seconds
                  </strong>{" "}
                  then tap Stop.
                </span>
              ) : inputMode === "demo" ? (
                <span>
                  Tap <strong className="text-zinc-200">Start Recording</strong>{" "}
                  for 3–5 seconds to test AI chore verification &amp; private
                  payout on this real POV sample. Minimum payout: $0.05.
                </span>
              ) : (
                <span>
                  Keep both hands in view and tap{" "}
                  <strong className="text-zinc-200">Start Recording</strong> for
                  at least 3 seconds. Faces are blurred and audio is muted
                  automatically.
                </span>
              )}
            </p>
          </div>
        </div>

        {/* Right: Calm Reassuring Privacy Shield Summary + Collapsible Settings */}
        <div className="min-w-0 space-y-3 lg:col-span-4">
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/80 p-3.5 sm:p-4">
            {/* Crisp Single-Line Summary Bar + Subtle Settings Toggle */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                    allShieldProtectionsOn
                      ? "bg-emerald-500/15 text-emerald-400"
                      : "bg-amber-500/15 text-amber-400"
                  }`}
                >
                  <ShieldCheck className="h-4 w-4" />
                </span>
                <p className="min-w-0 text-xs font-medium leading-snug text-zinc-200">
                  {privacySummaryLine}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setPrivacySettingsOpen((prev) => !prev)}
                aria-expanded={privacySettingsOpen}
                className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg border border-zinc-700/80 bg-zinc-950 px-2.5 py-1 text-xs font-medium text-zinc-300 transition hover:border-emerald-500/40 hover:text-emerald-300"
              >
                <SlidersHorizontal className="h-3 w-3 shrink-0" />
                <span>Settings</span>
                {privacySettingsOpen ? (
                  <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                )}
              </button>
            </div>

            {/* Clean Consumer Reassurance Checklist (Desktop Sidebar always calm & readable) */}
            <div className="mt-3.5 hidden space-y-2 border-t border-zinc-800/80 pt-3.5 lg:block">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-2 text-zinc-300">
                  <EyeOff className="h-3.5 w-3.5 text-emerald-400" />
                  Faces Blurred
                </span>
                <span
                  className={`font-medium ${
                    faceRedactionEnabled ? "text-emerald-400" : "text-amber-400"
                  }`}
                >
                  {faceRedactionEnabled ? "Protected" : "Off"}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-2 text-zinc-300">
                  <MicOff className="h-3.5 w-3.5 text-emerald-400" />
                  Audio Muted
                </span>
                <span
                  className={`font-medium ${
                    audioStripped ? "text-emerald-400" : "text-amber-400"
                  }`}
                >
                  {audioStripped ? "Silent" : "On"}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-2 text-zinc-300">
                  <MapPinOff className="h-3.5 w-3.5 text-emerald-400" />
                  Location &amp; EXIF
                </span>
                <span className="font-medium text-emerald-400">Scrubbed</span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-2 text-zinc-300">
                  <Network className="h-3.5 w-3.5 text-emerald-400" />
                  IP Address
                </span>
                <span
                  className={`font-medium ${
                    nymMixnetRouted ? "text-emerald-400" : "text-amber-400"
                  }`}
                >
                  {nymMixnetRouted ? "Hidden" : "Direct"}
                </span>
              </div>
            </div>

            {/* Expandable Technical Settings Drawer (Collapsed by default on phone & desktop) */}
            {privacySettingsOpen && (
              <div className="mt-3.5">{technicalSettingsPanel}</div>
            )}
          </div>

          {/* Clean Capture Rate & Quality Summary Card (Desktop Sidebar) */}
          <div className="hidden rounded-2xl border border-zinc-800 bg-zinc-900/65 p-4 lg:block">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-zinc-200">
                Payout &amp; Quality
              </span>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                ${task.ratePerMinUsd.toFixed(2)}/min
              </span>
            </div>

            <div className="mt-3 space-y-2 text-xs text-zinc-400">
              <div className="flex items-center justify-between">
                <span>Capture Multiplier</span>
                <span className="font-mono font-semibold text-zinc-200">
                  {activePayoutMultiplier.toFixed(2).replace(/\.00$/, ".0")}×
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>Hand Activity</span>
                <span className="inline-flex items-center gap-1 font-mono font-semibold text-emerald-300">
                  <Activity className="h-3 w-3" />
                  {motionScore}/100
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>Minimum Clip</span>
                <span className="font-mono text-zinc-300">
                  {MIN_DEMO_DURATION_SEC}s demo · {task.minDurationSec}s full
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Post-Capture Review, Step 2 AI Chore Verification & Step 3 Private Payout */}
      {recordedBlob && recordedUrl && (
        <div className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/85 p-4 sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 sm:mb-5">
            <div className="min-w-0">
              <h3 className="flex items-center gap-2 text-base font-bold text-zinc-100">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>
                  {submittedRecord
                    ? "Step 3 · Private Payout Queued"
                    : encryptionResult &&
                        (!aiVerification || aiVerification.verified)
                      ? "Step 3 · Ready for Private Payout"
                      : "Step 2 · Verify Chore & Encrypt Clip"}
                </span>
              </h3>
              <p className="mt-0.5 text-xs text-zinc-400">
                Preview your silent, privacy-protected clip below before
                sending.
              </p>
            </div>
            <button
              type="button"
              onClick={resetStudio}
              className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Retake Clip
            </button>
          </div>

          <div className="grid grid-cols-1 gap-5 sm:gap-6 lg:grid-cols-12">
            {/* Left: Recorded Playback & Quick Local Checks */}
            <div className="min-w-0 space-y-3 lg:col-span-6">
              <div className="overflow-hidden rounded-xl border border-zinc-800 bg-black">
                <video
                  src={recordedUrl}
                  controls
                  playsInline
                  className="aspect-video w-full"
                />
              </div>

              <div className="grid grid-cols-3 gap-2 text-center font-mono text-xs">
                <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-950 p-2.5">
                  <div className="text-[10px] text-zinc-500">DURATION</div>
                  <div className="mt-0.5 truncate font-semibold text-zinc-100">
                    {recordedDurationSec.toFixed(1)}s
                  </div>
                </div>
                <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-950 p-2.5">
                  <div className="text-[10px] text-zinc-500">
                    {clipContainerLabel.toUpperCase()} CLIP
                  </div>
                  <div className="mt-0.5 truncate font-semibold text-zinc-100">
                    {formatBytes(recordedBlob.size)}
                  </div>
                </div>
                <div className="min-w-0 rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-2.5">
                  <div className="text-[10px] text-emerald-300/80">
                    EST. PAYOUT
                  </div>
                  <div className="mt-0.5 truncate font-bold text-emerald-400">
                    ${recordedPayoutUsd.toFixed(2)}
                  </div>
                </div>
              </div>

              {/* Compact On-Device Quality Checklist */}
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-2.5 text-[11px]">
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ${
                    qaChecks.durationOk
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-red-500/15 text-red-300"
                  }`}
                >
                  {qaChecks.durationOk ? (
                    <CheckCircle2 className="h-3 w-3" />
                  ) : (
                    <XCircle className="h-3 w-3" />
                  )}
                  {recordedDurationSec.toFixed(1)}s clip
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ${
                    qaChecks.redactionOk
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-red-500/15 text-red-300"
                  }`}
                >
                  {qaChecks.redactionOk ? (
                    <CheckCircle2 className="h-3 w-3" />
                  ) : (
                    <XCircle className="h-3 w-3" />
                  )}
                  {qaChecks.redactionOk
                    ? recordedRedactedCount > 0
                      ? `${recordedRedactedCount} face masked`
                      : "Zero faces"
                    : "Shield off"}
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ${
                    qaChecks.audioOk
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-red-500/15 text-red-300"
                  }`}
                >
                  {qaChecks.audioOk ? (
                    <CheckCircle2 className="h-3 w-3" />
                  ) : (
                    <XCircle className="h-3 w-3" />
                  )}
                  Audio muted
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ${
                    qaChecks.motionOk
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-red-500/15 text-red-300"
                  }`}
                >
                  {qaChecks.motionOk ? (
                    <CheckCircle2 className="h-3 w-3" />
                  ) : (
                    <XCircle className="h-3 w-3" />
                  )}
                  Motion {recordedMotionScore}/100
                </span>
              </div>
            </div>

            {/* Right: Step 2 Verify & Encrypt -> Step 3 Submit & Proof Drawer */}
            <div className="min-w-0 space-y-4 lg:col-span-6">
              {/* Step 2 CTA: Verify Chore & Encrypt Clip */}
              {!encryptionResult && (
                <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/75 p-4">
                  <div className="space-y-1">
                    <h4 className="text-sm font-semibold text-zinc-100">
                      Ready for AI Quality Check
                    </h4>
                    <p className="text-xs leading-relaxed text-zinc-400">
                      We check{" "}
                      {sampledFrames.length > 0 ? sampledFrames.length : "up to 4"}{" "}
                      privacy-safe frames to confirm{" "}
                      <strong className="text-zinc-200">{task.title}</strong>{" "}
                      while encrypting your clip locally with AES-256-GCM.
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={isEncrypting}
                    onClick={handleEncryptAndVerify}
                    className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-3 text-sm font-bold text-zinc-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isEncrypting ? (
                      <>
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                        <span>Checking Chore &amp; Encrypting Clip...</span>
                      </>
                    ) : (
                      <>
                        <FileKey className="h-4 w-4 shrink-0" />
                        <span>Verify Chore &amp; Encrypt Clip</span>
                      </>
                    )}
                  </button>

                  {encryptionError && (
                    <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-300">
                      <ShieldAlert className="h-4 w-4 shrink-0" />
                      <span className="min-w-0 break-words">
                        {encryptionError}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Step 2 Result & Step 3 Send Privately */}
              {encryptionResult && !submittedRecord && (
                <div className="min-w-0 space-y-3.5">
                  {/* Friendly Plain-English AI Chore Verification Card */}
                  {aiVerification && (
                    <div
                      className={`min-w-0 rounded-xl border p-4 ${
                        aiVerification.verified
                          ? "border-emerald-500/40 bg-emerald-950/25"
                          : "border-red-500/40 bg-red-950/25"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {aiVerification.verified ? (
                            <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" />
                          ) : (
                            <XCircle className="h-5 w-5 shrink-0 text-red-400" />
                          )}
                          <h4
                            className={`text-sm font-bold ${
                              aiVerification.verified
                                ? "text-emerald-300"
                                : "text-red-300"
                            }`}
                          >
                            {aiVerification.verified
                              ? `Chore Verified (${aiVerification.confidence}%)`
                              : `Try Again (${aiVerification.confidence}% match)`}
                          </h4>
                        </div>

                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                            getAiProviderBadge(aiVerification.mode).classes
                          }`}
                        >
                          <Brain className="h-3 w-3 shrink-0" />
                          {getAiProviderBadge(aiVerification.mode).label}
                        </span>
                      </div>

                      {/* Detected action in plain English */}
                      <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-medium text-zinc-100">
                          {aiVerification.detectedAction}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            aiVerification.piiSafe
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-red-500/15 text-red-300"
                          }`}
                        >
                          {aiVerification.piiSafe
                            ? "Privacy Safe · No Faces"
                            : "Face Detected"}
                        </span>
                      </div>

                      <p className="mt-2 text-xs leading-relaxed text-zinc-300">
                        {aiVerification.reason}
                      </p>

                      {/* Redacted Thumbnail Strip */}
                      {sampledFrames.length > 0 && (
                        <div className="mt-3 min-w-0">
                          <div className="mb-1.5 flex items-center justify-between text-[11px] text-zinc-400">
                            <span>Checked frames (privacy-protected)</span>
                            <span className="font-mono text-[10px]">
                              {sampledFrames.length} frames
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                            {sampledFrames.map((frameSrc, idx) => (
                              <div
                                key={idx}
                                className="min-w-0 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={frameSrc}
                                  alt={`Checked POV frame ${idx + 1}`}
                                  className="aspect-video w-full object-cover"
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {!aiVerification.verified && (
                        <div className="mt-3 flex flex-col gap-2.5 rounded-lg border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-200 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex items-start gap-2">
                            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                            <span>
                              Tip: Re-record clearly showing both hands doing{" "}
                              <strong className="text-red-100">
                                {task.title}
                              </strong>
                              .
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={resetStudio}
                            className="inline-flex min-h-[36px] shrink-0 items-center justify-center gap-1.5 rounded-lg bg-red-500 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-red-400"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            Try Again
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Primary Step 3 CTA */}
                  <button
                    type="button"
                    disabled={
                      isSubmitting ||
                      (aiVerification !== null && !aiVerification.verified)
                    }
                    onClick={handleSubmitToPayroll}
                    className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-5 py-3 text-sm font-bold text-zinc-950 shadow-lg shadow-amber-500/20 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500 disabled:shadow-none"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                        <span>{submitStepLabel}</span>
                      </>
                    ) : aiVerification !== null && !aiVerification.verified ? (
                      <>
                        <XCircle className="h-4 w-4 shrink-0" />
                        <span>Retake Clip to Unlock Payout</span>
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-4 w-4 shrink-0" />
                        <span>
                          Send Privately &amp; Queue $
                          {recordedPayoutUsd.toFixed(2)} Payout
                        </span>
                      </>
                    )}
                  </button>

                  {/* Expandable Cryptographic Proof Drawer (AES-256 + Nym) */}
                  {renderCryptoProofDrawer({
                    sha256: encryptionResult.contentCommitmentSha256,
                    ivHex: encryptionResult.encryptionIvHex,
                    keyFingerprint: encryptionResult.encryptionKeyFingerprint,
                    encryptedSizeBytes: encryptionResult.encryptedBlob.size,
                  })}
                </div>
              )}

              {/* Step 3: Clean Minute-Style Submission Success Banner */}
              {submittedRecord && (
                <div className="min-w-0 space-y-4 rounded-xl border border-emerald-500/40 bg-emerald-950/35 p-4">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
                      <CheckCircle2 className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <h4 className="text-sm font-bold text-emerald-200">
                        Clip Sent Privately · Payout Queued!
                      </h4>
                      <p className="text-xs leading-relaxed text-zinc-300">
                        You earned{" "}
                        <span className="font-mono font-bold text-emerald-300">
                          ${submittedRecord.payoutUsd.toFixed(2)}
                        </span>{" "}
                        <span className="text-zinc-400">
                          (~{submittedRecord.payoutBnbEstimate} BNB)
                        </span>{" "}
                        for this encrypted clip. Claim it anytime in Private
                        Payouts.
                      </p>

                      <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
                        {submittedRecord.encryptedClipUrl && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 font-medium text-emerald-300">
                            <Upload className="h-3 w-3 shrink-0" />
                            Encrypted Upload Saved
                          </span>
                        )}
                        {submittedRecord.aiVerification && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-cyan-500/35 bg-cyan-500/15 px-2.5 py-0.5 font-medium text-cyan-300">
                            <Brain className="h-3 w-3 shrink-0" />
                            Chore Verified{" "}
                            {submittedRecord.aiVerification.confidence}%
                          </span>
                        )}
                        {submittedRecord.keyWrapAlgorithm === "RSA-OAEP-256" && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 font-medium text-emerald-300">
                            <Lock className="h-3 w-3 shrink-0" />
                            RSA-OAEP-256 Wrapped
                          </span>
                        )}
                        {submittedRecord.nymRouting?.zeroIpStored !== false && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-medium text-emerald-300">
                            <ShieldCheck className="h-3 w-3 shrink-0" />
                            Zero IP Logged
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Expandable Cryptographic Proof Drawer with Real Hashes + Nym Gateway */}
                  {renderCryptoProofDrawer({
                    submissionId: submittedRecord.id,
                    sha256: submittedRecord.contentCommitmentSha256,
                    ivHex: submittedRecord.encryptionIvHex,
                    keyFingerprint: submittedRecord.encryptionKeyFingerprint,
                    encryptedSizeBytes: submittedRecord.encryptedSizeBytes,
                    keyWrapAlgorithm: submittedRecord.keyWrapAlgorithm,
                    labKeyFingerprint: submittedRecord.labKeyFingerprint,
                    nymRouting: submittedRecord.nymRouting,
                  })}

                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                    <Link
                      href="/payouts"
                      className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-bold text-zinc-950 transition hover:bg-amber-400 sm:w-auto"
                    >
                      Claim Private Payout
                      <ArrowRight className="h-4 w-4 shrink-0" />
                    </Link>
                    <button
                      type="button"
                      onClick={resetStudio}
                      className="inline-flex min-h-[46px] w-full items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-2.5 text-sm font-medium text-zinc-200 transition hover:bg-zinc-800 sm:w-auto"
                    >
                      <RotateCcw className="h-4 w-4 shrink-0" />
                      Record Another Clip
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Desktop -> Mobile QR Handoff Modal */}
      {showMobileQrModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mobile-qr-handoff-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-emerald-500/30 bg-zinc-950 p-6 shadow-2xl shadow-emerald-950/40">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/35 bg-emerald-500/15 text-emerald-300">
                  <Smartphone className="h-5 w-5" />
                </div>
                <div>
                  <h3
                    id="mobile-qr-handoff-title"
                    className="text-base font-bold text-zinc-100"
                  >
                    Scan to Film POV on Your Phone
                  </h3>
                  <p className="font-mono text-[11px] text-emerald-300">
                    {task.title} · ${task.ratePerMinUsd.toFixed(2)}/min
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowMobileQrModal(false)}
                className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 transition hover:text-zinc-100"
                aria-label="Close QR dialog"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Crisp Client-Side QR Code (Zero External API Calls) */}
            <div className="mt-5 flex flex-col items-center">
              <div className="rounded-2xl border-2 border-emerald-500/40 bg-white p-3.5 shadow-lg">
                {qrDataUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={qrDataUrl}
                    alt={`QR code to film ${task.title} on mobile`}
                    width={220}
                    height={220}
                    className="h-[220px] w-[220px]"
                  />
                ) : (
                  <div className="flex h-[220px] w-[220px] items-center justify-center text-zinc-500">
                    <Loader2 className="h-6 w-6 animate-spin" />
                  </div>
                )}
              </div>
              <p className="mt-2.5 font-mono text-[11px] text-zinc-400">
                Opens directly in mobile camera mode · No app install needed
              </p>
            </div>

            {/* 3 Quick Steps */}
            <ol className="mt-4 space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5 text-xs text-zinc-300">
              <li className="flex items-start gap-2">
                <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 font-mono text-[10px] font-bold text-emerald-300">
                  1
                </span>
                <span>Point your phone camera at this QR code and tap the link.</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 font-mono text-[10px] font-bold text-emerald-300">
                  2
                </span>
                <span>Prop or mount your phone hands-free facing your workspace.</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 font-mono text-[10px] font-bold text-emerald-300">
                  3
                </span>
                <span>Record with automatic face blur, muted audio &amp; private payout.</span>
              </li>
            </ol>

            {/* Actions: Copy Mobile Link or Test Sample POV Video (Laptop Webcams Disabled) */}
            <div className="mt-4 space-y-2">
              <button
                type="button"
                onClick={() => void handleCopyMobileCaptureUrl()}
                className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-semibold text-zinc-100 transition hover:border-emerald-500/50 hover:text-emerald-300"
              >
                {copiedMobileLink ? (
                  <>
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span className="text-emerald-300">Mobile Capture Link Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" />
                    <span>Copy Mobile Capture Link</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowMobileQrModal(false);
                  setInputMode("demo");
                }}
                className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100"
              >
                <Film className="h-3.5 w-3.5 shrink-0" />
                <span>Continue with Sample POV Video</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
