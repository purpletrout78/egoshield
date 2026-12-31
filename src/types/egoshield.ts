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
  escrowCommitment: string; // Real keccak256 on-chain commitment hash
  escrowTxHash?: string; // Real BSC Testnet registerBountyCommitment tx hash
  labKeyId?: string; // Registered Robotics Lab operator key ID that owns this bounty
  labAuthPublicKeyJwk?: JsonWebKey; // Public ECDSA P-256 JWK bound to this bounty (never contains 'd')
  createdAt: string;
}

export interface RegisteredLabKeyRecord {
  labKeyId: string;
  labAlias: string;
  publicKeyJwk: JsonWebKey;
  registeredAt: string;
  mode: "production_authorized" | "sandbox_open_enrollment";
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

export interface NymRoutingProof {
  mixnetAddress: string;
  gatewayId?: string;
  packetSent: boolean;
  sphinxEchoVerified?: boolean;
  hops?: number;
  latencyMs: number;
  isLiveMixnet: boolean;
  zeroIpStored?: boolean;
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
  keyWrapAlgorithm?: "RSA-OAEP-256" | "legacy-raw";
  keyEscrowed?: boolean;
  labKeyFingerprint?: string;
  encryptedClipUrl?: string;
  clipMimeType?: string;
  privacyChecklist: PrivacyChecklist;
  qa: QaMetrics;
  aiVerification?: AiVerificationResult;
  status: "pending_payout" | "settled_privately";
  settlementReceiptId?: string;
  contributorPayAddress?: string;
  contributorAuthPublicKeyJwk?: JsonWebKey;
  labApprovedAt?: string;
  nymRouting?: NymRoutingProof;
}

export interface ShieldedKeyring {
  payAddress: string; // Real 135-byte CRC32-checksummed AnomaPay PayAddress
  authorityKeyHex: string;
  nullifierKeyHex: string;
  discoveryKeyHex: string;
  encryptionKeyHex: string;
  authPublicKeyJwk?: JsonWebKey; // Device ECDSA P-256 public key bound to payAddress
  authPrivateKeyJwk?: JsonWebKey; // Device ECDSA P-256 private key kept strictly client-side
  sdkKeyringJson?: string; // Serialized @anomaorg/anoma-app-sdk UserKeyringJson for backup/restore
  sdkBacked?: boolean;
  createdAt: string;
}

export interface EncryptedKeyringBackup {
  schema: "egoshield.anomapay-keyring-backup.v1";
  createdAt: string;
  payAddress: string;
  kdf: "PBKDF2-SHA256";
  iterations: number;
  saltHex: string;
  ivHex: string;
  ciphertextBase64: string;
  sdkBacked: boolean;
}

export interface SettlementReceipt {
  id: string;
  settledAt: string;
  chainId: number;
  chainName: string;
  protocol: PrivacyProtocol;
  contractAddress?: string;
  txHash: string;
  blockNumber?: number;
  isLiveTestnetTx: boolean;
  settlementMode?: "relayer" | "wallet";
  relayerAddress?: string;
  nullifierHash: string;
  poolCommitment: string;
  contentRoot?: string;
  recipientPayAddress: string;
  contributorAuthPublicKeyJwk?: JsonWebKey;
  submissionIds: string[];
  totalAmountUsd: number;
  totalAmountBnb: number;
  selectiveDisclosureProof: string; // JSON-serializable proof hash for tax/audit
  approvedByLab?: boolean;
}

export interface WithdrawalRecord {
  id: string;
  withdrawnAt: string;
  recipientWalletAddress: string;
  sourcePayAddress?: string; // Never persisted or returned publicly; kept only in local contributor view
  sourcePayAddressHash: string; // SHA-256(sourcePayAddress) stored server-side for privacy-preserving scoping
  amountUsd: number;
  amountBnb: number;
  txHash: string;
  blockNumber?: number;
  chainId: number;
  explorerUrl: string;
  receiptIds: string[];
}

export interface OnChainSettlementEntry {
  nullifierHash: string;
  poolCommitment: string;
  contentRoot: string;
  clipCount: number;
  settledAt: number;
  submitter: string;
  relayer?: string;
}

export interface OnChainPoolStats {
  contractAddress: string;
  deployTxHash: string;
  chainId: number;
  chainName: string;
  totalBounties: number;
  totalSettlements: number;
  totalSettledClips: number;
  escrowBalanceBnb?: string;
  totalEscrowedBnb?: string;
  totalReleasedBnb?: string;
  totalWithdrawals?: number;
  recentSettlements: OnChainSettlementEntry[];
  fetchedAt: string;
  rpcHealthy: boolean;
}
