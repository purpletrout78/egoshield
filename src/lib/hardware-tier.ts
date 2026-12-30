export type HardwareTierId =
  | "robotics_grade"
  | "standard_capture"
  | "demo_simulator";

export interface HardwareCapabilities {
  tier: HardwareTierId;
  label: string;
  payoutMultiplier: number;
  width: number;
  height: number;
  frameRate: number;
  facingMode: string;
  imuAvailable: boolean;
  imuLiveSamples: number;
  summary: string;
}

export function detectImuSupport(): boolean {
  if (typeof window === "undefined") return false;
  return (
    typeof DeviceMotionEvent !== "undefined" ||
    typeof DeviceOrientationEvent !== "undefined"
  );
}

export function evaluateHardwareTier(params: {
  mode: "camera" | "demo";
  track?: MediaStreamTrack | null;
  imuLiveSamples: number;
}): HardwareCapabilities {
  const imuAvailable = detectImuSupport();
  const imuLiveSamples = Math.max(0, Math.floor(params.imuLiveSamples));

  if (params.mode === "demo") {
    return {
      tier: "demo_simulator",
      label: "Demo Simulator",
      payoutMultiplier: 1.0,
      width: 960,
      height: 540,
      frameRate: 24,
      facingMode: "simulated",
      imuAvailable,
      imuLiveSamples,
      summary:
        "Simulated POV stream (960×540 · 24fps) for end-to-end redaction, encryption & payout verification.",
    };
  }

  // Safely inspect stream capture settings only (zero device fingerprinting)
  let settings: MediaTrackSettings | null = null;
  try {
    settings = params.track?.getSettings?.() ?? null;
  } catch {
    settings = null;
  }

  const width =
    typeof settings?.width === "number" && Number.isFinite(settings.width)
      ? Math.round(settings.width)
      : 0;
  const height =
    typeof settings?.height === "number" && Number.isFinite(settings.height)
      ? Math.round(settings.height)
      : 0;
  const frameRate =
    typeof settings?.frameRate === "number" &&
    Number.isFinite(settings.frameRate)
      ? Math.round(settings.frameRate)
      : 0;
  const rawFacing =
    typeof settings?.facingMode === "string"
      ? settings.facingMode.trim().toLowerCase()
      : "";
  const facingMode = rawFacing || "unknown";

  const isRearCamera =
    facingMode === "environment" ||
    facingMode === "back" ||
    facingMode === "rear";
  const isHdWidth = width >= 1280;
  const isSmoothFps = frameRate >= 24;
  const hasLiveImu = imuLiveSamples > 0;

  if (isRearCamera && isHdWidth && isSmoothFps && hasLiveImu) {
    return {
      tier: "robotics_grade",
      label: "Robotics-Grade (1.0× Rate)",
      payoutMultiplier: 1.0,
      width,
      height,
      frameRate,
      facingMode,
      imuAvailable,
      imuLiveSamples,
      summary: `Rear HD stream (${width}×${height} · ${frameRate}fps) with live IMU telemetry — full 1.0× robotics training payout.`,
    };
  }

  const missingSignals: string[] = [];
  if (!isRearCamera) missingSignals.push("rear camera");
  if (!isHdWidth) missingSignals.push("≥1280px width");
  if (!isSmoothFps) missingSignals.push("≥24fps");
  if (!hasLiveImu) missingSignals.push("live gyro/IMU");

  const streamDesc =
    width > 0 && height > 0
      ? `${width}×${height}${frameRate > 0 ? ` · ${frameRate}fps` : ""}`
      : "initializing camera";

  return {
    tier: "standard_capture",
    label: "Standard Capture (0.85× Rate)",
    payoutMultiplier: 0.85,
    width,
    height,
    frameRate,
    facingMode,
    imuAvailable,
    imuLiveSamples,
    summary: `Live feed (${streamDesc}) accepted at 0.85× rate. Upgrade to 1.0× with ${missingSignals.join(", ")}.`,
  };
}
