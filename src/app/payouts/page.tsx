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
  AlertTriangle,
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
  LogOut,
  Network,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Upload,
  Wallet,
  Zap,
} from "lucide-react";
import {
  EGOSHIELD_POOL_ADDRESS,
  EGOSHIELD_POOL_CHAIN_ID,
} from "@/lib/egoshield-contract";
import {
  BNB_USD_RATE,
  fetchOnChainPoolStats,
  fetchReceiptsFromBackend,
  fetchSubmissionsFromBackend,
  loadKeyring,
  loadReceipts,
  loadSubmissions,
  markSubmissionsSettled,
  saveKeyring,
  saveReceiptToBackend,
  syncSettledSubmissionsToBackend,
} from "@/lib/store";
import {
  BSC_TESTNET_CONFIG,
  connectBscTestnetWallet,
  disconnectActiveWallet,
  discoverInjectedWallets,
  executeShieldedSettlement,
  exportEncryptedKeyringBackup,
  fetchRelayerStatus,
  generateShieldedKeyring,
  getActiveWalletProvider,
  getMobileWalletDeepLinks,
  isMobileBrowser,
  isValidPayAddress,
  readWalletBalance,
  restoreEncryptedKeyringBackup,
  switchToBscTestnet,
  type ConnectedBscWallet,
  type DiscoveredWallet,
  type RelayerStatus,
} from "@/lib/privacy-wallet";
import type {
  OnChainPoolStats,
  SettlementReceipt,
  ShieldedKeyring,
  SubmissionRecord,
} from "@/types/egoshield";
import AnomaVerifier from "@/components/AnomaVerifier";

const DEFAULT_PRIVACY_PROTOCOL = "Nym + AnomaPay" as const;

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
  if (receipt.settlementMode === "relayer") {
    return "Live BSC Testnet (Gasless Relayer)";
  }
  if (receipt.settlementMode === "wallet") {
    return "Live BSC Testnet (Self-Custody Wallet)";
  }
  if (receipt.isLiveTestnetTx) {
    return "Live BSC Testnet Tx";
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

function mergeReceipts(
  localReceipts: SettlementReceipt[],
  remoteReceipts: SettlementReceipt[]
): SettlementReceipt[] {
  const byId = new Map<string, SettlementReceipt>();
  for (const receipt of localReceipts) {
    byId.set(receipt.id, receipt);
  }
  for (const receipt of remoteReceipts) {
    byId.set(receipt.id, receipt);
  }
  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.settledAt).getTime() - new Date(a.settledAt).getTime()
  );
}

export default function PayoutsPage() {
  const [keyring, setKeyring] = useState<ShieldedKeyring | null>(null);
  const [showKeys, setShowKeys] = useState<boolean>(false);
  const [copiedKey, setCopiedKey] = useState<boolean>(false);
  const [generatingKeyring, setGeneratingKeyring] = useState<boolean>(false);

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

  const [isMobile, setIsMobile] = useState<boolean>(false);
  const [deepLinks, setDeepLinks] = useState<{
    metamask: string;
    trust: string;
  } | null>(null);
  const [relayerStatus, setRelayerStatus] = useState<RelayerStatus | null>(
    null
  );
  const [poolStats, setPoolStats] = useState<OnChainPoolStats | null>(null);
  const [refreshingPool, setRefreshingPool] = useState<boolean>(false);

  const [discoveredWallets, setDiscoveredWallets] = useState<
    DiscoveredWallet[]
  >([]);
  const [walletState, setWalletState] = useState<ConnectedBscWallet | null>(
    null
  );
  const [connectingWalletId, setConnectingWalletId] = useState<string | null>(
    null
  );
  const [switchingChain, setSwitchingChain] = useState<boolean>(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [useGaslessDefault, setUseGaslessDefault] = useState<boolean>(true);

  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [receipts, setReceipts] = useState<SettlementReceipt[]>([]);
  const [settling, setSettling] = useState<boolean>(false);
  const [settleError, setSettleError] = useState<string | null>(null);
  const [settleSuccessId, setSettleSuccessId] = useState<string | null>(null);

  const refreshLiveOnChainAndReceipts = useCallback(async () => {
    setRefreshingPool(true);
    try {
      const [statsRes, receiptsRes] = await Promise.allSettled([
        fetchOnChainPoolStats(),
        fetchReceiptsFromBackend(),
      ]);

      if (statsRes.status === "fulfilled") {
        setPoolStats(statsRes.value);
      }
      if (receiptsRes.status === "fulfilled") {
        setReceipts((prev) => mergeReceipts(prev, receiptsRes.value.receipts));
      }
    } finally {
      setRefreshingPool(false);
    }
  }, []);

  useEffect(() => {
    setIsMobile(isMobileBrowser());
    setDeepLinks(getMobileWalletDeepLinks(window.location.href));

    const existingKeyring = loadKeyring();
    if (existingKeyring) {
      setKeyring(existingKeyring);
    } else {
      void (async () => {
        setGeneratingKeyring(true);
        try {
          const fresh = await generateShieldedKeyring();
          saveKeyring(fresh);
          setKeyring(fresh);
        } finally {
          setGeneratingKeyring(false);
        }
      })();
    }

    setSubmissions(loadSubmissions());
    setReceipts(loadReceipts());

    void fetchSubmissionsFromBackend()
      .then(({ submissions: remoteSubs }) => {
        setSubmissions((prev) => mergeSubmissions(prev, remoteSubs));
      })
      .catch(() => {
        // Keep local cache when backend is unreachable
      });

    void refreshLiveOnChainAndReceipts();

    void discoverInjectedWallets().then((wallets) => {
      setDiscoveredWallets(wallets);
    });

    void fetchRelayerStatus().then((status) => {
      setRelayerStatus(status);
    });
  }, [refreshLiveOnChainAndReceipts]);

  // Keep connected wallet synced with live EIP-1193 chain & account changes
  useEffect(() => {
    if (!walletState?.isInjected) return;
    const provider = getActiveWalletProvider();
    if (!provider?.on || !provider?.removeListener) return;

    const onChainChanged = (chainIdHex: unknown) => {
      const nextChainId =
        typeof chainIdHex === "string"
          ? chainIdHex.startsWith("0x")
            ? parseInt(chainIdHex, 16)
            : parseInt(chainIdHex, 10)
          : typeof chainIdHex === "number"
            ? chainIdHex
            : 0;
      const isCorrect = nextChainId === BSC_TESTNET_CONFIG.chainId;
      setWalletState((prev) =>
        prev
          ? {
              ...prev,
              chainId: nextChainId,
              isCorrectChain: isCorrect,
              switchWarning: isCorrect
                ? undefined
                : `Connected to Chain ID ${nextChainId}. Switch to BNB Smart Chain Testnet (97).`,
            }
          : null
      );
      if (walletState.address) {
        void readWalletBalance(walletState.address, provider).then((bal) => {
          setWalletState((prev) =>
            prev ? { ...prev, balanceBnb: bal } : null
          );
        });
      }
    };

    const onAccountsChanged = (accountsVal: unknown) => {
      const accounts = Array.isArray(accountsVal)
        ? (accountsVal as string[])
        : [];
      if (accounts.length === 0) {
        setWalletState(null);
        setUseGaslessDefault(true);
        return;
      }
      const nextAddress = accounts[0];
      setWalletState((prev) =>
        prev ? { ...prev, address: nextAddress } : null
      );
      void readWalletBalance(nextAddress, provider).then((bal) => {
        setWalletState((prev) => (prev ? { ...prev, balanceBnb: bal } : null));
      });
    };

    const onDisconnect = () => {
      setWalletState(null);
      setUseGaslessDefault(true);
    };

    provider.on("chainChanged", onChainChanged);
    provider.on("accountsChanged", onAccountsChanged);
    provider.on("disconnect", onDisconnect);

    return () => {
      provider.removeListener?.("chainChanged", onChainChanged);
      provider.removeListener?.("accountsChanged", onAccountsChanged);
      provider.removeListener?.("disconnect", onDisconnect);
    };
  }, [walletState?.isInjected, walletState?.address]);

  const pendingSubmissions = useMemo(
    () => submissions.filter((s) => s.status === "pending_payout"),
    [submissions]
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

  const handleRegenerateKeyring = async () => {
    setGeneratingKeyring(true);
    setBackupError(null);
    setBackupNotice(null);
    try {
      const fresh = await generateShieldedKeyring();
      saveKeyring(fresh);
      setKeyring(fresh);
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
      const restored = await restoreEncryptedKeyringBackup(
        restoreFileJson,
        restorePassphrase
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

  const handleConnectInjected = async (wallet?: DiscoveredWallet) => {
    setWalletError(null);
    setConnectingWalletId(wallet?.id ?? "default");
    try {
      const connected = await connectBscTestnetWallet(wallet ?? null);
      setWalletState(connected);
      setUseGaslessDefault(false);
      if (connected.switchWarning) {
        setWalletError(connected.switchWarning);
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not connect wallet.";
      setWalletError(msg);
    } finally {
      setConnectingWalletId(null);
    }
  };

  const handleDisconnectWallet = async () => {
    await disconnectActiveWallet();
    setWalletState(null);
    setUseGaslessDefault(true);
    setWalletError(null);
  };

  const handleSwitchChain = async () => {
    setWalletError(null);
    setSwitchingChain(true);
    try {
      const provider = getActiveWalletProvider();
      const result = await switchToBscTestnet(provider);
      if (result.switched) {
        const balanceBnb = walletState?.address
          ? await readWalletBalance(walletState.address, provider)
          : "0.0000";
        setWalletState((prev) =>
          prev
            ? {
                ...prev,
                chainId: result.chainId,
                isCorrectChain: true,
                balanceBnb,
                switchWarning: undefined,
              }
            : null
        );
      } else if (result.error) {
        setWalletError(result.error);
      }
    } finally {
      setSwitchingChain(false);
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
      const receipt = await executeShieldedSettlement({
        submissions: pendingSubmissions,
        recipientPayAddress: keyring.payAddress,
        protocol: DEFAULT_PRIVACY_PROTOCOL,
        useLiveWallet: !useGaslessDefault && Boolean(walletState?.isInjected),
        connectedAddress: walletState?.address ?? null,
      });

      const settledIds = pendingSubmissions.map((s) => s.id);
      const updatedSubs = markSubmissionsSettled(settledIds, receipt);
      setSubmissions(updatedSubs);
      setSettleSuccessId(receipt.id);

      const savedReceipts = await saveReceiptToBackend(receipt);
      setReceipts((prev) => mergeReceipts(prev, savedReceipts));

      try {
        const syncedSubs = await syncSettledSubmissionsToBackend(
          settledIds,
          receipt
        );
        setSubmissions((prev) => mergeSubmissions(prev, syncedSubs));
      } catch {
        // Local settlement state already persisted
      }

      // Immediately refresh live EgoShieldPool counters & nullifier state
      void refreshLiveOnChainAndReceipts();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Shielded settlement failed.";
      setSettleError(msg);
    } finally {
      setSettling(false);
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
    <div className="mx-auto max-w-7xl px-3 py-6 sm:px-6 sm:py-10 lg:px-8">
      {/* Header */}
      <div className="border-b border-zinc-800 pb-6 sm:pb-8">
        <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1 font-mono text-[11px] text-amber-300 sm:text-xs">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">
            BNB Smart Chain Testnet · Nym + AnomaPay Shielded
          </span>
        </div>
        <h1 className="mt-3 text-2xl font-bold tracking-tight text-zinc-100 sm:text-3xl">
          Private Payouts &amp; Shielded Wallet
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-zinc-400">
          Claim earnings directly into your AnomaPay 4-key shielded PayAddress
          via the gasless BSC Testnet relayer on any phone, or connect an
          injected EVM wallet for self-custody settlement on{" "}
          <code className="font-mono text-amber-300">EgoShieldPool</code>.
        </p>
      </div>

      {/* Live EgoShieldPool On-Chain Status Strip */}
      <section className="mt-5 flex min-w-0 flex-col justify-between gap-3 rounded-2xl border border-emerald-500/25 bg-zinc-900/75 px-4 py-3.5 sm:mt-6 sm:flex-row sm:items-center sm:px-5">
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
              {poolStats ? poolStats.totalSettlements.toLocaleString() : "—"}
            </strong>{" "}
            settlement{poolStats?.totalSettlements === 1 ? "" : "s"} ·{" "}
            <strong className="text-emerald-300">
              {poolStats ? poolStats.totalSettledClips.toLocaleString() : "—"}
            </strong>{" "}
            settled clip{poolStats?.totalSettledClips === 1 ? "" : "s"}
          </span>
        </div>

        <button
          type="button"
          onClick={() => void refreshLiveOnChainAndReceipts()}
          disabled={refreshingPool}
          className="inline-flex min-h-[38px] w-full shrink-0 items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-[11px] font-semibold text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-50 sm:w-auto"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 shrink-0 ${refreshingPool ? "animate-spin" : ""}`}
          />
          <span>Sync Chain State</span>
        </button>
      </section>

      {/* Top Row: Shielded Keyring (+ Encrypted Backup/Restore) + BNB Smart Chain Settlement */}
      <div className="mt-5 grid gap-5 sm:mt-6 sm:gap-6 lg:grid-cols-2">
        {/* Shielded Keyring Card */}
        <section className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                <KeyRound className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-zinc-100">
                  4-Key Shielded Keyring
                </h2>
                <p className="font-mono text-xs text-zinc-500">
                  AnomaPay Shielded PayAddress (Built-In · Works on Any Phone)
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
                className={`h-3.5 w-3.5 ${generatingKeyring ? "animate-spin" : ""}`}
              />
              <span>{keyring ? "Rotate Keyring" : "Generate Keyring"}</span>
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
                    <span>AnomaPay SDK (135-byte CRC32 PayAddress)</span>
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
                      Choose a passphrase (min 6 characters) to seal your 4
                      AnomaPay keys into{" "}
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
                      <code className="font-mono text-zinc-300">.json</code>{" "}
                      backup and enter its passphrase to recover your exact
                      PayAddress and 4 keys.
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
                  <span className="min-w-0 break-words">{backupNotice}</span>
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

        {/* Settlement Rail Card: Gasless Shielded Relayer (Default) + EIP-6963 Wallets + Mobile Deep Links */}
        <section className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-400">
                {useGaslessDefault ? (
                  <Zap className="h-5 w-5" />
                ) : (
                  <Wallet className="h-5 w-5" />
                )}
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-zinc-100">
                  BNB Smart Chain Settlement
                </h2>
                <p className="font-mono text-xs text-zinc-500">
                  {BSC_TESTNET_CONFIG.chainName} · Chain ID{" "}
                  {BSC_TESTNET_CONFIG.chainId}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setUseGaslessDefault((prev) => !prev)}
              className={`inline-flex min-h-[40px] w-full shrink-0 items-center justify-center gap-1.5 rounded-full border px-3 py-1.5 font-mono text-[11px] font-medium transition sm:w-auto sm:py-1 ${
                useGaslessDefault
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "border-amber-500/40 bg-amber-500/15 text-amber-300"
              }`}
            >
              {useGaslessDefault ? (
                <>
                  <Zap className="h-3 w-3 shrink-0" />
                  <span>Gasless Relayer: Default</span>
                </>
              ) : (
                <>
                  <Wallet className="h-3 w-3 shrink-0" />
                  <span>Self-Custody Wallet</span>
                </>
              )}
            </button>
          </div>

          <div className="mt-5 min-w-0 space-y-3">
            {/* Gasless Shielded Relayer Status Box */}
            {useGaslessDefault && (
              <div
                className={`min-w-0 rounded-xl border p-3.5 text-xs text-zinc-300 ${
                  relayerStatus?.configured
                    ? "border-emerald-500/25 bg-emerald-500/5"
                    : "border-amber-500/30 bg-amber-500/5"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`font-semibold ${
                      relayerStatus?.configured
                        ? "text-emerald-300"
                        : "text-amber-300"
                    }`}
                  >
                    Gasless Shielded Relayer (Default · Works on Every Phone)
                  </span>
                  {relayerStatus?.configured ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      Relayer Live · {relayerStatus.balanceBnb} tBNB
                    </span>
                  ) : (
                    <span className="rounded-full border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] text-amber-200">
                      Relayer Key Not Configured
                    </span>
                  )}
                </div>
                <p className="mt-1.5 leading-relaxed text-zinc-400">
                  {relayerStatus?.configured ? (
                    <>
                      EgoShield’s BSC Testnet relayer pays gas and calls{" "}
                      <code className="font-mono text-amber-300">
                        EgoShieldPool ({shortenAddress(activePoolAddress)})
                      </code>{" "}
                      to settle directly to your AnomaPay PayAddress on-chain—no
                      wallet app required.
                    </>
                  ) : (
                    <>
                      Gasless on-chain settlement requires{" "}
                      <code className="break-all font-mono text-zinc-200">
                        BSC_TESTNET_RELAYER_PRIVATE_KEY
                      </code>{" "}
                      to be configured on the server. Connect an injected EVM
                      wallet below (MetaMask, Rabby, etc.) to broadcast live
                      transactions directly to{" "}
                      <code className="font-mono text-amber-300">
                        EgoShieldPool
                      </code>
                      .
                    </>
                  )}
                </p>
              </div>
            )}

            {/* Connected External Wallet Status */}
            {walletState && (
              <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-mono text-zinc-400">
                    {walletState.walletName}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] ${
                        walletState.isCorrectChain
                          ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30"
                          : "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30"
                      }`}
                    >
                      {walletState.isCorrectChain
                        ? "BSC Testnet (97)"
                        : `Wrong Chain (${walletState.chainId})`}
                    </span>
                    <span className="font-mono text-emerald-400">
                      {walletState.balanceBnb} tBNB
                    </span>
                    <button
                      type="button"
                      onClick={handleDisconnectWallet}
                      title="Disconnect wallet"
                      className="rounded p-1.5 text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <p className="mt-1.5 min-w-0 truncate font-mono text-xs text-zinc-200">
                  {walletState.address}
                </p>

                {!walletState.isCorrectChain && (
                  <button
                    type="button"
                    onClick={handleSwitchChain}
                    disabled={switchingChain}
                    className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-3 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400 disabled:opacity-50 sm:w-auto"
                  >
                    {switchingChain ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5" />
                    )}
                    <span>Switch to BNB Smart Chain Testnet (Chain 97)</span>
                  </button>
                )}
              </div>
            )}

            {walletError && (
              <p className="break-words rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {walletError}
              </p>
            )}

            {/* External Wallet Options: EIP-6963 Wallets + Mobile Deep Links */}
            <div className="space-y-2.5 pt-1">
              <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                Optional: Connect EIP-6963 Wallet or Mobile Wallet App (Chain 97)
              </p>

              <div className="flex flex-wrap items-center gap-2">
                {discoveredWallets.map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    onClick={() => handleConnectInjected(w)}
                    disabled={connectingWalletId !== null}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    {connectingWalletId === w.id ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                    ) : (
                      <Wallet className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span>{w.name}</span>
                  </button>
                ))}

                {/* Mobile Deep Links when no injected wallet exists in mobile Safari/Chrome */}
                {isMobile && discoveredWallets.length === 0 && deepLinks && (
                  <>
                    <a
                      href={deepLinks.metamask}
                      className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20"
                    >
                      <Smartphone className="h-3.5 w-3.5 shrink-0" />
                      <span>Open in MetaMask</span>
                    </a>
                    <a
                      href={deepLinks.trust}
                      className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-zinc-200 transition hover:border-zinc-600"
                    >
                      <Smartphone className="h-3.5 w-3.5 shrink-0" />
                      <span>Open in Trust Wallet</span>
                    </a>
                  </>
                )}

                <a
                  href={`${BSC_TESTNET_CONFIG.explorerUrl}/address/${activePoolAddress}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-[44px] items-center gap-1 px-2 font-mono text-xs text-zinc-400 hover:text-zinc-200"
                >
                  <span>EgoShieldPool on BscScan</span>
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Pending Earnings Queue */}
      <section className="mt-6 min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 sm:mt-8 sm:p-6">
        <div className="flex flex-col justify-between gap-4 border-b border-zinc-800 pb-5 md:flex-row md:items-center">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-zinc-100">
              Pending Earnings Queue
            </h2>
            <p className="mt-1 text-xs text-zinc-400">
              Verified, AES-256-GCM encrypted clips ready for private batch
              settlement on BNB Chain.
            </p>
          </div>

          <div className="grid w-full grid-cols-2 gap-4 rounded-xl border border-zinc-800 bg-zinc-950/80 px-4 py-3 md:flex md:w-auto md:items-center md:gap-6 md:py-2.5">
            <div className="min-w-0">
              <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                Total Owed (USD)
              </p>
              <p className="truncate font-mono text-xl font-bold text-emerald-400">
                ${totalPendingUsd.toFixed(2)}
              </p>
            </div>
            <div className="hidden h-8 w-px bg-zinc-800 md:block" />
            <div className="min-w-0 border-l border-zinc-800 pl-4 md:border-l-0 md:pl-0">
              <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                Est. Payout (tBNB)
              </p>
              <p className="truncate font-mono text-xl font-bold text-amber-300">
                {totalPendingBnb.toFixed(5)}
              </p>
            </div>
          </div>
        </div>

        {pendingSubmissions.length === 0 ? (
          <div className="py-10 text-center">
            <p className="text-sm text-zinc-400">
              No pending POV submissions in your queue right now.
            </p>
            <Link
              href="/tasks"
              className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
            >
              <span>Record a POV Clip to Earn</span>
            </Link>
          </div>
        ) : (
          <>
            <div className="mt-4 divide-y divide-zinc-800/80 rounded-xl border border-zinc-800 bg-zinc-950/60">
              {pendingSubmissions.map((sub) => (
                <div
                  key={sub.id}
                  className="flex min-w-0 flex-col justify-between gap-3 p-3.5 sm:flex-row sm:items-center sm:p-4"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-zinc-100">
                        {sub.taskTitle}
                      </span>
                      <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300 ring-1 ring-emerald-500/20">
                        QA {sub.qa.motionScore}/100
                      </span>
                      {sub.aiVerification && (
                        <span
                          className={`rounded-md px-2 py-0.5 font-mono text-[10px] ring-1 ${
                            sub.aiVerification.verified
                              ? "bg-emerald-500/10 text-emerald-300 ring-emerald-500/25"
                              : "bg-red-500/10 text-red-300 ring-red-500/25"
                          }`}
                        >
                          {sub.aiVerification.verified
                            ? `AI Verified ${sub.aiVerification.confidence}%`
                            : `AI Rejected ${sub.aiVerification.confidence}%`}
                        </span>
                      )}
                      {sub.nymRouting && (
                        <span
                          className={`rounded-md px-2 py-0.5 font-mono text-[10px] ring-1 ${
                            sub.nymRouting.sphinxEchoVerified
                              ? "bg-cyan-500/15 text-cyan-200 ring-cyan-500/35"
                              : sub.nymRouting.isLiveMixnet
                                ? "bg-cyan-500/10 text-cyan-300 ring-cyan-500/25"
                                : "bg-amber-500/10 text-amber-300 ring-amber-500/25"
                          }`}
                          title={`Nym Mixnet Address: ${sub.nymRouting.mixnetAddress}`}
                        >
                          {sub.nymRouting.sphinxEchoVerified
                            ? `Sphinx Verified · ${sub.nymRouting.latencyMs}ms · Zero IP`
                            : sub.nymRouting.isLiveMixnet
                              ? `Nym Routed · ${sub.nymRouting.latencyMs}ms`
                              : `Nym Fallback · ${sub.nymRouting.latencyMs}ms`}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 break-words font-mono text-xs text-zinc-500">
                      {sub.labAlias} · {sub.durationSec}s · SHA-256{" "}
                      {truncateHash(sub.contentCommitmentSha256, 8, 6)}
                    </p>
                  </div>
                  <div className="shrink-0 text-left sm:text-right">
                    <p className="font-mono text-sm font-semibold text-emerald-400">
                      ${sub.payoutUsd.toFixed(2)}
                    </p>
                    <p className="font-mono text-xs text-zinc-500">
                      {(
                        sub.payoutBnbEstimate || sub.payoutUsd / BNB_USD_RATE
                      ).toFixed(5)}{" "}
                      tBNB
                    </p>
                  </div>
                </div>
              ))}
            </div>

            {/* Unified Always-On Privacy Stack + Settle CTA */}
            <div className="mt-5 flex flex-col justify-between gap-3 sm:gap-4 lg:flex-row lg:items-center">
              <div className="inline-flex min-w-0 items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 font-mono text-xs text-emerald-300">
                <Network className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
                <span className="min-w-0">
                  Privacy Stack: <strong>Nym Mixnet + AnomaPay Shielded</strong>{" "}
                  (Always On)
                </span>
              </div>

              <button
                type="button"
                onClick={handleSettlePrivately}
                disabled={settling || !keyring}
                className="inline-flex min-h-[48px] w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-6 py-3 text-sm font-semibold text-zinc-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400 disabled:opacity-50 lg:w-auto"
              >
                {settling ? (
                  <>
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                    <span>Settling on EgoShieldPool...</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="h-4 w-4 shrink-0" />
                    <span>
                      {useGaslessDefault
                        ? "Claim Gasless Private Payout"
                        : "Settle Privately via Connected Wallet"}
                    </span>
                  </>
                )}
              </button>
            </div>
          </>
        )}

        {settleError && (
          <p className="mt-4 break-words rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
            {settleError}
          </p>
        )}

        {settleSuccessId && (
          <div className="mt-4 flex min-w-0 items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 break-words">
              Shielded settlement completed on BSC Testnet! Receipt{" "}
              <code className="break-all font-mono font-semibold">
                {settleSuccessId}
              </code>{" "}
              is anchored below with selective disclosure proof.
            </span>
          </div>
        )}
      </section>

      {/* Settlement Receipts & Privacy Explorer Comparison */}
      <section className="mt-6 min-w-0 sm:mt-8">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-zinc-100">
              Settlement Receipts &amp; Privacy Explorer Comparison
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
            the live BSC Testnet transaction and selective disclosure breakdown.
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

                  {/* Split View */}
                  <div className="grid divide-y divide-zinc-800 lg:grid-cols-2 lg:divide-x lg:divide-y-0">
                    {/* Left: What Public BscScan Sees */}
                    <div className="min-w-0 p-4 sm:p-5">
                      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-300">
                        <Eye className="h-4 w-4 shrink-0" />
                        <span>What Public BscScan Sees</span>
                      </div>
                      <p className="mt-1.5 text-xs text-zinc-400">
                        Zero link to your home video, task category, lab
                        sponsor, or personal earnings.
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

      {/* Cryptographic Verifier (AnomaPay 135-Byte CRC32 + Selective Disclosure Audit Proof) */}
      <AnomaVerifier
        currentPayAddress={keyring?.payAddress ?? null}
        latestReceipt={receipts[0] ?? null}
      />
    </div>
  );
}
