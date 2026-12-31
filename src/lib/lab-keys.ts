import type { SubmissionRecord } from "@/types/egoshield";

/**
 * EgoShield Asymmetric Robotics Lab Key Custody (WebCrypto RSA-OAEP-256, 2048-bit).
 *
 * SECURITY ARCHITECTURE NOTE:
 * - In multi-tenant production, each Robotics Lab generates its RSA-OAEP-256 keypair
 *   locally inside its own HSM or browser vault, publishes ONLY its public JWK on its
 *   bounty, and never exposes its private key to EgoShield servers or contributors.
 * - Contributors encrypt each recorded POV clip client-side with a fresh random 256-bit
 *   AES-GCM session key, then wrap that raw AES key with the Lab's RSA-OAEP-256 public key
 *   before uploading ciphertext metadata. EgoShield servers store only the RSA-OAEP-256
 *   wrapped key and enforce fair-exchange key release via `/api/clips/[id]/key` only
 *   after settlement is verified on EgoShieldPool.
 * - For this interactive hackathon Robotics Lab Console demo, the Lab portal embeds a
 *   dedicated demo Robotics Lab RSA-2048 keypair locally in-browser so judges can verify
 *   full end-to-end RSA-OAEP-256 key unwrapping + AES-256-GCM video decryption live.
 */

export const LAB_KEY_ALGORITHM = "RSA-OAEP-256" as const;

const RSA_OAEP_IMPORT_PARAMS: RsaHashedImportParams = {
  name: "RSA-OAEP",
  hash: "SHA-256",
};

const RSA_OAEP_GEN_PARAMS: RsaHashedKeyGenParams = {
  name: "RSA-OAEP",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
};

const DEMO_LAB_PUBLIC_JWK: Readonly<JsonWebKey> = {
  key_ops: ["encrypt"],
  ext: true,
  alg: "RSA-OAEP-256",
  kty: "RSA",
  n: "t521bYmg52L4DGf6g3Gdm18G6oioPyNn_UcAa_FpsxDxKhGT9UD12ShD1X_dZ6lhX66Tiqm8JVZFQndm1qPHX6XYRmk15IRMeNpxvUhdJtDZfmlLm2d20TnGxw0OyetVZv5xqWD6VmR4Q0E2ldl7svBEVpHDo3YtmsqdJKvXMl7rW2Es_kPIdRWFL2loaL_2G_4vM6lgZVLqzQnuy3qjLYfgP3Bc1lZJNQyXNgHpXW80zicw0qzpB52fk70ccfahQyHxrFAWaVpd_FtEwCU_tCfXf99mbeLIaTMmtYmipzc3iFhnhdnAn_HizhoMoTpoRB4JnWK9tXl_j3J761vv1w",
  e: "AQAB",
};

const DEMO_LAB_PRIVATE_JWK: Readonly<JsonWebKey> = {
  key_ops: ["decrypt"],
  ext: true,
  alg: "RSA-OAEP-256",
  kty: "RSA",
  n: "t521bYmg52L4DGf6g3Gdm18G6oioPyNn_UcAa_FpsxDxKhGT9UD12ShD1X_dZ6lhX66Tiqm8JVZFQndm1qPHX6XYRmk15IRMeNpxvUhdJtDZfmlLm2d20TnGxw0OyetVZv5xqWD6VmR4Q0E2ldl7svBEVpHDo3YtmsqdJKvXMl7rW2Es_kPIdRWFL2loaL_2G_4vM6lgZVLqzQnuy3qjLYfgP3Bc1lZJNQyXNgHpXW80zicw0qzpB52fk70ccfahQyHxrFAWaVpd_FtEwCU_tCfXf99mbeLIaTMmtYmipzc3iFhnhdnAn_HizhoMoTpoRB4JnWK9tXl_j3J761vv1w",
  e: "AQAB",
  d: "UmsG6eESCWqiHqd5ihCwhvIzn4ixxI12-vgo10rogAkFxzVWrYp4D_6D3ExlrEcaPyGUdnRT0IqV0gzYa1Xegy9lEc3d8_HyhXi__w-BSJAMYDKRTnM1oRqHAAf7cGUi03U4vaebFrZISR_3iXGylZJFinopT7EXLVjvCmvbz26K7D0GHbXj_f_N8vQ2grZV206IY8BFuTPlhUItOAeHPp2hpS1897XBGZldZIDtsQm8VZa6dMNMj1TFKjrpkdHUcFARarLck9gYQpF_q7dAVMARuHHVAmAVjb3Bov4DWbGc-7sBBFeGUnL0XhFBdKX7O__DZFgJQwFpKAB8Xu6VGQ",
  p: "4xCgaGWKoksUDf25IITaLfdIuRvZ1w3hVN0_MmBT_HyVF8ZASCadlfX1ldFx1rpmHcdveGax4cb6rQLM-tSBRrw7JPJurs6SZ19sRufuKVkoN2NJ89sSNpxoWU-DAfbzhcryg2EwA1ZpxTM1BAzNov_vr3FpN7mfiK3fRVKnWnM",
  q: "zwOuOE6COMeS9ls9y8kEXbB-L5wA_Qcflbw02XuiuDd40OPsFljLjSTfwO9WhZRBSYGfMBODet4l45SeVHu08uoR_glFQRTYM4HK72w6JnI_fRapSzySl179nNdPCa1tgPE0LSCuamEUABy9DwDGefkPwEJhOad76ClmRUPkSA0",
  dp: "JZMRyFTNTS_5YJtU8EGrzSF3olIuiTzdxepa095G56hCD84ZwxbIyxEJk8I2AV-VGGZxVs4_r2n6_3hQLU3PGsJ5UxLfKAQ9C-gphc5JhgQf-JJwoW7mI61cQzM6LbAM-l3sJbuGc3bwR9bCdiocOVX69uBglf0cnkSPhuw3j2s",
  dq: "CSxIlAYmjw2I3ZG9c0I9B0nCzalEAfJG3AOy89AerbsHh3oSBAt7OY3gvFPeqZygJ_mubBrxQIiHdUYoneW9ZuYoVfFjODcMPXwK2gEZsoptdcWDSuosNLjo1AJWZj9hEs2dWkKQd_ZFRJwBZKDMKqt2nzZRyJQ7UVZESd1wSCE",
  qi: "qFn2kwAg3uRIUoj-pe3SaXsgELtxUACbAyInmiVvq5-9HQqDw_yzgqgJAjjQzH_4nUfYfMJdRmQ7021xSJ9UfXdyLFQjd_ILzDpKBktX7M87h7I2AnmY9S8xfxINel8Dpf_vn4nYFbymuWIMzfhqE3ksNYX2aMUf2oeNCUCAms0",
};

function getSubtleCrypto(): SubtleCrypto {
  if (
    typeof globalThis === "undefined" ||
    !globalThis.crypto ||
    !globalThis.crypto.subtle
  ) {
    throw new Error(
      "Web Crypto subtle API is unavailable. Ensure EgoShield is running over HTTPS, localhost, or Node.js 22+."
    );
  }
  return globalThis.crypto.subtle;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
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
    throw new Error("Empty base64 payload provided.");
  }
  const binary = atob(trimmed);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function normalizePublicJwk(jwk: JsonWebKey): JsonWebKey {
  if (!jwk || jwk.kty !== "RSA" || !jwk.n || !jwk.e) {
    throw new Error("Invalid RSA public JWK: missing kty, n, or e.");
  }
  return {
    kty: "RSA",
    alg: LAB_KEY_ALGORITHM,
    n: jwk.n,
    e: jwk.e,
    ext: true,
    key_ops: ["encrypt"],
  };
}

function normalizePrivateJwk(jwk: JsonWebKey): JsonWebKey {
  if (!jwk || jwk.kty !== "RSA" || !jwk.n || !jwk.e || !jwk.d) {
    throw new Error("Invalid RSA private JWK: missing required CRT/private parameters.");
  }
  return {
    kty: "RSA",
    alg: LAB_KEY_ALGORITHM,
    n: jwk.n,
    e: jwk.e,
    d: jwk.d,
    ...(jwk.p ? { p: jwk.p } : {}),
    ...(jwk.q ? { q: jwk.q } : {}),
    ...(jwk.dp ? { dp: jwk.dp } : {}),
    ...(jwk.dq ? { dq: jwk.dq } : {}),
    ...(jwk.qi ? { qi: jwk.qi } : {}),
    ...(jwk.oth ? { oth: jwk.oth } : {}),
    ext: true,
    key_ops: ["decrypt"],
  };
}

/**
 * Returns a defensive copy of the demo Robotics Lab's RSA-OAEP-256 public JWK.
 */
export function getDemoLabPublicJwk(): JsonWebKey {
  return {
    ...DEMO_LAB_PUBLIC_JWK,
    key_ops: [...(DEMO_LAB_PUBLIC_JWK.key_ops ?? ["encrypt"])],
  };
}

/**
 * Computes the 16-hex-char fingerprint of a Lab's RSA public key as the first 16 hex
 * characters of SHA-256(canonical JWK modulus `n`).
 */
export async function getLabPublicKeyFingerprint(
  publicJwk: JsonWebKey = getDemoLabPublicJwk()
): Promise<string> {
  const canonicalN = typeof publicJwk?.n === "string" ? publicJwk.n.trim() : "";
  if (!canonicalN) {
    throw new Error("Cannot compute fingerprint: public JWK is missing modulus 'n'.");
  }
  const subtle = getSubtleCrypto();
  const data = new TextEncoder().encode(canonicalN);
  const digest = await subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest)).slice(0, 16);
}

/**
 * Wraps a raw AES-256-GCM session key (base64) using the Robotics Lab's RSA-OAEP-256
 * public key so only the holder of the matching Lab private key can recover it.
 */
export async function wrapAesKeyWithLabPublicKey(
  rawAesKeyBase64: string,
  publicJwk: JsonWebKey = getDemoLabPublicJwk()
): Promise<{
  wrappedKeyBase64: string;
  algorithm: typeof LAB_KEY_ALGORITHM;
  labKeyFingerprint: string;
}> {
  const rawKeyBytes = base64ToBytes(rawAesKeyBase64);
  if (
    rawKeyBytes.byteLength !== 32 &&
    rawKeyBytes.byteLength !== 24 &&
    rawKeyBytes.byteLength !== 16
  ) {
    throw new Error(
      `Invalid raw AES key length (${rawKeyBytes.byteLength} bytes); expected 32 bytes for AES-256-GCM.`
    );
  }

  const subtle = getSubtleCrypto();
  const normalizedPub = normalizePublicJwk(publicJwk);

  const [cryptoPublicKey, labKeyFingerprint] = await Promise.all([
    subtle.importKey("jwk", normalizedPub, RSA_OAEP_IMPORT_PARAMS, false, [
      "encrypt",
    ]),
    getLabPublicKeyFingerprint(normalizedPub),
  ]);

  const wrappedBuffer = await subtle.encrypt(
    { name: "RSA-OAEP" },
    cryptoPublicKey,
    rawKeyBytes
  );

  return {
    wrappedKeyBase64: bytesToBase64(new Uint8Array(wrappedBuffer)),
    algorithm: LAB_KEY_ALGORITHM,
    labKeyFingerprint,
  };
}

/**
 * Unwraps an RSA-OAEP-256 wrapped AES key using the Robotics Lab's private key
 * and returns the raw 32-byte AES-256-GCM session key encoded as standard base64.
 */
export async function unwrapAesKeyWithLabPrivateKey(
  wrappedKeyBase64: string,
  privateJwk: JsonWebKey = DEMO_LAB_PRIVATE_JWK
): Promise<string> {
  const wrappedBytes = base64ToBytes(wrappedKeyBase64);
  if (wrappedBytes.byteLength === 0) {
    throw new Error("Wrapped key payload is empty.");
  }

  const subtle = getSubtleCrypto();
  const normalizedPriv = normalizePrivateJwk(privateJwk);

  const cryptoPrivateKey = await subtle.importKey(
    "jwk",
    normalizedPriv,
    RSA_OAEP_IMPORT_PARAMS,
    false,
    ["decrypt"]
  );

  const rawKeyBuffer = await subtle.decrypt(
    { name: "RSA-OAEP" },
    cryptoPrivateKey,
    wrappedBytes
  );

  const rawKeyBytes = new Uint8Array(rawKeyBuffer);
  if (
    rawKeyBytes.byteLength !== 32 &&
    rawKeyBytes.byteLength !== 24 &&
    rawKeyBytes.byteLength !== 16
  ) {
    throw new Error(
      `Unwrapped payload has unexpected AES key length (${rawKeyBytes.byteLength} bytes).`
    );
  }

  return bytesToBase64(rawKeyBytes);
}

/**
 * Generates a fresh 2048-bit RSA-OAEP-256 JWK keypair and its public key fingerprint
 * for custom Robotics Labs or automated cryptographic tests.
 */
export async function generateEphemeralLabKeypair(): Promise<{
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
  fingerprint: string;
}> {
  const subtle = getSubtleCrypto();
  const keyPair = await subtle.generateKey(RSA_OAEP_GEN_PARAMS, true, [
    "encrypt",
    "decrypt",
  ]);

  const [publicJwk, privateJwk] = await Promise.all([
    subtle.exportKey("jwk", keyPair.publicKey),
    subtle.exportKey("jwk", keyPair.privateKey),
  ]);

  const fingerprint = await getLabPublicKeyFingerprint(publicJwk);
  return { publicJwk, privateJwk, fingerprint };
}

/**
 * Fair-exchange redaction helper for API list/mutation responses.
 * Always strips `wrappedKeyBase64` from submission responses so keys are never leaked
 * in `/api/submissions` and can ONLY be released through the settlement-gated
 * `/api/clips/[id]/key` endpoint.
 */
export function sanitizeSubmissionForClient(
  sub: SubmissionRecord
): SubmissionRecord {
  const hasWrappedKey =
    typeof sub.wrappedKeyBase64 === "string" &&
    sub.wrappedKeyBase64.trim().length > 0;
  const copy: SubmissionRecord = { ...sub };
  delete copy.wrappedKeyBase64;

  if (sub.status !== "settled_privately") {
    copy.keyEscrowed = true;
  } else {
    copy.keyEscrowed = hasWrappedKey;
  }

  return copy;
}
