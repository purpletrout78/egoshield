"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Brain,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Cpu,
  EyeOff,
  FileKey,
  Loader2,
  Lock,
  MapPinOff,
  MicOff,
  MonitorPlay,
  Network,
  RotateCcw,
  ScanFace,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Upload,
  Video,
  XCircle,
} from "lucide-react";
import { encryptVideoBlob } from "@/lib/crypto";
import {
  CrossBrowserFaceShield,
  getDetectorEngineLabel,
  type RedactionBox,
} from "@/lib/face-shield";
import {
  evaluateHardwareTier,
  type HardwareCapabilities,
} from "@/lib/hardware-tier";
import {
  connectNymMixnet,
  getNymClientInfo,
  sendMetadataViaNym,
  type NymConnectionState,
} from "@/lib/nym-client";
import {
  BNB_USD_RATE,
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
const SAMPLE_JPEG_QUALITY = 0.72;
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
    label: "Local Heuristic QA",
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
    shortLabel: "Preview Mode",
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
  // Subtle emerald tint over pixelated area
  ctx.fillStyle = "rgba(16, 185, 129, 0.12)";
  ctx.fillRect(x, y, w, h);

  // Dashed inner border
  ctx.strokeStyle = "rgba(16, 185, 129, 0.55)";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 4]);
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);

  // Crisp corner brackets
  ctx.strokeStyle = "#10b981";
  ctx.lineWidth = 3;
  ctx.beginPath();
  // Top-left
  ctx.moveTo(x, y + corner);
  ctx.lineTo(x, y);
  ctx.lineTo(x + corner, y);
  // Top-right
  ctx.moveTo(x + w - corner, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + corner);
  // Bottom-left
  ctx.moveTo(x, y + h - corner);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x + corner, y + h);
  // Bottom-right
  ctx.moveTo(x + w - corner, y + h);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w, y + h - corner);
  ctx.stroke();

  // HUD pill label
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
 * Draws an animated first-person POV tabletop scene with moving hands,
 * manipulable objects, and a simulated mirror/bystander face in the upper corner.
 * Returns the bounding boxes of simulated PII/face regions for real-time redaction.
 */
function drawDemoPovScene(
  ctx: CanvasRenderingContext2D,
  tSec: number,
  category: PovTask["category"]
): RedactionBox[] {
  // 1. Background room & upper wall (top 28%)
  const wallGrad = ctx.createLinearGradient(0, 0, 0, CANVAS_H * 0.3);
  wallGrad.addColorStop(0, "#1c1917");
  wallGrad.addColorStop(1, "#292524");
  ctx.fillStyle = wallGrad;
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H * 0.3);

  // Subtle countertop backsplash line
  ctx.fillStyle = "#44403c";
  ctx.fillRect(0, CANVAS_H * 0.28, CANVAS_W, 8);

  // 2. Wooden table / counter surface (lower 72%)
  const tableGrad = ctx.createLinearGradient(0, CANVAS_H * 0.29, 0, CANVAS_H);
  tableGrad.addColorStop(0, "#5c3d28");
  tableGrad.addColorStop(0.5, "#6b472e");
  tableGrad.addColorStop(1, "#4a2f1d");
  ctx.fillStyle = tableGrad;
  ctx.fillRect(0, CANVAS_H * 0.29, CANVAS_W, CANVAS_H * 0.71);

  // Wood grain lines
  ctx.strokeStyle = "rgba(38, 22, 12, 0.28)";
  ctx.lineWidth = 2;
  for (let i = 0; i < 14; i++) {
    const y = CANVAS_H * 0.31 + i * 28;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(
      CANVAS_W * 0.33,
      y + Math.sin(i * 1.4) * 7,
      CANVAS_W * 0.66,
      y - Math.cos(i * 1.1) * 7,
      CANVAS_W,
      y + 2
    );
    ctx.stroke();
  }

  // Soft overhead work mat in center-lower workspace
  ctx.fillStyle = "rgba(24, 24, 27, 0.36)";
  ctx.beginPath();
  ctx.roundRect(140, 210, 680, 290, 16);
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 3. Simulated Mirror / Bystander Face in upper-right corner
  const mirrorX = 695;
  const mirrorY = 16;
  const mirrorW = 235;
  const mirrorH = 132;

  // Mirror frame
  ctx.fillStyle = "#09090b";
  ctx.beginPath();
  ctx.roundRect(mirrorX - 4, mirrorY - 4, mirrorW + 8, mirrorH + 8, 8);
  ctx.fill();
  const mirrorGrad = ctx.createLinearGradient(
    mirrorX,
    mirrorY,
    mirrorX + mirrorW,
    mirrorY + mirrorH
  );
  mirrorGrad.addColorStop(0, "#334155");
  mirrorGrad.addColorStop(1, "#1e293b");
  ctx.fillStyle = mirrorGrad;
  ctx.fillRect(mirrorX, mirrorY, mirrorW, mirrorH);

  // Subtle mirror label
  ctx.fillStyle = "rgba(226, 232, 240, 0.35)";
  ctx.font = "600 10px ui-monospace, monospace";
  ctx.fillText("WALL MIRROR / BYSTANDER", mirrorX + 10, mirrorY + 16);

  // Animated bystander / reflection head moving gently inside mirror
  const headCenterX = mirrorX + 118 + Math.sin(tSec * 0.9) * 26;
  const headCenterY = mirrorY + 72 + Math.cos(tSec * 1.3) * 6;

  // Shoulders
  ctx.fillStyle = "#475569";
  ctx.beginPath();
  ctx.ellipse(headCenterX, headCenterY + 50, 48, 28, 0, Math.PI, 0);
  ctx.fill();

  // Neck
  ctx.fillStyle = "#d6a485";
  ctx.fillRect(headCenterX - 10, headCenterY + 22, 20, 18);

  // Face oval
  ctx.fillStyle = "#e8bc9f";
  ctx.beginPath();
  ctx.ellipse(headCenterX, headCenterY, 27, 34, 0, 0, Math.PI * 2);
  ctx.fill();

  // Hair cap
  ctx.fillStyle = "#1e1b18";
  ctx.beginPath();
  ctx.ellipse(headCenterX, headCenterY - 14, 28, 20, 0, Math.PI, 0);
  ctx.fill();

  // Eyes, nose, mouth (clearly recognizable as a human face when redaction is OFF)
  ctx.fillStyle = "#18181b";
  ctx.beginPath();
  ctx.arc(headCenterX - 9, headCenterY - 3, 3, 0, Math.PI * 2);
  ctx.arc(headCenterX + 9, headCenterY - 3, 3, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "#b07d62";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(headCenterX, headCenterY - 1);
  ctx.lineTo(headCenterX - 2, headCenterY + 8);
  ctx.lineTo(headCenterX + 3, headCenterY + 8);
  ctx.stroke();

  ctx.strokeStyle = "#9f4a4a";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(headCenterX, headCenterY + 13, 8, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.stroke();

  // Secondary subtle window reflection on upper-left with photo frame
  ctx.fillStyle = "#27272a";
  ctx.fillRect(36, 24, 150, 108);
  ctx.fillStyle = "#3f3f46";
  ctx.fillRect(44, 32, 134, 92);
  ctx.fillStyle = "#a1a1aa";
  ctx.font = "600 9px ui-monospace, monospace";
  ctx.fillText("FAMILY PHOTO", 54, 48);
  ctx.fillStyle = "#e8bc9f";
  ctx.beginPath();
  ctx.arc(111, 82, 17, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#18181b";
  ctx.beginPath();
  ctx.arc(105, 80, 2, 0, Math.PI * 2);
  ctx.arc(117, 80, 2, 0, Math.PI * 2);
  ctx.fill();

  // 4. Category-themed manipulation objects on table
  const palette =
    category === "Laundry"
      ? { a: "#3b82f6", b: "#e2e8f0", c: "#8b5cf6", tray: "#334155" }
      : category === "Kitchen"
        ? { a: "#f97316", b: "#22c55e", c: "#eab308", tray: "#3f3f46" }
        : category === "Workshop"
          ? { a: "#f59e0b", b: "#94a3b8", c: "#ef4444", tray: "#27272a" }
          : { a: "#14b8a6", b: "#f43f5e", c: "#f59e0b", tray: "#334155" };

  // Left & Right sorting trays
  ctx.fillStyle = palette.tray;
  ctx.beginPath();
  ctx.roundRect(170, 238, 175, 130, 12);
  ctx.roundRect(615, 238, 175, 130, 12);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.14)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = "rgba(255,255,255,0.45)";
  ctx.font = "600 11px ui-monospace, monospace";
  ctx.fillText("BIN A — INPUT", 190, 260);
  ctx.fillText("BIN B — SORTED", 635, 260);

  // Cycle for picking up & moving an object from left bin to center fold/inspect to right bin
  const cycle = (tSec * 0.42) % 1; // 0..1 smooth loop
  const ease = (v: number) => v * v * (3 - 2 * v);

  let objX = 258;
  let objY = 305;
  let objScale = 1;
  let objRot = 0;

  if (cycle < 0.35) {
    const p = ease(cycle / 0.35);
    objX = 258 + (480 - 258) * p;
    objY = 305 + (340 - 305) * p - Math.sin(p * Math.PI) * 32;
    objScale = 1 + Math.sin(p * Math.PI) * 0.12;
    objRot = p * 0.35;
  } else if (cycle < 0.65) {
    const p = ease((cycle - 0.35) / 0.3);
    objX = 480 + Math.sin(p * Math.PI * 2) * 14;
    objY = 340;
    objScale = 1.05 - Math.sin(p * Math.PI) * 0.14; // folding/pressing motion
    objRot = 0.35 * (1 - p);
  } else {
    const p = ease((cycle - 0.65) / 0.35);
    objX = 480 + (700 - 480) * p;
    objY = 340 + (305 - 340) * p - Math.sin(p * Math.PI) * 28;
    objScale = 1 + Math.sin(p * Math.PI) * 0.08;
    objRot = -p * 0.2;
  }

  // Static items sitting in bins
  ctx.fillStyle = palette.b;
  ctx.beginPath();
  ctx.roundRect(194, 282, 62, 54, 8);
  ctx.fill();

  ctx.fillStyle = palette.c;
  ctx.beginPath();
  ctx.roundRect(646, 286, 66, 50, 8);
  ctx.fill();

  // Active manipulated object
  ctx.save();
  ctx.translate(objX, objY);
  ctx.rotate(objRot);
  ctx.scale(objScale, objScale);
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  ctx.beginPath();
  ctx.roundRect(-42, -26, 92, 64, 10);
  ctx.fill();
  ctx.fillStyle = palette.a;
  ctx.beginPath();
  ctx.roundRect(-46, -32, 92, 64, 10);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();

  // 5. Animated first-person Left & Right Hands/Forearms
  const leftHandX = objX - 58 - Math.sin(tSec * 2.2) * 8;
  const leftHandY = objY + 26 + Math.cos(tSec * 1.8) * 6;
  const rightHandX = objX + 58 + Math.cos(tSec * 2.0) * 8;
  const rightHandY = objY + 22 + Math.sin(tSec * 1.9) * 6;

  const drawHand = (
    hx: number,
    hy: number,
    originX: number,
    isLeft: boolean
  ) => {
    const angle = Math.atan2(hy - (CANVAS_H + 40), hx - originX);
    ctx.save();

    // Forearm sleeve
    ctx.strokeStyle = "#1f2937";
    ctx.lineWidth = 54;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(originX, CANVAS_H + 40);
    ctx.lineTo(
      hx - Math.cos(angle) * 46,
      hy - Math.sin(angle) * 46
    );
    ctx.stroke();

    // Wrist & palm
    ctx.fillStyle = "#dfa886";
    ctx.beginPath();
    ctx.ellipse(hx, hy, 26, 22, angle + Math.PI / 2, 0, Math.PI * 2);
    ctx.fill();

    // Fingers gripping toward object
    const dir = isLeft ? 1 : -1;
    for (let f = -1; f <= 1; f++) {
      ctx.beginPath();
      ctx.roundRect(hx + dir * 12 - 8, hy + f * 12 - 5, 22, 9, 4);
      ctx.fill();
    }
    ctx.restore();
  };

  drawHand(leftHandX, leftHandY, 220, true);
  drawHand(rightHandX, rightHandY, 740, false);

  // Subtle POV vignette
  const vig = ctx.createRadialGradient(
    CANVAS_W / 2,
    CANVAS_H / 2,
    CANVAS_H * 0.35,
    CANVAS_W / 2,
    CANVAS_H / 2,
    CANVAS_W * 0.65
  );
  vig.addColorStop(0, "rgba(0,0,0,0)");
  vig.addColorStop(1, "rgba(0,0,0,0.42)");
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  // Return simulated PII boxes (moving bystander face in mirror + family photo)
  return [
    {
      x: headCenterX - 42,
      y: headCenterY - 46,
      width: 84,
      height: 96,
      label: "FACE REDACTED · MIRROR",
      source: "ycbcr_cluster",
    },
    {
      x: 42,
      y: 30,
      width: 138,
      height: 96,
      label: "PII REDACTED · PHOTO",
      source: "upper_guard",
    },
  ];
}

export default function PovRecorderStudio({ task }: PovRecorderStudioProps) {
  // Input & privacy controls
  const [inputMode, setInputMode] = useState<InputMode>("demo");
  const [cameraNotice, setCameraNotice] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);

  const [faceRedactionEnabled, setFaceRedactionEnabled] = useState(true);
  const [audioStripped, setAudioStripped] = useState(true);
  const [nymMixnetRouted, setNymMixnetRouted] = useState(true);
  const [mobilePrivacyOpen, setMobilePrivacyOpen] = useState(false);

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
  const lastMotionSampleMsRef = useRef<number>(0);
  const sampledFramesRef = useRef<string[]>([]);
  const nextSampleSecRef = useRef<number>(0.8);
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

  // Handle switching between Camera and Demo mode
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
            "Camera API unavailable in this browser context. Switched to Preview Mode."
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
          // Graceful fallback to any available webcam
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

        // Re-check track settings shortly after stream settles (Safari/Firefox)
        delayedSettingsTimer = window.setTimeout(() => {
          if (!cancelled) {
            refreshHardwareCapabilities("camera");
          }
        }, 600);
      } catch {
        if (!cancelled) {
          setCameraNotice(
            "Camera permission denied or no webcam detected — running in Preview Mode so you can still test real-time redaction & encryption."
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

  // Main real-time canvas rendering & privacy redaction loop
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

    const startTimeMs = performance.now();

    const renderFrame = (nowMs: number) => {
      const tSec = (nowMs - startTimeMs) / 1000;
      let activeBoxes: RedactionBox[] = [];

      if (inputModeRef.current === "camera") {
        const vid = videoRef.current;
        if (vid && vid.readyState >= 2 && vid.videoWidth > 0) {
          // Cover-fit video into 960x540 canvas
          const scale = Math.max(
            CANVAS_W / vid.videoWidth,
            CANVAS_H / vid.videoHeight
          );
          const drawW = vid.videoWidth * scale;
          const drawH = vid.videoHeight * scale;
          const dx = (CANVAS_W - drawW) / 2;
          const dy = (CANVAS_H - drawH) / 2;
          ctx.drawImage(vid, dx, dy, drawW, drawH);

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
          ctx.fillText(
            "Initializing encrypted camera feed...",
            CANVAS_W / 2,
            CANVAS_H / 2
          );
          ctx.textAlign = "left";
        }
      } else {
        const demoBoxes = drawDemoPovScene(ctx, tSec, task.category);
        activeBoxes = faceShieldRef.current
          ? faceShieldRef.current.preserveDemoBoxes(demoBoxes)
          : demoBoxes;
      }

      // Compute real-time hand/scene motion score in the lower 2/3 of the frame (~6.5 Hz)
      if (motCtx && nowMs - lastMotionSampleMsRef.current > 150) {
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
          const score = Math.min(100, Math.round(avgDiff * 7.5));
          setMotionScore(score);

          if (isRecordingRef.current) {
            motionAccumulatorRef.current.sum += score;
            motionAccumulatorRef.current.count += 1;
            if (score > motionAccumulatorRef.current.max) {
              motionAccumulatorRef.current.max = score;
            }
          }
        }
        prevMotionFrameRef.current = new Uint8ClampedArray(frameData);
      }

      // Apply real-time pixelation/mosaic redaction BEFORE encoding
      let currentRedactedCount = 0;
      if (faceRedactionRef.current && pixCtx) {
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
      }
      setRedactedRegionsCount(currentRedactedCount);
      if (
        isRecordingRef.current &&
        currentRedactedCount > maxRedactedDuringRecRef.current
      ) {
        maxRedactedDuringRecRef.current = currentRedactedCount;
      }

      // Subtle bottom-left EgoShield on-canvas telemetry watermark
      ctx.save();
      ctx.fillStyle = "rgba(9, 9, 11, 0.72)";
      ctx.beginPath();
      ctx.roundRect(14, CANVAS_H - 36, 336, 24, 6);
      ctx.fill();
      ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = faceRedactionRef.current ? "#34d399" : "#f87171";
      ctx.fillText(
        faceRedactionRef.current
          ? "● EGOSHIELD LOCAL REDACTION ACTIVE"
          : "▲ REDACTION PAUSED (PREVIEW ONLY)",
        24,
        CANVAS_H - 20
      );
      ctx.restore();

      // Sample up to 4 small redacted JPEG frames (384x216) for AI chore verification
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
          nextSampleSecRef.current = recElapsedSec + 2.0;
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
  }, [task.category, captureRedactedSampleFrame]);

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

    chunksRef.current = [];
    sampledFramesRef.current = [];
    nextSampleSecRef.current = 0.8;
    finalSnapshotTakenRef.current = false;
    motionAccumulatorRef.current = { sum: 0, count: 0, max: 0 };
    maxRedactedDuringRecRef.current = faceRedactionEnabled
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
          : motionScore;

      setRecordedDurationSec(Number(finalDuration.toFixed(1)));
      setRecordedMotionScore(Math.max(avgMotion, motionAccumulatorRef.current.max > 0 ? avgMotion : motionScore));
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
          confidence: qaChecks.allPassed ? 74 : 25,
          detectedAction: qaChecks.allPassed
            ? `${task.category} POV manipulation`
            : "Unverified chore sequence",
          reason:
            "AI verification API unreachable; evaluated via local on-device motion and redaction heuristics.",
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
        wrappedKeyBase64: encryptionResult.rawKeyBase64,
        encryptedClipUrl,
        clipMimeType: recordedMimeTypeRef.current || recordedMimeType,
        privacyChecklist,
        qa,
        aiVerification: aiVerification ?? undefined,
        status: "pending_payout",
        nymRouting,
      };

      setSubmitStepLabel("Syncing commitment to shared payroll...");
      await submitRecordToBackend(record);
      setSubmittedRecord(record);
    } finally {
      setIsSubmitting(false);
    }
  };

  const activePayoutMultiplier =
    recordedBlob && !isRecording
      ? recordedPayoutMultiplier
      : hardwareCapabilities.payoutMultiplier;
  const livePayoutUsd = calculatePayoutUsd(
    isRecording ? elapsedSec : recordedDurationSec,
    task.ratePerMinUsd,
    activePayoutMultiplier
  );
  const tierBadge = getHardwareTierBadge(hardwareCapabilities);
  const clipContainerLabel = recordedMimeType.toLowerCase().includes("mp4")
    ? "MP4"
    : "WebM";
  const privacySummaryItems = [
    faceRedactionEnabled ? "Face Blur" : "Blur OFF",
    audioStripped ? "Muted" : "Audio ON",
    "EXIF",
    ...(nymMixnetRouted ? ["Nym"] : []),
  ];

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Hidden video element for Live Camera source */}
      <video
        ref={videoRef}
        playsInline
        muted
        className="hidden"
        aria-hidden="true"
      />

      {/* Top Mode Bar & Live Privacy Status */}
      <div className="flex flex-col gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/80 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4">
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:items-center">
          <button
            type="button"
            disabled={isRecording}
            onClick={() => setInputMode("camera")}
            className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-medium transition sm:px-3.5 sm:text-sm ${
              inputMode === "camera"
                ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/50"
                : "bg-zinc-950 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            } disabled:cursor-not-allowed disabled:opacity-50`}
          >
            <Camera className="h-4 w-4 shrink-0" />
            <span className="truncate">Live Camera</span>
          </button>
          <button
            type="button"
            disabled={isRecording}
            onClick={() => {
              setCameraNotice(null);
              setInputMode("demo");
            }}
            className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-medium transition sm:px-3.5 sm:text-sm ${
              inputMode === "demo"
                ? "bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/50"
                : "bg-zinc-950 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            } disabled:cursor-not-allowed disabled:opacity-50`}
          >
            <MonitorPlay className="h-4 w-4 shrink-0" />
            <span className="truncate">Preview Mode</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-medium text-emerald-300 sm:px-3">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            Zero-Raw-Upload Pipeline
          </span>
          {verifierInfo && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] font-medium sm:px-3 ${
                getAiProviderBadge(verifierInfo.provider).classes
              }`}
            >
              <Brain className="h-3.5 w-3.5 shrink-0" />
              {getAiProviderBadge(verifierInfo.provider).label}
            </span>
          )}
          {inputMode === "camera" && cameraReady && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-emerald-300 sm:px-3">
              <Camera className="h-3.5 w-3.5 shrink-0" />
              Live Camera Ready
            </span>
          )}
        </div>
      </div>

      {cameraNotice && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-sm text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <p className="min-w-0">{cameraNotice}</p>
        </div>
      )}

      {/* Main Studio Grid: Canvas Viewport + Privacy Controls */}
      <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-12">
        {/* Left: Canvas Viewport & Recording Bar */}
        <div className="min-w-0 space-y-3 sm:space-y-4 lg:col-span-8">
          <div className="relative overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl">
            <canvas
              ref={canvasRef}
              width={CANVAS_W}
              height={CANVAS_H}
              className="block aspect-video w-full bg-zinc-950 object-cover"
            />

            {/* Top-left Live REC / Mode Pill */}
            <div className="pointer-events-none absolute left-2 top-2 flex items-center gap-1.5 sm:left-3 sm:top-3 sm:gap-2">
              {isRecording ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-red-600/90 px-2 py-0.5 font-mono text-[10px] font-semibold text-white shadow sm:gap-2 sm:px-3 sm:py-1 sm:text-xs">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white sm:h-2 sm:w-2" />
                  REC {formatTimer(elapsedSec)}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700/80 bg-zinc-950/80 px-2 py-0.5 font-mono text-[10px] text-zinc-300 backdrop-blur sm:gap-1.5 sm:px-3 sm:py-1 sm:text-xs">
                  <Sparkles className="h-3 w-3 text-amber-400 sm:h-3.5 sm:w-3.5" />
                  {inputMode === "demo" ? "PREVIEW FEED" : "LIVE POV FEED"}
                </span>
              )}
            </div>

            {/* Top-right Live Redacted Regions Counter */}
            <div className="pointer-events-none absolute right-2 top-2 flex items-center gap-1.5 sm:right-3 sm:top-3 sm:gap-2">
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold backdrop-blur sm:gap-1.5 sm:px-3 sm:py-1 sm:text-xs ${
                  faceRedactionEnabled
                    ? "border border-emerald-500/40 bg-emerald-950/80 text-emerald-300"
                    : "border border-red-500/40 bg-red-950/80 text-red-300"
                }`}
              >
                <EyeOff className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
                {faceRedactionEnabled
                  ? `${redactedRegionsCount} PII Masked`
                  : "Redaction OFF"}
              </span>
            </div>
          </div>

          {/* Live Telemetry Bar (Compact on mobile directly below viewport) */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3">
            <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/80 p-2.5 sm:p-3">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500 sm:text-[11px]">
                Timer
              </div>
              <div className="mt-0.5 font-mono text-base font-semibold text-zinc-100 sm:mt-1 sm:text-lg">
                {formatTimer(isRecording ? elapsedSec : recordedDurationSec)}
              </div>
            </div>

            <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/80 p-2.5 sm:p-3">
              <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500 sm:text-[11px]">
                <span className="truncate">Hand Motion</span>
                <Activity className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              </div>
              <div className="mt-0.5 flex items-center gap-2 sm:mt-1">
                <span className="font-mono text-base font-semibold text-zinc-100 sm:text-lg">
                  {motionScore}
                </span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-150"
                    style={{ width: `${Math.min(100, motionScore)}%` }}
                  />
                </div>
              </div>
            </div>

            <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/80 p-2.5 sm:p-3">
              <div className="truncate text-[10px] uppercase tracking-wider text-zinc-500 sm:text-[11px]">
                Redacted Zones
              </div>
              <div className="mt-0.5 font-mono text-base font-semibold text-emerald-400 sm:mt-1 sm:text-lg">
                {redactedRegionsCount}
              </div>
            </div>

            <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/80 p-2.5 sm:p-3">
              <div className="flex items-center justify-between gap-1 text-[10px] uppercase tracking-wider text-zinc-500 sm:text-[11px]">
                <span className="truncate">Est. Payout</span>
                <span className="shrink-0 font-mono text-[10px] text-zinc-400">
                  {activePayoutMultiplier.toFixed(2).replace(/\.00$/, ".0")}×
                </span>
              </div>
              <div className="mt-0.5 font-mono text-base font-semibold text-amber-400 sm:mt-1 sm:text-lg">
                ${livePayoutUsd.toFixed(2)}
              </div>
            </div>
          </div>

          {/* Primary Record / Stop Action (Bold, thumb-friendly 1-tap bar on mobile) */}
          <div className="flex flex-col-reverse gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/80 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4">
            <div className="min-w-0 text-xs text-zinc-400">
              {isRecording ? (
                <span className="text-zinc-200">
                  Encoding redacted 24fps {clipContainerLabel} locally (0 audio
                  tracks). Record at least {MIN_DEMO_DURATION_SEC}s for demo QA.
                </span>
              ) : (
                <span>
                  Tap <strong className="text-zinc-200">Start Recording</strong>{" "}
                  to capture a 5-second redacted POV clip. Minimum demo payout:
                  $0.05.
                </span>
              )}
            </div>

            {!isRecording ? (
              <button
                type="button"
                onClick={startRecording}
                className="inline-flex min-h-[48px] w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-3 text-sm font-semibold text-zinc-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400 sm:w-auto sm:py-2.5"
              >
                <Video className="h-4 w-4 shrink-0" />
                {recordedBlob ? "Record New Clip" : "Start Recording"}
              </button>
            ) : (
              <button
                type="button"
                onClick={stopRecording}
                className="inline-flex min-h-[48px] w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-red-500 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-red-500/20 transition hover:bg-red-400 sm:w-auto sm:py-2.5"
              >
                <Square className="h-4 w-4 shrink-0 fill-current" />
                Stop Recording ({formatTimer(elapsedSec)})
              </button>
            )}
          </div>

          {/* Hardware Readiness & Cross-Browser Face Engine Bar */}
          <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/90 px-3.5 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] font-semibold ${tierBadge.classes}`}
                >
                  <Cpu className="h-3.5 w-3.5 shrink-0" />
                  {tierBadge.shortLabel}
                </span>

                <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-700/80 bg-zinc-950 px-2.5 py-1 font-mono text-[11px] text-zinc-300">
                  {hardwareCapabilities.width > 0 &&
                  hardwareCapabilities.height > 0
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
                  title={
                    hardwareCapabilities.imuLiveSamples > 0
                      ? `Live IMU telemetry active (${hardwareCapabilities.imuLiveSamples} samples)`
                      : "No live gyroscope/accelerometer samples detected; capture remains open"
                  }
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] font-medium ${
                    hardwareCapabilities.imuLiveSamples > 0
                      ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                      : "border-zinc-700/80 bg-zinc-950 text-zinc-400"
                  }`}
                >
                  <Compass className="h-3.5 w-3.5 shrink-0" />
                  {hardwareCapabilities.imuLiveSamples > 0
                    ? "IMU Active"
                    : "No Gyro"}
                </span>
              </div>

              <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-950/40 px-2.5 py-1 font-mono text-[11px] text-emerald-300">
                <ScanFace className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{detectorEngineLabel}</span>
              </span>
            </div>

            <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">
              {hardwareCapabilities.summary}
            </p>
          </div>
        </div>

        {/* Right: Real-Time Privacy Pipeline Controls (Collapsed to 1-row summary on mobile) */}
        <div className="min-w-0 space-y-3 lg:col-span-4 lg:space-y-4">
          {/* Mobile 1-Row Privacy Summary Bar */}
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-zinc-800 bg-zinc-900/80 px-3.5 py-2.5 lg:hidden">
            <div className="flex min-w-0 items-center gap-2">
              <ShieldCheck
                className={`h-4 w-4 shrink-0 ${
                  faceRedactionEnabled && audioStripped
                    ? "text-emerald-400"
                    : "text-amber-400"
                }`}
              />
              <p className="truncate text-xs text-zinc-300">
                <span className="font-semibold text-emerald-300">
                  {faceRedactionEnabled && audioStripped
                    ? "Privacy Shield Active:"
                    : "Privacy Shield:"}
                </span>{" "}
                {privacySummaryItems.join(" · ")}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setMobilePrivacyOpen((prev) => !prev)}
              aria-expanded={mobilePrivacyOpen}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-emerald-500/40 hover:text-emerald-300"
            >
              <span>Options</span>
              {mobilePrivacyOpen ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          <div
            className={`${
              mobilePrivacyOpen ? "block" : "hidden"
            } rounded-2xl border border-zinc-800 bg-zinc-900/80 p-4 sm:p-5 lg:block`}
          >
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
                Local Privacy Pipeline
              </h2>
              <span className="shrink-0 rounded-md bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-400">
                PRE-ENCODE
              </span>
            </div>

            <div className="space-y-3">
              {/* Toggle 1: Face / Upper-Frame Privacy Shield */}
              <div className="flex items-start justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3.5">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-1.5 text-sm font-medium text-zinc-100">
                    <EyeOff className="h-4 w-4 shrink-0 text-emerald-400" />
                    <span>Face &amp; Reflection Shield</span>
                  </div>
                  <p className="text-xs text-zinc-400">
                    Real-time mosaic blur on detected faces, mirrors &amp; upper
                    horizon before local video encoding.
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
              <div className="flex items-start justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3.5">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-1.5 text-sm font-medium text-zinc-100">
                    <MicOff className="h-4 w-4 shrink-0 text-emerald-400" />
                    <span>Zero-Audio Track Stripper</span>
                  </div>
                  <p className="text-xs text-zinc-400">
                    Records{" "}
                    <code className="break-all text-zinc-300">
                      canvas.captureStream(24)
                    </code>{" "}
                    with 0 audio tracks so household voices are never captured.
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
              <div className="flex items-start justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3.5">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-1.5 text-sm font-medium text-zinc-100">
                    <MapPinOff className="h-4 w-4 shrink-0 text-emerald-400" />
                    <span>EXIF &amp; GPS Scrubbing</span>
                  </div>
                  <p className="text-xs text-zinc-400">
                    Hardware serials, GPS coordinates &amp; timestamps are
                    stripped automatically via canvas re-encoding.
                  </p>
                </div>
                <span className="mt-0.5 shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                  AUTO
                </span>
              </div>

              {/* Toggle 3: Nym Mixnet Metadata Shield */}
              <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5 text-sm font-medium text-zinc-100">
                      <Network className="h-4 w-4 shrink-0 text-amber-400" />
                      <span>Nym Mixnet Metadata Shield</span>
                    </div>
                    <p className="text-xs text-zinc-400">
                      Masks contributor IP &amp; upload timing via 3-hop Sphinx
                      packet mixing before commitment submission.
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
                  <div className="mt-3 min-w-0 border-t border-zinc-800/80 pt-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {nymState === "connected" && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[10px] font-semibold text-emerald-300">
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                          Connected to Nym Gateway
                        </span>
                      )}
                      {nymState === "connecting" && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 font-mono text-[10px] font-semibold text-amber-300">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          Connecting to Nym...
                        </span>
                      )}
                      {nymState === "unreachable" && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 font-mono text-[10px] font-semibold text-amber-300">
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                          Nym Gateway Blocked by Network
                        </span>
                      )}
                      {nymState === "idle" && (
                        <button
                          type="button"
                          onClick={handleConnectNym}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 font-mono text-[11px] font-semibold text-amber-300 transition hover:bg-amber-500/25"
                        >
                          <Network className="h-3 w-3" />
                          Connect Nym Mixnet
                        </button>
                      )}

                      {nymState === "unreachable" && (
                        <button
                          type="button"
                          onClick={handleConnectNym}
                          className="font-mono text-[10px] text-zinc-400 underline decoration-zinc-600 underline-offset-2 hover:text-zinc-200"
                        >
                          Retry Live
                        </button>
                      )}
                    </div>

                    {nymIsLive && nymGatewayId && (
                      <div
                        className="mt-2 min-w-0 truncate font-mono text-[11px] text-zinc-400"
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
                        className="mt-1 min-w-0 truncate font-mono text-[11px] text-zinc-400"
                        title={nymAddress}
                      >
                        <span className="text-zinc-500">Nym Addr: </span>
                        <span className="text-zinc-300">
                          {truncateNymAddress(nymAddress)}
                        </span>
                      </div>
                    )}

                    {nymState === "unreachable" && (
                      <p className="mt-1.5 text-[10px] leading-relaxed text-zinc-500">
                        {nymErrorNote
                          ? "Network or firewall blocked validator.nymtech.net; EgoShield still stores zero contributor IP addresses."
                          : "Nym gateway unreachable on this network; zero contributor IP is logged."}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>

            {nymMixnetRouted && (
              <div className="mt-4 min-w-0 space-y-2 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 font-mono text-[11px] text-amber-200/90">
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-amber-400">
                  <span className="font-semibold">NYM MIXNET TELEMETRY</span>
                  <span>
                    {nymState === "connected"
                      ? "LIVE WASM · 3 HOPS"
                      : nymState === "connecting"
                        ? "HANDSHAKING..."
                        : nymState === "unreachable"
                          ? "BLOCKED · 3 HOPS"
                          : "STANDBY · 3 HOPS"}
                  </span>
                </div>

                <div className="text-zinc-300">
                  Client → Mix1 → Mix2 → Mix3 → Gateway
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                    <ShieldCheck className="h-3 w-3 shrink-0" />
                    Zero Contributor IP Logged
                  </span>

                  {nymIsLive && nymGatewayId && (
                    <span
                      title={nymGatewayId}
                      className="inline-flex max-w-full items-center gap-1 truncate rounded-full border border-zinc-700/80 bg-zinc-950/90 px-2 py-0.5 text-[10px] text-zinc-300"
                    >
                      GW: {truncateGatewayId(nymGatewayId)}
                    </span>
                  )}
                </div>

                {submittedRecord?.nymRouting && (
                  <div className="border-t border-amber-500/15 pt-2">
                    {submittedRecord.nymRouting.sphinxEchoVerified ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                        <CheckCircle2 className="h-3 w-3 shrink-0" />
                        Sphinx Round-Trip Verified ·{" "}
                        {submittedRecord.nymRouting.latencyMs}ms
                      </span>
                    ) : submittedRecord.nymRouting.isLiveMixnet &&
                      submittedRecord.nymRouting.packetSent ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-cyan-300">
                        <Network className="h-3 w-3 shrink-0" />
                        Sent via Nym Gateway ·{" "}
                        {submittedRecord.nymRouting.latencyMs}ms
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-amber-300">
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        Nym Gateway Blocked by Network
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Post-Capture Review, AES-256-GCM Encryption & Submission Flow */}
      {recordedBlob && recordedUrl && (
        <div className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/80 p-4 sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 sm:mb-5">
            <div className="min-w-0">
              <h3 className="flex items-center gap-2 text-base font-semibold text-zinc-100">
                <Lock className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>Redacted Clip Verification &amp; Client-Side Encryption</span>
              </h3>
              <p className="mt-0.5 text-xs text-zinc-400">
                Play back your locally encoded {clipContainerLabel} clip to
                confirm zero faces and zero audio before encrypting with
                AES-256-GCM.
              </p>
            </div>
            <button
              type="button"
              onClick={resetStudio}
              className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Discard &amp; Retake
            </button>
          </div>

          <div className="grid grid-cols-1 gap-5 sm:gap-6 lg:grid-cols-12">
            {/* Redacted Playback Video */}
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
                <div className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-950 p-2">
                  <div className="text-[10px] text-zinc-500">DURATION</div>
                  <div className="mt-0.5 truncate text-zinc-200">
                    {recordedDurationSec.toFixed(1)}s
                  </div>
                </div>
                <div className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-950 p-2">
                  <div className="text-[10px] text-zinc-500">
                    RAW {clipContainerLabel.toUpperCase()}
                  </div>
                  <div className="mt-0.5 truncate text-zinc-200">
                    {formatBytes(recordedBlob.size)}
                  </div>
                </div>
                <div className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-950 p-2">
                  <div className="text-[10px] text-zinc-500">PAYOUT EST.</div>
                  <div className="mt-0.5 truncate text-amber-400">
                    $
                    {calculatePayoutUsd(
                      recordedDurationSec,
                      task.ratePerMinUsd,
                      recordedPayoutMultiplier
                    ).toFixed(2)}
                  </div>
                </div>
              </div>
            </div>

            {/* QA Checks + Encryption Proof + Submit */}
            <div className="min-w-0 space-y-4 lg:col-span-6">
              {/* Automated QA Checks */}
              <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-950/90 p-3.5 sm:p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Automated Local QA Checks
                  </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      qaChecks.allPassed
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-amber-500/15 text-amber-300"
                    }`}
                  >
                    {qaChecks.allPassed ? "ALL PASSED" : "NEEDS ATTENTION"}
                  </span>
                </div>

                <ul className="space-y-2 text-xs">
                  <li className="flex items-center justify-between gap-2 text-zinc-300">
                    <span className="flex min-w-0 items-center gap-2">
                      {qaChecks.durationOk ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                      ) : (
                        <XCircle className="h-4 w-4 shrink-0 text-red-400" />
                      )}
                      <span className="truncate">
                        Duration ≥ {MIN_DEMO_DURATION_SEC}s (demo threshold)
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-zinc-400">
                      {recordedDurationSec.toFixed(1)}s
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-2 text-zinc-300">
                    <span className="flex min-w-0 items-center gap-2">
                      {qaChecks.redactionOk ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                      ) : (
                        <XCircle className="h-4 w-4 shrink-0 text-red-400" />
                      )}
                      <span className="truncate">
                        Face &amp; Reflection Redaction Active
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-zinc-400">
                      {recordedRedactedCount} zone(s)
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-2 text-zinc-300">
                    <span className="flex min-w-0 items-center gap-2">
                      {qaChecks.audioOk ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                      ) : (
                        <XCircle className="h-4 w-4 shrink-0 text-red-400" />
                      )}
                      <span className="truncate">
                        Audio Tracks Stripped (0 tracks)
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-zinc-400">
                      {audioStripped ? "0ch" : "Warn"}
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-2 text-zinc-300">
                    <span className="flex min-w-0 items-center gap-2">
                      {qaChecks.motionOk ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                      ) : (
                        <XCircle className="h-4 w-4 shrink-0 text-red-400" />
                      )}
                      <span className="truncate">
                        Hand / Scene Motion &gt; 0
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-zinc-400">
                      Score {recordedMotionScore}/100
                    </span>
                  </li>
                </ul>
              </div>

              {/* Step 1: Encrypt & Verify */}
              {!encryptionResult && (
                <div className="space-y-2">
                  <button
                    type="button"
                    disabled={isEncrypting}
                    onClick={handleEncryptAndVerify}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-sm font-semibold text-zinc-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto sm:min-w-full"
                  >
                    {isEncrypting ? (
                      <>
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                        <span>
                          Encrypting (AES-256-GCM) &amp; verifying chore with
                          AI...
                        </span>
                      </>
                    ) : (
                      <>
                        <FileKey className="h-4 w-4 shrink-0" />
                        <span>Encrypt &amp; Verify Clip (AES-256-GCM)</span>
                      </>
                    )}
                  </button>
                  {sampledFrames.length > 0 && (
                    <p className="text-center font-mono text-[11px] text-zinc-500">
                      {sampledFrames.length} redacted 384×216 frame
                      {sampledFrames.length === 1 ? "" : "s"} queued for AI
                      chore verification (zero faces included)
                    </p>
                  )}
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

              {/* Step 2: AI Chore Verification Card + Encryption Proof + Submit */}
              {encryptionResult && !submittedRecord && (
                <div className="min-w-0 space-y-4">
                  {/* AI Chore Verification Card */}
                  {aiVerification && (
                    <div
                      className={`min-w-0 rounded-xl border p-3.5 sm:p-4 ${
                        aiVerification.verified
                          ? "border-emerald-500/35 bg-emerald-950/25"
                          : "border-red-500/40 bg-red-950/25"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Brain
                            className={`h-4 w-4 shrink-0 ${
                              aiVerification.verified
                                ? "text-emerald-400"
                                : "text-red-400"
                            }`}
                          />
                          <span className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
                            AI Chore Verification
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                              getAiProviderBadge(aiVerification.mode).classes
                            }`}
                          >
                            {getAiProviderBadge(aiVerification.mode).label}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold ${
                              aiVerification.verified
                                ? "border-emerald-500/50 bg-emerald-500/20 text-emerald-300"
                                : "border-red-500/50 bg-red-500/20 text-red-300"
                            }`}
                          >
                            {aiVerification.verified ? (
                              <>
                                <CheckCircle2 className="h-3 w-3" />
                                AI VERIFIED
                              </>
                            ) : (
                              <>
                                <XCircle className="h-3 w-3" />
                                AI REJECTED
                              </>
                            )}
                          </span>
                        </div>
                      </div>

                      {/* Redacted Frame Thumbnails Sent to AI */}
                      {sampledFrames.length > 0 && (
                        <div className="mt-3 min-w-0">
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-zinc-400">
                            <span>
                              REDACTED FRAMES SENT TO VERIFIER (ZERO RAW FACES)
                            </span>
                            <span>{sampledFrames.length} frames</span>
                          </div>
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-1.5">
                            {sampledFrames.map((frameSrc, idx) => (
                              <div
                                key={idx}
                                className="min-w-0 overflow-hidden rounded-md border border-zinc-800 bg-zinc-950"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={frameSrc}
                                  alt={`Redacted POV frame ${idx + 1}`}
                                  className="aspect-video w-full object-cover"
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Verification Details */}
                      <div className="mt-3 grid grid-cols-1 gap-2 font-mono text-[11px] sm:grid-cols-2">
                        <div className="min-w-0 rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-2.5 py-2">
                          <div className="text-[10px] text-zinc-500">
                            DETECTED ACTION
                          </div>
                          <div className="mt-0.5 break-words text-zinc-200">
                            {aiVerification.detectedAction}
                          </div>
                        </div>
                        <div className="min-w-0 rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-2.5 py-2">
                          <div className="text-[10px] text-zinc-500">
                            CONFIDENCE / PII CHECK
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2">
                            <span
                              className={
                                aiVerification.verified
                                  ? "font-semibold text-emerald-300"
                                  : "font-semibold text-red-300"
                              }
                            >
                              {aiVerification.confidence}%
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] ${
                                aiVerification.piiSafe
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : "bg-red-500/15 text-red-300"
                              }`}
                            >
                              {aiVerification.piiSafe
                                ? "PII Safe"
                                : "PII Risk"}
                            </span>
                          </div>
                        </div>
                      </div>

                      <p className="mt-2.5 text-xs leading-relaxed text-zinc-300">
                        {aiVerification.reason}
                      </p>

                      {!aiVerification.verified && (
                        <div className="mt-3 flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-500/10 p-2.5 text-xs text-red-200">
                          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                          <span className="min-w-0">
                            Submission locked: please discard and re-record
                            clearly performing{" "}
                            <strong className="text-red-100">
                              {task.title}
                            </strong>{" "}
                            with your hands visible in frame.
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="min-w-0 overflow-hidden rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3.5 font-mono text-xs sm:p-4">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-emerald-400">
                      <span className="font-semibold">
                        AES-256-GCM CIPHERTEXT READY
                      </span>
                      <span>
                        {formatBytes(encryptionResult.encryptedBlob.size)}
                      </span>
                    </div>
                    <div className="min-w-0 space-y-1.5 text-[11px] text-zinc-300">
                      <div className="min-w-0 truncate">
                        <span className="text-zinc-500">SHA-256: </span>
                        {encryptionResult.contentCommitmentSha256}
                      </div>
                      <div className="min-w-0 truncate">
                        <span className="text-zinc-500">IV (96-bit): </span>
                        {encryptionResult.encryptionIvHex}
                      </div>
                      <div className="min-w-0 truncate">
                        <span className="text-zinc-500">Key FP: </span>
                        {encryptionResult.encryptionKeyFingerprint}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={
                      isSubmitting ||
                      (aiVerification !== null && !aiVerification.verified)
                    }
                    onClick={handleSubmitToPayroll}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-3 text-sm font-semibold text-zinc-950 shadow-lg shadow-amber-500/20 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500 disabled:shadow-none sm:w-auto sm:min-w-full"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                        <span>{submitStepLabel}</span>
                      </>
                    ) : aiVerification !== null && !aiVerification.verified ? (
                      <>
                        <XCircle className="h-4 w-4 shrink-0" />
                        <span>Re-record Requested Chore to Submit</span>
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-4 w-4 shrink-0" />
                        <span>
                          Submit to Shielded Payroll ($
                          {calculatePayoutUsd(
                            recordedDurationSec,
                            task.ratePerMinUsd,
                            recordedPayoutMultiplier
                          ).toFixed(2)}
                          )
                        </span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {/* Step 3: Submission Success Banner */}
              {submittedRecord && (
                <div className="min-w-0 space-y-4 rounded-xl border border-emerald-500/40 bg-emerald-950/40 p-4">
                  <div className="flex min-w-0 items-start gap-3">
                    <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                    <div className="min-w-0 flex-1 space-y-1">
                      <h4 className="text-sm font-semibold text-emerald-200">
                        Encrypted Commitment Queued for Shielded Payroll
                      </h4>
                      <p className="text-xs text-zinc-300">
                        Submission{" "}
                        <code className="break-all text-emerald-300">
                          {submittedRecord.id}
                        </code>{" "}
                        recorded for{" "}
                        <span className="font-medium text-amber-300">
                          ${submittedRecord.payoutUsd.toFixed(2)} (~
                          {submittedRecord.payoutBnbEstimate} BNB)
                        </span>
                        .
                      </p>
                      <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2 font-mono text-[11px]">
                        {submittedRecord.encryptedClipUrl && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-300">
                            <Upload className="h-3 w-3 shrink-0" />
                            Encrypted .enc Uploaded
                          </span>
                        )}
                        {submittedRecord.aiVerification && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 font-semibold text-cyan-300">
                            <Brain className="h-3 w-3 shrink-0" />
                            AI Verified {submittedRecord.aiVerification.confidence}%
                          </span>
                        )}
                      </div>

                      {submittedRecord.nymRouting && (
                        <div className="mt-3 min-w-0 space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3 font-mono text-[11px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {submittedRecord.nymRouting.sphinxEchoVerified ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-0.5 font-semibold text-emerald-300">
                                <CheckCircle2 className="h-3 w-3 shrink-0" />
                                Sphinx Round-Trip Verified ·{" "}
                                {submittedRecord.nymRouting.latencyMs}ms
                              </span>
                            ) : submittedRecord.nymRouting.isLiveMixnet &&
                              submittedRecord.nymRouting.packetSent ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-0.5 font-semibold text-cyan-300">
                                <Network className="h-3 w-3 shrink-0" />
                                Sent via Nym Gateway ·{" "}
                                {submittedRecord.nymRouting.latencyMs}ms
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 font-semibold text-amber-300">
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                Nym Gateway Blocked by Network
                              </span>
                            )}

                            {submittedRecord.nymRouting.zeroIpStored !==
                              false && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                                <ShieldCheck className="h-3 w-3 shrink-0" />
                                Zero Contributor IP Logged
                              </span>
                            )}
                          </div>

                          <div className="text-[10px] text-zinc-400">
                            {submittedRecord.nymRouting.hops ?? 3}-Hop Sphinx
                            Route:{" "}
                            <span className="text-zinc-200">
                              Client → Mix1 → Mix2 → Mix3 → Gateway
                            </span>
                          </div>

                          {submittedRecord.nymRouting.isLiveMixnet ? (
                            <div className="grid grid-cols-1 gap-1.5 text-[10px] text-zinc-400 sm:grid-cols-2">
                              {submittedRecord.nymRouting.gatewayId && (
                                <div
                                  className="min-w-0 truncate"
                                  title={submittedRecord.nymRouting.gatewayId}
                                >
                                  <span className="text-zinc-500">
                                    Gateway ID:{" "}
                                  </span>
                                  <span className="text-emerald-300">
                                    {truncateGatewayId(
                                      submittedRecord.nymRouting.gatewayId
                                    )}
                                  </span>
                                </div>
                              )}
                              <div
                                className="min-w-0 truncate"
                                title={submittedRecord.nymRouting.mixnetAddress}
                              >
                                <span className="text-zinc-500">
                                  Nym Addr:{" "}
                                </span>
                                <span className="text-zinc-300">
                                  {truncateNymAddress(
                                    submittedRecord.nymRouting.mixnetAddress
                                  )}
                                </span>
                              </div>
                            </div>
                          ) : (
                            <p className="text-[10px] text-zinc-500">
                              Nym gateway unreachable on this network; encrypted
                              commitment queued with zero contributor IP logged.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
                    <Link
                      href="/payouts"
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-amber-400 sm:w-auto"
                    >
                      Claim Private Payout
                      <ArrowRight className="h-4 w-4 shrink-0" />
                    </Link>
                    <button
                      type="button"
                      onClick={resetStudio}
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-2.5 text-sm font-medium text-zinc-200 transition hover:bg-zinc-800 sm:w-auto"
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
    </div>
  );
}
