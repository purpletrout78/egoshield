import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildLabApproveAuthMessage,
  buildReadWithdrawalsAuthMessage,
  buildSettleAuthMessage,
  buildSubmissionAuthMessage,
  buildWithdrawAuthMessage,
  DEMO_LAB_AUTH_PRIVATE_JWK,
  generateDeviceAuthKeypair,
  hashPayAddress,
  signCanonicalPayload,
} from "../src/lib/auth-signature";
import { randomHex } from "../src/lib/crypto";
import { generateShieldedKeyring } from "../src/lib/privacy-wallet";
import {
  addServerReceipt,
  addServerSubmission,
  DuplicateWithdrawalReceiptError,
  readServerSubmissions,
  readServerWithdrawals,
  readWithdrawalLock,
  recordServerWithdrawalAtomic,
  releaseWithdrawalReservations,
  reserveReceiptsForWithdrawal,
  transitionWithdrawalLocks,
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
  EGOSHIELD_PRODUCTION_LAB_AUTH: process.env.EGOSHIELD_PRODUCTION_LAB_AUTH,
  BSC_TESTNET_RELAYER_PRIVATE_KEY: process.env.BSC_TESTNET_RELAYER_PRIVATE_KEY,
};

const hadWindowBefore = "window" in globalThis;
const previousWindow = (globalThis as { window?: unknown }).window;

let hadPreexistingStore = false;

let submissionsRoute!: typeof import("../src/app/api/submissions/route");
let receiptsRoute!: typeof import("../src/app/api/receipts/route");
let clipKeyRoute!: typeof import("../src/app/api/clips/[id]/key/route");
let labApproveRoute!: typeof import("../src/app/api/labs/approve-clip/route");
let relayerSettleRoute!: typeof import("../src/app/api/relayer-settle/route");
let relayerWithdrawRoute!: typeof import("../src/app/api/relayer-withdraw/route");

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

before(async () => {
  // Enable browser-gated AnomaPay SDK + WebCrypto helpers cleanly in Node.js 22
  globalThis.window = globalThis as unknown as Window & typeof globalThis;

  // Force local fallback storage and an unreachable default RPC URL before loading routes
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.BLOB_STORE_ID;
  delete process.env.EGOSHIELD_LAB_API_KEY;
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
    labApproveRoute,
    relayerSettleRoute,
    relayerWithdrawRoute,
  ] = await Promise.all([
    import("../src/app/api/submissions/route"),
    import("../src/app/api/receipts/route"),
    import("../src/app/api/clips/[id]/key/route"),
    import("../src/app/api/labs/approve-clip/route"),
    import("../src/app/api/relayer-settle/route"),
    import("../src/app/api/relayer-withdraw/route"),
  ]);
});

beforeEach(async () => {
  await resetLocalStore();
  delete process.env.EGOSHIELD_LAB_API_KEY;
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

test("9. POST /api/labs/approve-clip enforces Lab ECDSA signature (401) and EGOSHIELD_LAB_API_KEY header (401)", async () => {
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

  // 9b. Forged signature signed with non-Lab ECDSA key -> 401
  const rogueKeys = await generateDeviceAuthKeypair();
  const ts1 = Date.now();
  const rogueSig = await signCanonicalPayload(
    buildLabApproveAuthMessage({ submissionId: subId, authTimestamp: ts1 }),
    rogueKeys.authPrivateKeyJwk
  );
  const rogueSigRes = await labApproveRoute.POST(
    makeJsonRequest("http://localhost/api/labs/approve-clip", "POST", {
      submissionId: subId,
      authTimestamp: ts1,
      labSignatureBase64: rogueSig,
    })
  );
  assert.equal(rogueSigRes.status, 401);

  // 9c. When EGOSHIELD_LAB_API_KEY is configured, missing or wrong x-egoshield-lab-key returns 401
  const validTs = Date.now();
  const validLabSig = await signCanonicalPayload(
    buildLabApproveAuthMessage({ submissionId: subId, authTimestamp: validTs }),
    DEMO_LAB_AUTH_PRIVATE_JWK
  );

  process.env.EGOSHIELD_LAB_API_KEY = "egoshield-prod-lab-secret-key-2026";
  try {
    const missingHeaderRes = await labApproveRoute.POST(
      makeJsonRequest("http://localhost/api/labs/approve-clip", "POST", {
        submissionId: subId,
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
          authTimestamp: validTs,
          labSignatureBase64: validLabSig,
        },
        { "x-egoshield-lab-key": "wrong-secret-key" }
      )
    );
    assert.equal(wrongHeaderRes.status, 401);

    // Confirm valid Lab ECDSA signature + matching x-egoshield-lab-key passes auth (reaching 503 relayer unconfigured)
    const authedRes = await labApproveRoute.POST(
      makeJsonRequest(
        "http://localhost/api/labs/approve-clip",
        "POST",
        {
          submissionId: subId,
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

test("19. POST /api/labs/approve-clip enforces strict fail-closed production flag EGOSHIELD_PRODUCTION_LAB_AUTH=true", async () => {
  const contrib = await generateShieldedKeyring();
  const created = await createSignedSubmission(contrib);
  assert.equal(created.response.status, 201);
  const subId = created.payload.id;

  const ts = Date.now();
  const validLabSig = await signCanonicalPayload(
    buildLabApproveAuthMessage({ submissionId: subId, authTimestamp: ts }),
    DEMO_LAB_AUTH_PRIVATE_JWK
  );

  // 19a. EGOSHIELD_PRODUCTION_LAB_AUTH=true WITHOUT EGOSHIELD_LAB_API_KEY -> strictly fail-closed 503
  process.env.EGOSHIELD_PRODUCTION_LAB_AUTH = "true";
  delete process.env.EGOSHIELD_LAB_API_KEY;
  try {
    const misconfiguredRes = await labApproveRoute.POST(
      makeJsonRequest("http://localhost/api/labs/approve-clip", "POST", {
        submissionId: subId,
        authTimestamp: ts,
        labSignatureBase64: validLabSig,
      })
    );
    const misconfiguredBody = (await misconfiguredRes.json()) as {
      ok?: boolean;
      error?: string;
    };
    assert.equal(misconfiguredRes.status, 503);
    assert.equal(misconfiguredBody.ok, false);
    assert.match(misconfiguredBody.error ?? "", /EGOSHIELD_PRODUCTION_LAB_AUTH|EGOSHIELD_LAB_API_KEY/i);

    // 19b. EGOSHIELD_PRODUCTION_LAB_AUTH=true WITH EGOSHIELD_LAB_API_KEY -> blocks missing header (401) and passes valid dual-factor auth (503 relayer unconfigured)
    process.env.EGOSHIELD_LAB_API_KEY = "strict-prod-lab-key-2026";
    const noHeaderRes = await labApproveRoute.POST(
      makeJsonRequest("http://localhost/api/labs/approve-clip", "POST", {
        submissionId: subId,
        authTimestamp: ts,
        labSignatureBase64: validLabSig,
      })
    );
    assert.equal(noHeaderRes.status, 401);

    const validProdRes = await labApproveRoute.POST(
      makeJsonRequest(
        "http://localhost/api/labs/approve-clip",
        "POST",
        {
          submissionId: subId,
          authTimestamp: ts,
          labSignatureBase64: validLabSig,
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
