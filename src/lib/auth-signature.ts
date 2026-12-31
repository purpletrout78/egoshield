import { base64ToBytes, bytesToBase64, sha256Hex } from "@/lib/crypto";

export const AUTH_SIGNATURE_MAX_SKEW_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Demo Robotics Lab ECDSA P-256 signing keypair for authenticating `/api/labs/approve-clip`
 * requests from the interactive Robotics Lab Console.
 *
 * Security model:
 * - In multi-tenant production, set `EGOSHIELD_LAB_API_KEY` on the server (or require
 *   per-lab HSM-backed public keys registered at bounty creation time).
 * - When `EGOSHIELD_LAB_API_KEY` is configured on the server, requests must ALSO supply
 *   the matching `x-egoshield-lab-key` header in addition to the fresh ECDSA signature.
 */
export const DEMO_LAB_AUTH_PUBLIC_JWK: JsonWebKey = {
  key_ops: ["verify"],
  ext: true,
  kty: "EC",
  crv: "P-256",
  x: "m9EWHce0OQlMPHq2BNXuzki6KDgol7-Kiv4HwRSizo8",
  y: "STX9kTSbLMwkSxwLAaOgPk_9B6zTK4nopKMF5teXibc",
};

export const DEMO_LAB_AUTH_PRIVATE_JWK: JsonWebKey = {
  key_ops: ["sign"],
  ext: true,
  kty: "EC",
  crv: "P-256",
  x: "m9EWHce0OQlMPHq2BNXuzki6KDgol7-Kiv4HwRSizo8",
  y: "STX9kTSbLMwkSxwLAaOgPk_9B6zTK4nopKMF5teXibc",
  d: "FD_Cpx54ueOXr6gNAQig2tP6bYQu3-G5VNpbc9ltPUs",
};

function getSubtle(): SubtleCrypto {
  if (typeof globalThis === "undefined" || !globalThis.crypto?.subtle) {
    throw new Error("Web Crypto subtle API is required for ECDSA P-256 auth.");
  }
  return globalThis.crypto.subtle;
}

export function isValidEcP256PublicJwk(raw: unknown): raw is JsonWebKey {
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
    typeof jwk.d === "undefined"
  );
}

export function stripPrivateJwkFields(jwk: JsonWebKey): JsonWebKey {
  return {
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
    ext: true,
    key_ops: ["verify"],
  };
}

export async function generateDeviceAuthKeypair(): Promise<{
  authPublicKeyJwk: JsonWebKey;
  authPrivateKeyJwk: JsonWebKey;
}> {
  const subtle = getSubtle();
  const keyPair = await subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );
  const [authPublicKeyJwk, authPrivateKeyJwk] = await Promise.all([
    subtle.exportKey("jwk", keyPair.publicKey),
    subtle.exportKey("jwk", keyPair.privateKey),
  ]);
  return {
    authPublicKeyJwk: stripPrivateJwkFields(authPublicKeyJwk),
    authPrivateKeyJwk,
  };
}

export async function signCanonicalPayload(
  payload: string,
  privateKeyJwk: JsonWebKey
): Promise<string> {
  const subtle = getSubtle();
  const privateKey = await subtle.importKey(
    "jwk",
    privateKeyJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  const encoded = new TextEncoder().encode(payload);
  const sigBuffer = await subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    encoded
  );
  return bytesToBase64(new Uint8Array(sigBuffer));
}

export async function verifyCanonicalSignature(
  payload: string,
  signatureBase64: string,
  publicKeyJwk: JsonWebKey
): Promise<boolean> {
  if (!payload || !signatureBase64 || !isValidEcP256PublicJwk(publicKeyJwk)) {
    return false;
  }
  try {
    const subtle = getSubtle();
    const publicKey = await subtle.importKey(
      "jwk",
      stripPrivateJwkFields(publicKeyJwk),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
    const sigBytes = base64ToBytes(signatureBase64);
    const encoded = new TextEncoder().encode(payload);
    return await subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      sigBytes,
      encoded
    );
  } catch {
    return false;
  }
}

export function isFreshTimestamp(
  tsMs: unknown,
  maxSkewMs = AUTH_SIGNATURE_MAX_SKEW_MS,
  nowMs = Date.now()
): boolean {
  if (typeof tsMs !== "number" || !Number.isFinite(tsMs)) {
    return false;
  }
  return Math.abs(nowMs - tsMs) <= maxSkewMs;
}

export async function hashPayAddress(payAddress: string): Promise<string> {
  return sha256Hex(`egoshield:payaddress:v1:${payAddress.trim()}`);
}

export function buildSubmissionAuthMessage(params: {
  submissionId: string;
  taskId: string;
  contentCommitmentSha256: string;
  contributorPayAddress: string;
  authTimestamp: number;
}): string {
  return [
    "egoshield:submit:v1",
    params.submissionId.trim(),
    params.taskId.trim(),
    params.contentCommitmentSha256.trim().toLowerCase(),
    params.contributorPayAddress.trim(),
    String(params.authTimestamp),
  ].join(":");
}

export function buildSettleAuthMessage(params: {
  submissionIds: string[];
  recipientPayAddress: string;
  authTimestamp: number;
}): string {
  const sortedIds = [...params.submissionIds].map((id) => id.trim()).sort();
  return [
    "egoshield:settle:v1",
    params.recipientPayAddress.trim(),
    sortedIds.join(","),
    String(params.authTimestamp),
  ].join(":");
}

export function buildWithdrawAuthMessage(params: {
  recipientWalletAddress: string;
  sourcePayAddress: string;
  receiptIds: string[];
  authTimestamp: number;
}): string {
  const sortedIds = [...params.receiptIds].map((id) => id.trim()).sort();
  return [
    "egoshield:withdraw:v1",
    params.recipientWalletAddress.trim().toLowerCase(),
    params.sourcePayAddress.trim(),
    sortedIds.join(","),
    String(params.authTimestamp),
  ].join(":");
}

export function buildReadWithdrawalsAuthMessage(params: {
  payAddress: string;
  authTimestamp: number;
}): string {
  return [
    "egoshield:read-withdrawals:v1",
    params.payAddress.trim(),
    String(params.authTimestamp),
  ].join(":");
}

export function buildLabApproveAuthMessage(params: {
  submissionId: string;
  authTimestamp: number;
}): string {
  return [
    "egoshield:lab-approve:v1",
    params.submissionId.trim(),
    String(params.authTimestamp),
  ].join(":");
}
