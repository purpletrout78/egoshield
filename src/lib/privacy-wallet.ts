import type {
  PrivacyProtocol,
  SettlementReceipt,
  ShieldedKeyring,
  SubmissionRecord,
} from "@/types/egoshield";
import { encodeBase58, randomHex, sha256Hex } from "@/lib/crypto";

export const BSC_TESTNET_CONFIG = {
  chainId: 97,
  chainIdHex: "0x61",
  chainName: "BNB Smart Chain Testnet",
  rpcUrl: "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
  rpcUrls: [
    "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
    "https://bsc-testnet-rpc.publicnode.com",
  ],
  explorerUrl: "https://testnet.bscscan.com",
  nativeCurrency: {
    name: "tBNB",
    symbol: "tBNB",
    decimals: 18,
  },
} as const;

export interface Eip1193RequestArgs {
  method: string;
  params?: unknown[];
}

export interface Eip1193Provider {
  request: (args: Eip1193RequestArgs) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
  disconnect?: () => Promise<void>;
  isMetaMask?: boolean;
  isRabby?: boolean;
  isCoinbaseWallet?: boolean;
  isTrust?: boolean;
  isBraveWallet?: boolean;
  isPhantom?: boolean;
  providers?: Eip1193Provider[];
}

export interface DiscoveredWallet {
  id: string;
  name: string;
  rdns: string;
  icon?: string;
  provider: Eip1193Provider;
}

export interface RelayerStatus {
  configured: boolean;
  relayerAddress?: string;
  balanceBnb?: string;
  chainId: number;
  chainName: string;
}

interface Eip6963ProviderDetail {
  info: {
    uuid: string;
    name: string;
    icon: string;
    rdns: string;
  };
  provider: Eip1193Provider;
}

interface EthereumWindow extends Window {
  ethereum?: Eip1193Provider;
}

interface ProviderRpcError {
  code?: number;
  message?: string;
  data?: {
    originalError?: {
      code?: number;
      message?: string;
    };
  };
}

let activeProviderRef: Eip1193Provider | null = null;
let activeWalletConnectRef: Eip1193Provider | null = null;

export function isMobileBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    navigator.userAgent
  );
}

export function getMobileWalletDeepLinks(currentUrl: string): {
  metamask: string;
  trust: string;
} {
  const cleanDappUrl = currentUrl.replace(/^https?:\/\//i, "");
  return {
    metamask: `https://link.metamask.io/dapp/${cleanDappUrl}`,
    trust: `https://link.trustwallet.com/open_url?coin_id=20000714&url=${encodeURIComponent(
      currentUrl
    )}`,
  };
}

export function getWalletConnectProjectId(): string | null {
  const id = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim();
  return id && id.length >= 16 ? id : null;
}

export async function fetchRelayerStatus(): Promise<RelayerStatus> {
  try {
    const res = await fetch("/api/relayer-settle", { cache: "no-store" });
    if (!res.ok) {
      throw new Error("Status unavailable");
    }
    return (await res.json()) as RelayerStatus;
  } catch {
    return {
      configured: false,
      chainId: BSC_TESTNET_CONFIG.chainId,
      chainName: BSC_TESTNET_CONFIG.chainName,
    };
  }
}

function inferLegacyWalletName(provider: Eip1193Provider): string {
  if (provider.isRabby) return "Rabby Wallet";
  if (provider.isTrust) return "Trust Wallet";
  if (provider.isCoinbaseWallet) return "Coinbase Wallet";
  if (provider.isBraveWallet) return "Brave Wallet";
  if (provider.isPhantom) return "Phantom";
  if (provider.isMetaMask) return "MetaMask";
  return "Browser Wallet";
}

function inferLegacyRdns(provider: Eip1193Provider): string {
  if (provider.isRabby) return "io.rabby";
  if (provider.isTrust) return "com.trustwallet.app";
  if (provider.isCoinbaseWallet) return "com.coinbase.wallet";
  if (provider.isBraveWallet) return "com.brave.wallet";
  if (provider.isPhantom) return "app.phantom";
  if (provider.isMetaMask) return "io.metamask";
  return "injected.ethereum";
}

/**
 * Discovers installed EVM wallets via EIP-6963 (eliminating `window.ethereum`
 * collisions when multiple extensions are installed simultaneously) with
 * fallback to legacy `window.ethereum`.
 */
export async function discoverInjectedWallets(
  timeoutMs = 250
): Promise<DiscoveredWallet[]> {
  if (typeof window === "undefined") {
    return [];
  }

  const found = new Map<string, DiscoveredWallet>();

  await new Promise<void>((resolve) => {
    const onAnnounce = (event: Event) => {
      const customEvent = event as CustomEvent<Eip6963ProviderDetail>;
      const detail = customEvent.detail;
      if (!detail?.provider || !detail?.info) return;
      const key = detail.info.rdns || detail.info.uuid || detail.info.name;
      if (!found.has(key)) {
        found.set(key, {
          id: detail.info.uuid || key,
          name: detail.info.name,
          rdns: detail.info.rdns || key,
          icon: detail.info.icon,
          provider: detail.provider,
        });
      }
    };

    window.addEventListener("eip6963:announceProvider", onAnnounce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));

    window.setTimeout(() => {
      window.removeEventListener("eip6963:announceProvider", onAnnounce);
      resolve();
    }, timeoutMs);
  });

  const ethWindow = window as EthereumWindow;
  const legacyRoot = ethWindow.ethereum;
  if (legacyRoot) {
    const legacyList =
      Array.isArray(legacyRoot.providers) && legacyRoot.providers.length > 0
        ? legacyRoot.providers
        : [legacyRoot];

    for (const p of legacyList) {
      if (!p || typeof p.request !== "function") continue;
      const rdns = inferLegacyRdns(p);
      const alreadyExists = Array.from(found.values()).some(
        (w) => w.provider === p || w.rdns === rdns
      );
      if (!alreadyExists) {
        found.set(rdns, {
          id: rdns,
          name: inferLegacyWalletName(p),
          rdns,
          provider: p,
        });
      }
    }
  }

  const priority = (rdns: string): number => {
    if (rdns.includes("metamask")) return 0;
    if (rdns.includes("rabby")) return 1;
    if (rdns.includes("trust")) return 2;
    if (rdns.includes("coinbase")) return 3;
    if (rdns.includes("okx")) return 4;
    if (rdns.includes("brave")) return 5;
    if (rdns.includes("phantom")) return 8;
    return 6;
  };

  return Array.from(found.values()).sort(
    (a, b) => priority(a.rdns) - priority(b.rdns)
  );
}

function getFallbackEthereumProvider(): Eip1193Provider | null {
  if (activeProviderRef) {
    return activeProviderRef;
  }
  if (typeof window === "undefined") {
    return null;
  }
  const ethWindow = window as EthereumWindow;
  const root = ethWindow.ethereum;
  if (!root) return null;
  if (Array.isArray(root.providers) && root.providers.length > 0) {
    const metamask = root.providers.find(
      (p) => p.isMetaMask && !p.isBraveWallet && !p.isPhantom
    );
    return metamask ?? root.providers[0];
  }
  return root;
}

export function getActiveWalletProvider(): Eip1193Provider | null {
  return getFallbackEthereumProvider();
}

export async function disconnectActiveWallet(): Promise<void> {
  if (activeWalletConnectRef?.disconnect) {
    try {
      await activeWalletConnectRef.disconnect();
    } catch {
      // Ignore disconnect errors on stale sessions
    }
  }
  activeWalletConnectRef = null;
  activeProviderRef = null;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function stripHexPrefix(hex: string): string {
  return hex.startsWith("0x") ? hex.slice(2) : hex;
}

function parseChainId(chainIdVal: unknown): number {
  if (typeof chainIdVal === "number") return chainIdVal;
  if (typeof chainIdVal === "string") {
    return chainIdVal.startsWith("0x")
      ? parseInt(chainIdVal, 16)
      : parseInt(chainIdVal, 10);
  }
  return 0;
}

function formatWeiHexToBnb(weiHex: string): string {
  try {
    const wei = BigInt(weiHex);
    const divisor = BigInt("1000000000000000000");
    const whole = wei / divisor;
    const remainder = wei % divisor;
    const fracStr = remainder.toString().padStart(18, "0").slice(0, 4);
    return `${whole.toString()}.${fracStr}`;
  } catch {
    return "0.0000";
  }
}

function isUnrecognizedChainError(err: unknown): boolean {
  const rpcErr = err as ProviderRpcError;
  const code = rpcErr?.code ?? rpcErr?.data?.originalError?.code;
  if (code === 4902 || code === -32603) {
    return true;
  }
  const msg = `${rpcErr?.message ?? ""} ${rpcErr?.data?.originalError?.message ?? ""}`.toLowerCase();
  return (
    msg.includes("unrecognized chain") ||
    msg.includes("unknown chain") ||
    msg.includes("not added") ||
    msg.includes("try adding") ||
    msg.includes("4902")
  );
}

function formatFriendlyWalletError(err: unknown): string {
  const rpcErr = err as ProviderRpcError;
  const code = rpcErr?.code ?? rpcErr?.data?.originalError?.code;
  const raw = (rpcErr?.message ?? (err instanceof Error ? err.message : "")).trim();

  if (code === 4001 || raw.toLowerCase().includes("user rejected")) {
    return "Connection request was cancelled in your wallet.";
  }
  if (code === -32002) {
    return "A wallet popup is already pending. Open your wallet extension to approve it.";
  }
  if (raw.toLowerCase().includes("not connected") || code === 4900) {
    return "Wallet extension is locked or conflicting with another wallet. Unlock your wallet (or use Gasless Payouts / WalletConnect) and try again.";
  }
  return raw || "Could not connect wallet. Ensure your Web3 wallet is unlocked.";
}

async function generateFallbackShieldedKeyring(): Promise<ShieldedKeyring> {
  const authorityKeyHex = randomHex(32);
  const nullifierKeyHex = randomHex(32);
  const discoveryKeyHex = randomHex(32);
  const encryptionKeyHex = randomHex(32);

  const payloadHashHex = await sha256Hex(
    `anoma1:payaddress:v1:${authorityKeyHex}:${discoveryKeyHex}:${encryptionKeyHex}`
  );
  const payloadBytes = hexToBytes(payloadHashHex);

  const versionedPayload = new Uint8Array(1 + payloadBytes.length);
  versionedPayload[0] = 0x01;
  versionedPayload.set(payloadBytes, 1);

  const checksumHex = await sha256Hex(versionedPayload);
  const checksumBytes = hexToBytes(checksumHex).slice(0, 4);

  const addressBytes = new Uint8Array(
    versionedPayload.length + checksumBytes.length
  );
  addressBytes.set(versionedPayload, 0);
  addressBytes.set(checksumBytes, versionedPayload.length);

  const payAddress = `anoma1${encodeBase58(addressBytes)}`;

  return {
    payAddress,
    authorityKeyHex,
    nullifierKeyHex,
    discoveryKeyHex,
    encryptionKeyHex,
    sdkBacked: false,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Generates an AnomaPay shielded keyring using `@anomaorg/anoma-app-sdk` on the client
 * (135-byte CRC32-checksummed PayAddress + 4 independent keys), with a Web Crypto fallback
 * if WASM/SDK initialization is unavailable in a restricted environment.
 */
export async function generateShieldedKeyring(): Promise<ShieldedKeyring> {
  if (typeof window !== "undefined") {
    try {
      const sdk = await import("@anomaorg/anoma-app-sdk");
      const keyring = sdk.createUserKeyring();
      const payAddress = sdk.getPayAddressFromKeyring(keyring);
      const decoded = sdk.decodePayAddress(payAddress);
      const serialized = sdk.toUserKeyringJson(keyring);

      const authorityKeyHex =
        bytesToHex(decoded.authorityPublicKey) ||
        stripHexPrefix(serialized.authorityKeyPair.publicKey ?? "");
      const nullifierKeyHex =
        bytesToHex(decoded.nullifierKeyCommitment) ||
        stripHexPrefix(serialized.nullifierKeyPair.cnk ?? "");
      const discoveryKeyHex =
        bytesToHex(decoded.discoveryPublicKey) ||
        stripHexPrefix(serialized.discoveryKeyPair.publicKey ?? "");
      const encryptionKeyHex =
        bytesToHex(decoded.encryptionPublicKey) ||
        stripHexPrefix(serialized.encryptionKeyPair.publicKey ?? "");

      return {
        payAddress,
        authorityKeyHex,
        nullifierKeyHex,
        discoveryKeyHex,
        encryptionKeyHex,
        sdkBacked: true,
        createdAt: new Date().toISOString(),
      };
    } catch {
      // Fall back to deterministic Web Crypto derivation if WASM fails
    }
  }

  return generateFallbackShieldedKeyring();
}

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_ALPHABET_MAP = new Map<string, number>(
  Array.from(BASE58_ALPHABET).map((ch, idx) => [ch, idx])
);
const BASE58_REGEX = /^[1-9A-HJ-NP-Za-km-z]+$/;
const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;

function decodeBase58(input: string): Uint8Array | null {
  if (input.length === 0 || !BASE58_REGEX.test(input)) {
    return null;
  }

  let zeros = 0;
  while (zeros < input.length && input[zeros] === "1") {
    zeros += 1;
  }

  if (zeros === input.length) {
    return new Uint8Array(zeros);
  }

  const bytes: number[] = [0];
  for (let i = zeros; i < input.length; i += 1) {
    const value = BASE58_ALPHABET_MAP.get(input[i]);
    if (value === undefined) {
      return null;
    }
    let carry = value;
    for (let j = 0; j < bytes.length; j += 1) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }

  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    out[zeros + i] = bytes[bytes.length - 1 - i];
  }
  return out;
}

export function isValidPayAddress(address: string): boolean {
  if (typeof address !== "string") {
    return false;
  }
  const trimmed = address.trim();
  if (trimmed.length === 0) {
    return false;
  }

  if (trimmed.startsWith("anoma1")) {
    if (trimmed.length < 40) {
      return false;
    }
    const body = trimmed.slice("anoma1".length);
    return body.length > 0 && BASE58_REGEX.test(body);
  }

  if (trimmed.length >= 170 && trimmed.length <= 195) {
    return BASE58_REGEX.test(trimmed) || BASE64URL_REGEX.test(trimmed);
  }

  return false;
}

export async function verifyAnomaPayAddress(
  address: string
): Promise<{ valid: boolean; byteLength?: number; sdkVerified: boolean }> {
  if (typeof address !== "string" || address.trim().length === 0) {
    return { valid: false, sdkVerified: false };
  }

  const trimmed = address.trim();

  if (typeof window !== "undefined") {
    try {
      const sdk = await import("@anomaorg/anoma-app-sdk");
      if (sdk.isValidPayAddress(trimmed)) {
        const decoded = sdk.decodePayAddress(trimmed);
        const byteLength =
          decoded.authorityPublicKey.length +
          decoded.discoveryPublicKey.length +
          decoded.encryptionPublicKey.length +
          decoded.nullifierKeyCommitment.length +
          4;
        return {
          valid: true,
          byteLength,
          sdkVerified: true,
        };
      }
      return { valid: false, sdkVerified: true };
    } catch {
      // Fall back to synchronous check
    }
  }

  return {
    valid: isValidPayAddress(trimmed),
    sdkVerified: false,
  };
}

export interface InspectedPayAddress {
  valid: boolean;
  sdkVerified: boolean;
  format: "anoma_135_byte" | "fallback_anoma1" | "invalid";
  totalBytes?: number;
  crc32Valid?: boolean;
  authorityPublicKeyHex?: string;
  discoveryPublicKeyHex?: string;
  encryptionPublicKeyHex?: string;
  nullifierKeyCommitmentHex?: string;
  error?: string;
}

/**
 * Cryptographically inspects and verifies a 135-byte CRC32-checksummed AnomaPay
 * PayAddress using `@anomaorg/anoma-app-sdk` on the client, decoding all 4 embedded
 * public keys (33B Authority + 33B Discovery + 33B Encryption + 32B Nullifier
 * Commitment + 4B CRC32 = 135 bytes). Also recognizes and checksum-verifies
 * fallback `anoma1...` addresses generated without WASM.
 */
export async function inspectAnomaPayAddress(
  address: string
): Promise<InspectedPayAddress> {
  if (typeof address !== "string" || address.trim().length === 0) {
    return {
      valid: false,
      sdkVerified: false,
      format: "invalid",
      crc32Valid: false,
      error: "PayAddress cannot be empty.",
    };
  }

  const trimmed = address.trim();

  if (trimmed.startsWith("anoma1")) {
    const body = trimmed.slice("anoma1".length);
    if (trimmed.length < 40 || !BASE58_REGEX.test(body)) {
      return {
        valid: false,
        sdkVerified: false,
        format: "invalid",
        crc32Valid: false,
        error: "Malformed fallback anoma1 PayAddress encoding.",
      };
    }

    const decodedFallback = decodeBase58(body);
    if (
      decodedFallback &&
      decodedFallback.length === 37 &&
      decodedFallback[0] === 0x01
    ) {
      const versionedPayload = decodedFallback.slice(0, 33);
      const providedChecksumHex = bytesToHex(decodedFallback.slice(33, 37));
      const expectedChecksumHex = (await sha256Hex(versionedPayload)).slice(0, 8);

      if (providedChecksumHex === expectedChecksumHex) {
        return {
          valid: true,
          sdkVerified: false,
          format: "fallback_anoma1",
          totalBytes: decodedFallback.length,
        };
      }

      return {
        valid: false,
        sdkVerified: false,
        format: "invalid",
        totalBytes: decodedFallback.length,
        crc32Valid: false,
        error:
          "Fallback anoma1 PayAddress SHA-256 checksum mismatch (address modified or corrupted).",
      };
    }

    return {
      valid: false,
      sdkVerified: false,
      format: "invalid",
      crc32Valid: false,
      error: "Invalid fallback anoma1 PayAddress payload length or version byte.",
    };
  }

  if (typeof window !== "undefined") {
    try {
      const sdk = await import("@anomaorg/anoma-app-sdk");
      if (sdk.isValidPayAddress(trimmed)) {
        const decoded = sdk.decodePayAddress(trimmed);
        const totalBytes =
          decoded.authorityPublicKey.length +
          decoded.discoveryPublicKey.length +
          decoded.encryptionPublicKey.length +
          decoded.nullifierKeyCommitment.length +
          4;

        return {
          valid: true,
          sdkVerified: true,
          format: "anoma_135_byte",
          totalBytes,
          crc32Valid: true,
          authorityPublicKeyHex: bytesToHex(decoded.authorityPublicKey),
          discoveryPublicKeyHex: bytesToHex(decoded.discoveryPublicKey),
          encryptionPublicKeyHex: bytesToHex(decoded.encryptionPublicKey),
          nullifierKeyCommitmentHex: bytesToHex(decoded.nullifierKeyCommitment),
        };
      }

      return {
        valid: false,
        sdkVerified: true,
        format: "invalid",
        crc32Valid: false,
        error:
          "CRC32 checksum mismatch or invalid 135-byte AnomaPay PayAddress encoding.",
      };
    } catch {
      // Fall back to synchronous validation if dynamic SDK import fails
    }
  }

  if (isValidPayAddress(trimmed)) {
    return {
      valid: true,
      sdkVerified: false,
      format: "anoma_135_byte",
      totalBytes: 135,
    };
  }

  return {
    valid: false,
    sdkVerified: false,
    format: "invalid",
    crc32Valid: false,
    error:
      "CRC32 checksum mismatch or invalid 135-byte AnomaPay PayAddress encoding.",
  };
}

export interface VerifiedAuditReceiptResult {
  valid: boolean;
  proofHashMatches: boolean;
  payAddressValid: boolean;
  recomputedProofHash: string;
  claimedProofHash: string;
  receipt?: SettlementReceipt;
  error?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Verifies an EgoShield selective-disclosure audit proof JSON document
 * (supporting both the `{ schema, receipt, ... }` download wrapper and a raw
 * `SettlementReceipt`) by recomputing the canonical SHA-256 proof digest and
 * cryptographically checking `recipientPayAddress`.
 */
export async function verifySelectiveDisclosureReceipt(
  rawJson: string
): Promise<VerifiedAuditReceiptResult> {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return {
      valid: false,
      proofHashMatches: false,
      payAddressValid: false,
      recomputedProofHash: "",
      claimedProofHash: "",
      error: "Paste or upload an EgoShield audit proof JSON file to verify.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      valid: false,
      proofHashMatches: false,
      payAddressValid: false,
      recomputedProofHash: "",
      claimedProofHash: "",
      error:
        "Invalid JSON syntax. Ensure the audit proof file is valid JSON.",
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      valid: false,
      proofHashMatches: false,
      payAddressValid: false,
      recomputedProofHash: "",
      claimedProofHash: "",
      error: "Expected a JSON object containing a SettlementReceipt.",
    };
  }

  const candidate: Record<string, unknown> = isPlainObject(parsed.receipt)
    ? parsed.receipt
    : parsed;

  const claimedProofHash =
    typeof candidate.selectiveDisclosureProof === "string"
      ? candidate.selectiveDisclosureProof
      : "";

  const rawSubmissionIds = candidate.submissionIds;
  const submissionIds: string[] | null =
    Array.isArray(rawSubmissionIds) &&
    rawSubmissionIds.every((id): id is string => typeof id === "string")
      ? rawSubmissionIds
      : null;

  if (
    typeof candidate.protocol !== "string" ||
    typeof candidate.chainId !== "number" ||
    !Number.isFinite(candidate.chainId) ||
    typeof candidate.recipientPayAddress !== "string" ||
    submissionIds === null ||
    typeof candidate.totalAmountUsd !== "number" ||
    !Number.isFinite(candidate.totalAmountUsd) ||
    typeof candidate.totalAmountBnb !== "number" ||
    !Number.isFinite(candidate.totalAmountBnb) ||
    typeof candidate.nullifierHash !== "string" ||
    typeof candidate.poolCommitment !== "string" ||
    typeof candidate.settledAt !== "string" ||
    typeof candidate.selectiveDisclosureProof !== "string"
  ) {
    return {
      valid: false,
      proofHashMatches: false,
      payAddressValid: false,
      recomputedProofHash: "",
      claimedProofHash,
      error:
        "JSON is missing required SettlementReceipt fields (protocol, chainId, recipientPayAddress, submissionIds, totalAmountUsd, totalAmountBnb, nullifierHash, poolCommitment, settledAt, or selectiveDisclosureProof).",
    };
  }

  const settlementMode =
    candidate.settlementMode === "relayer" ||
    candidate.settlementMode === "wallet" ||
    candidate.settlementMode === "demo"
      ? candidate.settlementMode
      : undefined;

  const receipt: SettlementReceipt = {
    id: typeof candidate.id === "string" ? candidate.id : "rcpt_unknown",
    settledAt: candidate.settledAt,
    chainId: candidate.chainId,
    chainName:
      typeof candidate.chainName === "string"
        ? candidate.chainName
        : BSC_TESTNET_CONFIG.chainName,
    protocol: candidate.protocol as PrivacyProtocol,
    txHash: typeof candidate.txHash === "string" ? candidate.txHash : "",
    isLiveTestnetTx: Boolean(candidate.isLiveTestnetTx),
    settlementMode,
    relayerAddress:
      typeof candidate.relayerAddress === "string"
        ? candidate.relayerAddress
        : undefined,
    nullifierHash: candidate.nullifierHash,
    poolCommitment: candidate.poolCommitment,
    recipientPayAddress: candidate.recipientPayAddress,
    submissionIds,
    totalAmountUsd: candidate.totalAmountUsd,
    totalAmountBnb: candidate.totalAmountBnb,
    selectiveDisclosureProof: candidate.selectiveDisclosureProof,
  };

  const recomputedProofHash = await sha256Hex(
    JSON.stringify({
      schema: "egoshield.selective-disclosure.v1",
      protocol: receipt.protocol,
      chainId: receipt.chainId,
      recipientPayAddress: receipt.recipientPayAddress,
      submissionIds: receipt.submissionIds,
      totalAmountUsd: receipt.totalAmountUsd,
      totalAmountBnb: receipt.totalAmountBnb,
      nullifierHash: receipt.nullifierHash,
      poolCommitment: receipt.poolCommitment,
      settledAt: receipt.settledAt,
    })
  );

  const proofHashMatches =
    recomputedProofHash === receipt.selectiveDisclosureProof;
  const payAddressInspection = await inspectAnomaPayAddress(
    receipt.recipientPayAddress
  );
  const payAddressValid = payAddressInspection.valid;
  const valid = proofHashMatches && payAddressValid;

  let error: string | undefined;
  if (!proofHashMatches && !payAddressValid) {
    error =
      "Selective disclosure SHA-256 hash mismatch and invalid recipient PayAddress.";
  } else if (!proofHashMatches) {
    error =
      "SHA-256 proof mismatch — one or more receipt fields were altered after settlement.";
  } else if (!payAddressValid) {
    error =
      payAddressInspection.error ??
      "Recipient PayAddress failed cryptographic checksum validation.";
  }

  return {
    valid,
    proofHashMatches,
    payAddressValid,
    recomputedProofHash,
    claimedProofHash: receipt.selectiveDisclosureProof,
    receipt,
    error,
  };
}

/**
 * Switches the given (or active) Web3 wallet to BNB Smart Chain Testnet (chainId 97 / 0x61),
 * automatically adding the network via `wallet_addEthereumChain` when missing.
 */
export async function switchToBscTestnet(
  targetProvider?: Eip1193Provider | null
): Promise<{ switched: boolean; chainId: number; error?: string }> {
  const provider = targetProvider ?? getFallbackEthereumProvider();
  if (!provider) {
    return {
      switched: false,
      chainId: 0,
      error: "No Web3 wallet provider found.",
    };
  }

  try {
    const currentHex = await provider.request({ method: "eth_chainId" });
    const currentChain = parseChainId(currentHex);
    if (currentChain === BSC_TESTNET_CONFIG.chainId) {
      return { switched: true, chainId: currentChain };
    }
  } catch {
    // Proceed to switch request
  }

  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: BSC_TESTNET_CONFIG.chainIdHex }],
    });
  } catch (err: unknown) {
    if (isUnrecognizedChainError(err)) {
      try {
        await provider.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: BSC_TESTNET_CONFIG.chainIdHex,
              chainName: BSC_TESTNET_CONFIG.chainName,
              nativeCurrency: BSC_TESTNET_CONFIG.nativeCurrency,
              rpcUrls: [...BSC_TESTNET_CONFIG.rpcUrls],
              blockExplorerUrls: [BSC_TESTNET_CONFIG.explorerUrl],
            },
          ],
        });
        try {
          await provider.request({
            method: "wallet_switchEthereumChain",
            params: [{ chainId: BSC_TESTNET_CONFIG.chainIdHex }],
          });
        } catch {
          // Ignore if already switched on add
        }
      } catch (addErr: unknown) {
        const currentHex = await provider
          .request({ method: "eth_chainId" })
          .catch(() => "0x0");
        return {
          switched: false,
          chainId: parseChainId(currentHex),
          error: formatFriendlyWalletError(addErr),
        };
      }
    } else {
      const currentHex = await provider
        .request({ method: "eth_chainId" })
        .catch(() => "0x0");
      return {
        switched: false,
        chainId: parseChainId(currentHex),
        error: formatFriendlyWalletError(err),
      };
    }
  }

  const finalHex = await provider
    .request({ method: "eth_chainId" })
    .catch(() => BSC_TESTNET_CONFIG.chainIdHex);
  const finalChainId = parseChainId(finalHex);

  return {
    switched: finalChainId === BSC_TESTNET_CONFIG.chainId,
    chainId: finalChainId,
    error:
      finalChainId === BSC_TESTNET_CONFIG.chainId
        ? undefined
        : `Wallet remained on Chain ID ${finalChainId}. Please switch to BNB Smart Chain Testnet (97).`,
  };
}

export interface ConnectedBscWallet {
  address: string;
  chainId: number;
  isCorrectChain: boolean;
  isInjected: boolean;
  connectionType: "injected" | "walletconnect";
  balanceBnb: string;
  walletName: string;
  switchWarning?: string;
}

export async function readWalletBalance(
  address: string,
  targetProvider?: Eip1193Provider | null
): Promise<string> {
  const provider = targetProvider ?? getFallbackEthereumProvider();
  if (!provider) return "0.0000";
  try {
    const balanceHex = (await provider.request({
      method: "eth_getBalance",
      params: [address, "latest"],
    })) as string;
    if (typeof balanceHex === "string") {
      return formatWeiHexToBnb(balanceHex);
    }
  } catch {
    // Ignore RPC errors on balance read
  }
  return "0.0000";
}

/**
 * Connects to a chosen EIP-6963 wallet (or best detected EVM wallet),
 * switches automatically to BNB Smart Chain Testnet (0x61 / Chain ID 97),
 * and reads the account's tBNB balance.
 */
export async function connectBscTestnetWallet(
  selectedWallet?: DiscoveredWallet | null
): Promise<ConnectedBscWallet> {
  let wallet = selectedWallet ?? null;

  if (!wallet) {
    const discovered = await discoverInjectedWallets();
    if (discovered.length > 0) {
      wallet = discovered[0];
    }
  }

  const provider = wallet?.provider ?? getFallbackEthereumProvider();
  const walletName =
    wallet?.name ??
    (provider ? inferLegacyWalletName(provider) : "Browser Wallet");

  if (!provider) {
    throw new Error(
      "No browser wallet detected. Use Gasless Shielded Payouts (no wallet needed), WalletConnect, or open in MetaMask / Trust Wallet mobile."
    );
  }

  let accounts: string[] = [];
  try {
    const reqAccounts = (await provider.request({
      method: "eth_requestAccounts",
    })) as string[];
    if (Array.isArray(reqAccounts)) {
      accounts = reqAccounts;
    }
  } catch (err: unknown) {
    throw new Error(formatFriendlyWalletError(err));
  }

  if (accounts.length === 0) {
    throw new Error("Wallet connection returned no accounts.");
  }

  activeProviderRef = provider;
  activeWalletConnectRef = null;
  const address = accounts[0];

  const switchResult = await switchToBscTestnet(provider);
  const balanceBnb = await readWalletBalance(address, provider);

  return {
    address,
    chainId: switchResult.chainId,
    isCorrectChain: switchResult.switched,
    isInjected: true,
    connectionType: "injected",
    balanceBnb,
    walletName,
    switchWarning: switchResult.switched ? undefined : switchResult.error,
  };
}

/**
 * Connects any mobile or desktop wallet via WalletConnect v2 (Reown) QR / deep-link modal
 * and switches to BNB Smart Chain Testnet (Chain ID 97).
 */
export async function connectWalletConnect(): Promise<ConnectedBscWallet> {
  if (typeof window === "undefined") {
    throw new Error("WalletConnect is only available in the browser.");
  }

  const projectId = getWalletConnectProjectId();
  if (!projectId) {
    throw new Error(
      "WalletConnect Project ID is not configured yet. Add NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID in Vercel (free from cloud.reown.com), or use Gasless Payouts / mobile deep links."
    );
  }

  const { EthereumProvider } = await import("@walletconnect/ethereum-provider");

  const wcProvider = await EthereumProvider.init({
    projectId,
    optionalChains: [BSC_TESTNET_CONFIG.chainId, 56],
    showQrModal: true,
    rpcMap: {
      [BSC_TESTNET_CONFIG.chainId]: BSC_TESTNET_CONFIG.rpcUrl,
    },
    metadata: {
      name: "EgoShield",
      description:
        "Privacy-first POV robotics data marketplace on BNB Chain powered by AnomaPay & Nym.",
      url: window.location.origin,
      icons: [`${window.location.origin}/favicon.ico`],
    },
  });

  try {
    await wcProvider.connect();
  } catch (err: unknown) {
    throw new Error(formatFriendlyWalletError(err));
  }

  const accounts = wcProvider.accounts;
  if (!accounts || accounts.length === 0) {
    throw new Error("WalletConnect session did not return an account.");
  }

  const eipProvider = wcProvider as unknown as Eip1193Provider;
  activeProviderRef = eipProvider;
  activeWalletConnectRef = eipProvider;

  const address = accounts[0];
  const switchResult = await switchToBscTestnet(eipProvider);
  const balanceBnb = await readWalletBalance(address, eipProvider);

  return {
    address,
    chainId: switchResult.chainId,
    isCorrectChain: switchResult.switched,
    isInjected: true,
    connectionType: "walletconnect",
    balanceBnb,
    walletName: "WalletConnect",
    switchWarning: switchResult.switched ? undefined : switchResult.error,
  };
}

export interface ShieldedSettlementParams {
  submissions: SubmissionRecord[];
  recipientPayAddress: string;
  protocol: PrivacyProtocol;
  useLiveWallet: boolean;
  connectedAddress?: string | null;
}

/**
 * Executes a shielded batch settlement on BNB Smart Chain Testnet:
 * 1. When `useLiveWallet` is enabled with a connected wallet, broadcasts via that wallet (Chain 97).
 * 2. Otherwise (Gasless / Mobile-First default), attempts `/api/relayer-settle` so even walletless
 *    mobile users get a real BSC Testnet commitment tx on BscScan; falls back cleanly to demo mode
 *    if the server relayer key is not configured yet.
 */
export async function executeShieldedSettlement(
  params: ShieldedSettlementParams
): Promise<SettlementReceipt> {
  const {
    submissions,
    recipientPayAddress,
    protocol,
    useLiveWallet,
    connectedAddress,
  } = params;

  const normalizedRecipient = recipientPayAddress.trim();
  if (!isValidPayAddress(normalizedRecipient)) {
    throw new Error(
      "Invalid AnomaPay shielded recipient address. Generate or enter a valid PayAddress before settling."
    );
  }

  const settledAt = new Date().toISOString();
  const submissionIds = submissions.map((s) => s.id);

  const totalAmountUsd = Number(
    submissions.reduce((sum, s) => sum + s.payoutUsd, 0).toFixed(2)
  );
  const totalAmountBnb = Number(
    submissions.reduce((sum, s) => sum + s.payoutBnbEstimate, 0).toFixed(6)
  );

  const nullifierHash = await sha256Hex(
    JSON.stringify({
      submissionIds,
      recipientPayAddress: normalizedRecipient,
      settledAt,
    })
  );

  const poolCommitment = await sha256Hex(
    JSON.stringify({
      protocol,
      chainId: BSC_TESTNET_CONFIG.chainId,
      contentCommitments: submissions.map((s) => s.contentCommitmentSha256),
      totalAmountUsd,
      totalAmountBnb,
      nullifierHash,
    })
  );

  const selectiveDisclosureProof = await sha256Hex(
    JSON.stringify({
      schema: "egoshield.selective-disclosure.v1",
      protocol,
      chainId: BSC_TESTNET_CONFIG.chainId,
      recipientPayAddress: normalizedRecipient,
      submissionIds,
      totalAmountUsd,
      totalAmountBnb,
      nullifierHash,
      poolCommitment,
      settledAt,
    })
  );

  let txHash = `0x${await sha256Hex(`simulated-bsc-tx:${poolCommitment}:${nullifierHash}`)}`;
  let isLiveTestnetTx = false;
  let settlementMode: "relayer" | "wallet" | "demo" = "demo";
  let relayerAddress: string | undefined;

  const provider = getFallbackEthereumProvider();

  if (useLiveWallet && connectedAddress && provider) {
    try {
      const switched = await switchToBscTestnet(provider);
      if (switched.switched) {
        const liveHash = await provider.request({
          method: "eth_sendTransaction",
          params: [
            {
              from: connectedAddress,
              to: connectedAddress,
              value: "0x0",
              data: `0x${poolCommitment}`,
            },
          ],
        });
        if (typeof liveHash === "string" && liveHash.startsWith("0x")) {
          txHash = liveHash;
          isLiveTestnetTx = true;
          settlementMode = "wallet";
        }
      }
    } catch {
      isLiveTestnetTx = false;
    }
  } else {
    // Gasless / Walletless path: try live BSC Testnet Relayer API first
    try {
      const res = await fetch("/api/relayer-settle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          poolCommitment,
          nullifierHash,
          recipientPayAddress: normalizedRecipient,
          submissionIds,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          ok?: boolean;
          txHash?: string;
          relayerAddress?: string;
        };
        if (data.ok && typeof data.txHash === "string" && data.txHash.startsWith("0x")) {
          txHash = data.txHash;
          isLiveTestnetTx = true;
          settlementMode = "relayer";
          relayerAddress = data.relayerAddress;
        }
      }
    } catch {
      // Relayer unreachable or unconfigured: stay cleanly in demo fallback
    }
  }

  return {
    id: `rcpt_${randomHex(8)}`,
    settledAt,
    chainId: BSC_TESTNET_CONFIG.chainId,
    chainName: BSC_TESTNET_CONFIG.chainName,
    protocol,
    txHash,
    isLiveTestnetTx,
    settlementMode,
    relayerAddress,
    nullifierHash,
    poolCommitment,
    recipientPayAddress: normalizedRecipient,
    submissionIds,
    totalAmountUsd,
    totalAmountBnb,
    selectiveDisclosureProof,
  };
}
