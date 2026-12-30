"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Brain,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileLock2,
  FlaskConical,
  HardDrive,
  Loader2,
  Lock,
  Network,
  PlusCircle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  X,
  XCircle,
} from "lucide-react";
import { decryptVideoBlob } from "@/lib/crypto";
import {
  createTaskOnBackend,
  fetchSubmissionsFromBackend,
  loadSubmissions,
} from "@/lib/store";
import type {
  AiVerificationResult,
  BackendStorageMode,
  PovTask,
  PrivacyProtocol,
  SubmissionRecord,
  TaskCategory,
} from "@/types/egoshield";

const CATEGORIES: TaskCategory[] = [
  "Kitchen",
  "Laundry",
  "Workshop",
  "Organizing",
  "Cleaning",
];

const DEFAULT_PRIVACY_PROTOCOL: PrivacyProtocol = "Nym + AnomaPay";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function truncateAction(text: string, maxLen = 28): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

function formatAiProvider(mode: AiVerificationResult["mode"]): string {
  if (mode === "gemini_vision") return "Gemini Vision Live";
  if (mode === "openai_vision") return "OpenAI Vision Live";
  return "Local Heuristic QA";
}

function renderNymProofBadge(sub: SubmissionRecord) {
  if (sub.nymRouting?.sphinxEchoVerified) {
    return (
      <span
        title={`3-Hop Sphinx Echo Verified · Gateway ${
          sub.nymRouting.gatewayId ?? "Active"
        } · Zero IP Logged`}
        className="inline-flex max-w-full items-center gap-1 rounded-full bg-cyan-500/15 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-200 ring-1 ring-cyan-500/35"
      >
        <Network className="h-3 w-3 shrink-0" />
        <span className="truncate">
          Sphinx Verified · {sub.nymRouting.latencyMs}ms · Zero IP
        </span>
      </span>
    );
  }

  if (sub.nymRouting?.isLiveMixnet || sub.privacyChecklist.nymMixnetRouted) {
    return (
      <span
        title={
          sub.nymRouting?.mixnetAddress
            ? `Nym Mixnet: ${sub.nymRouting.mixnetAddress}`
            : "Routed via Nym Mixnet"
        }
        className="inline-flex max-w-full items-center gap-1 rounded-full bg-amber-500/10 px-2.5 py-0.5 font-mono text-[10px] font-medium text-amber-300 ring-1 ring-amber-500/30"
      >
        <Network className="h-3 w-3 shrink-0" />
        <span className="truncate">
          Nym Routed
          {sub.nymRouting?.latencyMs ? ` · ${sub.nymRouting.latencyMs}ms` : ""}
        </span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-zinc-800 px-2.5 py-0.5 font-mono text-[10px] font-medium text-zinc-400">
      Direct
    </span>
  );
}

export default function LabsPage() {
  const [title, setTitle] = useState<string>("");
  const [category, setCategory] = useState<TaskCategory>("Kitchen");
  const [labAlias, setLabAlias] = useState<string>("Confidential Lab #09");
  const [ratePerMinUsd, setRatePerMinUsd] = useState<string>("3.50");
  const [targetMinutes, setTargetMinutes] = useState<string>("120");
  const [description, setDescription] = useState<string>("");
  const [framingGuidelinesText, setFramingGuidelinesText] = useState<string>(
    "Keep both hands visible in frame\nAvoid reflective surfaces and screens\nMaintain natural chore cadence"
  );

  const [createdTask, setCreatedTask] = useState<PovTask | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isCreatingBounty, setIsCreatingBounty] = useState<boolean>(false);

  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [storageMode, setStorageMode] = useState<BackendStorageMode | null>(
    null
  );
  const [isRefreshingClips, setIsRefreshingClips] = useState<boolean>(false);
  const [inspectedSub, setInspectedSub] = useState<SubmissionRecord | null>(
    null
  );

  const [isDecrypting, setIsDecrypting] = useState<boolean>(false);
  const [decryptedVideoUrl, setDecryptedVideoUrl] = useState<string | null>(
    null
  );
  const [decryptError, setDecryptError] = useState<string | null>(null);

  const refreshClips = useCallback(async () => {
    setIsRefreshingClips(true);
    try {
      const { submissions: synced, storageMode: mode } =
        await fetchSubmissionsFromBackend();
      setSubmissions(synced);
      setStorageMode(mode);
    } catch {
      setSubmissions(loadSubmissions());
    } finally {
      setIsRefreshingClips(false);
    }
  }, []);

  useEffect(() => {
    setSubmissions(loadSubmissions());
    void refreshClips();
  }, [refreshClips]);

  // Revoke decrypted object URL on change or unmount
  useEffect(() => {
    return () => {
      if (decryptedVideoUrl) {
        URL.revokeObjectURL(decryptedVideoUrl);
      }
    };
  }, [decryptedVideoUrl]);

  const openInspector = (sub: SubmissionRecord) => {
    if (decryptedVideoUrl) {
      URL.revokeObjectURL(decryptedVideoUrl);
    }
    setDecryptedVideoUrl(null);
    setDecryptError(null);
    setIsDecrypting(false);
    setInspectedSub(sub);
  };

  const closeInspector = () => {
    if (decryptedVideoUrl) {
      URL.revokeObjectURL(decryptedVideoUrl);
    }
    setDecryptedVideoUrl(null);
    setDecryptError(null);
    setIsDecrypting(false);
    setInspectedSub(null);
  };

  const handleDecryptPreview = async (sub: SubmissionRecord) => {
    if (!sub.encryptedClipUrl || !sub.wrappedKeyBase64 || isDecrypting) return;

    setIsDecrypting(true);
    setDecryptError(null);
    try {
      const response = await fetch(sub.encryptedClipUrl);
      if (!response.ok) {
        throw new Error(
          `Failed to download encrypted payload (HTTP ${response.status}).`
        );
      }
      const encryptedBytes = await response.arrayBuffer();
      const decryptedBlob = await decryptVideoBlob(
        encryptedBytes,
        sub.encryptionIvHex,
        sub.wrappedKeyBase64,
        sub.clipMimeType || "video/webm"
      );
      if (decryptedVideoUrl) {
        URL.revokeObjectURL(decryptedVideoUrl);
      }
      const nextUrl = URL.createObjectURL(decryptedBlob);
      setDecryptedVideoUrl(nextUrl);
    } catch (err) {
      setDecryptError(
        err instanceof Error
          ? err.message
          : "Failed to unwrap key and decrypt AES-256-GCM clip."
      );
    } finally {
      setIsDecrypting(false);
    }
  };

  const handleCreateBounty = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isCreatingBounty) return;
    setFormError(null);
    setCreatedTask(null);

    const parsedRate = Number.parseFloat(ratePerMinUsd);
    const parsedTarget = Number.parseInt(targetMinutes, 10);

    if (!title.trim() || !labAlias.trim() || !description.trim()) {
      setFormError(
        "Please fill in the task title, lab alias, and description."
      );
      return;
    }
    if (Number.isNaN(parsedRate) || parsedRate <= 0) {
      setFormError("Enter a valid positive payout rate per minute.");
      return;
    }
    if (Number.isNaN(parsedTarget) || parsedTarget < 5) {
      setFormError("Target minutes must be at least 5.");
      return;
    }

    const guidelines = framingGuidelinesText
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    setIsCreatingBounty(true);
    try {
      const { task: saved, storageMode: nextMode } = await createTaskOnBackend({
        title: title.trim(),
        category,
        labAlias: labAlias.trim(),
        ratePerMinUsd: parsedRate,
        minDurationSec: 10,
        maxDurationSec: 120,
        targetMinutes: parsedTarget,
        description: description.trim(),
        framingGuidelines:
          guidelines.length > 0
            ? guidelines
            : ["Keep hands centered in POV frame"],
        privacyProtocol: DEFAULT_PRIVACY_PROTOCOL,
      });

      setStorageMode(nextMode);
      setCreatedTask(saved);
      setTitle("");
      setDescription("");
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : "Failed to publish confidential bounty."
      );
    } finally {
      setIsCreatingBounty(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-10 lg:px-8">
      {/* Header */}
      <div className="border-b border-zinc-800 pb-6 sm:pb-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-2 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1 font-mono text-xs text-amber-300">
            <FlaskConical className="h-3.5 w-3.5 shrink-0" />
            <span>
              Isolated Robotics Lab Console · Confidential Procurement
            </span>
          </div>
          <Link
            href="/"
            className="font-mono text-xs text-zinc-400 transition hover:text-zinc-200"
          >
            ← Return to EgoShield Home
          </Link>
        </div>
        <h1 className="mt-3 text-2xl font-bold tracking-tight text-zinc-100 sm:text-3xl">
          Robotics Lab Bounty Portal
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-zinc-400">
          Post pseudonymous POV data bounties anchored on{" "}
          <code className="font-mono text-amber-300">EgoShieldPool</code>{" "}
          without leaking your robotics R&amp;D roadmap to competitors. Inspect
          incoming Nym Mixnet Sphinx proofs, SHA-256 commitments, and
          AES-256-GCM encrypted clip payloads.
        </p>
      </div>

      {/* Create Confidential Bounty Form */}
      <section className="mt-6 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 sm:mt-8 sm:p-6">
        <div className="flex items-center gap-3 border-b border-zinc-800 pb-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
            <PlusCircle className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-zinc-100">
              Post a Confidential POV Bounty
            </h2>
            <p className="text-xs text-zinc-400">
              New bounties publish immediately to the contributor marketplace
              with a real on-chain escrow commitment on BSC Testnet.
            </p>
          </div>
        </div>

        <form onSubmit={handleCreateBounty} className="mt-5 space-y-5 sm:mt-6">
          <div className="grid gap-4 sm:gap-5 md:grid-cols-2">
            <div className="min-w-0">
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Task Title
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Unloading Dishwasher & Stacking Ceramic Plates"
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-base text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/50 focus:outline-none sm:text-sm"
              />
            </div>

            <div className="min-w-0">
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Confidential Lab Alias
              </label>
              <input
                type="text"
                value={labAlias}
                onChange={(e) => setLabAlias(e.target.value)}
                placeholder="e.g., Confidential Lab #09"
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-base text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/50 focus:outline-none sm:text-sm"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 sm:gap-5 lg:grid-cols-4">
            <div className="min-w-0">
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Category
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as TaskCategory)}
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-base text-zinc-100 focus:border-emerald-500/50 focus:outline-none sm:text-sm"
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0">
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Rate ($ USD / min)
              </label>
              <input
                type="number"
                step="0.25"
                min="0.50"
                value={ratePerMinUsd}
                onChange={(e) => setRatePerMinUsd(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 font-mono text-base text-zinc-100 focus:border-emerald-500/50 focus:outline-none sm:text-sm"
              />
            </div>

            <div className="min-w-0">
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Target Minutes
              </label>
              <input
                type="number"
                min="5"
                step="5"
                value={targetMinutes}
                onChange={(e) => setTargetMinutes(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 font-mono text-base text-zinc-100 focus:border-emerald-500/50 focus:outline-none sm:text-sm"
              />
            </div>

            <div className="min-w-0">
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Privacy Stack
              </label>
              <div className="mt-1.5 flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 font-mono text-xs text-emerald-300">
                <Lock className="h-3.5 w-3.5 shrink-0" />
                <span>Nym + AnomaPay (Always On)</span>
              </div>
            </div>
          </div>

          <div className="grid gap-4 sm:gap-5 md:grid-cols-2">
            <div className="min-w-0">
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Manipulation Description
              </label>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe target objects, hand interactions, and edge cases needed for imitation learning..."
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-base text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/50 focus:outline-none sm:text-sm"
              />
            </div>

            <div className="min-w-0">
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Framing Guidelines (one per line)
              </label>
              <textarea
                rows={3}
                value={framingGuidelinesText}
                onChange={(e) => setFramingGuidelinesText(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 font-mono text-base text-zinc-200 focus:border-emerald-500/50 focus:outline-none sm:text-sm"
              />
            </div>
          </div>

          {formError && (
            <p className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
              {formError}
            </p>
          )}

          {createdTask && (
            <div className="flex flex-col justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-300 sm:flex-row sm:items-center">
              <div className="flex min-w-0 items-start gap-2 sm:items-center">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 sm:mt-0" />
                <span className="min-w-0 break-words">
                  Published <strong>{createdTask.title}</strong> with escrow
                  commitment{" "}
                  <code className="font-mono">
                    {createdTask.escrowCommitment.slice(0, 14)}...
                  </code>
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {createdTask.escrowTxHash && (
                  <a
                    href={`https://testnet.bscscan.com/tx/${createdTask.escrowTxHash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 font-mono text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/25"
                    title={createdTask.escrowTxHash}
                  >
                    <span>BscScan On-Chain Escrow Tx</span>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                  </a>
                )}
                <Link
                  href="/tasks"
                  className="shrink-0 font-semibold underline hover:text-emerald-200"
                >
                  View in Marketplace →
                </Link>
              </div>
            </div>
          )}

          <div className="flex items-center justify-end">
            <button
              type="submit"
              disabled={isCreatingBounty}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-6 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
            >
              {isCreatingBounty ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Publishing Confidential Bounty...</span>
                </>
              ) : (
                <>
                  <Lock className="h-4 w-4 shrink-0" />
                  <span>Fund Escrow &amp; Publish Confidential Bounty</span>
                </>
              )}
            </button>
          </div>
        </form>
      </section>

      {/* Incoming Encrypted Clips Table & Mobile Cards */}
      <section className="mt-6 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 sm:mt-8 sm:p-6">
        <div className="flex flex-col justify-between gap-3 border-b border-zinc-800 pb-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-400">
              <FileLock2 className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-zinc-100">
                Incoming Encrypted Clips
              </h2>
              <p className="text-xs text-zinc-400">
                All contributor payloads arrive redacted, Nym Sphinx routed,
                AI-verified, and AES-256-GCM sealed.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {storageMode === "vercel_blob" ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 py-1 font-mono text-[11px] font-medium text-emerald-300">
                <Database className="h-3.5 w-3.5 shrink-0" />
                <span>Vercel Blob Shared Storage</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-700 bg-zinc-900 px-3 py-1 font-mono text-[11px] font-medium text-zinc-400">
                <HardDrive className="h-3.5 w-3.5 shrink-0" />
                <span>Local Ephemeral Store</span>
              </span>
            )}

            <button
              type="button"
              onClick={() => void refreshClips()}
              disabled={isRefreshingClips}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-[11px] font-semibold text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRefreshingClips ? "animate-spin" : ""}`}
              />
              <span>Refresh Clips</span>
            </button>

            <span className="font-mono text-xs text-zinc-500">
              {submissions.length} encrypted clip
              {submissions.length === 1 ? "" : "s"}
            </span>
          </div>
        </div>

        {submissions.length === 0 ? (
          <div className="py-10 text-center sm:py-12">
            <p className="text-sm text-zinc-400">
              No encrypted clips submitted yet. Record a demo clip from the
              marketplace to see it appear here.
            </p>
            <Link
              href="/record/task_laundry_01"
              className="mt-4 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-2 text-xs font-semibold text-zinc-200 hover:border-emerald-500/50"
            >
              <span>Launch Demo Recorder</span>
            </Link>
          </div>
        ) : (
          <>
            {/* Mobile Card List (avoids horizontal scrolling on phones/tablets) */}
            <div className="mt-4 space-y-3 lg:hidden">
              {submissions.map((sub) => (
                <article
                  key={sub.id}
                  className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-950/70 p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold leading-snug text-zinc-100">
                        {sub.taskTitle}
                      </h3>
                      <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
                        {sub.labAlias} · {sub.durationSec}s
                      </p>
                    </div>
                    <span
                      className={`shrink-0 inline-flex items-center rounded-full px-2.5 py-0.5 font-mono text-[11px] font-medium ${
                        sub.qa.passed
                          ? "bg-emerald-500/10 text-emerald-300 ring-1 ring-emerald-500/25"
                          : "bg-amber-500/10 text-amber-300 ring-1 ring-amber-500/25"
                      }`}
                    >
                      Motion {sub.qa.motionScore}/100
                    </span>
                  </div>

                  {/* AI Verification + Nym Mixnet Proof Pills */}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {sub.aiVerification ? (
                      <span
                        title={`${sub.aiVerification.detectedAction} — ${sub.aiVerification.reason}`}
                        className={`inline-flex max-w-full items-center gap-1 rounded-full px-2.5 py-1 font-mono text-[11px] font-medium ${
                          sub.aiVerification.verified
                            ? "bg-emerald-500/10 text-emerald-300 ring-1 ring-emerald-500/30"
                            : "bg-red-500/10 text-red-300 ring-1 ring-red-500/30"
                        }`}
                      >
                        {sub.aiVerification.verified ? (
                          <CheckCircle2 className="h-3 w-3 shrink-0" />
                        ) : (
                          <XCircle className="h-3 w-3 shrink-0" />
                        )}
                        <span className="truncate">
                          {sub.aiVerification.verified
                            ? `Verified ${sub.aiVerification.confidence}% · ${truncateAction(
                                sub.aiVerification.detectedAction,
                                24
                              )}`
                            : `Rejected (${sub.aiVerification.confidence}%)`}
                        </span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full bg-zinc-800/80 px-2.5 py-1 font-mono text-[10px] text-zinc-400">
                        Not AI Verified
                      </span>
                    )}

                    {renderNymProofBadge(sub)}
                  </div>

                  {/* Privacy Tags & Truncated SHA-256 Commitment */}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-3">
                    <div className="flex flex-wrap gap-1.5">
                      {sub.privacyChecklist.faceRedactionEnabled && (
                        <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                          Face Blur
                        </span>
                      )}
                      {sub.privacyChecklist.audioStripped && (
                        <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                          Muted
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[11px] text-zinc-400">
                      SHA-256:{" "}
                      <span className="text-zinc-200">
                        {sub.contentCommitmentSha256.slice(0, 12)}...
                      </span>
                    </span>
                  </div>

                  {/* Touch-friendly Actions */}
                  <div className="mt-3.5 flex flex-col gap-2 sm:flex-row">
                    {sub.encryptedClipUrl && (
                      <a
                        href={sub.encryptedClipUrl}
                        download={`${sub.id}.enc`}
                        className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 font-mono text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20"
                        title="Download raw AES-256-GCM .enc ciphertext"
                      >
                        <Download className="h-4 w-4 shrink-0" />
                        <span>Download .enc</span>
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => openInspector(sub)}
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 font-mono text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20"
                    >
                      <Eye className="h-4 w-4 shrink-0" />
                      <span>Inspect &amp; Decrypt</span>
                    </button>
                  </div>
                </article>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="mt-4 hidden overflow-x-auto lg:block">
              <table className="w-full min-w-[1040px] text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                    <th className="py-3 pr-4">Task / Lab</th>
                    <th className="py-3 pr-4">SHA-256 Commitment</th>
                    <th className="py-3 pr-4">AI Verification</th>
                    <th className="py-3 pr-4">Nym Mixnet Proof</th>
                    <th className="py-3 pr-4">AES-256-GCM Key</th>
                    <th className="py-3 pr-4">QA &amp; Redaction</th>
                    <th className="py-3 text-right">Payload</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/80">
                  {submissions.map((sub) => (
                    <tr key={sub.id} className="hover:bg-zinc-950/50">
                      <td className="py-3.5 pr-4">
                        <p className="font-medium text-zinc-100">
                          {sub.taskTitle}
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
                          {sub.labAlias} · {sub.durationSec}s
                        </p>
                      </td>
                      <td className="py-3.5 pr-4 font-mono text-zinc-300">
                        {sub.contentCommitmentSha256.slice(0, 14)}...
                      </td>
                      <td className="py-3.5 pr-4">
                        {sub.aiVerification ? (
                          <span
                            title={`${sub.aiVerification.detectedAction} — ${sub.aiVerification.reason}`}
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-medium ${
                              sub.aiVerification.verified
                                ? "bg-emerald-500/10 text-emerald-300 ring-1 ring-emerald-500/30"
                                : "bg-red-500/10 text-red-300 ring-1 ring-red-500/30"
                            }`}
                          >
                            {sub.aiVerification.verified ? (
                              <CheckCircle2 className="h-3 w-3 shrink-0" />
                            ) : (
                              <XCircle className="h-3 w-3 shrink-0" />
                            )}
                            <span>
                              {sub.aiVerification.verified
                                ? `Verified ${sub.aiVerification.confidence}% · ${truncateAction(
                                    sub.aiVerification.detectedAction,
                                    20
                                  )}`
                                : `Rejected (${sub.aiVerification.confidence}%)`}
                            </span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full bg-zinc-800/80 px-2.5 py-0.5 font-mono text-[10px] text-zinc-400">
                            Not AI Verified
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 pr-4">
                        {renderNymProofBadge(sub)}
                      </td>
                      <td className="py-3.5 pr-4 font-mono text-amber-300/90">
                        {sub.encryptionKeyFingerprint}
                      </td>
                      <td className="py-3.5 pr-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center rounded-full px-2 py-0.5 font-mono text-[10px] font-medium ${
                              sub.qa.passed
                                ? "bg-emerald-500/10 text-emerald-300 ring-1 ring-emerald-500/25"
                                : "bg-amber-500/10 text-amber-300 ring-1 ring-amber-500/25"
                            }`}
                          >
                            {sub.qa.motionScore}/100
                          </span>
                          {sub.privacyChecklist.faceRedactionEnabled && (
                            <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                              Face Blur
                            </span>
                          )}
                          {sub.privacyChecklist.audioStripped && (
                            <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                              Muted
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {sub.encryptedClipUrl && (
                            <a
                              href={sub.encryptedClipUrl}
                              download={`${sub.id}.enc`}
                              className="inline-flex items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 font-mono text-[11px] text-amber-200 transition hover:bg-amber-500/20"
                              title="Download raw AES-256-GCM .enc ciphertext"
                            >
                              <Download className="h-3.5 w-3.5" />
                              <span>.enc</span>
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => openInspector(sub)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-[11px] text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>Inspect</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Encrypted Payload Metadata & Decryption Modal (Bottom-sheet on mobile) */}
      {inspectedSub && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-2xl border border-zinc-800 bg-zinc-950 p-4 shadow-2xl sm:rounded-2xl sm:p-6">
            <div className="flex items-start justify-between gap-3 border-b border-zinc-800 pb-4">
              <div className="min-w-0">
                <div className="inline-flex items-center gap-1.5 font-mono text-xs text-emerald-400">
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                  <span>Encrypted Payload &amp; Lab Decryption</span>
                </div>
                <h3 className="mt-1 text-base font-semibold text-zinc-100 sm:text-lg">
                  {inspectedSub.taskTitle}
                </h3>
              </div>
              <button
                type="button"
                onClick={closeInspector}
                className="flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:text-zinc-100"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* AI Verification Summary inside Modal */}
            {inspectedSub.aiVerification && (
              <div
                className={`mt-4 rounded-xl border p-4 ${
                  inspectedSub.aiVerification.verified
                    ? "border-emerald-500/30 bg-emerald-500/5"
                    : "border-red-500/35 bg-red-500/5"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-zinc-200">
                    <Brain className="h-4 w-4 text-cyan-400" />
                    <span>AI Chore Verification</span>
                  </span>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                    <span className="rounded-full border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-zinc-300">
                      {formatAiProvider(inspectedSub.aiVerification.mode)}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 font-bold ${
                        inspectedSub.aiVerification.verified
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "bg-red-500/20 text-red-300"
                      }`}
                    >
                      {inspectedSub.aiVerification.verified
                        ? `Verified ${inspectedSub.aiVerification.confidence}%`
                        : `Rejected ${inspectedSub.aiVerification.confidence}%`}
                    </span>
                  </div>
                </div>
                <p className="mt-2 font-mono text-xs text-zinc-200">
                  Detected:{" "}
                  <span className="text-emerald-300">
                    {inspectedSub.aiVerification.detectedAction}
                  </span>{" "}
                  ·{" "}
                  <span
                    className={
                      inspectedSub.aiVerification.piiSafe
                        ? "text-emerald-400"
                        : "text-red-400"
                    }
                  >
                    {inspectedSub.aiVerification.piiSafe
                      ? "PII Safe"
                      : "PII Flagged"}
                  </span>
                </p>
                <p className="mt-1 text-xs text-zinc-400">
                  {inspectedSub.aiVerification.reason}
                </p>
              </div>
            )}

            {/* Nym Mixnet Proof Summary inside Modal */}
            <div className="mt-4 rounded-xl border border-cyan-500/25 bg-cyan-500/5 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-zinc-200">
                  <Network className="h-4 w-4 text-cyan-300" />
                  <span>Nym Mixnet Proof</span>
                </span>
                {renderNymProofBadge(inspectedSub)}
              </div>

              <dl className="mt-3 grid gap-2.5 font-mono text-xs sm:grid-cols-2">
                <div className="min-w-0">
                  <dt className="text-[11px] text-zinc-500">Gateway ID</dt>
                  <dd className="mt-0.5 break-all text-zinc-200">
                    {inspectedSub.nymRouting?.gatewayId || "Not Assigned"}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-[11px] text-zinc-500">
                    Zero-IP-Logged Status
                  </dt>
                  <dd
                    className={`mt-0.5 font-semibold ${
                      inspectedSub.nymRouting?.zeroIpStored ||
                      inspectedSub.nymRouting?.sphinxEchoVerified
                        ? "text-emerald-400"
                        : inspectedSub.privacyChecklist.nymMixnetRouted
                          ? "text-amber-300"
                          : "text-zinc-400"
                    }`}
                  >
                    {inspectedSub.nymRouting?.zeroIpStored ||
                    inspectedSub.nymRouting?.sphinxEchoVerified
                      ? "Zero IP Logged (Verified)"
                      : inspectedSub.privacyChecklist.nymMixnetRouted
                        ? "Nym Routed · IP Shielded"
                        : "Direct Upload"}
                  </dd>
                </div>
                {inspectedSub.nymRouting && (
                  <>
                    <div className="min-w-0">
                      <dt className="text-[11px] text-zinc-500">
                        Sphinx Hops &amp; Round-Trip Latency
                      </dt>
                      <dd className="mt-0.5 text-cyan-200">
                        {inspectedSub.nymRouting.hops ?? 3}-hop Sphinx ·{" "}
                        {inspectedSub.nymRouting.latencyMs}ms
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11px] text-zinc-500">
                        Mixnet Client Address
                      </dt>
                      <dd className="mt-0.5 truncate text-zinc-300" title={inspectedSub.nymRouting.mixnetAddress}>
                        {inspectedSub.nymRouting.mixnetAddress}
                      </dd>
                    </div>
                  </>
                )}
              </dl>
            </div>

            <dl className="mt-4 space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 font-mono text-xs">
              <div className="flex flex-col gap-1 sm:flex-row sm:justify-between sm:gap-4">
                <dt className="shrink-0 text-zinc-500">Submission ID</dt>
                <dd className="min-w-0 break-all text-zinc-200 sm:text-right">
                  {inspectedSub.id}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-2 sm:gap-4">
                <dt className="shrink-0 text-zinc-500">Status</dt>
                <dd className="min-w-0 break-all text-emerald-400">
                  {inspectedSub.status}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-2 sm:gap-4">
                <dt className="shrink-0 text-zinc-500">
                  Ciphertext Size / Raw Size
                </dt>
                <dd className="text-zinc-200">
                  {formatBytes(inspectedSub.encryptedSizeBytes)} /{" "}
                  {formatBytes(inspectedSub.videoSizeBytes)}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-zinc-500">SHA-256 Content Commitment</dt>
                <dd className="mt-1 min-w-0 break-all text-emerald-300">
                  {inspectedSub.contentCommitmentSha256}
                </dd>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <dt className="text-zinc-500">AES-256-GCM IV (Hex)</dt>
                  <dd className="mt-1 min-w-0 break-all text-zinc-300">
                    {inspectedSub.encryptionIvHex}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-zinc-500">Key Fingerprint</dt>
                  <dd className="mt-1 min-w-0 break-all text-amber-300">
                    {inspectedSub.encryptionKeyFingerprint}
                  </dd>
                </div>
              </div>
              <div className="border-t border-zinc-800 pt-3">
                <dt className="text-zinc-500">QA Assessment</dt>
                <dd className="mt-1 break-words text-zinc-300">
                  Motion Score {inspectedSub.qa.motionScore}/100 ·{" "}
                  {inspectedSub.qa.redactedRegionsCount} redacted regions ·{" "}
                  {inspectedSub.qa.notes}
                </dd>
              </div>
            </dl>

            {/* Encrypted .enc Download & In-Browser Decryption Preview */}
            {inspectedSub.encryptedClipUrl && (
              <div className="mt-4 space-y-3 rounded-xl border border-amber-500/25 bg-amber-500/5 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
                      AES-256-GCM Encrypted Clip Payload
                    </h4>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      Download raw ciphertext bytes or unwrap the session key
                      client-side to preview the face-redacted POV video.
                    </p>
                  </div>
                </div>

                <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
                  <a
                    href={inspectedSub.encryptedClipUrl}
                    download={`${inspectedSub.id}.enc`}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2 font-mono text-xs font-semibold text-zinc-200 transition hover:border-amber-500/50 hover:text-amber-200 sm:w-auto"
                  >
                    <Download className="h-3.5 w-3.5 shrink-0" />
                    <span>Download .enc Ciphertext</span>
                  </a>

                  <button
                    type="button"
                    disabled={isDecrypting || !inspectedSub.wrappedKeyBase64}
                    onClick={() => void handleDecryptPreview(inspectedSub)}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
                  >
                    {isDecrypting ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Unwrapping &amp; Decrypting AES-256-GCM...</span>
                      </>
                    ) : (
                      <>
                        <Unlock className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          {decryptedVideoUrl
                            ? "Re-Decrypt Preview"
                            : "Unwrap Key & Decrypt Preview"}
                        </span>
                      </>
                    )}
                  </button>
                </div>

                {!inspectedSub.wrappedKeyBase64 && (
                  <p className="font-mono text-[11px] text-zinc-500">
                    Session key was not wrapped for this legacy submission.
                  </p>
                )}

                {decryptError && (
                  <div className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-500/10 p-2.5 text-xs text-red-300">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{decryptError}</span>
                  </div>
                )}

                {decryptedVideoUrl && (
                  <div className="space-y-2 pt-1">
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-emerald-300">
                      <span className="inline-flex items-center gap-1.5">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        Decrypted In-Browser (Face-Redacted · Audio-Free)
                      </span>
                      <span className="text-zinc-500">
                        {inspectedSub.clipMimeType || "video/webm"}
                      </span>
                    </div>
                    <div className="overflow-hidden rounded-xl border border-emerald-500/30 bg-black">
                      <video
                        src={decryptedVideoUrl}
                        controls
                        playsInline
                        className="aspect-video w-full"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={closeInspector}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-zinc-800 px-4 py-2 text-xs font-semibold text-zinc-100 hover:bg-zinc-700 sm:w-auto"
              >
                Close Inspector
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
