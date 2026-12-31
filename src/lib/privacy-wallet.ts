import type {
  EncryptedKeyringBackup,
  PrivacyProtocol,
  SettlementReceipt,
  ShieldedKeyring,
  SubmissionRecord,
  WithdrawalRecord,
} from "@/types/egoshield";
import {
  buildSettleAuthMessage,
  buildWithdrawAuthMessage,
  generateDeviceAuthKeypair,
  isValidEcP256PublicJwk,
  signCanonicalPayload,
  stripPrivateJwkFields,
} from "@/lib/auth-signature";
import { sha256Hex } from "@/lib/crypto";
import { EGOSHIELD_POOL_ADDRESS } from "@/lib/egoshield-contract";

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

export interface RelayerStatus {
  configured: boolean;
  relayerAddress?: string;
  balanceBnb?: string;
  contractAddress: string;
  chainId: number;
  chainName: string;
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

function isValidEcP256PrivateJwk(raw: unknown): raw is JsonWebKey {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return false;
  }
  const jwk = raw as JsonWebKey;
  return (
    jwk.kty === "EC" &&
    jwk.crv === "P-256" &&
    typeof jwk.x === "string" &&
    jwk.x.length > 20 &&
    typeof jwk.y === "string" &&
    jwk.y.length > 20 &&
    typeof jwk.d === "string" &&
    jwk.d.length > 20
  );
}

/**
 * Ensures a ShieldedKeyring carries a valid client-side ECDSA P-256 device auth
 * keypair bound to its PayAddress, generating one when missing (e.g. legacy backups).
 */
export async function ensureKeyringAuthKeys(
  keyring: ShieldedKeyring
): Promise<ShieldedKeyring> {
  if (
    isValidEcP256PublicJwk(keyring.authPublicKeyJwk) &&
    isValidEcP256PrivateJwk(keyring.authPrivateKeyJwk)
  ) {
    return keyring;
  }

  const { authPublicKeyJwk, authPrivateKeyJwk } =
    await generateDeviceAuthKeypair();
  return {
    ...keyring,
    authPublicKeyJwk,
    authPrivateKeyJwk,
  };
}

/**
 * Generates an AnomaPay shielded keyring strictly using `@anomaorg/anoma-app-sdk`
 * (135-byte CRC32-checksummed PayAddress + 4 independent keys) plus a WebCrypto
 * ECDSA P-256 device authentication keypair. Never degrades to unverified fallback keys.
 */
export async function generateShieldedKeyring(): Promise<ShieldedKeyring> {
  let payAddress: string;
  let authorityKeyHex: string;
  let nullifierKeyHex: string;
  let discoveryKeyHex: string;
  let encryptionKeyHex: string;
  let sdkKeyringJson: string;

  try {
    const sdk = await import("@anomaorg/anoma-app-sdk");
    const keyring = sdk.createUserKeyring();
    payAddress = sdk.getPayAddressFromKeyring(keyring);
    const decoded = sdk.decodePayAddress(payAddress);
    const serialized = sdk.toUserKeyringJson(keyring);

    authorityKeyHex =
      bytesToHex(decoded.authorityPublicKey) ||
      stripHexPrefix(serialized.authorityKeyPair.publicKey ?? "");
    nullifierKeyHex =
      bytesToHex(decoded.nullifierKeyCommitment) ||
      stripHexPrefix(serialized.nullifierKeyPair.cnk ?? "");
    discoveryKeyHex =
      bytesToHex(decoded.discoveryPublicKey) ||
      stripHexPrefix(serialized.discoveryKeyPair.publicKey ?? "");
    encryptionKeyHex =
      bytesToHex(decoded.encryptionPublicKey) ||
      stripHexPrefix(serialized.encryptionKeyPair.publicKey ?? "");
    sdkKeyringJson = JSON.stringify(serialized);
  } catch {
    throw new Error("AnomaPay SDK failed to initialize shielded keyring.");
  }

  const { authPublicKeyJwk, authPrivateKeyJwk } =
    await generateDeviceAuthKeypair();

  return {
    payAddress,
    authorityKeyHex,
    nullifierKeyHex,
    discoveryKeyHex,
    encryptionKeyHex,
    authPublicKeyJwk,
    authPrivateKeyJwk,
    sdkKeyringJson,
    sdkBacked: true,
    createdAt: new Date().toISOString(),
  };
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

  const payloadToEncrypt: ShieldedKeyring = {
    payAddress: keyring.payAddress,
    authorityKeyHex: keyring.authorityKeyHex,
    nullifierKeyHex: keyring.nullifierKeyHex,
    discoveryKeyHex: keyring.discoveryKeyHex,
    encryptionKeyHex: keyring.encryptionKeyHex,
    ...(isValidEcP256PublicJwk(keyring.authPublicKeyJwk)
      ? { authPublicKeyJwk: stripPrivateJwkFields(keyring.authPublicKeyJwk) }
      : {}),
    ...(isValidEcP256PrivateJwk(keyring.authPrivateKeyJwk)
      ? { authPrivateKeyJwk: keyring.authPrivateKeyJwk }
      : {}),
    ...(typeof keyring.sdkKeyringJson === "string"
      ? { sdkKeyringJson: keyring.sdkKeyringJson }
      : {}),
    sdkBacked: Boolean(keyring.sdkBacked),
    createdAt: keyring.createdAt,
  };

  const plaintextBytes = new TextEncoder().encode(
    JSON.stringify(payloadToEncrypt)
  );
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
    ...(isValidEcP256PublicJwk(restoredRaw.authPublicKeyJwk)
      ? {
          authPublicKeyJwk: stripPrivateJwkFields(restoredRaw.authPublicKeyJwk),
        }
      : {}),
    ...(isValidEcP256PrivateJwk(restoredRaw.authPrivateKeyJwk)
      ? { authPrivateKeyJwk: restoredRaw.authPrivateKeyJwk }
      : {}),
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

  return ensureKeyringAuthKeys(restored);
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

export interface ShieldedSettlementParams {
  submissions?: SubmissionRecord[];
  submissionIds?: string[];
  keyring: ShieldedKeyring;
  recipientPayAddress?: string;
  protocol?: PrivacyProtocol;
}

/**
 * Executes a signed, gasless on-chain shielded batch settlement via
 * `POST /api/relayer-settle` -> `EgoShieldPool.settleShieldedBatch(...)`
 * on BNB Smart Chain Testnet (Chain ID 97) and returns the authoritative
 * server-minted `SettlementReceipt`. Never fabricates client-side receipts.
 */
export async function settleSubmissionsPrivately(
  params: ShieldedSettlementParams
): Promise<SettlementReceipt> {
  const rawIds = Array.isArray(params.submissionIds)
    ? params.submissionIds
    : Array.isArray(params.submissions)
      ? params.submissions.map((s) => s.id)
      : [];

  const submissionIds = Array.from(
    new Set(
      rawIds
        .filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0
        )
        .map((id) => id.trim())
    )
  );

  if (submissionIds.length === 0) {
    throw new Error("Select at least one verified POV submission to settle.");
  }
  if (submissionIds.length > 65_535) {
    throw new Error(
      "Batch size exceeds the maximum of 65,535 clips per settlement."
    );
  }

  if (!params.keyring) {
    throw new Error("A valid AnomaPay shielded keyring is required to settle.");
  }

  const upgradedKeyring = await ensureKeyringAuthKeys(params.keyring);
  const recipientPayAddress = (
    params.recipientPayAddress ?? upgradedKeyring.payAddress
  ).trim();

  if (!isValidPayAddress(recipientPayAddress)) {
    throw new Error(
      "Invalid AnomaPay shielded recipient address. Generate or enter a valid PayAddress before settling."
    );
  }

  const authTimestamp = Date.now();
  const authMessage = buildSettleAuthMessage({
    submissionIds,
    recipientPayAddress,
    authTimestamp,
  });
  const authSignatureBase64 = await signCanonicalPayload(
    authMessage,
    upgradedKeyring.authPrivateKeyJwk!
  );

  let res: Response;
  try {
    res = await fetch("/api/relayer-settle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        submissionIds,
        recipientPayAddress,
        authTimestamp,
        authSignatureBase64,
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
    receipt?: SettlementReceipt;
    error?: string;
  };

  if (!res.ok || !data.ok) {
    throw new Error(
      data.error ||
        `Gasless BSC Testnet relayer could not settle transaction (HTTP ${res.status}).`
    );
  }

  if (
    !data.receipt ||
    typeof data.receipt.id !== "string" ||
    typeof data.receipt.txHash !== "string" ||
    !data.receipt.txHash.startsWith("0x")
  ) {
    throw new Error(
      "Gasless BSC Testnet relayer returned an invalid settlement receipt."
    );
  }

  return data.receipt;
}

export const executeShieldedSettlement = settleSubmissionsPrivately;

const EVM_WALLET_ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;

export interface WithdrawShieldedBalanceParams {
  recipientWalletAddress: string;
  keyring: ShieldedKeyring;
  receiptIds: string[];
  sourcePayAddress?: string;
  amountBnb?: number;
  amountUsd?: number;
}

/**
 * Step 2: Unshields / cashes out tBNB on BNB Smart Chain Testnet (Chain 97)
 * from the EgoShieldPool escrow directly to any `0x...` BSC wallet address.
 * Signed with the contributor's device ECDSA P-256 key; amounts are computed
 * strictly server-side from authoritative receipts. Never fabricates transactions.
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

  if (!params.keyring) {
    throw new Error(
      "A valid AnomaPay shielded keyring is required to sign a withdrawal."
    );
  }

  const normalizedReceiptIds = Array.from(
    new Set(
      (Array.isArray(params.receiptIds) ? params.receiptIds : [])
        .filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0
        )
        .map((id) => id.trim())
    )
  );

  if (normalizedReceiptIds.length === 0) {
    throw new Error(
      "Select at least one unwithdrawn settlement receipt before cashing out."
    );
  }

  const upgradedKeyring = await ensureKeyringAuthKeys(params.keyring);
  const sourcePayAddress = upgradedKeyring.payAddress.trim();

  if (!isValidPayAddress(sourcePayAddress)) {
    throw new Error("Invalid AnomaPay shielded source PayAddress.");
  }

  const authTimestamp = Date.now();
  const authMessage = buildWithdrawAuthMessage({
    recipientWalletAddress: normalizedAddress,
    sourcePayAddress,
    receiptIds: normalizedReceiptIds,
    authTimestamp,
  });
  const authSignatureBase64 = await signCanonicalPayload(
    authMessage,
    upgradedKeyring.authPrivateKeyJwk!
  );

  let res: Response;
  try {
    res = await fetch("/api/relayer-withdraw", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientWalletAddress: normalizedAddress,
        sourcePayAddress,
        receiptIds: normalizedReceiptIds,
        authTimestamp,
        authSignatureBase64,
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

  return {
    ...data.withdrawal,
    sourcePayAddress,
  };
}
