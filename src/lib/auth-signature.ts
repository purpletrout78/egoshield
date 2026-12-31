import { base64ToBytes, bytesToBase64, sha256Hex } from "@/lib/crypto";

export const AUTH_SIGNATURE_MAX_SKEW_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Parses an optional server-configured Robotics Lab ECDSA P-256 PUBLIC JWK
 * from `EGOSHIELD_LAB_AUTH_PUBLIC_JWK`. Strictly rejects any private key (`d`) field.
 *
 * Security invariant: ZERO hardcoded Lab signing private keys exist in this repository.
 * Every Robotics Lab generates its own ECDSA P-256 keypair inside its own browser/vault
 * or HSM and registers ONLY its public JWK on the server.
 */
export function parseConfiguredLabPublicJwk(
  rawJson?: string
): JsonWebKey | null {
  const trimmed = typeof rawJson === "string" ? rawJson.trim() : "";
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!isValidEcP256PublicJwk(parsed)) {
      return null;
    }
    return stripPrivateJwkFields(parsed);
  } catch {
    return null;
  }
}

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

export function buildLabRegisterAuthMessage(params: {
  labKeyId: string;
  labAlias: string;
  authTimestamp: number;
}): string {
  return [
    "egoshield:lab-register:v1",
    params.labKeyId.trim(),
    params.labAlias.trim(),
    String(params.authTimestamp),
  ].join(":");
}

export function buildLabApproveAuthMessage(params: {
  submissionId: string;
  labKeyId: string;
  authTimestamp: number;
}): string {
  return [
    "egoshield:lab-approve:v2",
    params.submissionId.trim(),
    params.labKeyId.trim(),
    String(params.authTimestamp),
  ].join(":");
}

export function buildReconcileWithdrawalsAuthMessage(params: {
  payAddress: string;
  receiptIds: string[];
  authTimestamp: number;
}): string {
  const sortedIds = [...params.receiptIds].map((id) => id.trim()).sort();
  return [
    "egoshield:reconcile-withdraw:v1",
    params.payAddress.trim(),
    sortedIds.join(","),
    String(params.authTimestamp),
  ].join(":");
}

/**
 * Deterministic, timestamp-FREE settlement nullifier derived strictly from the
 * canonical sorted submission batch and recipient PayAddress. Ensures idempotent
 * on-chain replay protection (`NullifierAlreadyUsed`) even across concurrent instances.
 */
export async function computeDeterministicSettlementNullifier(params: {
  submissionIds: string[];
  recipientPayAddress: string;
}): Promise<string> {
  const sortedSubmissionIds = Array.from(
    new Set(params.submissionIds.map((id) => id.trim()).filter(Boolean))
  ).sort();
  return sha256Hex(
    JSON.stringify({
      domain: "egoshield:settle:v2",
      submissionIds: sortedSubmissionIds,
      recipientPayAddress: params.recipientPayAddress.trim(),
    })
  );
}
