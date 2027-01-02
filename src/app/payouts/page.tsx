"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileKey2,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Zap,
} from "lucide-react";
import {
  EGOSHIELD_POOL_ADDRESS,
  EGOSHIELD_POOL_CHAIN_ID,
} from "@/lib/egoshield-contract";
import {
  BNB_USD_RATE,
  addReceipt,
  addWithdrawalLocal,
  fetchOnChainPoolStats,
  fetchReceiptsFromBackend,
  fetchSubmissionsFromBackend,
  fetchWithdrawalsFromBackend,
  loadKeyring,
  loadReceipts,
  loadSubmissions,
  loadWithdrawals,
  markSubmissionsSettled,
  saveKeyring,
} from "@/lib/store";
import {
  BSC_TESTNET_CONFIG,
  ensureKeyringAuthKeys,
  exportEncryptedKeyringBackup,
  fetchRelayerStatus,
  generateShieldedKeyring,
  isValidPayAddress,
  restoreEncryptedKeyringBackup,
  settleSubmissionsPrivately,
  withdrawShieldedBalanceToWallet,
  type RelayerStatus,
} from "@/lib/privacy-wallet";
import type {
  OnChainPoolStats,
  SettlementReceipt,
  ShieldedKeyring,
  SubmissionRecord,
  WithdrawalRecord,
} from "@/types/egoshield";
import AnomaVerifier from "@/components/AnomaVerifier";
import NymAuditPanel from "@/components/NymAuditPanel";

const DEFAULT_PRIVACY_PROTOCOL = "Nym + AnomaPay" as const;
const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;
const MAX_TESTNET_CASHOUT_BNB = 0.005;

type BackupPanelMode = "none" | "export" | "restore";

function truncateHash(hash: string, start = 10, end = 8): string {
  if (hash.length <= start + end + 3) return hash;
  return `${hash.slice(0, start)}...${hash.slice(-end)}`;
}

function shortenAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function normalizeBytes32(value: string): string {
  return value.trim().toLowerCase().replace(/^0x/, "");
}

function receiptModeLabel(receipt: SettlementReceipt): string {
  if (receipt.settlementMode === "relayer" || receipt.isLiveTestnetTx) {
    return "Live BSC Testnet (AnomaPay Gasless)";
  }
  return "Unconfirmed Settlement";
}

function mergeSubmissions(
  localSubs: SubmissionRecord[],
  remoteSubs: SubmissionRecord[]
): SubmissionRecord[] {
  const byId = new Map<string, SubmissionRecord>();
  for (const sub of localSubs) {
    byId.set(sub.id, sub);
  }
  for (const remote of remoteSubs) {
    const existing = byId.get(remote.id);
    if (!existing) {
      byId.set(remote.id, remote);
    } else {
      const settled =
        existing.status === "settled_privately" ||
        remote.status === "settled_privately";
      byId.set(remote.id, {
        ...existing,
        ...remote,
        status: settled ? "settled_privately" : "pending_payout",
        settlementReceiptId:
          remote.settlementReceiptId ?? existing.settlementReceiptId,
        encryptedClipUrl: remote.encryptedClipUrl ?? existing.encryptedClipUrl,
        wrappedKeyBase64: remote.wrappedKeyBase64 ?? existing.wrappedKeyBase64,
        aiVerification: remote.aiVerification ?? existing.aiVerification,
      });
    }
  }
  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

function isRedactedPayAddress(address: unknown): boolean {
  if (typeof address !== "string") return true;
  const trimmed = address.trim();
  if (!trimmed) return true;
  return (
    trimmed.includes("...") ||
    trimmed.includes("…") ||
    trimmed.toLowerCase().includes("redacted")
  );
}

function mergeReceipts(
  localReceipts: SettlementReceipt[],
  remoteReceipts: SettlementReceipt[]
): SettlementReceipt[] {
  const byId = new Map<string, SettlementReceipt>();
  for (const receipt of localReceipts) {
    byId.set(receipt.id, receipt);
  }
  for (const receipt of remoteReceipts) {
    const existing = byId.get(receipt.id);
    byId.set(receipt.id, {
      ...existing,
      ...receipt,
      recipientPayAddress: !isRedactedPayAddress(receipt.recipientPayAddress)
        ? receipt.recipientPayAddress
        : existing && !isRedactedPayAddress(existing.recipientPayAddress)
          ? existing.recipientPayAddress
          : receipt.recipientPayAddress,
    });
  }
  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.settledAt).getTime() - new Date(a.settledAt).getTime()
  );
}

function mergeWithdrawals(
  localWithdrawals: WithdrawalRecord[],
  remoteWithdrawals: WithdrawalRecord[]
): WithdrawalRecord[] {
  const byId = new Map<string, WithdrawalRecord>();
  for (const item of localWithdrawals) {
    byId.set(item.id, item);
  }
  for (const item of remoteWithdrawals) {
    byId.set(item.id, item);
  }
  return Array.from(byId.values()).sort(
    (a, b) =>
      new Date(b.withdrawnAt).getTime() - new Date(a.withdrawnAt).getTime()
  );
}

export default function PayoutsPage() {
  const [keyring, setKeyring] = useState<ShieldedKeyring | null>(null);
  const [showKeys, setShowKeys] = useState<boolean>(false);
  const [copiedKey, setCopiedKey] = useState<boolean>(false);
  const [generatingKeyring, setGeneratingKeyring] = useState<boolean>(false);

  // Collapsible Advanced Privacy & Wallet Controls
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(false);

  // Cash-Out tBNB Drawer state
  const [cashOutOpen, setCashOutOpen] = useState<boolean>(false);
  const [cashOutAddress, setCashOutAddress] = useState<string>("");
  const [cashingOut, setCashingOut] = useState<boolean>(false);
  const [cashOutError, setCashOutError] = useState<string | null>(null);
  const [latestWithdrawal, setLatestWithdrawal] =
    useState<WithdrawalRecord | null>(null);

  // Encrypted AnomaPay Keyring Export & Restore UI state
  const [backupMode, setBackupMode] = useState<BackupPanelMode>("none");
  const [exportPassphrase, setExportPassphrase] = useState<string>("");
  const [exportingBackup, setExportingBackup] = useState<boolean>(false);
  const [restorePassphrase, setRestorePassphrase] = useState<string>("");
  const [restoreFileName, setRestoreFileName] = useState<string | null>(null);
  const [restoreFileJson, setRestoreFileJson] = useState<string>("");
  const [restoringBackup, setRestoringBackup] = useState<boolean>(false);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const restoreFileInputRef = useRef<HTMLInputElement | null>(null);

  const [relayerStatus, setRelayerStatus] = useState<RelayerStatus | null>(
    null
  );
  const [poolStats, setPoolStats] = useState<OnChainPoolStats | null>(null);
  const [refreshingPool, setRefreshingPool] = useState<boolean>(false);

  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [receipts, setReceipts] = useState<SettlementReceipt[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>([]);
  const [settling, setSettling] = useState<boolean>(false);
  const [settleError, setSettleError] = useState<string | null>(null);
  const [settleSuccessId, setSettleSuccessId] = useState<string | null>(null);

  const refreshLiveOnChainAndReceipts = useCallback(
    async (activeKeyring?: ShieldedKeyring | null) => {
      const effectiveKeyring = activeKeyring ?? keyring;
      setRefreshingPool(true);
      try {
        const [statsRes, receiptsRes, withdrawalsRes] =
          await Promise.allSettled([
            fetchOnChainPoolStats(),
            fetchReceiptsFromBackend(effectiveKeyring),
            fetchWithdrawalsFromBackend(effectiveKeyring),
          ]);

        if (statsRes.status === "fulfilled") {
          setPoolStats(statsRes.value);
        }
        if (receiptsRes.status === "fulfilled") {
          setReceipts((prev) =>
            mergeReceipts(prev, receiptsRes.value.receipts)
          );
        }
        if (withdrawalsRes.status === "fulfilled") {
          setWithdrawals((prev) =>
            mergeWithdrawals(prev, withdrawalsRes.value.withdrawals)
          );
        }
      } finally {
        setRefreshingPool(false);
      }
    },
    [keyring]
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setGeneratingKeyring(true);
      try {
        const existingKeyring = loadKeyring();
        const baseKeyring = existingKeyring ?? (await generateShieldedKeyring());
        const upgraded = await ensureKeyringAuthKeys(baseKeyring);
        saveKeyring(upgraded);
        if (!cancelled) {
          setKeyring(upgraded);
        }
      } catch (err) {
        if (!cancelled) {
          setBackupError(
            err instanceof Error
              ? err.message
              : "Failed to initialize AnomaPay shielded keyring."
          );
        }
      } finally {
        if (!cancelled) {
          setGeneratingKeyring(false);
        }
      }
    })();

    setSubmissions(loadSubmissions());
    setReceipts(loadReceipts());
    setWithdrawals(loadWithdrawals());

    void fetchSubmissionsFromBackend()
      .then(({ submissions: remoteSubs }) => {
        setSubmissions((prev) => mergeSubmissions(prev, remoteSubs));
      })
      .catch(() => {
        // Keep local cache when backend is unreachable
      });

    void fetchRelayerStatus().then((status) => {
      setRelayerStatus(status);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!keyring) return;
    void refreshLiveOnChainAndReceipts(keyring);
  }, [keyring, refreshLiveOnChainAndReceipts]);

  // Pending Clips Math (scoped to this contributor's PayAddress)
  const pendingSubmissions = useMemo(
    () =>
      submissions.filter(
        (s) =>
          s.status === "pending_payout" &&
          (!keyring ||
            !s.contributorPayAddress ||
            s.contributorPayAddress === keyring.payAddress)
      ),
    [submissions, keyring]
  );

  const totalPendingUsd = useMemo(
    () => pendingSubmissions.reduce((sum, s) => sum + s.payoutUsd, 0),
    [pendingSubmissions]
  );

  const totalPendingBnb = useMemo(
    () =>
      pendingSubmissions.reduce(
        (sum, s) => sum + (s.payoutBnbEstimate || s.payoutUsd / BNB_USD_RATE),
        0
      ),
    [pendingSubmissions]
  );

  const ownedReceipts = useMemo(
    () =>
      keyring
        ? receipts.filter((r) => r.recipientPayAddress === keyring.payAddress)
        : receipts,
    [receipts, keyring]
  );

  // Real Shielded Balance Math (Settled Receipts − Real Withdrawals)
  const totalSettledUsd = useMemo(
    () => ownedReceipts.reduce((sum, r) => sum + r.totalAmountUsd, 0),
    [ownedReceipts]
  );

  const totalSettledBnb = useMemo(
    () => ownedReceipts.reduce((sum, r) => sum + r.totalAmountBnb, 0),
    [ownedReceipts]
  );

  const totalWithdrawnUsd = useMemo(
    () => withdrawals.reduce((sum, w) => sum + w.amountUsd, 0),
    [withdrawals]
  );

  const totalWithdrawnBnb = useMemo(
    () => withdrawals.reduce((sum, w) => sum + w.amountBnb, 0),
    [withdrawals]
  );

  const availableShieldedUsd = useMemo(
    () => Math.max(0, totalSettledUsd - totalWithdrawnUsd),
    [totalSettledUsd, totalWithdrawnUsd]
  );

  const availableShieldedBnb = useMemo(
    () => Math.max(0, totalSettledBnb - totalWithdrawnBnb),
    [totalSettledBnb, totalWithdrawnBnb]
  );

  const cashOutAmountBnb = useMemo(() => {
    if (availableShieldedBnb <= 0.0000001) return 0;
    return Number(
      Math.min(MAX_TESTNET_CASHOUT_BNB, availableShieldedBnb).toFixed(6)
    );
  }, [availableShieldedBnb]);

  const cashOutAmountUsd = useMemo(() => {
    if (availableShieldedBnb <= 0.0000001 || cashOutAmountBnb <= 0) return 0;
    const ratio = Math.min(1, cashOutAmountBnb / availableShieldedBnb);
    return Number((availableShieldedUsd * ratio).toFixed(2));
  }, [availableShieldedBnb, availableShieldedUsd, cashOutAmountBnb]);

  const unwithdrawnReceiptIds = useMemo(() => {
    const spentReceiptIds = new Set<string>();
    for (const w of withdrawals) {
      for (const id of w.receiptIds) {
        spentReceiptIds.add(id);
      }
    }
    return ownedReceipts
      .map((r) => r.id)
      .filter((id) => !spentReceiptIds.has(id));
  }, [ownedReceipts, withdrawals]);

  const onChainNullifierSet = useMemo(() => {
    const set = new Set<string>();
    if (poolStats?.recentSettlements) {
      for (const entry of poolStats.recentSettlements) {
        set.add(normalizeBytes32(entry.nullifierHash));
      }
    }
    return set;
  }, [poolStats]);

  const activePoolAddress =
    poolStats?.contractAddress ||
    relayerStatus?.contractAddress ||
    EGOSHIELD_POOL_ADDRESS;

  const isCashOutAddressValid = EVM_ADDRESS_REGEX.test(cashOutAddress.trim());
  const canSendCashOut =
    availableShieldedBnb > 0.0000001 &&
    unwithdrawnReceiptIds.length > 0 &&
    isCashOutAddressValid &&
    Boolean(keyring) &&
    !cashingOut;

  const handleRegenerateKeyring = async () => {
    setGeneratingKeyring(true);
    setBackupError(null);
    setBackupNotice(null);
    try {
      const fresh = await ensureKeyringAuthKeys(
        await generateShieldedKeyring()
      );
      saveKeyring(fresh);
      setKeyring(fresh);
    } catch (err) {
      setBackupError(
        err instanceof Error
          ? err.message
          : "Failed to generate AnomaPay shielded keyring."
      );
    } finally {
      setGeneratingKeyring(false);
    }
  };

  const handleCopyPayAddress = async () => {
    if (!keyring) return;
    try {
      await navigator.clipboard.writeText(keyring.payAddress);
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const toggleBackupPanel = (mode: Exclude<BackupPanelMode, "none">) => {
    setBackupError(null);
    setBackupNotice(null);
    setBackupMode((prev) => (prev === mode ? "none" : mode));
  };

  const handleExportEncryptedBackup = async () => {
    if (!keyring) return;
    setBackupError(null);
    setBackupNotice(null);

    if (exportPassphrase.length < 6) {
      setBackupError(
        "Passphrase must be at least 6 characters to encrypt your keyring."
      );
      return;
    }

    setExportingBackup(true);
    try {
      const backup = await exportEncryptedKeyringBackup(
        keyring,
        exportPassphrase
      );
      const blob = new Blob([JSON.stringify(backup, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "egoshield-anomapay-keyring-backup.json";
      link.click();
      URL.revokeObjectURL(url);

      setExportPassphrase("");
      setBackupNotice(
        "Encrypted backup downloaded (egoshield-anomapay-keyring-backup.json · PBKDF2-SHA256 + AES-256-GCM)."
      );
    } catch (err) {
      setBackupError(
        err instanceof Error
          ? err.message
          : "Failed to encrypt AnomaPay keyring backup."
      );
    } finally {
      setExportingBackup(false);
    }
  };

  const handleRestoreFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBackupError(null);
    setBackupNotice(null);
    try {
      const text = await file.text();
      setRestoreFileName(file.name);
      setRestoreFileJson(text);
    } catch {
      setBackupError("Could not read the selected JSON backup file.");
    } finally {
      e.target.value = "";
    }
  };

  const handleRestoreEncryptedBackup = async () => {
    setBackupError(null);
    setBackupNotice(null);

    if (!restoreFileJson.trim()) {
      setBackupError(
        "Select an egoshield-anomapay-keyring-backup.json file first."
      );
      return;
    }
    if (restorePassphrase.length < 6) {
      setBackupError(
        "Enter the backup passphrase (minimum 6 characters) to decrypt your keyring."
      );
      return;
    }

    setRestoringBackup(true);
    try {
      const restored = await ensureKeyringAuthKeys(
        await restoreEncryptedKeyringBackup(restoreFileJson, restorePassphrase)
      );
      saveKeyring(restored);
      setKeyring(restored);
      setRestorePassphrase("");
      setRestoreFileJson("");
      setRestoreFileName(null);
      setBackupMode("none");
      setBackupNotice(
        `AnomaPay keyring restored! Active PayAddress: ${truncateHash(
          restored.payAddress,
          12,
          8
        )}`
      );
    } catch (err) {
      setBackupError(
        err instanceof Error
          ? err.message
          : "Decryption failed. Verify your backup JSON and passphrase."
      );
    } finally {
      setRestoringBackup(false);
    }
  };

  const handleSettlePrivately = async () => {
    if (!keyring || !isValidPayAddress(keyring.payAddress)) {
      setSettleError("Generate or restore a valid shielded PayAddress first.");
      return;
    }
    if (pendingSubmissions.length === 0) {
      setSettleError("No pending POV submissions available to settle.");
      return;
    }

    setSettleError(null);
    setSettleSuccessId(null);
    setSettling(true);
    try {
      const activeKeyring = await ensureKeyringAuthKeys(keyring);
      if (activeKeyring !== keyring) {
        saveKeyring(activeKeyring);
        setKeyring(activeKeyring);
      }

      const receipt = await settleSubmissionsPrivately({
        submissions: pendingSubmissions,
        keyring: activeKeyring,
        protocol: DEFAULT_PRIVACY_PROTOCOL,
      });

      const settledIds =
        receipt.submissionIds.length > 0
          ? receipt.submissionIds
          : pendingSubmissions.map((s) => s.id);
      const updatedSubs = markSubmissionsSettled(settledIds, receipt);
      setSubmissions(updatedSubs);
      setSettleSuccessId(receipt.id);

      const updatedReceipts = addReceipt(receipt);
      setReceipts((prev) => mergeReceipts(prev, updatedReceipts));

      // Immediately refresh live EgoShieldPool counters & nullifier state
      void refreshLiveOnChainAndReceipts(activeKeyring);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Shielded settlement failed.";
      setSettleError(msg);
    } finally {
      setSettling(false);
    }
  };

  const handleCashOutRealBnb = async () => {
    setCashOutError(null);
    const recipient = cashOutAddress.trim();

    if (!keyring) {
      setCashOutError("Shielded PayAddress is still initializing.");
      return;
    }
    if (availableShieldedBnb <= 0.0000001 || unwithdrawnReceiptIds.length === 0) {
      setCashOutError(
        "No available Shielded Balance yet. Claim verified clips first."
      );
      return;
    }
    if (!EVM_ADDRESS_REGEX.test(recipient)) {
      setCashOutError(
        "Enter a valid BSC Testnet wallet address starting with 0x (42 characters)."
      );
      return;
    }

    setCashingOut(true);
    try {
      const activeKeyring = await ensureKeyringAuthKeys(keyring);
      if (activeKeyring !== keyring) {
        saveKeyring(activeKeyring);
        setKeyring(activeKeyring);
      }

      const record = await withdrawShieldedBalanceToWallet({
        recipientWalletAddress: recipient,
        keyring: activeKeyring,
        receiptIds: unwithdrawnReceiptIds,
      });

      const updatedLocal = addWithdrawalLocal(record);
      setWithdrawals((prev) => mergeWithdrawals(prev, updatedLocal));
      setLatestWithdrawal(record);
      setCashOutOpen(false);
      setCashOutAddress("");

      // Sync latest backend withdrawal & relayer status
      void fetchRelayerStatus().then(setRelayerStatus);
      void refreshLiveOnChainAndReceipts(activeKeyring);
    } catch (err) {
      setCashOutError(
        err instanceof Error
          ? err.message
          : "Could not complete tBNB withdrawal."
      );
    } finally {
      setCashingOut(false);
    }
  };

  const handleDownloadAuditProof = (receipt: SettlementReceipt) => {
    const payload = {
      schema: "egoshield.selective-disclosure.v1",
      generatedAt: new Date().toISOString(),
      receipt,
      note: "Private selective disclosure proof for contributor tax/compliance verification. Public BscScan observers only see EgoShieldPool poolCommitment and nullifierHash.",
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `egoshield-audit-proof-${receipt.id}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mx-auto max-w-7xl px-3 py-6 pb-10 sm:px-6 sm:py-10 lg:px-8">
      {/* Consumer Earnings Header */}
      <div className="flex flex-col justify-between gap-3 border-b border-zinc-800 pb-6 sm:flex-row sm:items-end sm:pb-7">
        <div className="min-w-0">
          <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 font-mono text-[11px] text-emerald-300 sm:text-xs">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              AnomaPay Shielded Balance · BNB Smart Chain Testnet
            </span>
          </div>
          <h1 className="mt-3 text-2xl font-bold tracking-tight text-zinc-50 sm:text-3xl">
            Your Private Earnings &amp; Cash-Out
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-zinc-400">
            Claim verified chore clips into your shielded balance with zero gas
            needed, then withdraw tBNB to any BSC Testnet wallet whenever
            you want.
          </p>
        </div>

        <Link
          href="/tasks"
          className="inline-flex min-h-[44px] w-full shrink-0 items-center justify-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/80 px-4 py-2 text-xs font-semibold text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300 sm:w-auto"
        >
          <Camera className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>Record More Clips</span>
        </Link>
      </div>

      {/* Top 2 Consumer Cards: Shielded Balance + Ready to Claim */}
      <div className="mt-6 grid gap-5 lg:grid-cols-2">
        {/* Card 1: Your Shielded Balance (Emerald Cash-App Hero Card) */}
        <section className="flex min-w-0 flex-col justify-between rounded-2xl border border-emerald-500/35 bg-gradient-to-br from-emerald-500/12 via-zinc-900/90 to-zinc-950 p-5 shadow-xl shadow-emerald-950/25 sm:p-6">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-3 py-1 font-mono text-[11px] font-semibold text-emerald-200">
                <Lock className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                <span>Your Shielded Balance</span>
              </span>

              <span className="font-mono text-[11px] text-emerald-300/90">
                {totalWithdrawnBnb > 0
                  ? `${totalWithdrawnBnb.toFixed(5)} tBNB cashed out`
                  : "AnomaPay Private"}
              </span>
            </div>

            <div className="mt-5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <p className="font-mono text-4xl font-bold tracking-tight text-zinc-50 sm:text-5xl">
                ${availableShieldedUsd.toFixed(2)}
              </p>
              <p className="font-mono text-base font-semibold text-emerald-300 sm:text-lg">
                {availableShieldedBnb.toFixed(5)} tBNB
              </p>
            </div>

            <p className="mt-2.5 text-sm leading-relaxed text-zinc-300">
              Your private earnings from verified clips. Unlinkable on BscScan
              until you choose to cash out.
            </p>
          </div>

          <div className="mt-6 space-y-3">
            {/* Celebratory tBNB Withdrawal Success Banner */}
            {latestWithdrawal && (
              <div className="rounded-xl border border-emerald-400/50 bg-emerald-500/15 p-4 text-xs text-emerald-100">
                <div className="flex items-start gap-2.5">
                  <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-emerald-200">
                      tBNB Sent to Your Wallet!
                    </p>
                    <p className="mt-1 leading-relaxed text-emerald-100/90">
                      Transferred{" "}
                      <strong className="font-mono text-white">
                        {latestWithdrawal.amountBnb.toFixed(5)} tBNB
                      </strong>{" "}
                      (${latestWithdrawal.amountUsd.toFixed(2)}) to{" "}
                      <code className="font-mono text-emerald-200">
                        {shortenAddress(
                          latestWithdrawal.recipientWalletAddress
                        )}
                      </code>
                      .
                    </p>
                    <a
                      href={
                        latestWithdrawal.explorerUrl ||
                        `${BSC_TESTNET_CONFIG.explorerUrl}/tx/${latestWithdrawal.txHash}`
                      }
                      target="_blank"
                      rel="noreferrer"
                      className="mt-3 inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-400 px-3.5 py-2 text-xs font-bold text-zinc-950 transition hover:bg-emerald-300 sm:w-auto"
                    >
                      <span>View tBNB Transfer on BscScan ↗</span>
                    </a>
                  </div>
                </div>
              </div>
            )}

            {/* Toggle Cash-Out tBNB Drawer */}
            <button
              type="button"
              onClick={() => {
                setCashOutError(null);
                setCashOutOpen((prev) => !prev);
              }}
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-3 text-sm font-semibold text-zinc-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400"
            >
              <Send className="h-4 w-4 shrink-0" />
              <span>
                {cashOutOpen
                  ? "Hide Cash-Out Drawer"
                  : "Cash Out tBNB to Wallet"}
              </span>
            </button>

            {/* Inline Cash-Out Drawer */}
            {cashOutOpen && (
              <div className="space-y-3.5 rounded-xl border border-emerald-500/30 bg-zinc-950/90 p-4">
                <div>
                  <label
                    htmlFor="cashout-wallet-input"
                    className="font-mono text-[11px] font-semibold uppercase tracking-wider text-emerald-300"
                  >
                    Destination BNB Smart Chain Address (Exchange or Personal Wallet)
                  </label>
                  <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                    No wallet extension needed. Open Binance, OKX, Trust, or any
                    BNB wallet → <strong>Deposit BNB (BEP-20)</strong> → copy
                    your <code className="font-mono text-zinc-200">0x...</code>{" "}
                    address and paste it below.
                  </p>
                </div>

                <input
                  id="cashout-wallet-input"
                  type="text"
                  value={cashOutAddress}
                  onChange={(e) => {
                    setCashOutAddress(e.target.value);
                    setCashOutError(null);
                  }}
                  placeholder="Paste any 0x... exchange or personal BNB address"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  className="min-h-[44px] w-full rounded-xl border border-zinc-800 bg-zinc-900/90 px-3.5 py-2.5 font-mono text-base text-zinc-100 placeholder:font-sans placeholder:text-zinc-500 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/40 sm:text-sm"
                />

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-900/70 px-3.5 py-2.5">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                      Exact Transfer Amount
                    </p>
                    <p className="font-mono text-sm font-bold text-emerald-300">
                      {cashOutAmountBnb.toFixed(5)} tBNB{" "}
                      <span className="font-normal text-zinc-400">
                        (${cashOutAmountUsd.toFixed(2)})
                      </span>
                    </p>
                    {availableShieldedBnb > MAX_TESTNET_CASHOUT_BNB && (
                      <p className="mt-0.5 font-mono text-[10px] text-zinc-500">
                        Testnet relayer cap: {MAX_TESTNET_CASHOUT_BNB} tBNB per
                        transfer
                      </p>
                    )}
                  </div>
                  <span className="rounded-full border border-zinc-700 bg-zinc-950 px-2.5 py-1 font-mono text-[10px] text-zinc-300">
                    BSC Testnet · 0 Gas Fee
                  </span>
                </div>

                {availableShieldedBnb <= 0.0000001 && (
                  <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    Claim at least one verified clip in the{" "}
                    <strong>Ready to Claim</strong> card first so you have
                    shielded tBNB ready to withdraw.
                  </p>
                )}

                {cashOutError && (
                  <p className="break-words rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                    {cashOutError}
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => void handleCashOutRealBnb()}
                  disabled={!canSendCashOut}
                  className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-400 px-5 py-3 text-sm font-bold text-zinc-950 transition hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {cashingOut ? (
                    <>
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                      <span>Sending tBNB on BSC Testnet...</span>
                    </>
                  ) : (
                    <>
                      <ArrowUpRight className="h-4 w-4 shrink-0" />
                      <span>Unshield &amp; Send tBNB Now</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Card 2: Fair-Exchange Pending / Ready to Claim Card */}
        <section className="flex min-w-0 flex-col justify-between rounded-2xl border border-amber-500/30 bg-zinc-900/80 p-5 shadow-xl shadow-black/25 sm:p-6">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-amber-500/15 px-3 py-1 font-mono text-[11px] font-semibold text-amber-200">
                <Zap className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                <span>
                  {pendingSubmissions.some((s) => Boolean(s.labApprovedAt))
                    ? "Ready to Claim"
                    : pendingSubmissions.length > 0
                      ? "Awaiting Lab Fair-Exchange"
                      : "Pending Earnings"}
                </span>
              </span>

              <span className="font-mono text-xs text-zinc-400">
                {pendingSubmissions.length} pending{" "}
                {pendingSubmissions.length === 1 ? "clip" : "clips"}
              </span>
            </div>

            <div className="mt-5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <p className="font-mono text-4xl font-bold tracking-tight text-amber-300 sm:text-5xl">
                ${totalPendingUsd.toFixed(2)}
              </p>
              <p className="font-mono text-base font-semibold text-zinc-300 sm:text-lg">
                {totalPendingBnb.toFixed(5)} tBNB
              </p>
            </div>

            <p className="mt-2.5 text-sm leading-relaxed text-zinc-400">
              {pendingSubmissions.some((s) => Boolean(s.labApprovedAt))
                ? "Lab-approved clips ready to settle privately into your AnomaPay Shielded Balance on EgoShieldPool (gasless on any phone)."
                : pendingSubmissions.length > 0
                  ? "Encrypted clips locked under bilateral Fair Exchange. As soon as the Robotics Lab approves your AI-verified clip in the Lab Console, EgoShieldPool credits your Shielded Balance automatically and unlocks their decryption key."
                  : "All verified clips are already settled into your Shielded Balance. Record another quick chore anytime to earn more."}
            </p>

            {/* Compact Pending Clips List */}
            {pendingSubmissions.length > 0 && (
              <div className="mt-4 max-h-56 divide-y divide-zinc-800/80 overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-950/70">
                {pendingSubmissions.map((sub) => (
                  <div
                    key={sub.id}
                    className="flex min-w-0 items-center justify-between gap-3 px-3.5 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-zinc-100">
                        {sub.taskTitle}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-zinc-500">
                        <span>{sub.durationSec}s</span>
                        <span>·</span>
                        <span className="text-emerald-300">
                          QA {sub.qa.motionScore}/100
                        </span>
                        {sub.aiVerification?.verified && (
                          <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300">
                            AI {sub.aiVerification.confidence}%
                          </span>
                        )}
                        {sub.nymRouting?.sphinxEchoVerified && (
                          <span className="rounded bg-cyan-500/10 px-1.5 py-0.5 text-cyan-300">
                            Sphinx Zero-IP
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono">
                      <p className="text-xs font-bold text-amber-300">
                        ${sub.payoutUsd.toFixed(2)}
                      </p>
                      <p className="text-[10px] text-zinc-500">
                        {(
                          sub.payoutBnbEstimate || sub.payoutUsd / BNB_USD_RATE
                        ).toFixed(5)}{" "}
                        tBNB
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="mt-6 space-y-3">
            {settleError && (
              <p className="break-words rounded-xl border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300">
                {settleError}
              </p>
            )}

            {settleSuccessId && (
              <div className="flex min-w-0 items-start gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                <span className="min-w-0 break-words">
                  Earnings credited privately to your Shielded Balance! Receipt{" "}
                  <code className="break-all font-mono font-semibold text-emerald-300">
                    {settleSuccessId}
                  </code>{" "}
                  is now live on BSC Testnet.
                </span>
              </div>
            )}

            {pendingSubmissions.some((s) => Boolean(s.labApprovedAt)) ? (
              <button
                type="button"
                onClick={() => void handleSettlePrivately()}
                disabled={settling || !keyring}
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-5 py-3 text-sm font-bold text-zinc-950 shadow-lg shadow-amber-500/15 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {settling ? (
                  <>
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                    <span>Claiming on EgoShieldPool...</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="h-4 w-4 shrink-0" />
                    <span>Claim Approved Earnings Privately</span>
                  </>
                )}
              </button>
            ) : pendingSubmissions.length > 0 ? (
              <div className="space-y-2.5">
                <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                  <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                  <span>
                    <strong>Fair-Exchange Guard Active:</strong> Clips settle
                    only when the Robotics Lab approves and pays on{" "}
                    <code className="font-mono text-amber-100">
                      EgoShieldPool
                    </code>
                    —neither party can bypass payment or approval.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void refreshLiveOnChainAndReceipts()}
                  disabled={refreshingPool}
                  className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950/80 px-5 py-2.5 text-xs font-semibold text-zinc-100 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-4 w-4 shrink-0 ${
                      refreshingPool ? "animate-spin" : ""
                    }`}
                  />
                  <span>Check for Lab Settlement</span>
                </button>
              </div>
            ) : (
              <Link
                href="/tasks"
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950/80 px-5 py-3 text-sm font-semibold text-zinc-100 transition hover:border-emerald-500/50 hover:text-emerald-300"
              >
                <Camera className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>Record a 2-Minute Chore →</span>
              </Link>
            )}
          </div>
        </section>
      </div>

      {/* Clear Visual 2-Step Payment Flow Banner */}
      <section className="mt-5 rounded-2xl border border-zinc-800 bg-zinc-900/65 p-4 sm:p-5">
        <div className="grid items-center gap-3 md:grid-cols-[1fr_auto_1fr]">
          <div className="flex min-w-0 items-start gap-3 rounded-xl border border-amber-500/20 bg-zinc-950/70 p-3.5">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-amber-500/15 font-mono text-xs font-bold text-amber-300 ring-1 ring-amber-500/30">
              1
            </span>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-zinc-100">
                Step 1: Claim Privately
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">
                0 tBNB public trace — credits your Shielded Balance on{" "}
                <code className="font-mono text-amber-300">EgoShieldPool</code>{" "}
                with zero link to your wallet.
              </p>
            </div>
          </div>

          <div className="flex items-center justify-center text-zinc-500">
            <ArrowRight className="hidden h-5 w-5 text-emerald-400 md:block" />
            <ArrowDown className="h-5 w-5 text-emerald-400 md:hidden" />
          </div>

          <div className="flex min-w-0 items-start gap-3 rounded-xl border border-emerald-500/20 bg-zinc-950/70 p-3.5">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 font-mono text-xs font-bold text-emerald-300 ring-1 ring-emerald-500/30">
              2
            </span>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-zinc-100">
                Step 2: Withdraw / Unshield
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">
                Sends tBNB to any fresh BSC Testnet{" "}
                <code className="font-mono text-emerald-300">0x</code> wallet
                whenever you cash out.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Cash-Out History Section (shown whenever withdrawals exist) */}
      {withdrawals.length > 0 && (
        <section className="mt-7 min-w-0">
          <div className="mb-3.5 flex flex-wrap items-end justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-zinc-100">
                Cash-Out History (tBNB Transfers)
              </h2>
              <p className="text-xs text-zinc-400">
                Confirmed BSC Testnet tBNB payouts sent from your Shielded
                Balance to external wallets.
              </p>
            </div>
            <span className="shrink-0 font-mono text-xs text-emerald-400">
              {withdrawals.length} cash-out{withdrawals.length === 1 ? "" : "s"}
            </span>
          </div>

          <div className="divide-y divide-zinc-800/80 overflow-hidden rounded-2xl border border-emerald-500/25 bg-zinc-900/75">
            {withdrawals.map((w) => {
              const explorerHref =
                w.explorerUrl ||
                `${BSC_TESTNET_CONFIG.explorerUrl}/tx/${w.txHash}`;

              return (
                <div
                  key={w.id}
                  className="flex min-w-0 flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center sm:px-5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-200">
                        <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-300" />
                        <span>{w.amountBnb.toFixed(5)} tBNB</span>
                      </span>
                      <span className="font-mono text-xs font-semibold text-zinc-200">
                        ${w.amountUsd.toFixed(2)}
                      </span>
                      {typeof w.blockNumber === "number" && (
                        <span className="font-mono text-[11px] text-zinc-500">
                          Block #{w.blockNumber.toLocaleString()}
                        </span>
                      )}
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-zinc-400">
                      <span title={w.recipientWalletAddress}>
                        To:{" "}
                        <strong className="text-zinc-200">
                          {shortenAddress(w.recipientWalletAddress)}
                        </strong>
                      </span>
                      <span className="text-zinc-600">·</span>
                      <span title={w.txHash}>
                        Tx: {truncateHash(w.txHash, 8, 6)}
                      </span>
                      <span className="text-zinc-600">·</span>
                      <span className="text-zinc-500">
                        {new Date(w.withdrawnAt).toLocaleString()}
                      </span>
                    </div>
                  </div>

                  <a
                    href={explorerHref}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-[40px] w-full shrink-0 items-center justify-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 font-mono text-xs font-semibold text-amber-200 transition hover:border-amber-400 hover:bg-amber-500/20 sm:w-auto"
                  >
                    <span>BscScan ↗</span>
                  </a>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Settlement Receipts (Public BscScan vs Private Selective Disclosure) */}
      <section className="mt-8 min-w-0">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-zinc-100">
              Shielded Settlement Receipts
            </h2>
            <p className="text-xs text-zinc-400">
              Compare what public BscScan observers see on{" "}
              <code className="font-mono text-amber-300">EgoShieldPool</code>{" "}
              versus your private selective-disclosure receipt.
            </p>
          </div>
          <span className="shrink-0 font-mono text-xs text-zinc-500">
            {receipts.length} settled receipt{receipts.length === 1 ? "" : "s"}
          </span>
        </div>

        {receipts.length === 0 ? (
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-8 text-center text-sm text-zinc-500 sm:p-10">
            No shielded settlements yet. Claim a pending clip above to inspect
            the live BSC Testnet transaction and private audit proof.
          </div>
        ) : (
          <div className="space-y-5">
            {receipts.map((receipt) => {
              const isOnChainVerified =
                onChainNullifierSet.has(
                  normalizeBytes32(receipt.nullifierHash)
                ) || receipt.isLiveTestnetTx;
              const receiptContract =
                receipt.contractAddress || activePoolAddress;
              const hasTxExplorerLink =
                receipt.txHash.startsWith("0x") && isOnChainVerified;

              return (
                <div
                  key={receipt.id}
                  className="min-w-0 overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/70"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-zinc-800 bg-zinc-950/60 px-4 py-3 sm:px-5 sm:py-3.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="break-all font-mono text-xs font-semibold text-zinc-200">
                        {receipt.id}
                      </span>
                      <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] text-emerald-300">
                        {receipt.protocol}
                      </span>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] ${
                          receipt.isLiveTestnetTx
                            ? "border-amber-500/35 bg-amber-500/15 text-amber-300"
                            : "border-zinc-700 bg-zinc-900 text-zinc-400"
                        }`}
                      >
                        {receiptModeLabel(receipt)}
                      </span>
                      {isOnChainVerified && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-200">
                          <ShieldCheck className="h-3 w-3 shrink-0 text-emerald-300" />
                          <span>On-Chain Verified · Nullifier Spent</span>
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-xs text-zinc-500">
                      {new Date(receipt.settledAt).toLocaleString()}
                    </span>
                  </div>

                  {/* Split View: Public BscScan vs Private Selective Disclosure */}
                  <div className="grid divide-y divide-zinc-800 lg:grid-cols-2 lg:divide-x lg:divide-y-0">
                    {/* Left: What Public BscScan Sees */}
                    <div className="min-w-0 p-4 sm:p-5">
                      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-300">
                        <Eye className="h-4 w-4 shrink-0" />
                        <span>What Public BscScan Sees</span>
                      </div>
                      <p className="mt-1.5 text-xs text-zinc-400">
                        No on-chain link to your home video, household
                        identity, or confidential Lab task. Step 2 cash-out
                        transactions remain publicly auditable.
                      </p>

                      <dl className="mt-4 min-w-0 space-y-2.5 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3.5 font-mono text-xs">
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <dt className="text-zinc-500">Transaction Hash</dt>
                          <dd className="flex min-w-0 items-center justify-between gap-2 text-zinc-200">
                            <span
                              className="min-w-0 flex-1 truncate"
                              title={receipt.txHash}
                            >
                              {receipt.txHash}
                            </span>
                            {hasTxExplorerLink && (
                              <a
                                href={`${BSC_TESTNET_CONFIG.explorerUrl}/tx/${receipt.txHash}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex shrink-0 items-center gap-1 text-amber-300 hover:underline"
                              >
                                <span>BscScan</span>
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </dd>
                        </div>

                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          <div className="min-w-0">
                            <dt className="text-zinc-500">
                              EgoShieldPool Contract
                            </dt>
                            <dd className="mt-0.5">
                              <a
                                href={`${BSC_TESTNET_CONFIG.explorerUrl}/address/${receiptContract}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex max-w-full items-center gap-1 text-emerald-300 hover:underline"
                                title={receiptContract}
                              >
                                <span className="truncate">
                                  {shortenAddress(receiptContract)}
                                </span>
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </a>
                            </dd>
                          </div>

                          <div className="min-w-0">
                            <dt className="text-zinc-500">Block Number</dt>
                            <dd className="mt-0.5 text-zinc-200">
                              {typeof receipt.blockNumber === "number"
                                ? `#${receipt.blockNumber.toLocaleString()}`
                                : isOnChainVerified
                                  ? `Confirmed · Chain ${receipt.chainId}`
                                  : "Pending"}
                            </dd>
                          </div>
                        </div>

                        <div className="flex min-w-0 flex-col gap-0.5">
                          <dt className="text-zinc-500">
                            Shielded Pool Commitment
                          </dt>
                          <dd
                            className="min-w-0 truncate text-emerald-300/90"
                            title={receipt.poolCommitment}
                          >
                            {receipt.poolCommitment}
                          </dd>
                        </div>
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <dt className="text-zinc-500">Nullifier Hash</dt>
                          <dd
                            className="min-w-0 truncate text-amber-300/90"
                            title={receipt.nullifierHash}
                          >
                            {receipt.nullifierHash}
                          </dd>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-zinc-800/80 pt-2 text-[11px] text-zinc-500">
                          <span>Contributor Identity / Clip Metadata</span>
                          <span className="inline-flex shrink-0 items-center gap-1 text-emerald-400">
                            <EyeOff className="h-3 w-3" />
                            REDACTED / UNLINKABLE
                          </span>
                        </div>
                      </dl>
                    </div>

                    {/* Right: Private Selective Disclosure Receipt */}
                    <div className="min-w-0 p-4 sm:p-5">
                      <div className="flex flex-col items-start gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-400">
                          <ShieldCheck className="h-4 w-4 shrink-0" />
                          <span>Private Selective Disclosure Receipt</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDownloadAuditProof(receipt)}
                          className="inline-flex min-h-[40px] w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 font-mono text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/20 sm:w-auto"
                        >
                          <Download className="h-3.5 w-3.5 shrink-0" />
                          <span>Download Audit Proof (JSON)</span>
                        </button>
                      </div>
                      <p className="mt-1.5 text-xs text-zinc-400">
                        Decrypted locally using your shielded viewing key for
                        personal accounting or optional tax audit disclosure.
                      </p>

                      <dl className="mt-4 min-w-0 space-y-2.5 rounded-xl border border-emerald-500/20 bg-zinc-950/80 p-3.5 font-mono text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <dt className="text-zinc-500">Total Settled</dt>
                          <dd className="font-semibold text-emerald-400">
                            ${receipt.totalAmountUsd.toFixed(2)} (
                            {receipt.totalAmountBnb.toFixed(5)} tBNB)
                          </dd>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <dt className="text-zinc-500">Clips Settled</dt>
                          <dd className="text-zinc-200">
                            {receipt.submissionIds.length} verified clip
                            {receipt.submissionIds.length === 1 ? "" : "s"}
                          </dd>
                        </div>
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <dt className="text-zinc-500">
                            Recipient PayAddress
                          </dt>
                          <dd
                            className="min-w-0 truncate text-zinc-300"
                            title={receipt.recipientPayAddress}
                          >
                            {receipt.recipientPayAddress}
                          </dd>
                        </div>
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <dt className="text-zinc-500">
                            Selective Disclosure Proof
                          </dt>
                          <dd
                            className="min-w-0 truncate text-emerald-300/90"
                            title={receipt.selectiveDisclosureProof}
                          >
                            {receipt.selectiveDisclosureProof}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Collapsible Advanced Privacy & Wallet Controls */}
      <section className="mt-8 min-w-0">
        <button
          type="button"
          onClick={() => setAdvancedOpen((prev) => !prev)}
          aria-expanded={advancedOpen}
          className="flex min-h-[60px] w-full items-center justify-between gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/75 px-4 py-4 text-left transition hover:border-zinc-700 sm:px-6"
        >
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-700 bg-zinc-950 text-emerald-400">
              <SlidersHorizontal className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-100 sm:text-base">
                  Advanced AnomaPay Privacy &amp; Verification
                </h2>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      poolStats?.rpcHealthy ? "bg-emerald-400" : "bg-amber-400"
                    }`}
                  />
                  <span>
                    EgoShieldPool ·{" "}
                    {poolStats ? poolStats.totalSettlements : "—"} settlements
                  </span>
                </span>
              </div>
              <p className="mt-0.5 truncate text-xs text-zinc-400">
                4-Key AnomaPay Keyring, Encrypted Backup/Restore, Gasless
                Relayer, Live Contract &amp; Tamper Verifier
              </p>
            </div>
          </div>

          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs font-medium text-zinc-300">
            <span className="hidden sm:inline">
              {advancedOpen ? "Hide" : "Expand"}
            </span>
            {advancedOpen ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </span>
        </button>

        {advancedOpen && (
          <div className="mt-5 space-y-6">
            {/* Live EgoShieldPool On-Chain Status Strip */}
            <section className="flex min-w-0 flex-col justify-between gap-3 rounded-2xl border border-emerald-500/25 bg-zinc-900/75 px-4 py-3.5 sm:flex-row sm:items-center sm:px-5">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold text-emerald-300">
                  <span
                    className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                      poolStats?.rpcHealthy
                        ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]"
                        : refreshingPool
                          ? "animate-pulse bg-amber-400"
                          : "bg-zinc-500"
                    }`}
                  />
                  <span>Live EgoShieldPool</span>
                </span>

                <a
                  href={`${BSC_TESTNET_CONFIG.explorerUrl}/address/${activePoolAddress}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-amber-200 transition hover:border-amber-400 hover:bg-amber-500/20"
                  title={activePoolAddress}
                >
                  <span>{shortenAddress(activePoolAddress)}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>

                <span className="font-mono text-xs text-zinc-400">
                  Chain {EGOSHIELD_POOL_CHAIN_ID} ·{" "}
                  <strong className="text-zinc-100">
                    {poolStats
                      ? poolStats.totalSettlements.toLocaleString()
                      : "—"}
                  </strong>{" "}
                  settlement{poolStats?.totalSettlements === 1 ? "" : "s"} ·{" "}
                  <strong className="text-emerald-300">
                    {poolStats
                      ? poolStats.totalSettledClips.toLocaleString()
                      : "—"}
                  </strong>{" "}
                  settled clip{poolStats?.totalSettledClips === 1 ? "" : "s"}
                </span>
              </div>

              <button
                type="button"
                onClick={() => void refreshLiveOnChainAndReceipts()}
                disabled={refreshingPool}
                className="inline-flex min-h-[40px] w-full shrink-0 items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-[11px] font-semibold text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-50 sm:w-auto"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 shrink-0 ${
                    refreshingPool ? "animate-spin" : ""
                  }`}
                />
                <span>Sync Chain State</span>
              </button>
            </section>

            {/* 4-Key AnomaPay Keyring + External Wallet Controls */}
            <div className="grid gap-5 sm:gap-6 lg:grid-cols-2">
              {/* Shielded Keyring Card */}
              <section className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 sm:p-6">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                      <KeyRound className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-base font-semibold text-zinc-100">
                        4-Key AnomaPay Keyring
                      </h3>
                      <p className="font-mono text-xs text-zinc-500">
                        Shielded PayAddress · Built-In Backup &amp; Restore
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleRegenerateKeyring}
                    disabled={generatingKeyring}
                    className="inline-flex min-h-[40px] w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950/80 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-50 sm:w-auto"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${
                        generatingKeyring ? "animate-spin" : ""
                      }`}
                    />
                    <span>
                      {keyring ? "Rotate Keyring" : "Generate Keyring"}
                    </span>
                  </button>
                </div>

                {keyring ? (
                  <div className="mt-5 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                        Checksummed Shielded PayAddress
                      </label>
                      {keyring.sdkBacked && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
                          <ShieldCheck className="h-3 w-3 shrink-0" />
                          <span>AnomaPay SDK (135-byte CRC32)</span>
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 flex min-w-0 items-center gap-2 rounded-xl border border-emerald-500/25 bg-zinc-950/90 px-3 py-2.5 sm:px-3.5">
                      <code className="min-w-0 flex-1 truncate font-mono text-xs text-emerald-300">
                        {keyring.payAddress}
                      </code>
                      <button
                        type="button"
                        onClick={handleCopyPayAddress}
                        className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:text-zinc-100"
                      >
                        {copiedKey ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                            <span className="text-emerald-400">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>

                    {/* AnomaPay Encrypted Keyring Backup & Restore Controls */}
                    <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => toggleBackupPanel("export")}
                        className={`inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                          backupMode === "export"
                            ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-200"
                            : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                        }`}
                      >
                        <FileKey2 className="h-3.5 w-3.5 shrink-0" />
                        <span>Export Encrypted Backup</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => toggleBackupPanel("restore")}
                        className={`inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                          backupMode === "restore"
                            ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-200"
                            : "border-zinc-700 bg-zinc-950/80 text-zinc-200 hover:border-cyan-500/50 hover:text-cyan-200"
                        }`}
                      >
                        <Upload className="h-3.5 w-3.5 shrink-0" />
                        <span>Restore Keyring</span>
                      </button>
                    </div>

                    {/* Inline Export Encrypted Backup Panel */}
                    {backupMode === "export" && (
                      <div className="mt-3 space-y-3 rounded-xl border border-emerald-500/30 bg-zinc-950/90 p-3.5">
                        <div>
                          <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                            Encrypt Keyring (PBKDF2-SHA256 + AES-256-GCM)
                          </p>
                          <p className="mt-1 text-xs text-zinc-400">
                            Choose a passphrase (min 6 characters) to seal your
                            4 AnomaPay keys into{" "}
                            <code className="break-all font-mono text-zinc-300">
                              egoshield-anomapay-keyring-backup.json
                            </code>
                            .
                          </p>
                        </div>

                        <input
                          type="password"
                          value={exportPassphrase}
                          onChange={(e) => {
                            setExportPassphrase(e.target.value);
                            setBackupError(null);
                          }}
                          placeholder="Passphrase (min 6 characters)..."
                          autoComplete="new-password"
                          className="min-h-[44px] w-full rounded-xl border border-zinc-800 bg-zinc-900/90 px-3.5 py-2.5 text-base text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500/50 focus:outline-none sm:text-sm"
                        />

                        <div className="flex flex-col gap-2 sm:flex-row">
                          <button
                            type="button"
                            onClick={() => void handleExportEncryptedBackup()}
                            disabled={
                              exportingBackup || exportPassphrase.length < 6
                            }
                            className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {exportingBackup ? (
                              <>
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                <span>Encrypting Keyring...</span>
                              </>
                            ) : (
                              <>
                                <Download className="h-3.5 w-3.5 shrink-0" />
                                <span>Download Encrypted Backup</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => setBackupMode("none")}
                            className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-400 hover:text-zinc-200"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Inline Restore Encrypted Keyring Panel */}
                    {backupMode === "restore" && (
                      <div className="mt-3 space-y-3 rounded-xl border border-cyan-500/30 bg-zinc-950/90 p-3.5">
                        <div>
                          <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-cyan-300">
                            Restore Encrypted AnomaPay Keyring
                          </p>
                          <p className="mt-1 text-xs text-zinc-400">
                            Upload your encrypted{" "}
                            <code className="font-mono text-zinc-300">
                              .json
                            </code>{" "}
                            backup and enter its passphrase to recover your
                            exact PayAddress and 4 keys.
                          </p>
                        </div>

                        <div>
                          <input
                            ref={restoreFileInputRef}
                            type="file"
                            accept=".json,application/json"
                            onChange={(e) => void handleRestoreFileChange(e)}
                            className="hidden"
                          />
                          <button
                            type="button"
                            onClick={() => restoreFileInputRef.current?.click()}
                            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-dashed border-zinc-700 bg-zinc-900/70 px-3.5 py-2.5 text-xs font-medium text-zinc-200 transition hover:border-cyan-500/50 hover:text-cyan-200"
                          >
                            <Upload className="h-4 w-4 shrink-0 text-cyan-300" />
                            <span className="truncate">
                              {restoreFileName
                                ? `Selected: ${restoreFileName}`
                                : "Choose Backup File (.json)"}
                            </span>
                          </button>
                        </div>

                        <input
                          type="password"
                          value={restorePassphrase}
                          onChange={(e) => {
                            setRestorePassphrase(e.target.value);
                            setBackupError(null);
                          }}
                          placeholder="Backup passphrase (min 6 characters)..."
                          autoComplete="current-password"
                          className="min-h-[44px] w-full rounded-xl border border-zinc-800 bg-zinc-900/90 px-3.5 py-2.5 text-base text-zinc-100 placeholder:text-zinc-500 focus:border-cyan-500/50 focus:outline-none sm:text-sm"
                        />

                        <div className="flex flex-col gap-2 sm:flex-row">
                          <button
                            type="button"
                            onClick={() => void handleRestoreEncryptedBackup()}
                            disabled={
                              restoringBackup ||
                              !restoreFileJson.trim() ||
                              restorePassphrase.length < 6
                            }
                            className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-cyan-400 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {restoringBackup ? (
                              <>
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                <span>Decrypting &amp; Restoring...</span>
                              </>
                            ) : (
                              <>
                                <KeyRound className="h-3.5 w-3.5 shrink-0" />
                                <span>Decrypt &amp; Restore Keyring</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => setBackupMode("none")}
                            className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-400 hover:text-zinc-200"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}

                    {backupError && (
                      <p className="mt-3 break-words rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                        {backupError}
                      </p>
                    )}

                    {backupNotice && (
                      <div className="mt-3 flex min-w-0 items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                        <span className="min-w-0 break-words">
                          {backupNotice}
                        </span>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => setShowKeys((prev) => !prev)}
                      className="mt-4 inline-flex min-h-[36px] items-center gap-1.5 text-left font-mono text-xs text-zinc-400 hover:text-zinc-200"
                    >
                      {showKeys ? (
                        <ChevronUp className="h-4 w-4 shrink-0" />
                      ) : (
                        <ChevronDown className="h-4 w-4 shrink-0" />
                      )}
                      <span>
                        {showKeys
                          ? "Hide 4-Key Cryptographic Breakdown"
                          : "Inspect 4-Key Breakdown (Authority · Nullifier · Discovery · Encryption)"}
                      </span>
                    </button>

                    {showKeys && (
                      <div className="mt-3 grid min-w-0 gap-2.5 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3.5 font-mono text-xs">
                        <div className="min-w-0">
                          <span className="text-zinc-500">Authority Key:</span>
                          <p className="mt-0.5 break-all text-zinc-300">
                            {keyring.authorityKeyHex}
                          </p>
                        </div>
                        <div className="min-w-0">
                          <span className="text-zinc-500">Nullifier Key:</span>
                          <p className="mt-0.5 break-all text-amber-300/90">
                            {keyring.nullifierKeyHex}
                          </p>
                        </div>
                        <div className="min-w-0">
                          <span className="text-zinc-500">Discovery Key:</span>
                          <p className="mt-0.5 break-all text-zinc-300">
                            {keyring.discoveryKeyHex}
                          </p>
                        </div>
                        <div className="min-w-0">
                          <span className="text-zinc-500">Encryption Key:</span>
                          <p className="mt-0.5 break-all text-emerald-300/90">
                            {keyring.encryptionKeyHex}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="mt-5 flex items-center gap-2 text-xs text-zinc-400">
                    <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                    <span>Generating AnomaPay shielded keyring...</span>
                  </div>
                )}
              </section>

              {/* Pure AnomaPay Gasless Relayer & Unshielding Card */}
              <section className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 sm:p-6">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-400">
                      <Zap className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-base font-semibold text-zinc-100">
                        AnomaPay Unshielding Relayer
                      </h3>
                      <p className="font-mono text-xs text-zinc-500">
                        {BSC_TESTNET_CONFIG.chainName} · Chain ID{" "}
                        {BSC_TESTNET_CONFIG.chainId}
                      </p>
                    </div>
                  </div>

                  {relayerStatus?.configured ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 font-mono text-[11px] font-medium text-emerald-300">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      <span>Relayer Live · {relayerStatus.balanceBnb} tBNB</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center rounded-full border border-amber-500/35 bg-amber-500/15 px-3 py-1 font-mono text-[11px] font-medium text-amber-200">
                      Relayer Key Not Configured
                    </span>
                  )}
                </div>

                <div className="mt-5 min-w-0 space-y-3">
                  <div className="min-w-0 rounded-xl border border-emerald-500/20 bg-zinc-950/75 p-4 text-xs leading-relaxed text-zinc-300">
                    <p className="font-semibold text-emerald-300">
                      100% Walletless AnomaPay Flow (Zero Browser Extensions)
                    </p>
                    <p className="mt-1.5 text-zinc-400">
                      Contributors never connect a browser wallet. Earnings are
                      credited privately to your local{" "}
                      <strong className="text-zinc-200">
                        AnomaPay 135-byte PayAddress
                      </strong>{" "}
                      on{" "}
                      <code className="font-mono text-amber-300">
                        EgoShieldPool
                      </code>
                      , and when you cash out, our relayer unshields real BNB
                      straight to any pasted{" "}
                      <code className="font-mono text-emerald-300">0x...</code>{" "}
                      exchange (Binance, OKX, Coinbase) or personal wallet
                      address.
                    </p>
                  </div>

                  {relayerStatus?.relayerAddress && (
                    <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3.5 font-mono text-xs">
                      <div className="flex items-center justify-between gap-2 text-zinc-500">
                        <span>Relayer Signer</span>
                        <span className="text-emerald-400">
                          {relayerStatus.balanceBnb} tBNB gas pool
                        </span>
                      </div>
                      <p className="mt-1 truncate text-zinc-200">
                        {relayerStatus.relayerAddress}
                      </p>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <a
                      href={`${BSC_TESTNET_CONFIG.explorerUrl}/address/${activePoolAddress}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 font-mono text-xs font-semibold text-amber-200 transition hover:border-amber-400 hover:bg-amber-500/20"
                    >
                      <span>View EgoShieldPool on BscScan</span>
                      <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                    </a>
                  </div>
                </div>
              </section>
            </div>

            {/* Cryptographic Verifier (AnomaPay 135-Byte CRC32 + Selective Disclosure Audit Proof) */}
            <AnomaVerifier
              currentPayAddress={keyring?.payAddress ?? null}
              latestReceipt={receipts[0] ?? null}
            />

            {/* Nym Mixnet Privacy Diagnostics, Outbound Flow Audit & Leak Detector */}
            <NymAuditPanel />
          </div>
        )}
      </section>
    </div>
  );
}
