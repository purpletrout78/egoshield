"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  Download,
  ExternalLink,
  FileJson,
  FileLock2,
  FlaskConical,
  HardDrive,
  Loader2,
  Lock,
  Network,
  Play,
  PlusCircle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  Wallet,
  X,
  XCircle,
} from "lucide-react";
import {
  buildLabApproveAuthMessage,
  buildLabRegisterAuthMessage,
  generateDeviceAuthKeypair,
  isValidEcP256PublicJwk,
  signCanonicalPayload,
  stripPrivateJwkFields,
} from "@/lib/auth-signature";
import { decryptVideoBlob, randomHex } from "@/lib/crypto";
import { unwrapAesKeyWithLabPrivateKey } from "@/lib/lab-keys";
import {
  addReceipt,
  createTaskOnBackend,
  fetchReceiptsFromBackend,
  fetchSubmissionsFromBackend,
  fetchTasksFromBackend,
  loadReceipts,
  loadSubmissions,
  loadTasks,
  markSubmissionsSettled,
} from "@/lib/store";
import type {
  AiVerificationResult,
  BackendStorageMode,
  PovTask,
  PrivacyProtocol,
  SettlementReceipt,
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

interface ApproveClipResponse {
  ok?: boolean;
  receipt?: SettlementReceipt;
  submission?: SubmissionRecord;
  explorerUrl?: string;
  error?: string;
}

interface ApprovalSettlementInfo {
  receipt?: SettlementReceipt;
  explorerUrl?: string;
}

interface ClipKeyReleaseResponse {
  ok?: boolean;
  locked?: boolean;
  onChainVerified?: boolean;
  submissionId?: string;
  wrappedKeyBase64?: string;
  keyWrapAlgorithm?: "RSA-OAEP-256" | "legacy-raw";
  labKeyFingerprint?: string;
  encryptionIvHex?: string;
  encryptionKeyFingerprint?: string;
  clipMimeType?: string;
  error?: string;
}

interface ReleasedKeyMetadata {
  algorithm: "RSA-OAEP-256" | "legacy-raw";
  onChainVerified: boolean;
  labKeyFingerprint?: string;
}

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

function getVideoExtension(mimeType?: string): "mp4" | "webm" {
  if (mimeType && mimeType.toLowerCase().includes("mp4")) {
    return "mp4";
  }
  return "webm";
}

function formatPercent(pct: number): string {
  if (pct <= 0) return "0%";
  if (pct < 1) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

function triggerBrowserDownload(url: string, filename: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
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

function renderFairExchangeBadge(sub: SubmissionRecord) {
  if (sub.status === "settled_privately") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-500/35">
        <Unlock className="h-3 w-3 shrink-0" />
        <span>Unlocked · Paid On-Chain</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-amber-200 ring-1 ring-amber-500/35">
      <Lock className="h-3 w-3 shrink-0" />
      <span>Locked · Pay ${sub.payoutUsd.toFixed(2)} to Unlock</span>
    </span>
  );
}

interface LabOperatorIdentity {
  labKeyId: string;
  authPublicKeyJwk: JsonWebKey;
  authPrivateKeyJwk: JsonWebKey;
  createdAt: string;
}

interface LabAuthPolicySummary {
  productionStrict: boolean;
  apiKeyRequired: boolean;
  configuredEnvPublicKey: boolean;
  openSandboxEnrollment: boolean;
}

const LAB_IDENTITY_STORAGE_KEY = "egoshield_lab_operator_identity_v1";

function loadStoredLabIdentity(): LabOperatorIdentity | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LAB_IDENTITY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LabOperatorIdentity>;
    if (
      typeof parsed.labKeyId === "string" &&
      parsed.labKeyId.length >= 6 &&
      isValidEcP256PublicJwk(parsed.authPublicKeyJwk) &&
      parsed.authPrivateKeyJwk &&
      typeof parsed.authPrivateKeyJwk.d === "string"
    ) {
      return {
        labKeyId: parsed.labKeyId,
        authPublicKeyJwk: stripPrivateJwkFields(parsed.authPublicKeyJwk),
        authPrivateKeyJwk: parsed.authPrivateKeyJwk,
        createdAt: parsed.createdAt || new Date().toISOString(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function saveStoredLabIdentity(identity: LabOperatorIdentity): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      LAB_IDENTITY_STORAGE_KEY,
      JSON.stringify(identity)
    );
  } catch {
    // Ignore restricted localStorage
  }
}

async function createFreshLabIdentity(): Promise<LabOperatorIdentity> {
  const { authPublicKeyJwk, authPrivateKeyJwk } =
    await generateDeviceAuthKeypair();
  const identity: LabOperatorIdentity = {
    labKeyId: `lab_${randomHex(8)}`,
    authPublicKeyJwk: stripPrivateJwkFields(authPublicKeyJwk),
    authPrivateKeyJwk,
    createdAt: new Date().toISOString(),
  };
  saveStoredLabIdentity(identity);
  return identity;
}

export default function LabsPage() {
  // Compact collapsible Create New Bounty panel state
  const [createFormOpen, setCreateFormOpen] = useState<boolean>(false);
  const [labKeyPanelOpen, setLabKeyPanelOpen] = useState<boolean>(false);
  const [labIdentity, setLabIdentity] = useState<LabOperatorIdentity | null>(
    null
  );
  const [labKeyRegistered, setLabKeyRegistered] = useState<boolean>(false);
  const [labAuthPolicy, setLabAuthPolicy] =
    useState<LabAuthPolicySummary | null>(null);
  const [labApiKey, setLabApiKey] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    try {
      return window.sessionStorage.getItem("egoshield_lab_api_key_session") ?? "";
    } catch {
      return "";
    }
  });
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

  // Real backend tasks + submissions + receipts state
  const [tasks, setTasks] = useState<PovTask[]>([]);
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [receipts, setReceipts] = useState<SettlementReceipt[]>([]);
  const [storageMode, setStorageMode] = useState<BackendStorageMode | null>(
    null
  );
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  // Inspector Modal + Fair-Exchange approval + Decryption/Export state
  const [inspectedSub, setInspectedSub] = useState<SubmissionRecord | null>(
    null
  );
  const [isApproving, setIsApproving] = useState<boolean>(false);
  const [approveError, setApproveError] = useState<string | null>(null);
  const [settlementBySubId, setSettlementBySubId] = useState<
    Record<string, ApprovalSettlementInfo>
  >({});

  const [isDecrypting, setIsDecrypting] = useState<boolean>(false);
  const [isDownloadingDecrypted, setIsDownloadingDecrypted] =
    useState<boolean>(false);
  const [decryptedBlob, setDecryptedBlob] = useState<Blob | null>(null);
  const [decryptedVideoUrl, setDecryptedVideoUrl] = useState<string | null>(
    null
  );
  const [releasedKeyMeta, setReleasedKeyMeta] =
    useState<ReleasedKeyMetadata | null>(null);
  const [decryptError, setDecryptError] = useState<string | null>(null);
  const [manifestExportedId, setManifestExportedId] = useState<string | null>(
    null
  );
  const videoPlayerRef = useRef<HTMLVideoElement | null>(null);

  const refreshConsoleData = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const [tasksRes, subsRes, receiptsRes] = await Promise.all([
        fetchTasksFromBackend(),
        fetchSubmissionsFromBackend(),
        fetchReceiptsFromBackend(),
      ]);
      setTasks(tasksRes.tasks);
      setSubmissions(subsRes.submissions);
      setReceipts(receiptsRes.receipts);
      setStorageMode(
        subsRes.storageMode === "vercel_blob" ||
          tasksRes.storageMode === "vercel_blob"
          ? "vercel_blob"
          : "local_fallback"
      );
      setInspectedSub((prev) => {
        if (!prev) return null;
        const fresh = subsRes.submissions.find((item) => item.id === prev.id);
        return fresh ?? prev;
      });
    } catch {
      setTasks(loadTasks());
      setSubmissions(loadSubmissions());
      setReceipts(loadReceipts());
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  const ensureLabIdentityRegistered = useCallback(
    async (aliasOverride?: string): Promise<LabOperatorIdentity> => {
      let identity = labIdentity ?? loadStoredLabIdentity();
      if (!identity) {
        identity = await createFreshLabIdentity();
        setLabIdentity(identity);
      }

      const authTimestamp = Date.now();
      const effectiveAlias = (aliasOverride ?? labAlias).trim() || "Robotics Lab";
      const regMsg = buildLabRegisterAuthMessage({
        labKeyId: identity.labKeyId,
        labAlias: effectiveAlias,
        authTimestamp,
      });
      const registrationSignatureBase64 = await signCanonicalPayload(
        regMsg,
        identity.authPrivateKeyJwk
      );

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (labApiKey.trim()) {
        headers["x-egoshield-lab-key"] = labApiKey.trim();
      }

      const res = await fetch("/api/labs/register-key", {
        method: "POST",
        headers,
        body: JSON.stringify({
          labKeyId: identity.labKeyId,
          labAlias: effectiveAlias,
          publicKeyJwk: stripPrivateJwkFields(identity.authPublicKeyJwk),
          authTimestamp,
          registrationSignatureBase64,
        }),
      });

      let regPayload: {
        ok?: boolean;
        error?: string;
        authPolicy?: LabAuthPolicySummary;
      } = {};
      try {
        regPayload = (await res.json()) as {
          ok?: boolean;
          error?: string;
          authPolicy?: LabAuthPolicySummary;
        };
      } catch {
        regPayload = {};
      }

      if (regPayload.authPolicy) {
        setLabAuthPolicy(regPayload.authPolicy);
      }

      if (!res.ok || !regPayload.ok) {
        if (
          res.status === 401 &&
          (regPayload.error?.toLowerCase().includes("x-egoshield-lab-key") ??
            false)
        ) {
          setLabKeyPanelOpen(true);
        }
        throw new Error(
          regPayload.error ||
            `Failed to register Lab ECDSA public key (HTTP ${res.status}).`
        );
      }

      setLabKeyRegistered(true);
      return identity;
    },
    [labIdentity, labAlias, labApiKey]
  );

  const handleRotateLabIdentity = useCallback(async () => {
    const fresh = await createFreshLabIdentity();
    setLabIdentity(fresh);
    setLabKeyRegistered(false);
  }, []);

  useEffect(() => {
    setTasks(loadTasks());
    setSubmissions(loadSubmissions());
    setReceipts(loadReceipts());
    void refreshConsoleData();

    let cancelled = false;
    void (async () => {
      try {
        let identity = loadStoredLabIdentity();
        if (!identity) {
          identity = await createFreshLabIdentity();
        }
        if (!cancelled) {
          setLabIdentity(identity);
        }
        const policyRes = await fetch("/api/labs/register-key", {
          cache: "no-store",
        });
        if (policyRes.ok) {
          const data = (await policyRes.json()) as {
            authPolicy?: LabAuthPolicySummary;
          };
          if (!cancelled && data.authPolicy) {
            setLabAuthPolicy(data.authPolicy);
          }
        }
      } catch {
        // Non-blocking initialization
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [refreshConsoleData]);

  // Revoke decrypted object URL on change or unmount
  useEffect(() => {
    return () => {
      if (decryptedVideoUrl) {
        URL.revokeObjectURL(decryptedVideoUrl);
      }
    };
  }, [decryptedVideoUrl]);

  // Compute real per-bounty escrow budget metrics strictly from actual submissions
  const campaignEscrowMetrics = useMemo(() => {
    return tasks.map((task) => {
      const taskSubs = submissions.filter((sub) => sub.taskId === task.id);
      const unlockedSubs = taskSubs.filter(
        (sub) => sub.status === "settled_privately"
      );
      const pendingSubs = taskSubs.filter(
        (sub) => sub.status === "pending_payout"
      );

      const fundedUsd = task.ratePerMinUsd * task.targetMinutes;
      const paidUsd = unlockedSubs.reduce((sum, sub) => sum + sub.payoutUsd, 0);
      const pendingUsd = pendingSubs.reduce(
        (sum, sub) => sum + sub.payoutUsd,
        0
      );
      const remainingUsd = Math.max(0, fundedUsd - paidUsd);
      const paidPct =
        fundedUsd > 0 ? Math.min(100, (paidUsd / fundedUsd) * 100) : 0;

      return {
        task,
        fundedUsd,
        paidUsd,
        pendingUsd,
        remainingUsd,
        paidPct,
        unlockedCount: unlockedSubs.length,
        pendingCount: pendingSubs.length,
      };
    });
  }, [tasks, submissions]);

  const portfolioTotals = useMemo(() => {
    let totalFundedUsd = 0;
    let totalPaidUsd = 0;
    let totalPendingUsd = 0;
    let totalUnlockedClips = 0;
    let totalPendingClips = 0;

    for (const item of campaignEscrowMetrics) {
      totalFundedUsd += item.fundedUsd;
      totalPaidUsd += item.paidUsd;
      totalPendingUsd += item.pendingUsd;
      totalUnlockedClips += item.unlockedCount;
      totalPendingClips += item.pendingCount;
    }

    return {
      totalFundedUsd,
      totalPaidUsd,
      totalPendingUsd,
      totalRemainingUsd: Math.max(0, totalFundedUsd - totalPaidUsd),
      totalUnlockedClips,
      totalPendingClips,
    };
  }, [campaignEscrowMetrics]);

  // Resolve any known receipt (from current session approval or synced receipts) for the inspected clip
  const inspectedSettlementInfo = useMemo<ApprovalSettlementInfo | null>(() => {
    if (!inspectedSub) return null;
    const cached = settlementBySubId[inspectedSub.id];
    if (cached) return cached;

    const matchedReceipt = receipts.find(
      (r) =>
        (inspectedSub.settlementReceiptId &&
          r.id === inspectedSub.settlementReceiptId) ||
        r.submissionIds.includes(inspectedSub.id)
    );
    if (matchedReceipt) {
      return {
        receipt: matchedReceipt,
        explorerUrl: matchedReceipt.txHash
          ? `https://testnet.bscscan.com/tx/${matchedReceipt.txHash}`
          : undefined,
      };
    }

    return null;
  }, [inspectedSub, settlementBySubId, receipts]);

  const openInspector = (sub: SubmissionRecord) => {
    if (decryptedVideoUrl) {
      URL.revokeObjectURL(decryptedVideoUrl);
    }
    setDecryptedBlob(null);
    setDecryptedVideoUrl(null);
    setReleasedKeyMeta(null);
    setDecryptError(null);
    setIsDecrypting(false);
    setIsDownloadingDecrypted(false);
    setApproveError(null);
    setIsApproving(false);
    setManifestExportedId(null);
    setInspectedSub(sub);
  };

  const closeInspector = () => {
    if (decryptedVideoUrl) {
      URL.revokeObjectURL(decryptedVideoUrl);
    }
    setDecryptedBlob(null);
    setDecryptedVideoUrl(null);
    setReleasedKeyMeta(null);
    setDecryptError(null);
    setIsDecrypting(false);
    setIsDownloadingDecrypted(false);
    setApproveError(null);
    setIsApproving(false);
    setManifestExportedId(null);
    setInspectedSub(null);
  };

  const decryptSubmissionToBlob = async (
    sub: SubmissionRecord
  ): Promise<{ blob: Blob; keyMeta: ReleasedKeyMetadata }> => {
    if (!sub.encryptedClipUrl) {
      throw new Error(
        "Encrypted payload URL is missing for this clip submission."
      );
    }

    const keyResponse = await fetch(
      `/api/clips/${encodeURIComponent(sub.id)}/key`,
      { cache: "no-store" }
    );

    let keyData: ClipKeyReleaseResponse = {};
    try {
      keyData = (await keyResponse.json()) as ClipKeyReleaseResponse;
    } catch {
      keyData = {};
    }

    if (keyResponse.status === 402) {
      throw new Error(
        keyData.error ||
          "Fair-Exchange Lock (HTTP 402): payment has not settled on EgoShieldPool yet. Approve & pay the contributor to unlock the decryption key."
      );
    }

    if (keyResponse.status === 403) {
      throw new Error(
        keyData.error ||
          "On-chain nullifier verification failed on EgoShieldPool (HTTP 403). Key release blocked."
      );
    }

    if (!keyResponse.ok || !keyData.ok || !keyData.wrappedKeyBase64) {
      throw new Error(
        keyData.error ||
          `Server-gated key release failed (HTTP ${keyResponse.status}).`
      );
    }

    const algorithm: "RSA-OAEP-256" | "legacy-raw" =
      keyData.keyWrapAlgorithm === "RSA-OAEP-256"
        ? "RSA-OAEP-256"
        : "legacy-raw";

    const rawAesKeyBase64 =
      algorithm === "RSA-OAEP-256"
        ? await unwrapAesKeyWithLabPrivateKey(keyData.wrappedKeyBase64)
        : keyData.wrappedKeyBase64;

    const clipResponse = await fetch(sub.encryptedClipUrl, {
      cache: "no-store",
    });
    if (!clipResponse.ok) {
      throw new Error(
        `Failed to download encrypted payload (HTTP ${clipResponse.status}).`
      );
    }
    const encryptedBytes = await clipResponse.arrayBuffer();
    const blob = await decryptVideoBlob(
      encryptedBytes,
      keyData.encryptionIvHex || sub.encryptionIvHex,
      rawAesKeyBase64,
      keyData.clipMimeType || sub.clipMimeType || "video/webm"
    );

    return {
      blob,
      keyMeta: {
        algorithm,
        onChainVerified: Boolean(keyData.onChainVerified),
        labKeyFingerprint: keyData.labKeyFingerprint || sub.labKeyFingerprint,
      },
    };
  };

  const ensureDecryptedClip = async (
    sub: SubmissionRecord
  ): Promise<{ blob: Blob; url: string }> => {
    if (
      inspectedSub?.id === sub.id &&
      decryptedBlob &&
      decryptedVideoUrl
    ) {
      return { blob: decryptedBlob, url: decryptedVideoUrl };
    }

    const { blob, keyMeta } = await decryptSubmissionToBlob(sub);

    if (decryptedVideoUrl) {
      URL.revokeObjectURL(decryptedVideoUrl);
    }
    const url = URL.createObjectURL(blob);
    setDecryptedBlob(blob);
    setDecryptedVideoUrl(url);
    setReleasedKeyMeta(keyMeta);
    return { blob, url };
  };

  const handleDecryptPreview = async (sub: SubmissionRecord) => {
    if (
      sub.status !== "settled_privately" ||
      !sub.encryptedClipUrl ||
      isDecrypting ||
      isDownloadingDecrypted
    ) {
      return;
    }

    if (inspectedSub?.id === sub.id && decryptedVideoUrl) {
      const player = videoPlayerRef.current;
      if (player) {
        if (player.ended) {
          player.currentTime = 0;
        }
        void player.play().catch(() => {});
      }
      return;
    }

    setIsDecrypting(true);
    setDecryptError(null);
    try {
      await ensureDecryptedClip(sub);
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

  const handleDownloadDecryptedVideo = async (sub: SubmissionRecord) => {
    if (
      sub.status !== "settled_privately" ||
      !sub.encryptedClipUrl ||
      isDecrypting ||
      isDownloadingDecrypted
    ) {
      return;
    }

    setIsDownloadingDecrypted(true);
    setDecryptError(null);
    try {
      const { blob, url } = await ensureDecryptedClip(sub);
      const ext = getVideoExtension(sub.clipMimeType || blob.type);
      triggerBrowserDownload(url, `egoshield-${sub.id}.${ext}`);
    } catch (err) {
      setDecryptError(
        err instanceof Error
          ? err.message
          : "Failed to decrypt clip for download."
      );
    } finally {
      setIsDownloadingDecrypted(false);
    }
  };

  const handleExportManifest = (sub: SubmissionRecord) => {
    if (sub.status !== "settled_privately") return;

    const manifest = {
      schema: "egoshield.robotics-dataset-item.v1" as const,
      exportedAt: new Date().toISOString(),
      submissionId: sub.id,
      taskId: sub.taskId,
      taskTitle: sub.taskTitle,
      labAlias: sub.labAlias,
      durationSec: sub.durationSec,
      clipMimeType: sub.clipMimeType || "video/webm",
      contentCommitmentSha256: sub.contentCommitmentSha256,
      settlementReceiptId: sub.settlementReceiptId ?? null,
      aiVerification: sub.aiVerification ?? null,
      qa: sub.qa,
      privacyAttestation: {
        faceRedacted: Boolean(sub.privacyChecklist.faceRedactionEnabled),
        audioStripped: Boolean(sub.privacyChecklist.audioStripped),
        exifRemoved: Boolean(sub.privacyChecklist.exifMetadataRemoved),
        zeroContributorIpStored: Boolean(
          sub.nymRouting?.zeroIpStored ||
            sub.nymRouting?.sphinxEchoVerified ||
            sub.privacyChecklist.nymMixnetRouted
        ),
        anomaPayShieldedSettlement: sub.status === "settled_privately",
      },
      nymRouting: sub.nymRouting ?? null,
    };

    const jsonBlob = new Blob([JSON.stringify(manifest, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(jsonBlob);
    triggerBrowserDownload(url, `egoshield-${sub.id}-manifest.json`);
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
    setManifestExportedId(sub.id);
  };

  const handleApproveAndPay = async (sub: SubmissionRecord) => {
    if (sub.status !== "pending_payout" || isApproving) return;

    setIsApproving(true);
    setApproveError(null);

    try {
      const identity = await ensureLabIdentityRegistered(sub.labAlias);
      const authTimestamp = Date.now();
      const authMessage = buildLabApproveAuthMessage({
        submissionId: sub.id,
        labKeyId: identity.labKeyId,
        authTimestamp,
      });
      const labSignatureBase64 = await signCanonicalPayload(
        authMessage,
        identity.authPrivateKeyJwk
      );

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (labApiKey.trim()) {
        headers["x-egoshield-lab-key"] = labApiKey.trim();
      }

      const response = await fetch("/api/labs/approve-clip", {
        method: "POST",
        headers,
        body: JSON.stringify({
          submissionId: sub.id,
          labKeyId: identity.labKeyId,
          authTimestamp,
          labSignatureBase64,
        }),
      });

      let payload: ApproveClipResponse = {};
      try {
        payload = (await response.json()) as ApproveClipResponse;
      } catch {
        payload = {};
      }

      if (!response.ok || !payload.ok) {
        if (
          response.status === 401 &&
          (payload.error?.toLowerCase().includes("x-egoshield-lab-key") ?? false)
        ) {
          setLabKeyPanelOpen(true);
        }
        throw new Error(
          payload.error ||
            `Escrow settlement failed with status HTTP ${response.status}.`
        );
      }

      const receipt = payload.receipt;
      const updatedSub: SubmissionRecord = {
        ...sub,
        ...(payload.submission ?? {}),
        status: "settled_privately",
        settlementReceiptId:
          payload.submission?.settlementReceiptId ??
          receipt?.id ??
          sub.settlementReceiptId,
        labApprovedAt:
          payload.submission?.labApprovedAt ??
          receipt?.settledAt ??
          new Date().toISOString(),
        encryptedClipUrl:
          payload.submission?.encryptedClipUrl ?? sub.encryptedClipUrl,
        wrappedKeyBase64: undefined,
        keyWrapAlgorithm:
          payload.submission?.keyWrapAlgorithm ?? sub.keyWrapAlgorithm,
        labKeyFingerprint:
          payload.submission?.labKeyFingerprint ?? sub.labKeyFingerprint,
        keyEscrowed:
          payload.submission?.keyEscrowed ?? sub.keyEscrowed ?? true,
        aiVerification:
          payload.submission?.aiVerification ?? sub.aiVerification,
        nymRouting: payload.submission?.nymRouting ?? sub.nymRouting,
      };

      const explorerUrl =
        payload.explorerUrl ||
        (receipt?.txHash
          ? `https://testnet.bscscan.com/tx/${receipt.txHash}`
          : undefined);

      if (receipt) {
        const updatedReceipts = addReceipt(receipt);
        setReceipts(updatedReceipts);
        markSubmissionsSettled([updatedSub.id], receipt);
      }

      if (receipt || explorerUrl) {
        setSettlementBySubId((prev) => ({
          ...prev,
          [updatedSub.id]: {
            receipt,
            explorerUrl,
          },
        }));
      }

      setSubmissions((prev) =>
        prev.map((item) => (item.id === updatedSub.id ? updatedSub : item))
      );
      setInspectedSub((prev) =>
        prev && prev.id === updatedSub.id ? updatedSub : prev
      );
    } catch (err) {
      setApproveError(
        err instanceof Error
          ? err.message
          : "Failed to settle payout on EgoShieldPool."
      );
    } finally {
      setIsApproving(false);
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
      let identity: LabOperatorIdentity | null = null;
      try {
        identity = await ensureLabIdentityRegistered(labAlias.trim());
      } catch {
        // If production key is required and not yet entered, keep local identity public key unset
        identity = labIdentity ?? loadStoredLabIdentity();
      }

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
        ...(identity
          ? {
              labKeyId: identity.labKeyId,
              labAuthPublicKeyJwk: stripPrivateJwkFields(
                identity.authPublicKeyJwk
              ),
            }
          : {}),
      });

      setStorageMode(nextMode);
      setCreatedTask(saved);
      setTasks((prev) => [saved, ...prev.filter((t) => t.id !== saved.id)]);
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

        <div className="mt-3 flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-zinc-100 sm:text-3xl">
              Robotics Lab Bounty &amp; Fair-Exchange Console
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-zinc-400">
              Monitor live on-chain escrow budgets on{" "}
              <code className="font-mono text-amber-300">EgoShieldPool</code>,
              verify incoming Gemini AI &amp; Nym Zero-IP proofs, and release
              shielded payouts to unlock AES-256-GCM redacted robotics datasets.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setLabKeyPanelOpen((prev) => !prev)}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl border px-3.5 py-2 font-mono text-xs font-semibold transition ${
                labApiKey.trim()
                  ? "border-emerald-500/45 bg-emerald-500/10 text-emerald-300"
                  : "border-zinc-700 bg-zinc-950 text-zinc-300 hover:border-amber-500/50 hover:text-amber-200"
              }`}
            >
              <Lock className="h-3.5 w-3.5 shrink-0" />
              <span>
                {labApiKey.trim() ? "Operator Key Active" : "Operator Key"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void refreshConsoleData()}
              disabled={isRefreshing}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-2 font-mono text-xs font-semibold text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`}
              />
              <span>Refresh Console</span>
            </button>

            <button
              type="button"
              onClick={() => setCreateFormOpen((prev) => !prev)}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
            >
              <PlusCircle className="h-4 w-4 shrink-0" />
              <span>
                {createFormOpen ? "Hide Bounty Form" : "Create New Bounty"}
              </span>
              {createFormOpen ? (
                <ChevronUp className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Multi-Lab Browser-Local ECDSA Identity & Sandbox Status Notice */}
      <section className="mt-5 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-500/35">
                <ShieldCheck className="h-3 w-3 shrink-0" />
                <span>
                  Device-Local Lab Key:{" "}
                  {labIdentity ? labIdentity.labKeyId : "Initializing..."}
                </span>
              </span>
              {labAuthPolicy?.openSandboxEnrollment !== false ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-amber-200 ring-1 ring-amber-500/35">
                  <ShieldAlert className="h-3 w-3 shrink-0" />
                  <span>Open Multi-Lab Sandbox (Not Production-Locked)</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-cyan-500/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-cyan-200 ring-1 ring-cyan-500/35">
                  <Lock className="h-3 w-3 shrink-0" />
                  <span>Production Lab Auth Enforced</span>
                </span>
              )}
              {labKeyRegistered && (
                <span className="font-mono text-[11px] text-zinc-400">
                  Public JWK registered
                </span>
              )}
            </div>
            <p className="mt-1.5 text-xs text-zinc-400">
              {labAuthPolicy?.openSandboxEnrollment !== false
                ? "Zero signing private keys are stored in the repository. Each Robotics Lab generates its own ECDSA P-256 keypair locally in-browser and registers only its public JWK. Open multi-Lab enrollment is enabled for live testing and is not production-ready until EGOSHIELD_PRODUCTION_LAB_AUTH=true and EGOSHIELD_LAB_API_KEY are configured on the server."
                : "Strict production authentication is active: only Labs authorized with EGOSHIELD_LAB_API_KEY or a pre-provisioned public JWK can register keys or approve payouts."}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleRotateLabIdentity()}
            className="inline-flex min-h-[38px] shrink-0 items-center justify-center rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-[11px] font-semibold text-zinc-300 transition hover:border-amber-500/50 hover:text-amber-200"
          >
            Rotate Lab Key
          </button>
        </div>
      </section>

      {/* Optional Production Lab Operator API Key Drawer (Session-Only Memory) */}
      {labKeyPanelOpen && (
        <section className="mt-5 rounded-2xl border border-amber-500/30 bg-zinc-900/75 p-4">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="min-w-0">
              <p className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
                Production Lab Operator Credential (x-egoshield-lab-key)
              </p>
              <p className="mt-1 text-xs text-zinc-400">
                Optional in interactive demo mode; required whenever the server
                sets <code className="font-mono text-zinc-200">EGOSHIELD_LAB_API_KEY</code>.
                Stored strictly in tab <code className="font-mono text-zinc-200">sessionStorage</code>.
              </p>
            </div>
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <input
                type="password"
                value={labApiKey}
                onChange={(e) => {
                  const val = e.target.value;
                  setLabApiKey(val);
                  try {
                    if (val.trim()) {
                      window.sessionStorage.setItem(
                        "egoshield_lab_api_key_session",
                        val
                      );
                    } else {
                      window.sessionStorage.removeItem(
                        "egoshield_lab_api_key_session"
                      );
                    }
                  } catch {
                    // ignore sessionStorage restrictions
                  }
                }}
                placeholder="Paste server EGOSHIELD_LAB_API_KEY..."
                className="min-h-[40px] w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-500/50 focus:outline-none sm:w-72"
              />
              <button
                type="button"
                onClick={() => setLabKeyPanelOpen(false)}
                className="inline-flex min-h-[40px] shrink-0 items-center justify-center rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs font-semibold text-zinc-200 hover:bg-zinc-800"
              >
                Done
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Compact Collapsible Create Confidential Bounty Panel */}
      {(createFormOpen || createdTask) && (
        <section className="mt-6 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                <PlusCircle className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-zinc-100 sm:text-base">
                  Post a Confidential POV Bounty
                </h2>
                <p className="text-xs text-zinc-400">
                  Anchor a pseudonymous campaign and funded escrow commitment on
                  BSC Testnet without revealing your R&amp;D roadmap.
                </p>
              </div>
            </div>
            {createFormOpen && (
              <button
                type="button"
                onClick={() => setCreateFormOpen(false)}
                className="flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-100"
                aria-label="Collapse create bounty form"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {createdTask && !createFormOpen && (
            <div className="mt-4 flex flex-col justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-300 sm:flex-row sm:items-center">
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
                  >
                    <span>Escrow Tx</span>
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

          {createFormOpen && (
            <form
              onSubmit={handleCreateBounty}
              className="mt-5 space-y-5 border-t border-zinc-800 pt-5"
            >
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
                    onChange={(e) =>
                      setCategory(e.target.value as TaskCategory)
                    }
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
          )}
        </section>
      )}

      {/* Active Confidential Campaigns & Escrow Budgets */}
      <section className="mt-6 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 sm:mt-8 sm:p-6">
        <div className="flex flex-col justify-between gap-4 border-b border-zinc-800 pb-4 lg:flex-row lg:items-center">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
              <Wallet className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-zinc-100">
                Active Confidential Campaigns &amp; Escrow Budgets
              </h2>
              <p className="text-xs text-zinc-400">
                Live escrow accounting derived strictly from funded on-chain
                commitments and real contributor clips.
              </p>
            </div>
          </div>

          {/* Executive Portfolio Summary Pills */}
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/80 px-3 py-1.5 font-mono text-[11px]">
              <span className="text-zinc-500">Funded </span>
              <span className="font-semibold text-zinc-100">
                ${portfolioTotals.totalFundedUsd.toFixed(2)}
              </span>
            </div>
            <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5 font-mono text-[11px]">
              <span className="text-emerald-300/80">Paid </span>
              <span className="font-semibold text-emerald-300">
                ${portfolioTotals.totalPaidUsd.toFixed(2)}
              </span>
            </div>
            <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 font-mono text-[11px]">
              <span className="text-amber-200/80">Pending </span>
              <span className="font-semibold text-amber-200">
                ${portfolioTotals.totalPendingUsd.toFixed(2)}
              </span>
            </div>
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/80 px-3 py-1.5 font-mono text-[11px]">
              <span className="text-zinc-500">Remaining </span>
              <span className="font-semibold text-cyan-200">
                ${portfolioTotals.totalRemainingUsd.toFixed(2)}
              </span>
            </div>
          </div>
        </div>

        {campaignEscrowMetrics.length === 0 ? (
          <div className="py-10 text-center text-sm text-zinc-400">
            No active confidential campaigns found. Create a bounty above to
            fund an escrow pool.
          </div>
        ) : (
          <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
            {campaignEscrowMetrics.map(
              ({
                task,
                fundedUsd,
                paidUsd,
                pendingUsd,
                remainingUsd,
                paidPct,
                unlockedCount,
                pendingCount,
              }) => (
                <article
                  key={task.id}
                  className="flex min-w-0 flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-950/75 p-4 transition hover:border-emerald-500/35"
                >
                  <div className="min-w-0">
                    {/* Top row: Category + Rate */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="rounded-full border border-zinc-700 bg-zinc-900 px-2.5 py-0.5 font-mono text-[10px] font-medium text-zinc-300">
                        {task.category}
                      </span>
                      <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                        ${task.ratePerMinUsd.toFixed(2)}/min
                      </span>
                    </div>

                    {/* Title + Lab Alias + Escrow Tx Link */}
                    <h3 className="mt-3 text-base font-semibold leading-snug text-zinc-100">
                      {task.title}
                    </h3>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                      <p className="font-mono text-[11px] text-zinc-400">
                        {task.labAlias} · {task.targetMinutes}m target
                      </p>
                      {task.escrowTxHash ? (
                        <a
                          href={`https://testnet.bscscan.com/tx/${task.escrowTxHash}`}
                          target="_blank"
                          rel="noreferrer"
                          title={`Verify escrow tx ${task.escrowTxHash}`}
                          className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-200 transition hover:bg-amber-500/20"
                        >
                          <span>Escrow Tx ↗</span>
                        </a>
                      ) : (
                        <span className="font-mono text-[10px] text-zinc-500">
                          Commitment {task.escrowCommitment.slice(0, 10)}…
                        </span>
                      )}
                    </div>

                    {/* Real-Number Financial Breakdown */}
                    <dl className="mt-4 grid grid-cols-2 gap-2.5 rounded-xl border border-zinc-800/90 bg-zinc-900/60 p-3 font-mono text-xs">
                      <div className="min-w-0">
                        <dt className="text-[10px] uppercase tracking-wider text-zinc-500">
                          Funded Escrow Budget
                        </dt>
                        <dd className="mt-0.5 text-sm font-semibold text-zinc-100">
                          ${fundedUsd.toFixed(2)}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-[10px] uppercase tracking-wider text-zinc-500">
                          Paid / Unlocked
                        </dt>
                        <dd className="mt-0.5 text-sm font-semibold text-emerald-300">
                          ${paidUsd.toFixed(2)}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-[10px] uppercase tracking-wider text-zinc-500">
                          Pending Review
                        </dt>
                        <dd className="mt-0.5 text-sm font-semibold text-amber-300">
                          ${pendingUsd.toFixed(2)}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-[10px] uppercase tracking-wider text-zinc-500">
                          Remaining Escrow
                        </dt>
                        <dd className="mt-0.5 text-sm font-semibold text-cyan-200">
                          ${remainingUsd.toFixed(2)}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  {/* Emerald Escrow Utilization Bar + Clip Counts */}
                  <div className="mt-4 border-t border-zinc-800/80 pt-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                      <span className="text-zinc-400">
                        {formatPercent(paidPct)} disbursed
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-emerald-300">
                          {unlockedCount} unlocked
                        </span>
                        <span className="text-zinc-600">·</span>
                        <span className="text-amber-300">
                          {pendingCount} pending
                        </span>
                      </div>
                    </div>
                    <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-zinc-800">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-emerald-400 transition-all duration-300"
                        style={{ width: `${paidPct}%` }}
                      />
                    </div>
                  </div>
                </article>
              )
            )}
          </div>
        )}
      </section>

      {/* Incoming Encrypted Clips Table & Mobile Cards (Pay-to-Unlock Fair Exchange Gate) */}
      <section className="mt-6 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 sm:mt-8 sm:p-6">
        <div className="flex flex-col justify-between gap-3 border-b border-zinc-800 pb-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-400">
              <FileLock2 className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-zinc-100">
                Incoming Encrypted Clips · Fair-Exchange Queue
              </h2>
              <p className="text-xs text-zinc-400">
                Inspect Gemini AI chore proofs and Nym Zero-IP attestations
                before releasing shielded escrow payouts to unlock AES-256-GCM
                decryption keys.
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
              onClick={() => void refreshConsoleData()}
              disabled={isRefreshing}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-[11px] font-semibold text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`}
              />
              <span>Refresh Clips</span>
            </button>

            <span className="font-mono text-xs text-zinc-400">
              {portfolioTotals.totalUnlockedClips} unlocked ·{" "}
              {portfolioTotals.totalPendingClips} locked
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
              {submissions.map((sub) => {
                const isSettled = sub.status === "settled_privately";
                return (
                  <article
                    key={sub.id}
                    className={`min-w-0 rounded-xl border p-4 ${
                      isSettled
                        ? "border-emerald-500/25 bg-zinc-950/75"
                        : "border-amber-500/25 bg-zinc-950/75"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold leading-snug text-zinc-100">
                          {sub.taskTitle}
                        </h3>
                        <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
                          {sub.labAlias} · {sub.durationSec}s · $
                          {sub.payoutUsd.toFixed(2)}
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

                    {/* Fair-Exchange Status Badge */}
                    <div className="mt-2.5">
                      {renderFairExchangeBadge(sub)}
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

                    {/* Touch-friendly Fair-Exchange Action */}
                    <div className="mt-3.5 flex flex-col gap-2 sm:flex-row">
                      {isSettled ? (
                        <button
                          type="button"
                          onClick={() => openInspector(sub)}
                          className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-2 font-mono text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
                        >
                          <Unlock className="h-4 w-4 shrink-0" />
                          <span>Decrypt &amp; Export</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => openInspector(sub)}
                          className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-amber-500/45 bg-amber-500/15 px-3 py-2 font-mono text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25"
                        >
                          <Lock className="h-4 w-4 shrink-0" />
                          <span>Inspect &amp; Unlock</span>
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="mt-4 hidden overflow-x-auto lg:block">
              <table className="w-full min-w-[1120px] text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                    <th className="py-3 pr-4">Task / Lab</th>
                    <th className="py-3 pr-4">Fair-Exchange Status</th>
                    <th className="py-3 pr-4">AI Verification</th>
                    <th className="py-3 pr-4">Nym Mixnet Proof</th>
                    <th className="py-3 pr-4">SHA-256 Commitment</th>
                    <th className="py-3 pr-4">QA &amp; Redaction</th>
                    <th className="py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/80">
                  {submissions.map((sub) => {
                    const isSettled = sub.status === "settled_privately";
                    return (
                      <tr key={sub.id} className="hover:bg-zinc-950/50">
                        <td className="py-3.5 pr-4">
                          <p className="font-medium text-zinc-100">
                            {sub.taskTitle}
                          </p>
                          <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
                            {sub.labAlias} · {sub.durationSec}s · $
                            {sub.payoutUsd.toFixed(2)}
                          </p>
                        </td>
                        <td className="py-3.5 pr-4">
                          {renderFairExchangeBadge(sub)}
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
                        <td className="py-3.5 pr-4 font-mono text-zinc-300">
                          <div>{sub.contentCommitmentSha256.slice(0, 14)}...</div>
                          <div className="mt-0.5 text-[10px] text-zinc-500">
                            {isSettled
                              ? `Key ${sub.encryptionKeyFingerprint}`
                              : "AES Key Escrowed"}
                          </div>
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
                          {isSettled ? (
                            <button
                              type="button"
                              onClick={() => openInspector(sub)}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 font-mono text-[11px] font-semibold text-zinc-950 transition hover:bg-emerald-400"
                            >
                              <Unlock className="h-3.5 w-3.5 shrink-0" />
                              <span>Decrypt &amp; Export</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => openInspector(sub)}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-500/45 bg-amber-500/15 px-3 py-1.5 font-mono text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/25"
                            >
                              <Lock className="h-3.5 w-3.5 shrink-0" />
                              <span>Inspect &amp; Unlock</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Encrypted Payload Inspector & Pay-to-Unlock Fair Exchange Modal (Bottom-sheet on mobile) */}
      {inspectedSub && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-2xl border border-zinc-800 bg-zinc-950 p-4 shadow-2xl sm:rounded-2xl sm:p-6">
            <div className="flex items-start justify-between gap-3 border-b border-zinc-800 pb-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 font-mono text-xs text-emerald-400">
                    <ShieldCheck className="h-4 w-4 shrink-0" />
                    <span>Fair-Exchange Inspector &amp; Dataset Export</span>
                  </span>
                  {renderFairExchangeBadge(inspectedSub)}
                </div>
                <h3 className="mt-1.5 text-base font-semibold text-zinc-100 sm:text-lg">
                  {inspectedSub.taskTitle}
                </h3>
                <p className="mt-0.5 font-mono text-[11px] text-zinc-400">
                  {inspectedSub.labAlias} · {inspectedSub.durationSec}s · Escrow
                  Payout ${inspectedSub.payoutUsd.toFixed(2)} (
                  {inspectedSub.payoutBnbEstimate.toFixed(5)} tBNB)
                </p>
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
                      <dd
                        className="mt-0.5 truncate text-zinc-300"
                        title={inspectedSub.nymRouting.mixnetAddress}
                      >
                        {inspectedSub.nymRouting.mixnetAddress}
                      </dd>
                    </div>
                  </>
                )}
              </dl>
            </div>

            {/* Cryptographic Commitment & QA Metadata */}
            <dl className="mt-4 space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 font-mono text-xs">
              <div className="flex flex-col gap-1 sm:flex-row sm:justify-between sm:gap-4">
                <dt className="shrink-0 text-zinc-500">Submission ID</dt>
                <dd className="min-w-0 break-all text-zinc-200 sm:text-right">
                  {inspectedSub.id}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-2 sm:gap-4">
                <dt className="shrink-0 text-zinc-500">Fair-Exchange Status</dt>
                <dd
                  className={`min-w-0 break-all font-semibold ${
                    inspectedSub.status === "settled_privately"
                      ? "text-emerald-400"
                      : "text-amber-300"
                  }`}
                >
                  {inspectedSub.status === "settled_privately"
                    ? "settled_privately (Unlocked)"
                    : "pending_payout (Escrow Locked)"}
                </dd>
              </div>
              {inspectedSub.settlementReceiptId && (
                <div className="flex flex-col gap-1 sm:flex-row sm:justify-between sm:gap-4">
                  <dt className="shrink-0 text-zinc-500">
                    Settlement Receipt ID
                  </dt>
                  <dd className="min-w-0 break-all text-emerald-300 sm:text-right">
                    {inspectedSub.settlementReceiptId}
                  </dd>
                </div>
              )}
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
                    {inspectedSub.status === "settled_privately"
                      ? inspectedSub.encryptionKeyFingerprint
                      : `${inspectedSub.encryptionKeyFingerprint.slice(0, 6)}•••••••• (Locked)`}
                  </dd>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800 pt-3">
                <dt className="shrink-0 text-zinc-500">Key Custody Scheme</dt>
                <dd className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                    <ShieldCheck className="h-3 w-3 shrink-0" />
                    <span>
                      RSA-OAEP-256 Asymmetric Key Wrap · Server-Gated Fair
                      Exchange
                    </span>
                  </span>
                  {(inspectedSub.labKeyFingerprint ||
                    releasedKeyMeta?.labKeyFingerprint) && (
                    <span className="rounded-full border border-zinc-700 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-300">
                      Lab PubKey{" "}
                      {inspectedSub.labKeyFingerprint ||
                        releasedKeyMeta?.labKeyFingerprint}
                    </span>
                  )}
                </dd>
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

            {/* Pay-to-Unlock Fair-Exchange Gate */}
            {inspectedSub.status === "pending_payout" ? (
              <div className="mt-4 space-y-4 rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 sm:p-5">
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-500/40 bg-amber-500/15 text-amber-300">
                    <Lock className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="font-mono text-xs font-bold uppercase tracking-wider text-amber-200">
                      Fair-Exchange Lock · Payment Required to Decrypt
                    </h4>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-200">
                      Decryption key is locked until payout settles on{" "}
                      <code className="font-mono text-amber-300">
                        EgoShieldPool
                      </code>
                      . Review the Gemini AI Chore Verification verdict,
                      hand-motion score, and Nym Zero-IP proof above—then
                      release{" "}
                      <strong className="font-mono text-amber-200">
                        ${inspectedSub.payoutUsd.toFixed(2)}
                      </strong>{" "}
                      from escrow to unlock the full redacted video.
                    </p>
                  </div>
                </div>

                {approveError && (
                  <div className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-500/15 p-3 text-xs text-red-200">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-300" />
                    <span className="min-w-0 break-words">{approveError}</span>
                  </div>
                )}

                <button
                  type="button"
                  disabled={isApproving}
                  onClick={() => void handleApproveAndPay(inspectedSub)}
                  className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-3 text-sm font-bold text-zinc-950 shadow-lg shadow-emerald-950/40 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isApproving ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Settling on EgoShieldPool...</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="h-4 w-4 shrink-0" />
                      <span>
                        Approve &amp; Pay Contributor Privately ($
                        {inspectedSub.payoutUsd.toFixed(2)})
                      </span>
                    </>
                  )}
                </button>
              </div>
            ) : (
              <div className="mt-4 space-y-4">
                {/* Green On-Chain Settlement Confirmation Banner */}
                <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-4">
                  <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      <div className="min-w-0">
                        <p className="font-mono text-xs font-semibold text-emerald-200">
                          Shielded Payout Settled · Decryption Key Unlocked
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] text-emerald-300/80 break-all">
                          {inspectedSettlementInfo?.receipt?.txHash
                            ? `Tx ${inspectedSettlementInfo.receipt.txHash.slice(0, 14)}…${inspectedSettlementInfo.receipt.txHash.slice(-8)}`
                            : inspectedSub.settlementReceiptId
                              ? `Receipt ${inspectedSub.settlementReceiptId}`
                              : "Verified on EgoShieldPool (BSC Testnet)"}
                        </p>
                      </div>
                    </div>

                    {inspectedSettlementInfo?.explorerUrl && (
                      <a
                        href={inspectedSettlementInfo.explorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-lg border border-emerald-400/45 bg-emerald-500/20 px-3 py-1.5 font-mono text-[11px] font-semibold text-emerald-100 transition hover:bg-emerald-500/30"
                      >
                        <span>View Settlement Tx on BscScan ↗</span>
                      </a>
                    )}
                  </div>
                </div>

                {/* Unlocked AES-256-GCM Decryption & Robotics Dataset Export */}
                <div className="space-y-4 rounded-xl border border-emerald-500/30 bg-zinc-900/70 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-emerald-300">
                          <Unlock className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            AES-256-GCM Decryption &amp; Robotics Dataset Export
                          </span>
                        </h4>
                        <span className="inline-flex items-center gap-1 rounded-full border border-cyan-500/35 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
                          <Lock className="h-2.5 w-2.5 shrink-0" />
                          <span>
                            RSA-OAEP-256 Asymmetric Key Wrap · Server-Gated Fair
                            Exchange
                          </span>
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-zinc-400">
                        Fetch the settlement-gated wrapped key from{" "}
                        <code className="font-mono text-emerald-300">
                          /api/clips/[id]/key
                        </code>
                        , unwrap it with the Lab&apos;s RSA-OAEP-256 private key
                        in-browser, verify the face-redacted footage, and export
                        VLA/LeRobot-ready training files.
                      </p>
                    </div>
                  </div>

                  {/* Primary Action Grid */}
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {/* 1. Unwrap Key & Play Decrypted Video */}
                    <button
                      type="button"
                      disabled={
                        isDecrypting ||
                        isDownloadingDecrypted ||
                        !inspectedSub.encryptedClipUrl
                      }
                      onClick={() => void handleDecryptPreview(inspectedSub)}
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isDecrypting ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                          <span>Unwrapping RSA-OAEP &amp; Decrypting...</span>
                        </>
                      ) : (
                        <>
                          <Play className="h-4 w-4 shrink-0" />
                          <span>
                            {decryptedVideoUrl
                              ? "Replay Decrypted Video"
                              : "Unwrap Key & Play Decrypted Video"}
                          </span>
                        </>
                      )}
                    </button>

                    {/* 2. Download Decrypted Video (.webm / .mp4) */}
                    <button
                      type="button"
                      disabled={
                        isDecrypting ||
                        isDownloadingDecrypted ||
                        !inspectedSub.encryptedClipUrl
                      }
                      onClick={() =>
                        void handleDownloadDecryptedVideo(inspectedSub)
                      }
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2.5 font-mono text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isDownloadingDecrypted ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                          <span>Preparing Clean Video...</span>
                        </>
                      ) : (
                        <>
                          <Download className="h-4 w-4 shrink-0" />
                          <span>
                            Download Decrypted Video (.
                            {getVideoExtension(inspectedSub.clipMimeType)})
                          </span>
                        </>
                      )}
                    </button>

                    {/* 3. Export Robotics Training Manifest (.json) */}
                    <button
                      type="button"
                      onClick={() => handleExportManifest(inspectedSub)}
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-4 py-2.5 font-mono text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/20"
                    >
                      <FileJson className="h-4 w-4 shrink-0" />
                      <span>
                        {manifestExportedId === inspectedSub.id
                          ? "Manifest Exported (.json) ✓"
                          : "Export Robotics Training Manifest (.json)"}
                      </span>
                    </button>

                    {/* 4. Download Raw .enc Ciphertext */}
                    {inspectedSub.encryptedClipUrl ? (
                      <a
                        href={inspectedSub.encryptedClipUrl}
                        download={`${inspectedSub.id}.enc`}
                        className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-2.5 font-mono text-xs font-semibold text-zinc-200 transition hover:border-amber-500/50 hover:text-amber-200"
                      >
                        <Download className="h-4 w-4 shrink-0" />
                        <span>Download Raw .enc Ciphertext</span>
                      </a>
                    ) : (
                      <div className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950/60 px-4 py-2.5 font-mono text-[11px] text-zinc-500">
                        Raw .enc URL unavailable
                      </div>
                    )}
                  </div>

                  {!inspectedSub.encryptedClipUrl && (
                    <p className="font-mono text-[11px] text-zinc-500">
                      Encrypted clip blob URL is not attached to this record.
                    </p>
                  )}

                  {decryptError && (
                    <div className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-500/10 p-2.5 text-xs text-red-300">
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                      <span className="min-w-0 break-words">{decryptError}</span>
                    </div>
                  )}

                  {decryptedVideoUrl && (
                    <div className="space-y-2 pt-1">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-emerald-300">
                        <span className="inline-flex items-center gap-1.5">
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            Decrypted In-Browser (
                            {releasedKeyMeta?.algorithm === "RSA-OAEP-256"
                              ? "RSA-OAEP-256 Unwrapped"
                              : "Legacy Key"}
                            {releasedKeyMeta?.onChainVerified
                              ? " · On-Chain Verified"
                              : ""}
                            {" · Face-Redacted · Audio-Free"})
                          </span>
                        </span>
                        <span className="text-zinc-500">
                          {inspectedSub.clipMimeType || "video/webm"}
                          {decryptedBlob
                            ? ` · ${formatBytes(decryptedBlob.size)}`
                            : ""}
                        </span>
                      </div>
                      <div className="overflow-hidden rounded-xl border border-emerald-500/30 bg-black">
                        <video
                          ref={videoPlayerRef}
                          src={decryptedVideoUrl}
                          controls
                          playsInline
                          className="aspect-video w-full"
                        />
                      </div>
                    </div>
                  )}
                </div>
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
