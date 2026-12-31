const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function getWebCrypto(): Crypto {
  if (typeof globalThis === "undefined" || !globalThis.crypto) {
    throw new Error("Web Crypto API is not available in this environment.");
  }
  return globalThis.crypto;
}

function getSubtleCrypto(): SubtleCrypto {
  const webCrypto = getWebCrypto();
  if (!webCrypto.subtle) {
    throw new Error(
      "Web Crypto subtle API is unavailable. Ensure the app is served over HTTPS or localhost."
    );
  }
  return webCrypto.subtle;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const normalized = hex.trim().replace(/^0x/i, "");
  if (
    normalized.length === 0 ||
    normalized.length % 2 !== 0 ||
    !/^[0-9a-fA-F]+$/.test(normalized)
  ) {
    throw new Error("Invalid hex string provided for decryption IV.");
  }
  const buffer = new ArrayBuffer(normalized.length / 2);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const trimmed = base64.trim();
  if (!trimmed) {
    throw new Error("Empty base64 key provided for decryption.");
  }
  const binary = atob(trimmed);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(input: string | ArrayBuffer | Uint8Array): ArrayBuffer {
  if (typeof input === "string") {
    const encoded = new TextEncoder().encode(input);
    return encoded.slice().buffer;
  }
  if (input instanceof ArrayBuffer) {
    return input;
  }
  return input.slice().buffer;
}

/**
 * Computes a lowercase hex-encoded SHA-256 digest using Web Crypto.
 */
export async function sha256Hex(
  input: string | ArrayBuffer | Uint8Array
): Promise<string> {
  const subtle = getSubtleCrypto();
  const data = toArrayBuffer(input);
  const hashBuffer = await subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(hashBuffer));
}

/**
 * Generates cryptographically secure random bytes encoded as lowercase hex.
 */
export function randomHex(byteLength: number): string {
  if (byteLength <= 0 || !Number.isInteger(byteLength)) {
    throw new Error("byteLength must be a positive integer.");
  }
  const bytes = new Uint8Array(byteLength);
  getWebCrypto().getRandomValues(bytes);
  return bytesToHex(bytes);
}

/**
 * Encodes a byte array into Base58 using the Bitcoin / Anoma alphabet.
 */
export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return "";
  }

  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) {
    zeros += 1;
  }

  const digits: number[] = [0];
  for (let i = zeros; i < bytes.length; i += 1) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j += 1) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }

  let result = "1".repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    result += BASE58_ALPHABET[digits[i]];
  }
  return result;
}

export interface EncryptedVideoResult {
  encryptedBlob: Blob;
  contentCommitmentSha256: string;
  encryptionIvHex: string;
  encryptionKeyFingerprint: string;
  rawKeyBase64: string;
}

/**
 * Encrypts a recorded video Blob client-side with a fresh AES-256-GCM key and 12-byte IV.
 */
export async function encryptVideoBlob(
  blob: Blob
): Promise<EncryptedVideoResult> {
  const webCrypto = getWebCrypto();
  const subtle = getSubtleCrypto();

  const key = await subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );

  const iv = new Uint8Array(12);
  webCrypto.getRandomValues(iv);

  const plaintextBuffer = await blob.arrayBuffer();
  const ciphertextBuffer = await subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    plaintextBuffer
  );

  const rawKeyBuffer = await subtle.exportKey("raw", key);
  const rawKeyBytes = new Uint8Array(rawKeyBuffer);

  const [contentCommitmentSha256, fullKeyHash] = await Promise.all([
    sha256Hex(ciphertextBuffer),
    sha256Hex(rawKeyBuffer),
  ]);

  return {
    encryptedBlob: new Blob([ciphertextBuffer], {
      type: "application/octet-stream",
    }),
    contentCommitmentSha256,
    encryptionIvHex: bytesToHex(iv),
    encryptionKeyFingerprint: fullKeyHash.slice(0, 16),
    rawKeyBase64: bytesToBase64(rawKeyBytes),
  };
}

/**
 * Decrypts an AES-256-GCM encrypted clip payload back into a playable video Blob.
 */
export async function decryptVideoBlob(
  encryptedBytes: ArrayBuffer,
  ivHex: string,
  rawKeyBase64: string,
  mimeType = "video/webm"
): Promise<Blob> {
  const subtle = getSubtleCrypto();
  const iv = hexToBytes(ivHex);
  const rawKeyBytes = base64ToBytes(rawKeyBase64);

  const key = await subtle.importKey(
    "raw",
    rawKeyBytes,
    "AES-GCM",
    false,
    ["decrypt"]
  );

  const plaintextBuffer = await subtle.decrypt(
    { name: "AES-GCM", iv },
    key,
    encryptedBytes
  );

  return new Blob([plaintextBuffer], { type: mimeType });
}
