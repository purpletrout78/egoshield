export type TaskCategory = "Kitchen" | "Laundry" | "Workshop" | "Organizing" | "Cleaning";

export type PrivacyProtocol = "AnomaPay Shielded" | "Nym + AnomaPay";

export interface PovTask {
  id: string;
  title: string;
  category: TaskCategory;
  labAlias: string; // Confidential lab identifier (e.g., "Confidential Lab #04")
  ratePerMinUsd: number;
  minDurationSec: number;
  maxDurationSec: number;
  targetMinutes: number;
  completedMinutes: number;
  description: string;
  framingGuidelines: string[];
  privacyProtocol: PrivacyProtocol;
  escrowCommitment: string; // Simulated/on-chain commitment hash
  createdAt: string;
}

export interface PrivacyChecklist {
  faceRedactionEnabled: boolean;
  audioStripped: boolean;
  exifMetadataRemoved: boolean;
  clientSideEncrypted: boolean;
  nymMixnetRouted: boolean;
}

export type BackendStorageMode = "vercel_blob" | "local_fallback";

export interface AiVerificationResult {
  verified: boolean;
  matchesTask: boolean;
  piiSafe: boolean;
  confidence: number; // 0-100
  detectedAction: string;
  reason: string;
  mode: "gemini_vision" | "openai_vision" | "heuristic_fallback";
}

export interface QaMetrics {
  durationSec: number;
  motionScore: number; // 0-100
  redactedRegionsCount: number;
  passed: boolean;
  notes: string;
}

export interface SubmissionRecord {
  id: string;
  taskId: string;
  taskTitle: string;
  labAlias: string;
  createdAt: string;
  durationSec: number;
  payoutUsd: number;
  payoutBnbEstimate: number;
  videoSizeBytes: number;
  encryptedSizeBytes: number;
  contentCommitmentSha256: string;
  encryptionIvHex: string;
  encryptionKeyFingerprint: string;
  wrappedKeyBase64?: string;
  encryptedClipUrl?: string;
  clipMimeType?: string;
  privacyChecklist: PrivacyChecklist;
  qa: QaMetrics;
  aiVerification?: AiVerificationResult;
  status: "pending_payout" | "settled_privately";
  settlementReceiptId?: string;
  nymRouting?: {
    mixnetAddress: string;
    packetSent: boolean;
    latencyMs: number;
    isLiveMixnet: boolean;
  };
}

export interface ShieldedKeyring {
  payAddress: string; // Real 135-byte CRC32-checksummed AnomaPay PayAddress
  authorityKeyHex: string;
  nullifierKeyHex: string;
  discoveryKeyHex: string;
  encryptionKeyHex: string;
  sdkBacked?: boolean;
  createdAt: string;
}

export interface SettlementReceipt {
  id: string;
  settledAt: string;
  chainId: number;
  chainName: string;
  protocol: PrivacyProtocol;
  txHash: string;
  isLiveTestnetTx: boolean;
  settlementMode?: "relayer" | "wallet" | "demo";
  relayerAddress?: string;
  nullifierHash: string;
  poolCommitment: string;
  recipientPayAddress: string;
  submissionIds: string[];
  totalAmountUsd: number;
  totalAmountBnb: number;
  selectiveDisclosureProof: string; // JSON-serializable proof hash for tax/audit
}
