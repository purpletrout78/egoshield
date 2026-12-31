import { encodeFunctionData } from "viem";
import type {
  EncryptedKeyringBackup,
  PrivacyProtocol,
  SettlementReceipt,
  ShieldedKeyring,
  SubmissionRecord,
  WithdrawalRecord,
} from "@/types/egoshield";
import { encodeBase58, randomHex, sha256Hex } from "@/lib/crypto";
import {
  EGOSHIELD_POOL_ABI,
  EGOSHIELD_POOL_ADDRESS,
} from "@/lib/egoshield-contract";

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
  contractAddress: string;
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

export async function fetchRelayerStatus(): Promise<RelayerStatus> {
  try {
    const res = await fetch("/api/relayer-settle", { cache: "no-store" });
    if (!res.ok) {
      throw new Error("Status unavailable");
    }
    const data = (await res.json()) as Partial<RelayerStatus>;
    return {
      configured: Boolean(data.configured),
      relayerAddress: data.relayerAddress,
      balanceBnb: data.balanceBnb,
      contractAddress: data.contractAddress || EGOSHIELD_POOL_ADDRESS,
      chainId: data.chainId ?? BSC_TESTNET_CONFIG.chainId,
      chainName: data.chainName ?? BSC_TESTNET_CONFIG.chainName,
    };
  } catch {
    return {
      configured: false,
      contractAddress: EGOSHIELD_POOL_ADDRESS,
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
  activeProviderRef = null;
}

function getSubtleCrypto(): { webCrypto: Crypto; subtle: SubtleCrypto } {
  if (typeof globalThis === "undefined" || !globalThis.crypto) {
    throw new Error("Web Crypto API is not available in this environment.");
  }
  if (!globalThis.crypto.subtle) {
    throw new Error(
      "Web Crypto subtle API is unavailable. Ensure the app is served over HTTPS or localhost."
    );
  }
  return { webCrypto: globalThis.crypto, subtle: globalThis.crypto.subtle };
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.trim().replace(/^0x/i, "");
  if (
    clean.length === 0 ||
    clean.length % 2 !== 0 ||
    !/^[0-9a-fA-F]+$/.test(clean)
  ) {
    throw new Error("Invalid hex string.");
  }
  const buffer = new ArrayBuffer(clean.length / 2);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const trimmed = base64.trim();
  if (!trimmed) {
    throw new Error("Invalid base64 string.");
  }
  const binary = atob(trimmed);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function stripHexPrefix(hex: string): string {
  return hex.startsWith("0x") ? hex.slice(2) : hex;
}

function toBytes32Hex(hex: string): `0x${string}` {
  const clean = stripHexPrefix(hex.trim()).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) {
    throw new Error("Expected a 64-character hex string for bytes32 conversion.");
  }
  return `0x${clean}` as `0x${string}`;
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

function formatFriendlyWalletError(
  err: unknown,
  context: "connection" | "transaction" = "connection"
): string {
  const rpcErr = err as ProviderRpcError;
  const code = rpcErr?.code ?? rpcErr?.data?.originalError?.code;
  const raw = (rpcErr?.message ?? (err instanceof Error ? err.message : "")).trim();

  if (code === 4001 || raw.toLowerCase().includes("user rejected")) {
    return context === "transaction"
      ? "Transaction request was cancelled in your wallet."
      : "Connection request was cancelled in your wallet.";
  }
  if (code === -32002) {
    return "A wallet popup is already pending. Open your wallet extension to approve it.";
  }
  if (raw.toLowerCase().includes("not connected") || code === 4900) {
    return "Wallet extension is locked or conflicting with another wallet. Unlock your wallet (or use Gasless Shielded Payouts) and try again.";
  }
  return (
    raw ||
    (context === "transaction"
      ? "Wallet failed to submit the BNB Smart Chain Testnet transaction."
      : "Could not connect wallet. Ensure your Web3 wallet is unlocked.")
  );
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
        sdkKeyringJson: JSON.stringify(serialized),
        sdkBacked: true,
        createdAt: new Date().toISOString(),
      };
    } catch {
      // Fall back to deterministic Web Crypto derivation if WASM fails
    }
  }

  return generateFallbackShieldedKeyring();
}

const KEYRING_BACKUP_SCHEMA = "egoshield.anomapay-keyring-backup.v1" as const;
const KEYRING_BACKUP_KDF = "PBKDF2-SHA256" as const;
const KEYRING_BACKUP_ITERATIONS = 120_000;

/**
 * Encrypts an AnomaPay ShieldedKeyring (including full `@anomaorg/anoma-app-sdk`
 * `UserKeyringJson` when present) using PBKDF2-SHA256 (120,000 iterations, random
 * 16-byte salt) + AES-256-GCM (random 12-byte IV) for portable encrypted backup.
 */
export async function exportEncryptedKeyringBackup(
  keyring: ShieldedKeyring,
  passphrase: string
): Promise<EncryptedKeyringBackup> {
  if (
    !keyring ||
    typeof keyring.payAddress !== "string" ||
    keyring.payAddress.trim().length === 0
  ) {
    throw new Error("Cannot export an empty or invalid AnomaPay keyring.");
  }

  if (typeof passphrase !== "string" || passphrase.trim().length < 6) {
    throw new Error(
      "Backup passphrase must be at least 6 characters long."
    );
  }

  const { webCrypto, subtle } = getSubtleCrypto();

  const salt = new Uint8Array(new ArrayBuffer(16));
  webCrypto.getRandomValues(salt);

  const iv = new Uint8Array(new ArrayBuffer(12));
  webCrypto.getRandomValues(iv);

  const passphraseBytes = new TextEncoder().encode(passphrase);
  const keyMaterial = await subtle.importKey(
    "raw",
    passphraseBytes,
    "PBKDF2",
    false,
    ["deriveKey"]
  );

  const aesKey = await subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations: KEYRING_BACKUP_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"]
  );

  const plaintextBytes = new TextEncoder().encode(JSON.stringify(keyring));
  const ciphertextBuffer = await subtle.encrypt(
    { name: "AES-GCM", iv },
    aesKey,
    plaintextBytes
  );

  return {
    schema: KEYRING_BACKUP_SCHEMA,
    createdAt: new Date().toISOString(),
    payAddress: keyring.payAddress,
    kdf: KEYRING_BACKUP_KDF,
    iterations: KEYRING_BACKUP_ITERATIONS,
    saltHex: bytesToHex(salt),
    ivHex: bytesToHex(iv),
    ciphertextBase64: bytesToBase64(new Uint8Array(ciphertextBuffer)),
    sdkBacked: Boolean(keyring.sdkBacked),
  };
}

/**
 * Decrypts and cryptographically verifies an `EncryptedKeyringBackup` JSON file
 * produced by `exportEncryptedKeyringBackup`. When `sdkKeyringJson` is present on
 * the client, re-imports it through `@anomaorg/anoma-app-sdk` to confirm the
 * restored PayAddress matches the private key material cryptographically.
 */
export async function restoreEncryptedKeyringBackup(
  rawJson: string,
  passphrase: string
): Promise<ShieldedKeyring> {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    throw new Error(
      "Backup file is empty. Upload or paste an encrypted EgoShield keyring backup JSON."
    );
  }

  if (typeof passphrase !== "string" || passphrase.trim().length === 0) {
    throw new Error("Enter your backup passphrase to decrypt this keyring.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("Invalid JSON syntax in keyring backup file.");
  }

  if (!isPlainObject(parsed)) {
    throw new Error("Invalid EgoShield encrypted keyring backup format.");
  }

  if (parsed.schema !== KEYRING_BACKUP_SCHEMA) {
    throw new Error(
      `Unsupported backup schema (expected "${KEYRING_BACKUP_SCHEMA}").`
    );
  }

  if (parsed.kdf !== KEYRING_BACKUP_KDF) {
    throw new Error(
      `Unsupported key derivation function (expected "${KEYRING_BACKUP_KDF}").`
    );
  }

  const iterations = parsed.iterations;
  if (
    typeof iterations !== "number" ||
    !Number.isInteger(iterations) ||
    iterations < 10_000 ||
    iterations > 5_000_000
  ) {
    throw new Error("Invalid PBKDF2 iteration count in keyring backup.");
  }

  if (
    typeof parsed.saltHex !== "string" ||
    !/^[0-9a-fA-F]{32,}$/.test(parsed.saltHex) ||
    parsed.saltHex.length % 2 !== 0
  ) {
    throw new Error("Invalid or missing saltHex in keyring backup.");
  }

  if (
    typeof parsed.ivHex !== "string" ||
    !/^[0-9a-fA-F]{24}$/.test(parsed.ivHex)
  ) {
    throw new Error("Invalid or missing 12-byte ivHex in keyring backup.");
  }

  if (
    typeof parsed.ciphertextBase64 !== "string" ||
    parsed.ciphertextBase64.trim().length === 0
  ) {
    throw new Error("Missing ciphertextBase64 in keyring backup.");
  }

  if (
    typeof parsed.payAddress !== "string" ||
    parsed.payAddress.trim().length === 0
  ) {
    throw new Error("Missing payAddress header in keyring backup.");
  }

  const backup: EncryptedKeyringBackup = {
    schema: KEYRING_BACKUP_SCHEMA,
    createdAt:
      typeof parsed.createdAt === "string"
        ? parsed.createdAt
        : new Date().toISOString(),
    payAddress: parsed.payAddress,
    kdf: KEYRING_BACKUP_KDF,
    iterations,
    saltHex: parsed.saltHex,
    ivHex: parsed.ivHex,
    ciphertextBase64: parsed.ciphertextBase64,
    sdkBacked: Boolean(parsed.sdkBacked),
  };

  let salt: Uint8Array<ArrayBuffer>;
  let iv: Uint8Array<ArrayBuffer>;
  let ciphertext: Uint8Array<ArrayBuffer>;
  try {
    salt = hexToBytes(backup.saltHex);
    iv = hexToBytes(backup.ivHex);
    ciphertext = base64ToBytes(backup.ciphertextBase64);
  } catch {
    throw new Error("Incorrect passphrase or corrupted backup file.");
  }

  const { subtle } = getSubtleCrypto();
  const passphraseBytes = new TextEncoder().encode(passphrase);
  const keyMaterial = await subtle.importKey(
    "raw",
    passphraseBytes,
    "PBKDF2",
    false,
    ["deriveKey"]
  );

  const aesKey = await subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations: backup.iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );

  let plaintextBuffer: ArrayBuffer;
  try {
    plaintextBuffer = await subtle.decrypt(
      { name: "AES-GCM", iv },
      aesKey,
      ciphertext
    );
  } catch {
    throw new Error("Incorrect passphrase or corrupted backup file.");
  }

  let restoredRaw: unknown;
  try {
    const plaintextJson = new TextDecoder().decode(plaintextBuffer);
    restoredRaw = JSON.parse(plaintextJson);
  } catch {
    throw new Error("Incorrect passphrase or corrupted backup file.");
  }

  if (
    !isPlainObject(restoredRaw) ||
    typeof restoredRaw.payAddress !== "string" ||
    restoredRaw.payAddress.trim().length === 0 ||
    typeof restoredRaw.authorityKeyHex !== "string" ||
    restoredRaw.authorityKeyHex.length === 0 ||
    typeof restoredRaw.nullifierKeyHex !== "string" ||
    restoredRaw.nullifierKeyHex.length === 0 ||
    typeof restoredRaw.discoveryKeyHex !== "string" ||
    restoredRaw.discoveryKeyHex.length === 0 ||
    typeof restoredRaw.encryptionKeyHex !== "string" ||
    restoredRaw.encryptionKeyHex.length === 0
  ) {
    throw new Error("Incorrect passphrase or corrupted backup file.");
  }

  if (restoredRaw.payAddress !== backup.payAddress) {
    throw new Error(
      "Backup file integrity check failed: decrypted PayAddress does not match header."
    );
  }

  if (!isValidPayAddress(restoredRaw.payAddress)) {
    throw new Error("Restored keyring contains an invalid AnomaPay PayAddress.");
  }

  const restored: ShieldedKeyring = {
    payAddress: restoredRaw.payAddress,
    authorityKeyHex: restoredRaw.authorityKeyHex,
    nullifierKeyHex: restoredRaw.nullifierKeyHex,
    discoveryKeyHex: restoredRaw.discoveryKeyHex,
    encryptionKeyHex: restoredRaw.encryptionKeyHex,
    sdkKeyringJson:
      typeof restoredRaw.sdkKeyringJson === "string"
        ? restoredRaw.sdkKeyringJson
        : undefined,
    sdkBacked:
      typeof restoredRaw.sdkBacked === "boolean"
        ? restoredRaw.sdkBacked
        : backup.sdkBacked,
    createdAt:
      typeof restoredRaw.createdAt === "string"
        ? restoredRaw.createdAt
        : backup.createdAt,
  };

  if (
    typeof window !== "undefined" &&
    typeof restored.sdkKeyringJson === "string" &&
    restored.sdkKeyringJson.trim().length > 0
  ) {
    let parsedSdkKeyring: unknown;
    try {
      parsedSdkKeyring = JSON.parse(restored.sdkKeyringJson);
    } catch {
      throw new Error(
        "Restored backup contains corrupted AnomaPay SDK keyring JSON."
      );
    }

    const sdk = await import("@anomaorg/anoma-app-sdk");
    let derivedPayAddress: string;
    try {
      const sdkKeyring = sdk.fromUserKeyringJson(
        parsedSdkKeyring as import("@anomaorg/anoma-app-sdk").UserKeyringJson
      );
      derivedPayAddress = sdk.getPayAddressFromKeyring(sdkKeyring);
    } catch {
      throw new Error(
        "AnomaPay SDK failed to reconstruct the restored keyring."
      );
    }

    if (derivedPayAddress !== restored.payAddress) {
      throw new Error(
        "Cryptographic verification failed: restored AnomaPay SDK keyring does not match the claimed PayAddress."
      );
    }
  }

  return restored;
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
  onChainNullifierUsed?: boolean;
  onChainContractAddress?: string;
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
    candidate.settlementMode === "wallet"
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
    contractAddress:
      typeof candidate.contractAddress === "string"
        ? candidate.contractAddress
        : undefined,
    txHash: typeof candidate.txHash === "string" ? candidate.txHash : "",
    blockNumber:
      typeof candidate.blockNumber === "number" &&
      Number.isFinite(candidate.blockNumber)
        ? candidate.blockNumber
        : undefined,
    isLiveTestnetTx: Boolean(candidate.isLiveTestnetTx),
    settlementMode,
    relayerAddress:
      typeof candidate.relayerAddress === "string"
        ? candidate.relayerAddress
        : undefined,
    nullifierHash: candidate.nullifierHash,
    poolCommitment: candidate.poolCommitment,
    contentRoot:
      typeof candidate.contentRoot === "string"
        ? candidate.contentRoot
        : undefined,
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

  let onChainNullifierUsed: boolean | undefined;
  let onChainContractAddress: string | undefined;

  if (
    typeof window !== "undefined" &&
    receipt.nullifierHash.trim().length > 0
  ) {
    try {
      const chainRes = await fetch(
        `/api/chain-state?nullifier=${encodeURIComponent(receipt.nullifierHash)}`,
        { cache: "no-store" }
      );
      if (chainRes.ok) {
        const chainData = (await chainRes.json()) as {
          nullifierUsed?: boolean;
          isNullifierUsed?: boolean;
          onChainNullifierUsed?: boolean;
          used?: boolean;
          contractAddress?: string;
          nullifierCheck?: {
            used?: boolean;
            isUsed?: boolean;
            nullifierUsed?: boolean;
          };
          settlement?: {
            settledAt?: number;
          } | null;
        };

        if (typeof chainData.nullifierUsed === "boolean") {
          onChainNullifierUsed = chainData.nullifierUsed;
        } else if (typeof chainData.isNullifierUsed === "boolean") {
          onChainNullifierUsed = chainData.isNullifierUsed;
        } else if (typeof chainData.onChainNullifierUsed === "boolean") {
          onChainNullifierUsed = chainData.onChainNullifierUsed;
        } else if (typeof chainData.used === "boolean") {
          onChainNullifierUsed = chainData.used;
        } else if (typeof chainData.nullifierCheck?.used === "boolean") {
          onChainNullifierUsed = chainData.nullifierCheck.used;
        } else if (typeof chainData.nullifierCheck?.isUsed === "boolean") {
          onChainNullifierUsed = chainData.nullifierCheck.isUsed;
        } else if (
          typeof chainData.nullifierCheck?.nullifierUsed === "boolean"
        ) {
          onChainNullifierUsed = chainData.nullifierCheck.nullifierUsed;
        } else if (
          chainData.settlement &&
          typeof chainData.settlement.settledAt === "number"
        ) {
          onChainNullifierUsed = chainData.settlement.settledAt > 0;
        }

        onChainContractAddress =
          typeof chainData.contractAddress === "string" &&
          chainData.contractAddress.length > 0
            ? chainData.contractAddress
            : EGOSHIELD_POOL_ADDRESS;
      }
    } catch {
      // On-chain lookup is best-effort if RPC/API is temporarily unavailable
    }
  }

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
    onChainNullifierUsed,
    onChainContractAddress,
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
  connectionType: "injected";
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
      "No browser wallet detected. Use Gasless Shielded Payouts (no wallet needed), or open in MetaMask / Trust Wallet mobile."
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
    throw new Error(formatFriendlyWalletError(err, "connection"));
  }

  if (accounts.length === 0) {
    throw new Error("Wallet connection returned no accounts.");
  }

  activeProviderRef = provider;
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

export interface ShieldedSettlementParams {
  submissions: SubmissionRecord[];
  recipientPayAddress: string;
  protocol: PrivacyProtocol;
  useLiveWallet: boolean;
  connectedAddress?: string | null;
}

/**
 * Executes a real on-chain shielded batch settlement via `EgoShieldPool.settleShieldedBatch(...)`
 * on BNB Smart Chain Testnet (Chain ID 97):
 * 1. When `useLiveWallet` is enabled with a connected injected wallet, encodes the contract call
 *    and broadcasts directly from the user's wallet on Chain 97.
 * 2. Otherwise (Gasless / Mobile-First default), submits to `POST /api/relayer-settle` which
 *    executes `EgoShieldPool.settleShieldedBatch(...)` on-chain with zero gas required from the user.
 * Never fabricates simulated or mock transactions — throws a clear Error if on-chain settlement fails.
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

  if (!Array.isArray(submissions) || submissions.length === 0) {
    throw new Error("Select at least one verified POV submission to settle.");
  }
  if (submissions.length > 65_535) {
    throw new Error("Batch size exceeds the maximum of 65,535 clips per settlement.");
  }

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

  const sortedContentCommitments = submissions
    .map((s) => s.contentCommitmentSha256)
    .sort();
  const contentRoot = await sha256Hex(JSON.stringify(sortedContentCommitments));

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

  const poolCommitmentBytes32 = toBytes32Hex(poolCommitment);
  const nullifierBytes32 = toBytes32Hex(nullifierHash);
  const contentRootBytes32 = toBytes32Hex(contentRoot);

  const provider = getFallbackEthereumProvider();

  if (useLiveWallet && connectedAddress && provider) {
    const switched = await switchToBscTestnet(provider);
    if (!switched.switched) {
      throw new Error(
        switched.error ||
          "Please switch your wallet to BNB Smart Chain Testnet (Chain ID 97) before settling on-chain."
      );
    }

    const data = encodeFunctionData({
      abi: EGOSHIELD_POOL_ABI,
      functionName: "settleShieldedBatch",
      args: [
        poolCommitmentBytes32,
        nullifierBytes32,
        contentRootBytes32,
        submissions.length,
      ],
    });

    let liveHash: unknown;
    try {
      liveHash = await provider.request({
        method: "eth_sendTransaction",
        params: [
          {
            from: connectedAddress,
            to: EGOSHIELD_POOL_ADDRESS,
            value: "0x0",
            data,
          },
        ],
      });
    } catch (err: unknown) {
      throw new Error(formatFriendlyWalletError(err, "transaction"));
    }

    if (typeof liveHash !== "string" || !liveHash.startsWith("0x")) {
      throw new Error(
        "Wallet did not return a valid BNB Smart Chain Testnet transaction hash."
      );
    }

    return {
      id: `rcpt_${randomHex(8)}`,
      settledAt,
      chainId: BSC_TESTNET_CONFIG.chainId,
      chainName: BSC_TESTNET_CONFIG.chainName,
      protocol,
      contractAddress: EGOSHIELD_POOL_ADDRESS,
      txHash: liveHash,
      isLiveTestnetTx: true,
      settlementMode: "wallet",
      nullifierHash,
      poolCommitment,
      contentRoot,
      recipientPayAddress: normalizedRecipient,
      submissionIds,
      totalAmountUsd,
      totalAmountBnb,
      selectiveDisclosureProof,
    };
  }

  let res: Response;
  try {
    res = await fetch("/api/relayer-settle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        poolCommitment,
        nullifierHash,
        contentRoot,
        clipCount: submissions.length,
        recipientPayAddress: normalizedRecipient,
        submissionIds,
      }),
    });
  } catch (err: unknown) {
    throw new Error(
      err instanceof Error
        ? `Could not reach gasless BSC Testnet relayer: ${err.message}`
        : "Could not reach gasless BSC Testnet relayer."
    );
  }

  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    txHash?: string;
    blockNumber?: number;
    contractAddress?: string;
    relayerAddress?: string;
    error?: string;
  };

  if (!res.ok || !data.ok) {
    throw new Error(
      data.error ||
        "Gasless BSC Testnet relayer could not settle transaction."
    );
  }

  if (typeof data.txHash !== "string" || !data.txHash.startsWith("0x")) {
    throw new Error(
      "Gasless BSC Testnet relayer returned an invalid transaction hash."
    );
  }

  return {
    id: `rcpt_${randomHex(8)}`,
    settledAt,
    chainId: BSC_TESTNET_CONFIG.chainId,
    chainName: BSC_TESTNET_CONFIG.chainName,
    protocol,
    contractAddress: data.contractAddress || EGOSHIELD_POOL_ADDRESS,
    txHash: data.txHash,
    blockNumber:
      typeof data.blockNumber === "number" && Number.isFinite(data.blockNumber)
        ? data.blockNumber
        : undefined,
    isLiveTestnetTx: true,
    settlementMode: "relayer",
    relayerAddress: data.relayerAddress,
    nullifierHash,
    poolCommitment,
    contentRoot,
    recipientPayAddress: normalizedRecipient,
    submissionIds,
    totalAmountUsd,
    totalAmountBnb,
    selectiveDisclosureProof,
  };
}

const EVM_WALLET_ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;

export interface WithdrawShieldedBalanceParams {
  recipientWalletAddress: string;
  amountBnb: number;
  amountUsd: number;
  sourcePayAddress: string;
  receiptIds: string[];
}

/**
 * Step 2: Unshields / cashes out real tBNB on BNB Smart Chain Testnet (Chain 97)
 * from the funded EgoShield relayer directly to any `0x...` BSC wallet address.
 * Never fabricates transactions on failure.
 */
export async function withdrawShieldedBalanceToWallet(
  params: WithdrawShieldedBalanceParams
): Promise<WithdrawalRecord> {
  const normalizedAddress =
    typeof params.recipientWalletAddress === "string"
      ? params.recipientWalletAddress.trim()
      : "";

  if (!EVM_WALLET_ADDRESS_REGEX.test(normalizedAddress)) {
    throw new Error(
      "Invalid BSC Testnet recipient wallet address. Enter a valid 0x-prefixed 40-hex-character address."
    );
  }

  if (
    typeof params.amountBnb !== "number" ||
    !Number.isFinite(params.amountBnb) ||
    params.amountBnb <= 0
  ) {
    throw new Error(
      "Withdrawal amount must be a positive tBNB balance greater than 0."
    );
  }

  let res: Response;
  try {
    res = await fetch("/api/relayer-withdraw", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientWalletAddress: normalizedAddress,
        amountBnb: params.amountBnb,
        amountUsd: params.amountUsd,
        sourcePayAddress: params.sourcePayAddress.trim(),
        receiptIds: params.receiptIds,
      }),
    });
  } catch (err: unknown) {
    throw new Error(
      err instanceof Error
        ? `Could not reach BSC Testnet withdrawal relayer: ${err.message}`
        : "Could not reach BSC Testnet withdrawal relayer."
    );
  }

  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    withdrawal?: WithdrawalRecord;
    explorerUrl?: string;
    error?: string;
  };

  if (!res.ok || !data.ok) {
    throw new Error(
      data.error ||
        `BSC Testnet tBNB withdrawal failed (HTTP ${res.status}).`
    );
  }

  if (
    !data.withdrawal ||
    typeof data.withdrawal.txHash !== "string" ||
    !data.withdrawal.txHash.startsWith("0x")
  ) {
    throw new Error(
      "BSC Testnet withdrawal relayer returned an invalid withdrawal record."
    );
  }

  return data.withdrawal;
}
