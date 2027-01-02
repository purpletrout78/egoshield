import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toFunctionSelector } from "viem";

import {
  buildLabApproveAuthMessage,
  buildLabRegisterAuthMessage,
  buildReadWithdrawalsAuthMessage,
  buildReconcileWithdrawalsAuthMessage,
  buildSettleAuthMessage,
  buildSubmissionAuthMessage,
  buildWithdrawAuthMessage,
  computeDeterministicSettlementNullifier,
  generateDeviceAuthKeypair,
  hashPayAddress,
  signCanonicalPayload,
  stripPrivateJwkFields,
} from "../src/lib/auth-signature";
import { randomHex } from "../src/lib/crypto";
import { generateShieldedKeyring } from "../src/lib/privacy-wallet";
import {
  addServerReceipt,
  addServerSubmission,
  confirmDailyWithdrawalQuota,
  DuplicateWithdrawalReceiptError,
  maybeClearStaleMutex,
  PrivateBlobUnavailableError,
  readDistributedMutex,
  readServerReceipts,
  readServerSubmissions,
  readServerTasks,
  readServerWithdrawals,
  readSettlementLock,
  readWithdrawalLock,
  reconcileAbandonedSettlementLock,
  reconcileAbandonedWithdrawalLock,
  recordServerWithdrawalAtomic,
  releaseDailyWithdrawalQuota,
  releaseDistributedMutexIfOwner,
  releaseSettlementReservations,
  releaseWithdrawalReservations,
  reserveDailyWithdrawalQuota,
  reserveReceiptsForWithdrawal,
  reserveSubmissionsForSettlement,
  transitionSettlementLocks,
  transitionWithdrawalLocks,
  tryAcquireDistributedMutex,
} from "../src/lib/server-store";
import type {
  SettlementReceipt,
  ShieldedKeyring,
  SubmissionRecord,
  WithdrawalRecord,
} from "../src/types/egoshield";

const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const LOCAL_STORE_DIR = "/tmp/egoshield-store";
const BACKUP_STORE_DIR = `/tmp/egoshield-store-test-backup-${process.pid}-${Date.now()}`;

const savedEnv = {
  BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN,
  BLOB_STORE_ID: process.env.BLOB_STORE_ID,
  BSC_TESTNET_RPC_URL: process.env.BSC_TESTNET_RPC_URL,
  EGOSHIELD_LAB_API_KEY: process.env.EGOSHIELD_LAB_API_KEY,
  EGOSHIELD_LAB_AUTH_PUBLIC_JWK: process.env.EGOSHIELD_LAB_AUTH_PUBLIC_JWK,
  EGOSHIELD_PRODUCTION_LAB_AUTH: process.env.EGOSHIELD_PRODUCTION_LAB_AUTH,
  BSC_TESTNET_RELAYER_PRIVATE_KEY: process.env.BSC_TESTNET_RELAYER_PRIVATE_KEY,
};

const hadWindowBefore = "window" in globalThis;
const previousWindow = (globalThis as { window?: unknown }).window;

let hadPreexistingStore = false;

let submissionsRoute!: typeof import("../src/app/api/submissions/route");
let receiptsRoute!: typeof import("../src/app/api/receipts/route");
let clipKeyRoute!: typeof import("../src/app/api/clips/[id]/key/route");
let labRegisterRoute!: typeof import("../src/app/api/labs/register-key/route");
let labApproveRoute!: typeof import("../src/app/api/labs/approve-clip/route");
let relayerSettleRoute!: typeof import("../src/app/api/relayer-settle/route");
let relayerWithdrawRoute!: typeof import("../src/app/api/relayer-withdraw/route");
let reconcileWithdrawRoute!: typeof import("../src/app/api/relayer-withdraw/reconcile/route");
let tasksRoute!: typeof import("../src/app/api/tasks/route");

function restoreEnvVar(key: keyof typeof savedEnv): void {
  const original = savedEnv[key];
  if (original === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = original;
  }
}

async function resetLocalStore(): Promise<void> {
  await fs.rm(LOCAL_STORE_DIR, { recursive: true, force: true });
}

async function withUnreachableBscRpc<T>(fn: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (
      url.includes("127.0.0.1") ||
      url.includes("bnbchain.org") ||
      url.includes("publicnode.com")
    ) {
      throw new TypeError("fetch failed: ECONNREFUSED (simulated BSC RPC outage)");
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function makeJsonRequest(
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Request {
  return new Request(url, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function buildSubmissionPayload(
  overrides: Partial<SubmissionRecord> = {}
): SubmissionRecord {
  const id = overrides.id ?? `sub_sec_${randomHex(6)}`;
  const durationSec = overrides.durationSec ?? 60;
  return {
    id,
    taskId: "task_laundry_01",
    taskTitle: "Folding Mixed Laundry",
    labAlias: "Confidential Lab #04",
    createdAt: new Date().toISOString(),
    durationSec,
    payoutUsd: 0.55,
    payoutBnbEstimate: 0.000887,
    videoSizeBytes: 24_576,
    encryptedSizeBytes: 24_592,
    contentCommitmentSha256: randomHex(32),
    encryptionIvHex: randomHex(12),
    encryptionKeyFingerprint: randomHex(8),
    wrappedKeyBase64: Buffer.from("demo-rsa-oaep-wrapped-aes-key-bytes").toString(
      "base64"
    ),
    keyWrapAlgorithm: "RSA-OAEP-256",
    labKeyFingerprint: randomHex(8),
    clipMimeType: "video/webm",
    privacyChecklist: {
      faceRedactionEnabled: true,
      audioStripped: true,
      exifMetadataRemoved: true,
      clientSideEncrypted: true,
      nymMixnetRouted: true,
    },
    qa: {
      durationSec,
      motionScore: 84,
      redactedRegionsCount: 2,
      passed: true,
      notes: "Security test fixture",
    },
    status: "pending_payout",
    ...overrides,
  };
}

async function createSignedSubmission(
  keyring: ShieldedKeyring,
  overrides: Partial<SubmissionRecord> = {}
): Promise<{
  response: Response;
  body: Record<string, unknown>;
  payload: SubmissionRecord;
}> {
  assert.ok(keyring.authPublicKeyJwk, "keyring must have authPublicKeyJwk");
  assert.ok(keyring.authPrivateKeyJwk, "keyring must have authPrivateKeyJwk");

  const payload = buildSubmissionPayload({
    contributorPayAddress: keyring.payAddress,
    contributorAuthPublicKeyJwk: keyring.authPublicKeyJwk,
    ...overrides,
  });

  const authTimestamp = Date.now();
  const authMessage = buildSubmissionAuthMessage({
    submissionId: payload.id,
    taskId: payload.taskId,
    contentCommitmentSha256: payload.contentCommitmentSha256,
    contributorPayAddress: payload.contributorPayAddress ?? keyring.payAddress,
    authTimestamp,
  });
  const authSignatureBase64 = await signCanonicalPayload(
    authMessage,
    keyring.authPrivateKeyJwk
  );

  const response = await submissionsRoute.POST(
    makeJsonRequest("http://localhost/api/submissions", "POST", {
      ...payload,
      authTimestamp,
      authSignatureBase64,
    })
  );
  const body = (await response.json()) as Record<string, unknown>;
  return { response, body, payload };
}

function buildSettlementReceipt(
  overrides: Partial<SettlementReceipt> = {}
): SettlementReceipt {
  const id = overrides.id ?? `rcpt_sec_${randomHex(6)}`;
  return {
    id,
    settledAt: new Date().toISOString(),
    chainId: 97,
    chainName: "BNB Smart Chain Testnet",
    protocol: "Nym + AnomaPay",
    contractAddress: "0xd2cce02ad04a9f47bd588935a2b976e90a8592e6",
    txHash: `0x${randomHex(32)}`,
    blockNumber: 151632400,
    isLiveTestnetTx: true,
    settlementMode: "relayer",
    relayerAddress: "0x000000000000000000000000000000000000dEaD",
    nullifierHash: randomHex(32),
    poolCommitment: randomHex(32),
    contentRoot: randomHex(32),
    recipientPayAddress: `anoma1_placeholder_${randomHex(8)}`,
    submissionIds: [`sub_sec_${randomHex(6)}`],
    totalAmountUsd: 0.55,
    totalAmountBnb: 0.000887,
    selectiveDisclosureProof: randomHex(32),
    ...overrides,
  };
}

async function buildSignedReadHeaders(
  keyring: ShieldedKeyring,
  authTimestamp = Date.now()
): Promise<Record<string, string>> {
  assert.ok(keyring.authPrivateKeyJwk, "keyring must have authPrivateKeyJwk");
  const msg = buildReadWithdrawalsAuthMessage({
    payAddress: keyring.payAddress,
    authTimestamp,
  });
  const sig = await signCanonicalPayload(msg, keyring.authPrivateKeyJwk);
  return {
    "x-egoshield-pay-address": keyring.payAddress,
    "x-egoshield-auth-ts": String(authTimestamp),
    "x-egoshield-auth-sig": sig,
  };
}

async function registerFreshLabOperator(options?: {
  labKeyId?: string;
  labAlias?: string;
  apiKeyHeader?: string;
}): Promise<{
  labKeyId: string;
  labAlias: string;
  authPublicKeyJwk: JsonWebKey;
  authPrivateKeyJwk: JsonWebKey;
  response: Response;
}> {
  const { authPublicKeyJwk, authPrivateKeyJwk } =
    await generateDeviceAuthKeypair();
  const labKeyId = options?.labKeyId ?? `lab_test_${randomHex(6)}`;
  const labAlias = options?.labAlias ?? "Confidential Lab #04";
  const authTimestamp = Date.now();
  const regMsg = buildLabRegisterAuthMessage({
    labKeyId,
    labAlias,
    authTimestamp,
  });
  const registrationSignatureBase64 = await signCanonicalPayload(
    regMsg,
    authPrivateKeyJwk
  );

  const response = await labRegisterRoute.POST(
    makeJsonRequest(
      "http://localhost/api/labs/register-key",
      "POST",
      {
        labKeyId,
        labAlias,
        publicKeyJwk: stripPrivateJwkFields(authPublicKeyJwk),
        authTimestamp,
        registrationSignatureBase64,
      },
      options?.apiKeyHeader
        ? { "x-egoshield-lab-key": options.apiKeyHeader }
        : {}
    )
  );

  return {
    labKeyId,
    labAlias,
    authPublicKeyJwk: stripPrivateJwkFields(authPublicKeyJwk),
    authPrivateKeyJwk,
    response,
  };
}

before(async () => {
  // Enable browser-gated AnomaPay SDK + WebCrypto helpers cleanly in Node.js 22
  globalThis.window = globalThis as unknown as Window & typeof globalThis;

  // Force local fallback storage and an unreachable default RPC URL before loading routes
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.BLOB_STORE_ID;
  delete process.env.EGOSHIELD_LAB_API_KEY;
  delete process.env.EGOSHIELD_LAB_AUTH_PUBLIC_JWK;
  delete process.env.EGOSHIELD_PRODUCTION_LAB_AUTH;
  delete process.env.BSC_TESTNET_RELAYER_PRIVATE_KEY;
  process.env.BSC_TESTNET_RPC_URL = "http://127.0.0.1:1";

  // Back up any pre-existing /tmp/egoshield-store so tests leave zero residual artifacts
  try {
    await fs.access(LOCAL_STORE_DIR);
    await fs.rename(LOCAL_STORE_DIR, BACKUP_STORE_DIR);
    hadPreexistingStore = true;
  } catch {
    hadPreexistingStore = false;
  }

  // Dynamically import route handlers after env setup so module-level env reads see test config
  [
    submissionsRoute,
    receiptsRoute,
    clipKeyRoute,
    labRegisterRoute,
    labApproveRoute,
    relayerSettleRoute,
    relayerWithdrawRoute,
    reconcileWithdrawRoute,
    tasksRoute,
  ] = await Promise.all([
    import("../src/app/api/submissions/route"),
    import("../src/app/api/receipts/route"),
    import("../src/app/api/clips/[id]/key/route"),
    import("../src/app/api/labs/register-key/route"),
    import("../src/app/api/labs/approve-clip/route"),
    import("../src/app/api/relayer-settle/route"),
    import("../src/app/api/relayer-withdraw/route"),
    import("../src/app/api/relayer-withdraw/reconcile/route"),
    import("../src/app/api/tasks/route"),
  ]);
});

beforeEach(async () => {
  await resetLocalStore();
  delete process.env.EGOSHIELD_LAB_API_KEY;
  delete process.env.EGOSHIELD_LAB_AUTH_PUBLIC_JWK;
  delete process.env.EGOSHIELD_PRODUCTION_LAB_AUTH;
  delete process.env.BSC_TESTNET_RELAYER_PRIVATE_KEY;
});

after(async () => {
  await resetLocalStore();
  if (hadPreexistingStore) {
    try {
      await fs.rename(BACKUP_STORE_DIR, LOCAL_STORE_DIR);
    } catch {
      // Ignore if backup directory was already cleaned up
    }
  }

  if (hadWindowBefore) {
    (globalThis as { window?: unknown }).window = previousWindow;
  } else {
    delete (globalThis as { window?: unknown }).window;
  }

  restoreEnvVar("BLOB_READ_WRITE_TOKEN");
  restoreEnvVar("BLOB_STORE_ID");
  restoreEnvVar("BSC_TESTNET_RPC_URL");
  restoreEnvVar("EGOSHIELD_LAB_API_KEY");
  restoreEnvVar("EGOSHIELD_LAB_AUTH_PUBLIC_JWK");
  restoreEnvVar("EGOSHIELD_PRODUCTION_LAB_AUTH");
  restoreEnvVar("BSC_TESTNET_RELAYER_PRIVATE_KEY");
});

test("1. PATCH /api/submissions returns 403 and blocks arbitrary client settlement forgery", async () => {
  const res = await submissionsRoute.PATCH();
  const body = (await res.json()) as { ok?: boolean; error?: string };

  assert.equal(res.status, 403);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(body.ok, false);
  assert.match(body.error ?? "", /disabled|server-side/i);
});

test("2. POST /api/receipts returns 403 and blocks arbitrary client receipt minting", async () => {
  const res = await receiptsRoute.POST();
  const body = (await res.json()) as { ok?: boolean; error?: string };

  assert.equal(res.status, 403);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(body.ok, false);
  assert.match(body.error ?? "", /disabled|server-side/i);
});

test("3. POST /api/submissions rejects unsigned, wrong-key, and stale-timestamp submissions with 401", async () => {
  const keyring = await generateShieldedKeyring();
  const otherKeys = await generateDeviceAuthKeypair();

  // 3a. Unsigned payload (missing authTimestamp + authSignatureBase64)
  const unsignedPayload = buildSubmissionPayload({
    contributorPayAddress: keyring.payAddress,
    contributorAuthPublicKeyJwk: keyring.authPublicKeyJwk,
  });
  const unsignedRes = await submissionsRoute.POST(
    makeJsonRequest("http://localhost/api/submissions", "POST", unsignedPayload)
  );
  assert.equal(unsignedRes.status, 401);
  assert.equal(((await unsignedRes.json()) as { ok?: boolean }).ok, false);

  // 3b. Invalid ECDSA signature (signed by a different private key than contributorAuthPublicKeyJwk)
  const badSigPayload = buildSubmissionPayload({
    contributorPayAddress: keyring.payAddress,
    contributorAuthPublicKeyJwk: keyring.authPublicKeyJwk,
  });
  const authTimestamp = Date.now();
  const wrongKeySig = await signCanonicalPayload(
    buildSubmissionAuthMessage({
      submissionId: badSigPayload.id,
      taskId: badSigPayload.taskId,
      contentCommitmentSha256: badSigPayload.contentCommitmentSha256,
      contributorPayAddress: keyring.payAddress,
      authTimestamp,
    }),
    otherKeys.authPrivateKeyJwk
  );
  const badSigRes = await submissionsRoute.POST(
    makeJsonRequest("http://localhost/api/submissions", "POST", {
      ...badSigPayload,
      authTimestamp,
      authSignatureBase64: wrongKeySig,
    })
  );
  assert.equal(badSigRes.status, 401);
  assert.equal(((await badSigRes.json()) as { ok?: boolean }).ok, false);

  // 3c. Stale timestamp (> 5 minutes skew) even when signed with the real key
  const staleTimestamp = Date.now() - 10 * 60 * 1000;
  const stalePayload = buildSubmissionPayload({
    contributorPayAddress: keyring.payAddress,
    contributorAuthPublicKeyJwk: keyring.authPublicKeyJwk,
  });
  const staleSig = await signCanonicalPayload(
    buildSubmissionAuthMessage({
      submissionId: stalePayload.id,
      taskId: stalePayload.taskId,
      contentCommitmentSha256: stalePayload.contentCommitmentSha256,
      contributorPayAddress: keyring.payAddress,
      authTimestamp: staleTimestamp,
    }),
    keyring.authPrivateKeyJwk!
  );
  const staleRes = await submissionsRoute.POST(
    makeJsonRequest("http://localhost/api/submissions", "POST", {
      ...stalePayload,
      authTimestamp: staleTimestamp,
      authSignatureBase64: staleSig,
    })
  );
  assert.equal(staleRes.status, 401);

  assert.equal((await readServerSubmissions()).length, 0);
});

test("4. POST /api/submissions accepts valid ECDSA submission, forces pending_payout, recomputes server payoutUsd, and GET strips wrappedKeyBase64", async () => {
  const keyring = await generateShieldedKeyring();
  const secretWrappedKey = Buffer.from(
    "rsa-oaep-256-escrowed-aes-key-secret"
  ).toString("base64");

  // Attempt to forge settled_privately status and inflated $9999.99 payout for a 60s task_laundry_01 clip ($0.55/min)
  const { response, body, payload } = await createSignedSubmission(keyring, {
    taskId: "task_laundry_01",
    durationSec: 60,
    status: "settled_privately",
    settlementReceiptId: "rcpt_forged_by_client",
    payoutUsd: 9999.99,
    payoutBnbEstimate: 999.99,
    wrappedKeyBase64: secretWrappedKey,
  });

  assert.equal(response.status, 201);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(body.ok, true);

  const returnedSub = body.submission as SubmissionRecord;
  assert.equal(returnedSub.id, payload.id);
  assert.equal(returnedSub.status, "pending_payout");
  assert.equal(returnedSub.settlementReceiptId, undefined);
  assert.equal(returnedSub.payoutUsd, 0.55);
  assert.equal(returnedSub.payoutBnbEstimate, Number((0.55 / 620).toFixed(6)));
  assert.equal(returnedSub.wrappedKeyBase64, undefined);
  assert.equal("wrappedKeyBase64" in returnedSub, false);
  assert.equal(returnedSub.keyEscrowed, true);

  // GET /api/submissions must also strip wrappedKeyBase64 while marking keyEscrowed: true
  const getRes = await submissionsRoute.GET();
  assert.equal(getRes.status, 200);
  const getBody = (await getRes.json()) as {
    submissions: SubmissionRecord[];
  };
  const listed = getBody.submissions.find((s) => s.id === payload.id);
  assert.ok(listed, "Submitted clip should appear in GET /api/submissions");
  assert.equal(listed.status, "pending_payout");
  assert.equal(listed.payoutUsd, 0.55);
  assert.equal(listed.wrappedKeyBase64, undefined);
  assert.equal("wrappedKeyBase64" in listed, false);
  assert.equal(listed.keyEscrowed, true);

  // Confirm server-side store preserved wrappedKeyBase64 for fair-exchange release after payment
  const stored = (await readServerSubmissions()).find((s) => s.id === payload.id);
  assert.equal(stored?.wrappedKeyBase64, secretWrappedKey);
});

test("5. POST /api/submissions rejects key-hijacking (403) when a second device key submits under an already-bound contributorPayAddress", async () => {
  const victimKeyring = await generateShieldedKeyring();
  const first = await createSignedSubmission(victimKeyring);
  assert.equal(first.response.status, 201);

  // Attacker generates their own valid ECDSA P-256 device keypair and tries to bind it to victim's PayAddress
  const attackerKeys = await generateDeviceAuthKeypair();
  const hijackPayload = buildSubmissionPayload({
    contributorPayAddress: victimKeyring.payAddress,
    contributorAuthPublicKeyJwk: attackerKeys.authPublicKeyJwk,
  });
  const authTimestamp = Date.now();
  const attackerSig = await signCanonicalPayload(
    buildSubmissionAuthMessage({
      submissionId: hijackPayload.id,
      taskId: hijackPayload.taskId,
      contentCommitmentSha256: hijackPayload.contentCommitmentSha256,
      contributorPayAddress: victimKeyring.payAddress,
      authTimestamp,
    }),
    attackerKeys.authPrivateKeyJwk
  );

  const hijackRes = await submissionsRoute.POST(
    makeJsonRequest("http://localhost/api/submissions", "POST", {
      ...hijackPayload,
      authTimestamp,
      authSignatureBase64: attackerSig,
    })
  );
  const hijackBody = (await hijackRes.json()) as { ok?: boolean; error?: string };

  assert.equal(hijackRes.status, 403);
  assert.equal(hijackBody.ok, false);
  assert.match(hijackBody.error ?? "", /already bound|different contributor device key/i);

  const storedIds = (await readServerSubmissions()).map((s) => s.id);
  assert.equal(storedIds.includes(hijackPayload.id), false);
});

test("6. GET /api/clips/[id]/key returns 402 Payment Required for unsettled pending_payout clip", async () => {
  const keyring = await generateShieldedKeyring();
  const { response, payload } = await createSignedSubmission(keyring);
  assert.equal(response.status, 201);

  const keyRes = await clipKeyRoute.GET(
    new Request(`http://localhost/api/clips/${payload.id}/key`),
    { params: Promise.resolve({ id: payload.id }) }
  );
  const keyBody = (await keyRes.json()) as Record<string, unknown>;

  assert.equal(keyRes.status, 402);
  assert.equal(keyBody.ok, false);
  assert.equal(keyBody.locked, true);
  assert.equal("wrappedKeyBase64" in keyBody, false);
});

test("7. GET /api/clips/[id]/key returns 403 Forbidden when clip is marked settled without a matching settlement receipt", async () => {
  const settledWithoutReceipt = buildSubmissionPayload({
    id: `sub_orphan_${randomHex(6)}`,
    status: "settled_privately",
    settlementReceiptId: "rcpt_missing_in_store",
  });
  await addServerSubmission(settledWithoutReceipt);

  const keyRes = await clipKeyRoute.GET(
    new Request(`http://localhost/api/clips/${settledWithoutReceipt.id}/key`),
    { params: Promise.resolve({ id: settledWithoutReceipt.id }) }
  );
  const keyBody = (await keyRes.json()) as Record<string, unknown>;

  assert.equal(keyRes.status, 403);
  assert.equal(keyBody.ok, false);
  assert.equal(keyBody.locked, true);
  assert.equal(keyBody.onChainVerified, false);
  assert.equal("wrappedKeyBase64" in keyBody, false);
});

test("8. GET /api/clips/[id]/key strictly fails closed (503, locked: true) when BSC Testnet RPC is unreachable", async () => {
  const keyring = await generateShieldedKeyring();
  const subId = `sub_rpc_fail_${randomHex(6)}`;
  const rcptId = `rcpt_rpc_fail_${randomHex(6)}`;

  const settledSub = buildSubmissionPayload({
    id: subId,
    status: "settled_privately",
    settlementReceiptId: rcptId,
    contributorPayAddress: keyring.payAddress,
    contributorAuthPublicKeyJwk: keyring.authPublicKeyJwk,
  });
  const liveReceipt = buildSettlementReceipt({
    id: rcptId,
    isLiveTestnetTx: true,
    recipientPayAddress: keyring.payAddress,
    submissionIds: [subId],
  });

  await addServerSubmission(settledSub);
  await addServerReceipt(liveReceipt);

  const keyRes = await withUnreachableBscRpc(() =>
    clipKeyRoute.GET(
      new Request(`http://localhost/api/clips/${subId}/key`),
      { params: Promise.resolve({ id: subId }) }
    )
  );
  const keyBody = (await keyRes.json()) as Record<string, unknown>;

  assert.equal(keyRes.status, 503);
  assert.equal(keyBody.ok, false);
  assert.equal(keyBody.locked, true);
  assert.equal(keyBody.onChainVerified, false);
  assert.equal("wrappedKeyBase64" in keyBody, false);
  assert.match(String(keyBody.error ?? ""), /fail-closed|unavailable/i);
});

test("9. POST /api/labs/approve-clip enforces registered Lab ECDSA signature (401) and EGOSHIELD_LAB_API_KEY header (401)", async () => {
  const contributor = await generateShieldedKeyring();
  const created = await createSignedSubmission(contributor);
  assert.equal(created.response.status, 201);
  const subId = created.payload.id;

  // 9a. Missing Lab ECDSA signature -> 401
  const missingSigRes = await labApproveRoute.POST(
    makeJsonRequest("http://localhost/api/labs/approve-clip", "POST", {
      submissionId: subId,
    })
  );
  assert.equal(missingSigRes.status, 401);

  // 9b. Unregistered / rogue ECDSA key -> 401
  const rogueKeys = await generateDeviceAuthKeypair();
  const rogueKeyId = `lab_unreg_${randomHex(5)}`;
  const ts1 = Date.now();
  const rogueSig = await signCanonicalPayload(
    buildLabApproveAuthMessage({
      submissionId: subId,
      labKeyId: rogueKeyId,
      authTimestamp: ts1,
    }),
    rogueKeys.authPrivateKeyJwk
  );
  const rogueSigRes = await labApproveRoute.POST(
    makeJsonRequest("http://localhost/api/labs/approve-clip", "POST", {
      submissionId: subId,
      labKeyId: rogueKeyId,
      authTimestamp: ts1,
      labSignatureBase64: rogueSig,
    })
  );
  assert.equal(rogueSigRes.status, 401);

  // 9c. When EGOSHIELD_LAB_API_KEY is configured, missing or wrong x-egoshield-lab-key returns 401
  process.env.EGOSHIELD_LAB_API_KEY = "egoshield-prod-lab-secret-key-2026";
  try {
    const lab = await registerFreshLabOperator({
      apiKeyHeader: "egoshield-prod-lab-secret-key-2026",
    });
    assert.equal(lab.response.status, 201);

    const validTs = Date.now();
    const validLabSig = await signCanonicalPayload(
      buildLabApproveAuthMessage({
        submissionId: subId,
        labKeyId: lab.labKeyId,
        authTimestamp: validTs,
      }),
      lab.authPrivateKeyJwk
    );

    const missingHeaderRes = await labApproveRoute.POST(
      makeJsonRequest("http://localhost/api/labs/approve-clip", "POST", {
        submissionId: subId,
        labKeyId: lab.labKeyId,
        authTimestamp: validTs,
        labSignatureBase64: validLabSig,
      })
    );
    assert.equal(missingHeaderRes.status, 401);
    assert.match(
      String(((await missingHeaderRes.json()) as { error?: string }).error ?? ""),
      /x-egoshield-lab-key/i
    );

    const wrongHeaderRes = await labApproveRoute.POST(
      makeJsonRequest(
        "http://localhost/api/labs/approve-clip",
        "POST",
        {
          submissionId: subId,
          labKeyId: lab.labKeyId,
          authTimestamp: validTs,
          labSignatureBase64: validLabSig,
        },
        { "x-egoshield-lab-key": "wrong-secret-key" }
      )
    );
    assert.equal(wrongHeaderRes.status, 401);

    // Confirm valid registered Lab ECDSA signature + matching x-egoshield-lab-key passes auth (reaching 503 relayer unconfigured)
    const authedRes = await labApproveRoute.POST(
      makeJsonRequest(
        "http://localhost/api/labs/approve-clip",
        "POST",
        {
          submissionId: subId,
          labKeyId: lab.labKeyId,
          authTimestamp: validTs,
          labSignatureBase64: validLabSig,
        },
        { "x-egoshield-lab-key": "egoshield-prod-lab-secret-key-2026" }
      )
    );
    assert.equal(authedRes.status, 503);
  } finally {
    delete process.env.EGOSHIELD_LAB_API_KEY;
  }
});

test("10. POST /api/relayer-settle rejects missing/forged contributor signature (401) and cross-contributor settlement (403)", async () => {
  const contribA = await generateShieldedKeyring();
  const contribB = await generateShieldedKeyring();

  const subA = await createSignedSubmission(contribA);
  const subB = await createSignedSubmission(contribB);
  assert.equal(subA.response.status, 201);
  assert.equal(subB.response.status, 201);

  // 10a. Missing contributor signature -> 401
  const unsignedRes = await relayerSettleRoute.POST(
    makeJsonRequest("http://localhost/api/relayer-settle", "POST", {
      submissionIds: [subA.payload.id],
      recipientPayAddress: contribA.payAddress,
    })
  );
  assert.equal(unsignedRes.status, 401);

  // 10b. Forged contributor signature (Contributor B signs claiming Contributor A's PayAddress) -> 401
  const ts1 = Date.now();
  const forgedSig = await signCanonicalPayload(
    buildSettleAuthMessage({
      submissionIds: [subA.payload.id],
      recipientPayAddress: contribA.payAddress,
      authTimestamp: ts1,
    }),
    contribB.authPrivateKeyJwk!
  );
  const forgedRes = await relayerSettleRoute.POST(
    makeJsonRequest("http://localhost/api/relayer-settle", "POST", {
      submissionIds: [subA.payload.id],
      recipientPayAddress: contribA.payAddress,
      authTimestamp: ts1,
      authSignatureBase64: forgedSig,
    })
  );
  assert.equal(forgedRes.status, 401);

  // 10c. Cross-contributor attempt (Contributor B validly signs under payAddressB for Contributor A's submissionId) -> 403
  const ts2 = Date.now();
  const crossSig = await signCanonicalPayload(
    buildSettleAuthMessage({
      submissionIds: [subA.payload.id],
      recipientPayAddress: contribB.payAddress,
      authTimestamp: ts2,
    }),
    contribB.authPrivateKeyJwk!
  );
  const crossRes = await relayerSettleRoute.POST(
    makeJsonRequest("http://localhost/api/relayer-settle", "POST", {
      submissionIds: [subA.payload.id],
      recipientPayAddress: contribB.payAddress,
      authTimestamp: ts2,
      authSignatureBase64: crossSig,
    })
  );
  const crossBody = (await crossRes.json()) as { ok?: boolean; error?: string };
  assert.equal(crossRes.status, 403);
  assert.equal(crossBody.ok, false);
  assert.match(crossBody.error ?? "", /does not belong/i);
});

test("11. GET /api/receipts redacts recipientPayAddress when unauthenticated and reveals it ONLY to the ECDSA-signed owner", async () => {
  const contribA = await generateShieldedKeyring();
  const contribB = await generateShieldedKeyring();

  await createSignedSubmission(contribA);
  await createSignedSubmission(contribB);

  const rcptA = buildSettlementReceipt({
    id: `rcpt_owner_a_${randomHex(4)}`,
    recipientPayAddress: contribA.payAddress,
    contributorAuthPublicKeyJwk: contribA.authPublicKeyJwk,
  });
  const rcptB = buildSettlementReceipt({
    id: `rcpt_owner_b_${randomHex(4)}`,
    recipientPayAddress: contribB.payAddress,
    contributorAuthPublicKeyJwk: contribB.authPublicKeyJwk,
  });
  await addServerReceipt(rcptA);
  await addServerReceipt(rcptB);

  // 11a. Unauthenticated GET redacts ALL recipientPayAddress values
  const unauthRes = await receiptsRoute.GET(
    new Request("http://localhost/api/receipts")
  );
  assert.equal(unauthRes.status, 200);
  const unauthBody = (await unauthRes.json()) as {
    authenticated: boolean;
    receipts: SettlementReceipt[];
  };
  assert.equal(unauthBody.authenticated, false);
  assert.equal(unauthBody.receipts.length, 2);
  for (const receipt of unauthBody.receipts) {
    assert.equal(receipt.recipientPayAddress, "REDACTED_SHIELDED_PAYADDRESS");
    assert.equal("contributorAuthPublicKeyJwk" in receipt, false);
  }

  // 11b. Authenticated as Contributor A -> ONLY rcptA unredacted; rcptB stays redacted
  const authHeadersA = await buildSignedReadHeaders(contribA);
  const authRes = await receiptsRoute.GET(
    new Request("http://localhost/api/receipts", { headers: authHeadersA })
  );
  assert.equal(authRes.status, 200);
  const authBody = (await authRes.json()) as {
    authenticated: boolean;
    receipts: SettlementReceipt[];
  };
  assert.equal(authBody.authenticated, true);

  const seenA = authBody.receipts.find((r) => r.id === rcptA.id);
  const seenB = authBody.receipts.find((r) => r.id === rcptB.id);
  assert.equal(seenA?.recipientPayAddress, contribA.payAddress);
  assert.equal(seenB?.recipientPayAddress, "REDACTED_SHIELDED_PAYADDRESS");
  assert.equal("contributorAuthPublicKeyJwk" in (seenA ?? {}), false);
  assert.equal("contributorAuthPublicKeyJwk" in (seenB ?? {}), false);
});

test("12. GET /api/relayer-withdraw hides all withdrawals when unauthenticated and scopes strictly to ECDSA-signed owner without raw sourcePayAddress", async () => {
  const contribA = await generateShieldedKeyring();
  const contribB = await generateShieldedKeyring();

  await createSignedSubmission(contribA);
  await createSignedSubmission(contribB);

  const hashA = await hashPayAddress(contribA.payAddress);
  const hashB = await hashPayAddress(contribB.payAddress);

  const wdA: WithdrawalRecord = {
    id: `wd_a_${randomHex(4)}`,
    withdrawnAt: new Date().toISOString(),
    recipientWalletAddress: "0x1111111111111111111111111111111111111111",
    sourcePayAddress: contribA.payAddress,
    sourcePayAddressHash: hashA,
    amountUsd: 0.55,
    amountBnb: 0.000887,
    txHash: `0x${randomHex(32)}`,
    blockNumber: 151632500,
    chainId: 97,
    explorerUrl: "https://testnet.bscscan.com/tx/0xaaa",
    receiptIds: [`rcpt_wd_a_${randomHex(4)}`],
  };
  const wdB: WithdrawalRecord = {
    id: `wd_b_${randomHex(4)}`,
    withdrawnAt: new Date().toISOString(),
    recipientWalletAddress: "0x2222222222222222222222222222222222222222",
    sourcePayAddress: contribB.payAddress,
    sourcePayAddressHash: hashB,
    amountUsd: 0.62,
    amountBnb: 0.001,
    txHash: `0x${randomHex(32)}`,
    blockNumber: 151632501,
    chainId: 97,
    explorerUrl: "https://testnet.bscscan.com/tx/0xbbb",
    receiptIds: [`rcpt_wd_b_${randomHex(4)}`],
  };
  await recordServerWithdrawalAtomic(wdA);
  await recordServerWithdrawalAtomic(wdB);

  // 12a. Unauthenticated GET returns empty withdrawals array (zero wallet/PayAddress/txHash leakage)
  const unauthRes = await relayerWithdrawRoute.GET(
    new Request("http://localhost/api/relayer-withdraw")
  );
  assert.equal(unauthRes.status, 200);
  const unauthText = await unauthRes.text();
  const unauthBody = JSON.parse(unauthText) as {
    withdrawals: WithdrawalRecord[];
    authenticated: boolean;
    aggregateCount: number;
  };
  assert.equal(unauthBody.authenticated, false);
  assert.deepEqual(unauthBody.withdrawals, []);
  assert.equal(unauthBody.aggregateCount, 2);
  assert.equal(unauthText.includes(wdA.recipientWalletAddress), false);
  assert.equal(unauthText.includes(wdB.recipientWalletAddress), false);
  assert.equal(unauthText.includes(wdA.txHash), false);
  assert.equal(unauthText.includes(contribA.payAddress), false);

  // 12b. Authenticated as Contributor A -> returns ONLY Contributor A's withdrawal, without raw sourcePayAddress
  const authHeadersA = await buildSignedReadHeaders(contribA);
  const authRes = await relayerWithdrawRoute.GET(
    new Request("http://localhost/api/relayer-withdraw", {
      headers: authHeadersA,
    })
  );
  assert.equal(authRes.status, 200);
  const authBody = (await authRes.json()) as {
    withdrawals: WithdrawalRecord[];
    authenticated: boolean;
    aggregateCount: number;
  };
  assert.equal(authBody.authenticated, true);
  assert.equal(authBody.aggregateCount, 2);
  assert.equal(authBody.withdrawals.length, 1);
  assert.equal(authBody.withdrawals[0].id, wdA.id);
  assert.equal(authBody.withdrawals[0].sourcePayAddressHash, hashA);
  assert.equal("sourcePayAddress" in authBody.withdrawals[0], false);
});

test("13. POST /api/relayer-withdraw enforces auth (401), ownership (403), receipt existence (404), double-withdraw lock (409), and RPC fail-closed (503)", async () => {
  const contribA = await generateShieldedKeyring();
  const contribB = await generateShieldedKeyring();
  await createSignedSubmission(contribA);
  await createSignedSubmission(contribB);

  const wallet = "0x3333333333333333333333333333333333333333";

  const rcptA = buildSettlementReceipt({
    id: `rcpt_a_live_${randomHex(4)}`,
    recipientPayAddress: contribA.payAddress,
    totalAmountUsd: 0.55,
    totalAmountBnb: 0.000887,
  });
  const rcptB = buildSettlementReceipt({
    id: `rcpt_b_other_${randomHex(4)}`,
    recipientPayAddress: contribB.payAddress,
    totalAmountUsd: 0.62,
    totalAmountBnb: 0.001,
  });
  const rcptSpent = buildSettlementReceipt({
    id: `rcpt_a_spent_${randomHex(4)}`,
    recipientPayAddress: contribA.payAddress,
    totalAmountUsd: 0.55,
    totalAmountBnb: 0.000887,
  });

  await addServerReceipt(rcptA);
  await addServerReceipt(rcptB);
  await addServerReceipt(rcptSpent);

  await recordServerWithdrawalAtomic({
    id: `wd_prior_${randomHex(4)}`,
    withdrawnAt: new Date().toISOString(),
    recipientWalletAddress: wallet,
    sourcePayAddressHash: await hashPayAddress(contribA.payAddress),
    amountUsd: 0.55,
    amountBnb: 0.000887,
    txHash: `0x${randomHex(32)}`,
    chainId: 97,
    explorerUrl: "https://testnet.bscscan.com/tx/0xprior",
    receiptIds: [rcptSpent.id],
  });

  // 13a. Unsigned withdrawal -> 401
  const unsignedRes = await relayerWithdrawRoute.POST(
    makeJsonRequest("http://localhost/api/relayer-withdraw", "POST", {
      recipientWalletAddress: wallet,
      sourcePayAddress: contribA.payAddress,
      receiptIds: [rcptA.id],
    })
  );
  assert.equal(unsignedRes.status, 401);

  // 13b. Wrong-key signature (Contributor B signs claiming Contributor A's PayAddress) -> 401
  const tsBad = Date.now();
  const wrongKeySig = await signCanonicalPayload(
    buildWithdrawAuthMessage({
      recipientWalletAddress: wallet,
      sourcePayAddress: contribA.payAddress,
      receiptIds: [rcptA.id],
      authTimestamp: tsBad,
    }),
    contribB.authPrivateKeyJwk!
  );
  const wrongKeyRes = await relayerWithdrawRoute.POST(
    makeJsonRequest("http://localhost/api/relayer-withdraw", "POST", {
      recipientWalletAddress: wallet,
      sourcePayAddress: contribA.payAddress,
      receiptIds: [rcptA.id],
      authTimestamp: tsBad,
      authSignatureBase64: wrongKeySig,
    })
  );
  assert.equal(wrongKeyRes.status, 401);

  const signWithdrawAsA = async (receiptIds: string[]) => {
    const authTimestamp = Date.now();
    const authSignatureBase64 = await signCanonicalPayload(
      buildWithdrawAuthMessage({
        recipientWalletAddress: wallet,
        sourcePayAddress: contribA.payAddress,
        receiptIds,
        authTimestamp,
      }),
      contribA.authPrivateKeyJwk!
    );
    return relayerWithdrawRoute.POST(
      makeJsonRequest("http://localhost/api/relayer-withdraw", "POST", {
        recipientWalletAddress: wallet,
        sourcePayAddress: contribA.payAddress,
        receiptIds,
        authTimestamp,
        authSignatureBase64,
      })
    );
  };

  // 13c. Claiming another contributor's receipt -> 403
  const stealRes = await signWithdrawAsA([rcptB.id]);
  assert.equal(stealRes.status, 403);

  // 13d. Claiming non-existent receipt -> 404
  const missingRes = await signWithdrawAsA(["rcpt_does_not_exist_999"]);
  assert.equal(missingRes.status, 404);

  // 13e. Double-withdrawal of an already-withdrawn receipt -> 409 Conflict
  const doubleRes = await signWithdrawAsA([rcptSpent.id]);
  assert.equal(doubleRes.status, 409);
  assert.match(
    String(((await doubleRes.json()) as { error?: string }).error ?? ""),
    /already been withdrawn/i
  );

  // 13f. Valid unspent receipt fails closed (503) when BSC Testnet RPC is unreachable
  const rpcFailRes = await withUnreachableBscRpc(() =>
    signWithdrawAsA([rcptA.id])
  );
  assert.equal(rpcFailRes.status, 503);
  assert.match(
    String(((await rpcFailRes.json()) as { error?: string }).error ?? ""),
    /fail-closed|unavailable/i
  );
});

test("14. POST /api/relayer-withdraw enforces 24h withdrawal count limit (10) and daily account cap (0.01 tBNB) with 429", async () => {
  const wallet = "0x4444444444444444444444444444444444444444";

  // 14a. Account count cap: 10 withdrawals in the past 24 hours -> 11th returns 429
  const contribCount = await generateShieldedKeyring();
  await createSignedSubmission(contribCount);
  const hashCount = await hashPayAddress(contribCount.payAddress);

  for (let i = 0; i < 10; i += 1) {
    await recordServerWithdrawalAtomic({
      id: `wd_cnt_${i}_${randomHex(3)}`,
      withdrawnAt: new Date(Date.now() - i * 60_000).toISOString(),
      recipientWalletAddress: wallet,
      sourcePayAddressHash: hashCount,
      amountUsd: 0.06,
      amountBnb: 0.0001,
      txHash: `0x${randomHex(32)}`,
      chainId: 97,
      explorerUrl: `https://testnet.bscscan.com/tx/0xcnt${i}`,
      receiptIds: [`rcpt_cnt_spent_${i}`],
    });
  }

  const rcpt11 = buildSettlementReceipt({
    id: `rcpt_cnt_11_${randomHex(4)}`,
    recipientPayAddress: contribCount.payAddress,
    totalAmountUsd: 0.12,
    totalAmountBnb: 0.0002,
  });
  await addServerReceipt(rcpt11);

  const tsCount = Date.now();
  const sigCount = await signCanonicalPayload(
    buildWithdrawAuthMessage({
      recipientWalletAddress: wallet,
      sourcePayAddress: contribCount.payAddress,
      receiptIds: [rcpt11.id],
      authTimestamp: tsCount,
    }),
    contribCount.authPrivateKeyJwk!
  );
  const countCapRes = await relayerWithdrawRoute.POST(
    makeJsonRequest("http://localhost/api/relayer-withdraw", "POST", {
      recipientWalletAddress: wallet,
      sourcePayAddress: contribCount.payAddress,
      receiptIds: [rcpt11.id],
      authTimestamp: tsCount,
      authSignatureBase64: sigCount,
    })
  );
  assert.equal(countCapRes.status, 429);
  assert.match(
    String(((await countCapRes.json()) as { error?: string }).error ?? ""),
    /rate limit|cap exceeded/i
  );

  // 14b. Daily account tBNB cap: 0.01 tBNB already withdrawn across 2 txs -> next withdrawal returns 429
  await resetLocalStore();
  const contribCap = await generateShieldedKeyring();
  await createSignedSubmission(contribCap);
  const hashCap = await hashPayAddress(contribCap.payAddress);

  for (let i = 0; i < 2; i += 1) {
    await recordServerWithdrawalAtomic({
      id: `wd_bnb_${i}_${randomHex(3)}`,
      withdrawnAt: new Date(Date.now() - i * 60_000).toISOString(),
      recipientWalletAddress: wallet,
      sourcePayAddressHash: hashCap,
      amountUsd: 3.1,
      amountBnb: 0.005,
      txHash: `0x${randomHex(32)}`,
      chainId: 97,
      explorerUrl: `https://testnet.bscscan.com/tx/0xbnb${i}`,
      receiptIds: [`rcpt_bnb_spent_${i}`],
    });
  }

  const rcptOverCap = buildSettlementReceipt({
    id: `rcpt_over_cap_${randomHex(4)}`,
    recipientPayAddress: contribCap.payAddress,
    totalAmountUsd: 0.31,
    totalAmountBnb: 0.0005,
  });
  await addServerReceipt(rcptOverCap);

  const tsCap = Date.now();
  const sigCap = await signCanonicalPayload(
    buildWithdrawAuthMessage({
      recipientWalletAddress: wallet,
      sourcePayAddress: contribCap.payAddress,
      receiptIds: [rcptOverCap.id],
      authTimestamp: tsCap,
    }),
    contribCap.authPrivateKeyJwk!
  );
  const bnbCapRes = await relayerWithdrawRoute.POST(
    makeJsonRequest("http://localhost/api/relayer-withdraw", "POST", {
      recipientWalletAddress: wallet,
      sourcePayAddress: contribCap.payAddress,
      receiptIds: [rcptOverCap.id],
      authTimestamp: tsCap,
      authSignatureBase64: sigCap,
    })
  );
  assert.equal(bnbCapRes.status, 429);
  assert.match(
    String(((await bnbCapRes.json()) as { error?: string }).error ?? ""),
    /rate limit|cap exceeded/i
  );
});

test("15. Strict Private-Only Storage Guard: zero public blob fallback in server-store.ts + atomic withdrawal strips raw sourcePayAddress and throws DuplicateWithdrawalReceiptError on replay", async () => {
  const serverStoreSource = await fs.readFile(
    path.join(PROJECT_ROOT, "src", "lib", "server-store.ts"),
    "utf8"
  );

  // Static invariant: strict private-only Blob configuration with zero public downgrade
  assert.equal(
    /access\s*:\s*["']public["']/i.test(serverStoreSource),
    false,
    'src/lib/server-store.ts must contain ZERO `access: "public"` calls'
  );
  assert.equal(
    serverStoreSource.includes("putBlobAdaptive"),
    false,
    "src/lib/server-store.ts must contain ZERO `putBlobAdaptive` adaptive-downgrade helpers"
  );
  assert.equal(
    /access\s*:\s*["']private["']/.test(serverStoreSource),
    true,
    'src/lib/server-store.ts must enforce `access: "private"`'
  );
  assert.equal(
    serverStoreSource.includes("PrivateBlobConfigurationError"),
    true,
    "src/lib/server-store.ts must fail closed with PrivateBlobConfigurationError on public-store mismatch"
  );

  // Runtime invariant: recordServerWithdrawalAtomic strips raw sourcePayAddress and blocks replay
  const rawSensitivePayAddress = `anoma1_sensitive_secret_${randomHex(12)}`;
  const expectedHash = await hashPayAddress(rawSensitivePayAddress);

  const firstRecord: WithdrawalRecord = {
    id: `wd_atomic_1_${randomHex(4)}`,
    withdrawnAt: new Date().toISOString(),
    recipientWalletAddress: "0x5555555555555555555555555555555555555555",
    sourcePayAddress: rawSensitivePayAddress,
    sourcePayAddressHash: "",
    amountUsd: 0.55,
    amountBnb: 0.000887,
    txHash: `0x${randomHex(32)}`,
    chainId: 97,
    explorerUrl: "https://testnet.bscscan.com/tx/0xatomic1",
    receiptIds: ["rcpt_atomic_replay_01"],
  };

  await recordServerWithdrawalAtomic(firstRecord);

  const storedWithdrawals = await readServerWithdrawals();
  assert.equal(storedWithdrawals.length, 1);
  assert.equal("sourcePayAddress" in storedWithdrawals[0], false);
  assert.equal(storedWithdrawals[0].sourcePayAddressHash, expectedHash);

  const rawDiskJson = await fs.readFile(
    path.join(LOCAL_STORE_DIR, "withdrawals.json"),
    "utf8"
  );
  assert.equal(
    rawDiskJson.includes(rawSensitivePayAddress),
    false,
    "Raw sourcePayAddress must NEVER be persisted to withdrawals.json"
  );
  assert.equal(rawDiskJson.includes(expectedHash), true);

  // Replay attempt with a different withdrawal ID referencing the same receiptId MUST throw DuplicateWithdrawalReceiptError
  await assert.rejects(
    recordServerWithdrawalAtomic({
      ...firstRecord,
      id: `wd_atomic_2_${randomHex(4)}`,
      txHash: `0x${randomHex(32)}`,
    }),
    (err: unknown) =>
      err instanceof DuplicateWithdrawalReceiptError &&
      err.duplicateReceiptIds.includes("rcpt_atomic_replay_01")
  );
});

test("16. Distributed atomic per-receipt withdrawal reservation blocks concurrent overlapping batches ([R1, R2] vs [R1]) and rolls back partial locks cleanly", async () => {
  // Simulate two separate serverless instances racing on overlapping receipt batches simultaneously
  const [resA, resB] = await Promise.all([
    reserveReceiptsForWithdrawal(["rcpt_race_1", "rcpt_race_2"], "wd_race_A"),
    reserveReceiptsForWithdrawal(["rcpt_race_1"], "wd_race_B"),
  ]);

  // Exactly one request must win and the other must fail with conflictingReceiptId === "rcpt_race_1"
  assert.notEqual(
    resA.ok,
    resB.ok,
    "Concurrent overlapping withdrawal reservations must NEVER both succeed"
  );

  const winner = resA.ok ? "wd_race_A" : "wd_race_B";
  const loser = resA.ok ? resB : resA;
  assert.equal(loser.ok, false);
  if (!loser.ok) {
    assert.equal(loser.conflictingReceiptId, "rcpt_race_1");
  }

  const lockR1 = await readWithdrawalLock("rcpt_race_1");
  const lockR2 = await readWithdrawalLock("rcpt_race_2");
  assert.equal(lockR1?.withdrawalId, winner);
  assert.equal(lockR1?.state, "reserved");

  if (winner === "wd_race_B") {
    // If wd_race_B won R1, wd_race_A must NOT have left an orphaned lock on R2
    assert.equal(lockR2, null);
  } else {
    assert.equal(lockR2?.withdrawalId, "wd_race_A");
    assert.equal(lockR2?.state, "reserved");
  }

  // Test reverse-order partial rollback: lock R2 first, then try [R1, R2] -> R1 acquired then cleanly rolled back!
  await resetLocalStore();
  const seedR2 = await reserveReceiptsForWithdrawal(["rcpt_ord_2"], "wd_seed");
  assert.equal(seedR2.ok, true);

  const conflictBatch = await reserveReceiptsForWithdrawal(
    ["rcpt_ord_1", "rcpt_ord_2"],
    "wd_challenger"
  );
  assert.equal(conflictBatch.ok, false);
  if (!conflictBatch.ok) {
    assert.equal(conflictBatch.conflictingReceiptId, "rcpt_ord_2");
  }
  // rcpt_ord_1 MUST have been rolled back so future withdrawals of rcpt_ord_1 are never deadlocked
  assert.equal(await readWithdrawalLock("rcpt_ord_1"), null);
  assert.equal((await readWithdrawalLock("rcpt_ord_2"))?.withdrawalId, "wd_seed");
});

test("17. Withdrawal lock state machine enforces fail-closed point-of-no-return across reserved -> broadcast_pending -> confirmed", async () => {
  const rId = `rcpt_fsm_${randomHex(4)}`;
  const ownerId = "wd_fsm_owner";
  const intruderId = "wd_fsm_intruder";

  // 17a. Reserve lock -> another withdrawal cannot steal or release it
  const reserved = await reserveReceiptsForWithdrawal([rId], ownerId);
  assert.equal(reserved.ok, true);

  await releaseWithdrawalReservations([rId], intruderId);
  assert.equal((await readWithdrawalLock(rId))?.withdrawalId, ownerId);

  // 17b. Owner CAN release a pre-broadcast "reserved" lock
  await releaseWithdrawalReservations([rId], ownerId);
  assert.equal(await readWithdrawalLock(rId), null);

  // 17c. Re-reserve and advance to "broadcast_pending" -> release MUST NOT delete it (point of no return)
  const reReserved = await reserveReceiptsForWithdrawal([rId], ownerId);
  assert.equal(reReserved.ok, true);

  await transitionWithdrawalLocks([rId], ownerId, "broadcast_pending");
  assert.equal((await readWithdrawalLock(rId))?.state, "broadcast_pending");

  await releaseWithdrawalReservations([rId], ownerId);
  assert.equal((await readWithdrawalLock(rId))?.state, "broadcast_pending");

  // Concurrent attempt against broadcast_pending lock MUST fail
  const blockedDuringBroadcast = await reserveReceiptsForWithdrawal([rId], intruderId);
  assert.equal(blockedDuringBroadcast.ok, false);

  // 17d. Advance to "confirmed" with txHash -> permanently locked against release and replay
  const txHash = `0x${randomHex(32)}`;
  await transitionWithdrawalLocks([rId], ownerId, "confirmed", txHash);
  const confirmedLock = await readWithdrawalLock(rId);
  assert.equal(confirmedLock?.state, "confirmed");
  assert.equal(confirmedLock?.txHash, txHash);

  await releaseWithdrawalReservations([rId], ownerId);
  assert.equal((await readWithdrawalLock(rId))?.state, "confirmed");

  const blockedAfterConfirm = await reserveReceiptsForWithdrawal([rId], "wd_replay");
  assert.equal(blockedAfterConfirm.ok, false);
});

test("18. POST /api/relayer-settle enforces Lab-approval-first Bilateral Fair Exchange (403 on unapproved contributor self-settlement)", async () => {
  const contrib = await generateShieldedKeyring();
  const created = await createSignedSubmission(contrib);
  assert.equal(created.response.status, 201);

  // 18a. Contributor validly signs settlement for their OWN unapproved submission -> 403 Fair-Exchange Enforcement
  const ts1 = Date.now();
  const sig1 = await signCanonicalPayload(
    buildSettleAuthMessage({
      submissionIds: [created.payload.id],
      recipientPayAddress: contrib.payAddress,
      authTimestamp: ts1,
    }),
    contrib.authPrivateKeyJwk!
  );
  const unapprovedRes = await relayerSettleRoute.POST(
    makeJsonRequest("http://localhost/api/relayer-settle", "POST", {
      submissionIds: [created.payload.id],
      recipientPayAddress: contrib.payAddress,
      authTimestamp: ts1,
      authSignatureBase64: sig1,
    })
  );
  const unapprovedBody = (await unapprovedRes.json()) as {
    ok?: boolean;
    error?: string;
  };
  assert.equal(unapprovedRes.status, 403);
  assert.equal(unapprovedBody.ok, false);
  assert.match(unapprovedBody.error ?? "", /fair-exchange|approved by the robotics lab/i);

  // 18b. Once Lab approves the submission (labApprovedAt set server-side), the same signed settle passes Fair-Exchange guard (reaches 503 unconfigured relayer)
  const storedSubs = await readServerSubmissions();
  const target = storedSubs.find((s) => s.id === created.payload.id);
  assert.ok(target);
  await addServerSubmission({
    ...target,
    labApprovedAt: new Date().toISOString(),
  });

  const ts2 = Date.now();
  const sig2 = await signCanonicalPayload(
    buildSettleAuthMessage({
      submissionIds: [created.payload.id],
      recipientPayAddress: contrib.payAddress,
      authTimestamp: ts2,
    }),
    contrib.authPrivateKeyJwk!
  );
  const approvedRes = await relayerSettleRoute.POST(
    makeJsonRequest("http://localhost/api/relayer-settle", "POST", {
      submissionIds: [created.payload.id],
      recipientPayAddress: contrib.payAddress,
      authTimestamp: ts2,
      authSignatureBase64: sig2,
    })
  );
  assert.equal(approvedRes.status, 503);
});

test("19. POST /api/labs/approve-clip & /api/labs/register-key enforce strict fail-closed production flag EGOSHIELD_PRODUCTION_LAB_AUTH=true", async () => {
  const contrib = await generateShieldedKeyring();
  const created = await createSignedSubmission(contrib);
  assert.equal(created.response.status, 201);
  const subId = created.payload.id;

  // 19a. EGOSHIELD_PRODUCTION_LAB_AUTH=true WITHOUT EGOSHIELD_LAB_API_KEY -> strictly fail-closed 503 on BOTH register-key and approve-clip
  process.env.EGOSHIELD_PRODUCTION_LAB_AUTH = "true";
  delete process.env.EGOSHIELD_LAB_API_KEY;
  try {
    const failedReg = await registerFreshLabOperator();
    assert.equal(failedReg.response.status, 503);

    const ts = Date.now();
    const sig = await signCanonicalPayload(
      buildLabApproveAuthMessage({
        submissionId: subId,
        labKeyId: failedReg.labKeyId,
        authTimestamp: ts,
      }),
      failedReg.authPrivateKeyJwk
    );
    const misconfiguredRes = await labApproveRoute.POST(
      makeJsonRequest("http://localhost/api/labs/approve-clip", "POST", {
        submissionId: subId,
        labKeyId: failedReg.labKeyId,
        authTimestamp: ts,
        labSignatureBase64: sig,
      })
    );
    const misconfiguredBody = (await misconfiguredRes.json()) as {
      ok?: boolean;
      error?: string;
    };
    assert.equal(misconfiguredRes.status, 503);
    assert.equal(misconfiguredBody.ok, false);
    assert.match(
      misconfiguredBody.error ?? "",
      /EGOSHIELD_PRODUCTION_LAB_AUTH|EGOSHIELD_LAB_API_KEY/i
    );

    // 19b. EGOSHIELD_PRODUCTION_LAB_AUTH=true WITH EGOSHIELD_LAB_API_KEY -> blocks unauthorized registration (401) and passes valid dual-factor auth
    process.env.EGOSHIELD_LAB_API_KEY = "strict-prod-lab-key-2026";
    const unauthReg = await registerFreshLabOperator();
    assert.equal(unauthReg.response.status, 401);

    const prodLab = await registerFreshLabOperator({
      apiKeyHeader: "strict-prod-lab-key-2026",
    });
    assert.equal(prodLab.response.status, 201);

    const tsProd = Date.now();
    const prodSig = await signCanonicalPayload(
      buildLabApproveAuthMessage({
        submissionId: subId,
        labKeyId: prodLab.labKeyId,
        authTimestamp: tsProd,
      }),
      prodLab.authPrivateKeyJwk
    );

    const noHeaderRes = await labApproveRoute.POST(
      makeJsonRequest("http://localhost/api/labs/approve-clip", "POST", {
        submissionId: subId,
        labKeyId: prodLab.labKeyId,
        authTimestamp: tsProd,
        labSignatureBase64: prodSig,
      })
    );
    assert.equal(noHeaderRes.status, 401);

    const validProdRes = await labApproveRoute.POST(
      makeJsonRequest(
        "http://localhost/api/labs/approve-clip",
        "POST",
        {
          submissionId: subId,
          labKeyId: prodLab.labKeyId,
          authTimestamp: tsProd,
          labSignatureBase64: prodSig,
        },
        { "x-egoshield-lab-key": "strict-prod-lab-key-2026" }
      )
    );
    assert.equal(validProdRes.status, 503);
  } finally {
    delete process.env.EGOSHIELD_PRODUCTION_LAB_AUTH;
    delete process.env.EGOSHIELD_LAB_API_KEY;
  }
});

test("20. Zero hardcoded Lab signing private keys in git + POST /api/labs/register-key rejects private JWKs (400) and key-ID hijacking (403)", async () => {
  const authSigSource = await fs.readFile(
    path.join(PROJECT_ROOT, "src", "lib", "auth-signature.ts"),
    "utf8"
  );

  // Static security invariant: ZERO hardcoded Lab private signing keys anywhere in auth-signature.ts
  assert.equal(
    authSigSource.includes("DEMO_LAB_AUTH_PRIVATE_JWK"),
    false,
    "src/lib/auth-signature.ts must NEVER contain DEMO_LAB_AUTH_PRIVATE_JWK"
  );
  assert.equal(
    authSigSource.includes("DEMO_LAB_AUTH_PUBLIC_JWK"),
    false,
    "src/lib/auth-signature.ts must NEVER contain DEMO_LAB_AUTH_PUBLIC_JWK"
  );
  assert.equal(
    /\bd\s*:\s*["'][A-Za-z0-9_-]{20,}["']/.test(authSigSource),
    false,
    "src/lib/auth-signature.ts must contain ZERO literal ECDSA private key ('d') parameters"
  );

  // Runtime invariant: attempting to upload a private JWK (with 'd') to /api/labs/register-key is rejected with 400
  const kpA = await generateDeviceAuthKeypair();
  const labKeyId = `lab_reg_${randomHex(5)}`;
  const ts1 = Date.now();
  const sig1 = await signCanonicalPayload(
    buildLabRegisterAuthMessage({
      labKeyId,
      labAlias: "Lab Alpha",
      authTimestamp: ts1,
    }),
    kpA.authPrivateKeyJwk
  );

  const privKeyUploadRes = await labRegisterRoute.POST(
    makeJsonRequest("http://localhost/api/labs/register-key", "POST", {
      labKeyId,
      labAlias: "Lab Alpha",
      publicKeyJwk: kpA.authPrivateKeyJwk, // deliberately includes private 'd'
      authTimestamp: ts1,
      registrationSignatureBase64: sig1,
    })
  );
  assert.equal(privKeyUploadRes.status, 400);

  // Valid public-only registration succeeds (201)
  const validRegRes = await labRegisterRoute.POST(
    makeJsonRequest("http://localhost/api/labs/register-key", "POST", {
      labKeyId,
      labAlias: "Lab Alpha",
      publicKeyJwk: stripPrivateJwkFields(kpA.authPublicKeyJwk),
      authTimestamp: ts1,
      registrationSignatureBase64: sig1,
    })
  );
  assert.equal(validRegRes.status, 201);

  // Second Lab trying to hijack the same labKeyId with a different public key -> 403 Forbidden
  const kpB = await generateDeviceAuthKeypair();
  const ts2 = Date.now();
  const sig2 = await signCanonicalPayload(
    buildLabRegisterAuthMessage({
      labKeyId,
      labAlias: "Attacker Lab",
      authTimestamp: ts2,
    }),
    kpB.authPrivateKeyJwk
  );
  const hijackRes = await labRegisterRoute.POST(
    makeJsonRequest("http://localhost/api/labs/register-key", "POST", {
      labKeyId,
      labAlias: "Attacker Lab",
      publicKeyJwk: stripPrivateJwkFields(kpB.authPublicKeyJwk),
      authTimestamp: ts2,
      registrationSignatureBase64: sig2,
    })
  );
  assert.equal(hijackRes.status, 403);
});

test("21. Distributed concurrent settlement reservations block overlapping batches + deterministic timestamp-free nullifier invariance", async () => {
  const payAddr = "anoma1_deterministic_test_payaddress";
  const nullifierT1 = await computeDeterministicSettlementNullifier({
    submissionIds: ["sub_b", "sub_a"],
    recipientPayAddress: payAddr,
  });
  await new Promise((r) => setTimeout(r, 15));
  const nullifierT2 = await computeDeterministicSettlementNullifier({
    submissionIds: ["sub_a", "sub_b"],
    recipientPayAddress: payAddr,
  });

  // Deterministic & order-independent: identical nullifier across timestamps and input order
  assert.equal(nullifierT1, nullifierT2);
  assert.match(nullifierT1, /^[0-9a-f]{64}$/);

  // Concurrent overlapping settlement lock race ([sub_1, sub_2] vs [sub_1])
  const [resA, resB] = await Promise.all([
    reserveSubmissionsForSettlement(
      ["sub_race_1", "sub_race_2"],
      "stl_A",
      nullifierT1
    ),
    reserveSubmissionsForSettlement(["sub_race_1"], "stl_B", nullifierT1),
  ]);
  assert.notEqual(resA.ok, resB.ok);

  const winner = resA.ok ? "stl_A" : "stl_B";
  const lock1 = await readSettlementLock("sub_race_1");
  const lock2 = await readSettlementLock("sub_race_2");
  assert.equal(lock1?.settlementId, winner);
  assert.equal(lock1?.state, "approving");
  assert.equal(lock1?.nullifierHash, nullifierT1);
  if (winner === "stl_B") {
    assert.equal(lock2, null);
  }

  // Settlement lock FSM: broadcast_pending and settled are NEVER released
  await transitionSettlementLocks(["sub_race_1"], winner, "broadcast_pending");
  await releaseSettlementReservations(["sub_race_1"], winner);
  assert.equal((await readSettlementLock("sub_race_1"))?.state, "broadcast_pending");

  const txHash = `0x${randomHex(32)}`;
  await transitionSettlementLocks(["sub_race_1"], winner, "settled", txHash);
  await releaseSettlementReservations(["sub_race_1"], winner);
  const settledLock = await readSettlementLock("sub_race_1");
  assert.equal(settledLock?.state, "settled");
  assert.equal(settledLock?.txHash, txHash);
});

test("22. Abandoned lock reconciliation safely recovers stale pre-broadcast locks, promotes mined locks, and fails closed on RPC error or indeterminate broadcast", async () => {
  const nullifier = `0x${randomHex(32)}`;
  const futureMs = Date.now() + 20 * 60 * 1000;

  // 22a. Fresh pre-broadcast lock stays active
  const rFresh = `rcpt_rec_fresh_${randomHex(4)}`;
  await reserveReceiptsForWithdrawal([rFresh], "wd_rec_1", nullifier);
  const freshOut = await reconcileAbandonedWithdrawalLock({
    receiptId: rFresh,
    checkOnChainUsed: async () => false,
  });
  assert.equal(freshOut.action, "still_active");

  // 22b. Stale pre-broadcast lock with RPC outage -> strictly fails closed (lock kept!)
  const rpcOut = await reconcileAbandonedWithdrawalLock({
    receiptId: rFresh,
    checkOnChainUsed: async () => {
      throw new Error("BSC RPC timeout");
    },
    nowMs: futureMs,
  });
  assert.equal(rpcOut.action, "rpc_unavailable_kept_locked");
  assert.ok(await readWithdrawalLock(rFresh));

  // 22c. Stale pre-broadcast lock NOT used on-chain -> safely released
  const releasedOut = await reconcileAbandonedWithdrawalLock({
    receiptId: rFresh,
    checkOnChainUsed: async () => false,
    nowMs: futureMs,
  });
  assert.equal(releasedOut.action, "released_abandoned");
  assert.equal(await readWithdrawalLock(rFresh), null);

  // 22d. Stale broadcast_pending lock that WAS mined on-chain -> promoted to confirmed (never double-paid!)
  const rMined = `rcpt_rec_mined_${randomHex(4)}`;
  await reserveReceiptsForWithdrawal([rMined], "wd_rec_2", nullifier);
  await transitionWithdrawalLocks([rMined], "wd_rec_2", "broadcast_pending");
  const promotedOut = await reconcileAbandonedWithdrawalLock({
    receiptId: rMined,
    checkOnChainUsed: async () => true,
    nowMs: futureMs,
  });
  assert.equal(promotedOut.action, "promoted_finalized");
  assert.equal((await readWithdrawalLock(rMined))?.state, "confirmed");

  // 22e. Stale broadcast_pending lock with indeterminate mempool state -> stays locked fail-closed
  const rIndet = `rcpt_rec_indet_${randomHex(4)}`;
  await reserveReceiptsForWithdrawal([rIndet], "wd_rec_3", nullifier);
  await transitionWithdrawalLocks([rIndet], "wd_rec_3", "broadcast_pending");
  const indetOut = await reconcileAbandonedWithdrawalLock({
    receiptId: rIndet,
    checkOnChainUsed: async () => false,
    getTxReceiptStatus: async () => "not_found",
    nowMs: futureMs,
  });
  assert.equal(indetOut.action, "kept_locked_indeterminate");
  assert.equal((await readWithdrawalLock(rIndet))?.state, "broadcast_pending");

  // 22f. Stale broadcast_pending settlement lock with CONFIRMED on-chain revert -> safely released
  const sRev = `sub_rec_rev_${randomHex(4)}`;
  const revTxHash = `0x${randomHex(32)}`;
  await reserveSubmissionsForSettlement([sRev], "stl_rec_1", randomHex(32));
  await transitionSettlementLocks([sRev], "stl_rec_1", "broadcast_pending", revTxHash);
  const revOut = await reconcileAbandonedSettlementLock({
    submissionId: sRev,
    checkOnChainUsed: async () => false,
    getTxReceiptStatus: async (hash) =>
      hash === revTxHash ? "reverted" : "not_found",
    nowMs: futureMs,
  });
  assert.equal(revOut.action, "released_confirmed_revert");
  assert.equal(await readSettlementLock(sRev), null);
});

test("23. Atomic cross-instance daily withdrawal quota blocks concurrent cap-bypass races on both per-account (0.01 tBNB) and global (0.025 tBNB) limits", async () => {
  const dateKey = "2026-12-31";
  const accountHash = await hashPayAddress("anoma1_quota_race_account");

  // 23a. Fire 3 concurrent 0.005 tBNB reservations against a 0.01 tBNB daily account cap -> at most 2 succeed, 1 rejected
  const accountRace = await Promise.all([
    reserveDailyWithdrawalQuota({
      withdrawalId: "wd_q_acc_1",
      sourcePayAddressHash: accountHash,
      amountBnb: 0.005,
      maxAccountCount: 10,
      maxAccountBnb: 0.01,
      maxGlobalBnb: 0.025,
      dateKey,
    }),
    reserveDailyWithdrawalQuota({
      withdrawalId: "wd_q_acc_2",
      sourcePayAddressHash: accountHash,
      amountBnb: 0.005,
      maxAccountCount: 10,
      maxAccountBnb: 0.01,
      maxGlobalBnb: 0.025,
      dateKey,
    }),
    reserveDailyWithdrawalQuota({
      withdrawalId: "wd_q_acc_3",
      sourcePayAddressHash: accountHash,
      amountBnb: 0.005,
      maxAccountCount: 10,
      maxAccountBnb: 0.01,
      maxGlobalBnb: 0.025,
      dateKey,
    }),
  ]);

  const accSucceeded = accountRace.filter((r) => r.ok);
  const accRejected = accountRace.filter((r) => !r.ok);
  assert.equal(accSucceeded.length, 2);
  assert.equal(accRejected.length, 1);
  if (!accRejected[0].ok) {
    assert.equal(accRejected[0].reason, "account_bnb_cap");
  }

  // Confirm one reservation and release the other pre-broadcast reservation -> confirmed stays counted, released frees 0.005
  const confirmedId = accountRace[0].ok ? "wd_q_acc_1" : "wd_q_acc_2";
  const releasedId = accountRace[0].ok
    ? accountRace[1].ok
      ? "wd_q_acc_2"
      : "wd_q_acc_3"
    : "wd_q_acc_3";
  await confirmDailyWithdrawalQuota(confirmedId, dateKey);
  await releaseDailyWithdrawalQuota(confirmedId, dateKey); // MUST NOT release confirmed
  await releaseDailyWithdrawalQuota(releasedId, dateKey); // Releases pre-broadcast reserved

  // 23b. Global cap race: 0.005 already confirmed; fire 5 concurrent 0.005 tBNB reservations from 5 distinct accounts against 0.025 global cap -> exactly 4 succeed, 1 blocked!
  const globalRace = await Promise.all(
    [1, 2, 3, 4, 5].map(async (idx) =>
      reserveDailyWithdrawalQuota({
        withdrawalId: `wd_q_glob_${idx}`,
        sourcePayAddressHash: await hashPayAddress(`anoma1_glob_acct_${idx}`),
        amountBnb: 0.005,
        maxAccountCount: 10,
        maxAccountBnb: 0.01,
        maxGlobalBnb: 0.025,
        dateKey,
      })
    )
  );

  const globSucceeded = globalRace.filter((r) => r.ok);
  const globRejected = globalRace.filter((r) => !r.ok);
  assert.equal(globSucceeded.length, 4);
  assert.equal(globRejected.length, 1);
  if (!globRejected[0].ok) {
    assert.equal(globRejected[0].reason, "global_bnb_cap");
  }
});

test("24. POST /api/relayer-withdraw/reconcile enforces ECDSA auth & ownership + multi-Lab custom bounty isolation prevents Lab B from approving Lab A's bounty", async () => {
  // 24a. Reconcile endpoint auth (401) & ownership (403)
  const contribA = await generateShieldedKeyring();
  const contribB = await generateShieldedKeyring();
  await createSignedSubmission(contribA);
  await createSignedSubmission(contribB);

  const rcptB = buildSettlementReceipt({
    id: `rcpt_b_iso_${randomHex(4)}`,
    recipientPayAddress: contribB.payAddress,
  });
  await addServerReceipt(rcptB);

  const unauthRecRes = await reconcileWithdrawRoute.POST(
    makeJsonRequest("http://localhost/api/relayer-withdraw/reconcile", "POST", {
      receiptIds: [rcptB.id],
    })
  );
  assert.equal(unauthRecRes.status, 401);

  const tsRec = Date.now();
  const sigAForB = await signCanonicalPayload(
    buildReconcileWithdrawalsAuthMessage({
      payAddress: contribA.payAddress,
      receiptIds: [rcptB.id],
      authTimestamp: tsRec,
    }),
    contribA.authPrivateKeyJwk!
  );
  const crossRecRes = await reconcileWithdrawRoute.POST(
    makeJsonRequest("http://localhost/api/relayer-withdraw/reconcile", "POST", {
      receiptIds: [rcptB.id],
      sourcePayAddress: contribA.payAddress,
      authTimestamp: tsRec,
      authSignatureBase64: sigAForB,
    })
  );
  assert.equal(crossRecRes.status, 403);

  // 24b. Multi-Lab custom bounty isolation: Lab A creates a custom bounty bound to labKeyA; Lab B cannot approve clips on Lab A's bounty (403)!
  const labA = await registerFreshLabOperator({ labAlias: "Robotics Lab Alpha" });
  const labB = await registerFreshLabOperator({ labAlias: "Robotics Lab Beta" });
  assert.equal(labA.response.status, 201);
  assert.equal(labB.response.status, 201);

  const createTaskRes = await tasksRoute.POST(
    makeJsonRequest("http://localhost/api/tasks", "POST", {
      title: "Precision Cable Sorting POV",
      category: "Workshop",
      labAlias: labA.labAlias,
      ratePerMinUsd: 0.8,
      minDurationSec: 10,
      maxDurationSec: 90,
      targetMinutes: 30,
      description: "First-person sorting of USB and power cables on a clean workbench.",
      framingGuidelines: ["Keep both hands visible", "Avoid screens"],
      privacyProtocol: "Nym + AnomaPay",
      labKeyId: labA.labKeyId,
      labAuthPublicKeyJwk: labA.authPublicKeyJwk,
    })
  );
  assert.equal(createTaskRes.status, 201);
  const createdTaskBody = (await createTaskRes.json()) as {
    task: { id: string; labKeyId?: string };
  };
  assert.equal(createdTaskBody.task.labKeyId, labA.labKeyId);

  const subForLabA = await createSignedSubmission(contribA, {
    taskId: createdTaskBody.task.id,
    taskTitle: "Precision Cable Sorting POV",
    labAlias: labA.labAlias,
  });
  assert.equal(subForLabA.response.status, 201);

  // Lab B tries to approve a clip submitted to Lab A's bounty -> 403 Forbidden!
  const tsB = Date.now();
  const sigB = await signCanonicalPayload(
    buildLabApproveAuthMessage({
      submissionId: subForLabA.payload.id,
      labKeyId: labB.labKeyId,
      authTimestamp: tsB,
    }),
    labB.authPrivateKeyJwk
  );
  const labBCrossRes = await labApproveRoute.POST(
    makeJsonRequest("http://localhost/api/labs/approve-clip", "POST", {
      submissionId: subForLabA.payload.id,
      labKeyId: labB.labKeyId,
      authTimestamp: tsB,
      labSignatureBase64: sigB,
    })
  );
  assert.equal(labBCrossRes.status, 403);
  assert.match(
    String(((await labBCrossRes.json()) as { error?: string }).error ?? ""),
    /owned by Lab key/i
  );

  // Lab A (owning Lab) signs approval -> passes auth & ownership (reaches 503 unconfigured relayer)
  const tsA = Date.now();
  const sigA = await signCanonicalPayload(
    buildLabApproveAuthMessage({
      submissionId: subForLabA.payload.id,
      labKeyId: labA.labKeyId,
      authTimestamp: tsA,
    }),
    labA.authPrivateKeyJwk
  );
  const labAOwnerRes = await labApproveRoute.POST(
    makeJsonRequest("http://localhost/api/labs/approve-clip", "POST", {
      submissionId: subForLabA.payload.id,
      labKeyId: labA.labKeyId,
      authTimestamp: tsA,
      labSignatureBase64: sigA,
    })
  );
  assert.equal(labAOwnerRes.status, 503);
});

test("25. Endpoint-level concurrent POST /api/labs/approve-clip race: two simultaneous Lab approvals for the same submission block the second with 409 via durable settlement lock", async () => {
  const contrib = await generateShieldedKeyring();
  const created = await createSignedSubmission(contrib);
  assert.equal(created.response.status, 201);
  const subId = created.payload.id;

  const lab = await registerFreshLabOperator({ labAlias: "Confidential Lab #04" });
  assert.equal(lab.response.status, 201);

  const ts = Date.now();
  const sig = await signCanonicalPayload(
    buildLabApproveAuthMessage({
      submissionId: subId,
      labKeyId: lab.labKeyId,
      authTimestamp: ts,
    }),
    lab.authPrivateKeyJwk
  );

  // Use a synthetic dummy key + intercepted BSC RPC so BOTH simultaneous HTTP requests reach the durable lock
  process.env.BSC_TESTNET_RELAYER_PRIVATE_KEY = `0x${"11".repeat(32)}`;
  const originalFetch = globalThis.fetch;
  let rpcCallsObserved = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (
      url.includes("127.0.0.1") ||
      url.includes("bnbchain.org") ||
      url.includes("publicnode.com")
    ) {
      rpcCallsObserved += 1;
      // Hold lock for 100ms during pre-broadcast RPC check so the simultaneous second HTTP request collides
      await new Promise((r) => setTimeout(r, 100));
      throw new TypeError("simulated pre-broadcast RPC error");
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  try {
    const [res1, res2] = await Promise.all([
      labApproveRoute.POST(
        makeJsonRequest("http://localhost/api/labs/approve-clip", "POST", {
          submissionId: subId,
          labKeyId: lab.labKeyId,
          authTimestamp: ts,
          labSignatureBase64: sig,
        })
      ),
      labApproveRoute.POST(
        makeJsonRequest("http://localhost/api/labs/approve-clip", "POST", {
          submissionId: subId,
          labKeyId: lab.labKeyId,
          authTimestamp: ts,
          labSignatureBase64: sig,
        })
      ),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    const bodies = await Promise.all([
      res1.json() as Promise<{ ok?: boolean; error?: string }>,
      res2.json() as Promise<{ ok?: boolean; error?: string }>,
    ]);

    // Exactly ONE request receives 409 Conflict from the durable settlement lock; the other reaches RPC (500)
    assert.deepEqual(statuses, [409, 500]);
    const conflictBody = res1.status === 409 ? bodies[0] : bodies[1];
    assert.match(conflictBody.error ?? "", /already locked/i);

    // Only the single winner touched BSC RPC (primary + fallback transport for 1 request, never 2 concurrent locks)
    assert.ok(rpcCallsObserved >= 1);

    // Pre-broadcast lock must be cleanly released in finally after simulated pre-broadcast RPC failure
    assert.equal(await readSettlementLock(subId), null);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.BSC_TESTNET_RELAYER_PRIVATE_KEY;
  }
});

test("26. Endpoint-level concurrent POST /api/relayer-withdraw race: overlapping [R1, R2] vs [R1] HTTP requests block the second with 409 via durable withdrawal lock", async () => {
  const contrib = await generateShieldedKeyring();
  await createSignedSubmission(contrib);

  const wallet = "0x6666666666666666666666666666666666666666";
  const r1 = buildSettlementReceipt({
    id: `rcpt_http_race_1_${randomHex(4)}`,
    recipientPayAddress: contrib.payAddress,
    totalAmountUsd: 0.55,
    totalAmountBnb: 0.000887,
  });
  const r2 = buildSettlementReceipt({
    id: `rcpt_http_race_2_${randomHex(4)}`,
    recipientPayAddress: contrib.payAddress,
    totalAmountUsd: 0.62,
    totalAmountBnb: 0.001,
  });
  await addServerReceipt(r1);
  await addServerReceipt(r2);

  const ts = Date.now();
  const sigBatch = await signCanonicalPayload(
    buildWithdrawAuthMessage({
      recipientWalletAddress: wallet,
      sourcePayAddress: contrib.payAddress,
      receiptIds: [r1.id, r2.id],
      authTimestamp: ts,
    }),
    contrib.authPrivateKeyJwk!
  );
  const sigSingle = await signCanonicalPayload(
    buildWithdrawAuthMessage({
      recipientWalletAddress: wallet,
      sourcePayAddress: contrib.payAddress,
      receiptIds: [r1.id],
      authTimestamp: ts,
    }),
    contrib.authPrivateKeyJwk!
  );

  const isNullifierUsedSelector = toFunctionSelector(
    "function isNullifierUsed(bytes32) view returns (bool)"
  ).toLowerCase();

  process.env.BSC_TESTNET_RELAYER_PRIVATE_KEY = `0x${"22".repeat(32)}`;
  const originalFetch = globalThis.fetch;

  const handleSingleRpc = async (rpcReq: {
    id?: unknown;
    method?: string;
    params?: Array<{ data?: string }>;
  }) => {
    const method = rpcReq.method ?? "";
    if (method === "eth_call") {
      const data = String(rpcReq.params?.[0]?.data ?? "").toLowerCase();
      if (data.startsWith(isNullifierUsedSelector)) {
        // Settlement nullifier burned on-chain -> both requests pass entitlement check
        return {
          jsonrpc: "2.0",
          id: rpcReq.id,
          result: `0x${"0".repeat(63)}1`,
        };
      }
      // Post-reservation isWithdrawalNullifierUsed check: hold 100ms so concurrent request collides on lock
      await new Promise((r) => setTimeout(r, 100));
      return {
        jsonrpc: "2.0",
        id: rpcReq.id,
        result: `0x${"0".repeat(64)}`,
      };
    }
    if (method === "eth_getBalance") {
      // Return 0 escrow balance after 100ms so winner fails closed (503) pre-broadcast and cleans up locks
      await new Promise((r) => setTimeout(r, 100));
      return { jsonrpc: "2.0", id: rpcReq.id, result: "0x0" };
    }
    return { jsonrpc: "2.0", id: rpcReq.id, result: "0x61" };
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (
      url.includes("127.0.0.1") ||
      url.includes("bnbchain.org") ||
      url.includes("publicnode.com")
    ) {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as
        | { id?: unknown; method?: string; params?: Array<{ data?: string }> }
        | Array<{ id?: unknown; method?: string; params?: Array<{ data?: string }> }>;
      const responsePayload = Array.isArray(parsed)
        ? await Promise.all(parsed.map((item) => handleSingleRpc(item)))
        : await handleSingleRpc(parsed);
      return new Response(JSON.stringify(responsePayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  try {
    const [resBatch, resSingle] = await Promise.all([
      relayerWithdrawRoute.POST(
        makeJsonRequest("http://localhost/api/relayer-withdraw", "POST", {
          recipientWalletAddress: wallet,
          sourcePayAddress: contrib.payAddress,
          receiptIds: [r1.id, r2.id],
          authTimestamp: ts,
          authSignatureBase64: sigBatch,
        })
      ),
      relayerWithdrawRoute.POST(
        makeJsonRequest("http://localhost/api/relayer-withdraw", "POST", {
          recipientWalletAddress: wallet,
          sourcePayAddress: contrib.payAddress,
          receiptIds: [r1.id],
          authTimestamp: ts,
          authSignatureBase64: sigSingle,
        })
      ),
    ]);

    const statuses = [resBatch.status, resSingle.status].sort((a, b) => a - b);
    const bodies = await Promise.all([
      resBatch.json() as Promise<{ ok?: boolean; error?: string }>,
      resSingle.json() as Promise<{ ok?: boolean; error?: string }>,
    ]);

    // Exactly ONE overlapping HTTP withdrawal receives 409 Conflict from the durable receipt lock;
    // the winner reaches the pre-broadcast escrow solvency check (503) and releases pre-broadcast locks cleanly.
    assert.deepEqual(statuses, [409, 503]);
    const conflictBody = resBatch.status === 409 ? bodies[0] : bodies[1];
    assert.match(conflictBody.error ?? "", /already reserved or withdrawn/i);

    assert.equal(await readWithdrawalLock(r1.id), null);
    assert.equal(await readWithdrawalLock(r2.id), null);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.BSC_TESTNET_RELAYER_PRIVATE_KEY;
  }
});

test("27. Concurrent multi-contributor writes: 6 simultaneous POST /api/submissions and 6 simultaneous addServerReceipt calls suffer zero lost updates via cross-instance state mutex", async () => {
  const contributors = await Promise.all(
    Array.from({ length: 6 }, () => generateShieldedKeyring())
  );

  // 27a. Fire 6 simultaneous POST /api/submissions from 6 distinct contributors
  const submissionResults = await Promise.all(
    contributors.map((keyring, idx) =>
      createSignedSubmission(keyring, {
        id: `sub_concurrent_${idx}_${randomHex(4)}`,
        taskId: "task_laundry_01",
        durationSec: 60,
      })
    )
  );

  for (const [idx, result] of submissionResults.entries()) {
    assert.equal(
      result.response.status,
      201,
      `Contributor ${idx} POST /api/submissions should return 201`
    );
    assert.equal(result.body.ok, true);
  }

  const persistedSubmissions = await readServerSubmissions();
  assert.equal(persistedSubmissions.length, 6);

  for (const result of submissionResults) {
    const found = persistedSubmissions.find(
      (s) => s.id === result.payload.id
    );
    assert.ok(
      found,
      `Submission ${result.payload.id} must survive concurrent writes intact`
    );
    assert.equal(
      found.contributorPayAddress,
      result.payload.contributorPayAddress
    );
    assert.equal(found.status, "pending_payout");
    assert.equal(found.payoutUsd, 0.55);
  }

  // Verify tasks.json completedMinutes also serialized cleanly across all 6 concurrent submissions
  const tasks = await readServerTasks();
  const laundryTask = tasks.find((t) => t.id === "task_laundry_01");
  assert.equal(laundryTask?.completedMinutes, 6);

  // 27b. Fire 6 simultaneous addServerReceipt calls for the 6 distinct contributors
  const receiptsToAdd = contributors.map((keyring, idx) =>
    buildSettlementReceipt({
      id: `rcpt_concurrent_${idx}_${randomHex(4)}`,
      recipientPayAddress: keyring.payAddress,
      submissionIds: [submissionResults[idx].payload.id],
      totalAmountUsd: 0.55,
      totalAmountBnb: 0.000887,
    })
  );

  await Promise.all(receiptsToAdd.map((receipt) => addServerReceipt(receipt)));

  const persistedReceipts = await readServerReceipts();
  assert.equal(persistedReceipts.length, 6);

  for (const expected of receiptsToAdd) {
    const found = persistedReceipts.find((r) => r.id === expected.id);
    assert.ok(
      found,
      `Receipt ${expected.id} must survive concurrent writes intact`
    );
    assert.equal(found.recipientPayAddress, expected.recipientPayAddress);
    assert.deepEqual(found.submissionIds, expected.submissionIds);
  }
});

test("28. Owner-token-aware mutex release & stale lock safety prevent stalled owners from deleting a newer owner's lock", async () => {
  const lockBlobPath = "egoshield/state-locks/test-owner-token.lock.json";
  const lockLocalPath = path.join(
    LOCAL_STORE_DIR,
    "state-locks",
    "test-owner-token.lock.json"
  );
  const ownerTokenA = `st_owner_a_${randomHex(4)}`;
  const ownerTokenB = `st_owner_b_${randomHex(4)}`;

  // 28a. Owner A acquires the lock exclusively; Owner B cannot acquire while active
  assert.equal(
    await tryAcquireDistributedMutex(lockBlobPath, lockLocalPath, ownerTokenA),
    true
  );
  assert.equal(
    await tryAcquireDistributedMutex(lockBlobPath, lockLocalPath, ownerTokenB),
    false
  );

  // Fresh lock is NOT cleared by maybeClearStaleMutex
  assert.equal(
    await maybeClearStaleMutex(lockBlobPath, lockLocalPath, 30_000),
    false
  );
  assert.equal(
    (await readDistributedMutex(lockBlobPath, lockLocalPath))?.ownerToken,
    ownerTokenA
  );

  // 28b. Simulate Owner A stalling past the stale threshold -> stale recovery clears Owner A and Owner B reclaims
  const stalePayload = JSON.stringify({
    ownerToken: ownerTokenA,
    acquiredAt: new Date(Date.now() - 60_000).toISOString(),
  });
  await fs.writeFile(lockLocalPath, stalePayload, "utf8");

  assert.equal(
    await maybeClearStaleMutex(lockBlobPath, lockLocalPath, 30_000),
    true
  );
  assert.equal(
    await tryAcquireDistributedMutex(lockBlobPath, lockLocalPath, ownerTokenB),
    true
  );

  // Fresh Owner B lock is NOT cleared by stale recovery
  assert.equal(
    await maybeClearStaleMutex(lockBlobPath, lockLocalPath, 30_000),
    false
  );

  // 28c. Stalled Owner A wakes up and attempts release -> MUST return false and leave Owner B's lock intact
  const staleReleaseOk = await releaseDistributedMutexIfOwner(
    lockBlobPath,
    lockLocalPath,
    ownerTokenA
  );
  assert.equal(staleReleaseOk, false);

  const lockAfterStaleRelease = await readDistributedMutex(
    lockBlobPath,
    lockLocalPath
  );
  assert.ok(lockAfterStaleRelease, "Owner B's lock must still exist on disk");
  assert.equal(lockAfterStaleRelease.ownerToken, ownerTokenB);

  const rawLockOnDisk = JSON.parse(
    await fs.readFile(lockLocalPath, "utf8")
  ) as { ownerToken?: string };
  assert.equal(rawLockOnDisk.ownerToken, ownerTokenB);

  // 28d. Owner B releases its own lock -> MUST return true and remove the lock file cleanly
  const ownerBReleaseOk = await releaseDistributedMutexIfOwner(
    lockBlobPath,
    lockLocalPath,
    ownerTokenB
  );
  assert.equal(ownerBReleaseOk, true);
  assert.equal(await readDistributedMutex(lockBlobPath, lockLocalPath), null);
  await assert.rejects(
    fs.access(lockLocalPath),
    (err: unknown) =>
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code?: string }).code === "ENOENT"
  );
});

test("29. Strictly fail-closed storage reads reject corrupted/unavailable storage with PrivateBlobUnavailableError (503) without overwriting existing data + conditional ETag invariants", async () => {
  const submissionsPath = path.join(LOCAL_STORE_DIR, "submissions.json");
  const corruptedContent = "{corrupted-storage-outage";

  await fs.mkdir(LOCAL_STORE_DIR, { recursive: true });
  await fs.writeFile(submissionsPath, corruptedContent, "utf8");

  // 29a. readServerSubmissions() MUST reject with PrivateBlobUnavailableError (never silently return [])
  await assert.rejects(
    readServerSubmissions(),
    (err: unknown) => err instanceof PrivateBlobUnavailableError
  );

  // 29b. API route GET /api/submissions MUST fail closed with HTTP 503
  const apiRes = await submissionsRoute.GET();
  assert.equal(apiRes.status, 503);

  // 29c. addServerSubmission() MUST reject with PrivateBlobUnavailableError AND MUST NOT overwrite or wipe submissions.json
  const candidateSub = buildSubmissionPayload({
    id: `sub_fail_closed_${randomHex(4)}`,
  });
  await assert.rejects(
    addServerSubmission(candidateSub),
    (err: unknown) => err instanceof PrivateBlobUnavailableError
  );

  const afterRaw = await fs.readFile(submissionsPath, "utf8");
  assert.equal(
    afterRaw,
    corruptedContent,
    "Corrupted or unreadable submissions.json must NEVER be overwritten or wiped by a failed mutation"
  );

  // 29d. Static security invariants on src/lib/server-store.ts
  const serverStoreSource = await fs.readFile(
    path.join(PROJECT_ROOT, "src", "lib", "server-store.ts"),
    "utf8"
  );

  const getPrivateBlobStart = serverStoreSource.indexOf(
    "export async function getPrivateBlobResponse("
  );
  const getPrivateBlobEnd = serverStoreSource.indexOf(
    "async function readJsonState<T>(",
    getPrivateBlobStart
  );
  assert.ok(
    getPrivateBlobStart >= 0 && getPrivateBlobEnd > getPrivateBlobStart,
    "getPrivateBlobResponse must exist in src/lib/server-store.ts"
  );
  const getPrivateBlobBody = serverStoreSource.slice(
    getPrivateBlobStart,
    getPrivateBlobEnd
  );
  assert.equal(
    getPrivateBlobBody.includes("throw new PrivateBlobUnavailableError"),
    true,
    "getPrivateBlobResponse must throw PrivateBlobUnavailableError on unexpected storage/network errors"
  );
  assert.equal(
    getPrivateBlobBody.includes("isNotFoundBlobError"),
    true,
    "getPrivateBlobResponse must return null only for genuine missing/not-found blobs"
  );

  const releaseMutexStart = serverStoreSource.indexOf(
    "export async function releaseDistributedMutexIfOwner("
  );
  const staleMutexStart = serverStoreSource.indexOf(
    "export async function maybeClearStaleMutex("
  );
  const statePathsStart = serverStoreSource.indexOf(
    "function getStateLockPaths("
  );
  assert.ok(
    releaseMutexStart >= 0 &&
      staleMutexStart > releaseMutexStart &&
      statePathsStart > staleMutexStart
  );
  const releaseMutexBody = serverStoreSource.slice(
    releaseMutexStart,
    staleMutexStart
  );
  const staleMutexBody = serverStoreSource.slice(
    staleMutexStart,
    statePathsStart
  );
  assert.equal(
    /del\([\s\S]*?ifMatch\s*:\s*current\.etag/.test(releaseMutexBody),
    true,
    "releaseDistributedMutexIfOwner must use conditional ETag ifMatch on Vercel Blob del()"
  );
  assert.equal(
    /del\([\s\S]*?ifMatch\s*:\s*current\.etag/.test(staleMutexBody),
    true,
    "maybeClearStaleMutex must use conditional ETag ifMatch on Vercel Blob del()"
  );

  const withStateStart = serverStoreSource.indexOf(
    "export async function withStateMutex<T>("
  );
  const readDailyStart = serverStoreSource.indexOf(
    "async function readDailyQuotaDoc("
  );
  assert.ok(withStateStart >= 0 && readDailyStart > withStateStart);
  const mutexWrappersBody = serverStoreSource.slice(
    withStateStart,
    readDailyStart
  );
  assert.equal(
    mutexWrappersBody.includes("deleteLockFile("),
    false,
    "withStateMutex and withDailyQuotaMutex must NEVER call unconditional deleteLockFile()"
  );
  assert.equal(
    (mutexWrappersBody.match(/releaseDistributedMutexIfOwner\(/g) ?? []).length >= 2,
    true,
    "Both withStateMutex and withDailyQuotaMutex must release locks via releaseDistributedMutexIfOwner()"
  );
});
