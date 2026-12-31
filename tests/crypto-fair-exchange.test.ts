import test, { after, before } from "node:test";
import assert from "node:assert/strict";

import {
  base64ToBytes,
  decryptVideoBlob,
  encryptVideoBlob,
  randomHex,
  sha256Hex,
} from "../src/lib/crypto";
import {
  generateEphemeralLabKeypair,
  getDemoLabPublicJwk,
  getLabPublicKeyFingerprint,
  LAB_KEY_ALGORITHM,
  sanitizeSubmissionForClient,
  unwrapAesKeyWithLabPrivateKey,
  wrapAesKeyWithLabPublicKey,
} from "../src/lib/lab-keys";
import {
  BSC_TESTNET_CONFIG,
  exportEncryptedKeyringBackup,
  generateShieldedKeyring,
  inspectAnomaPayAddress,
  restoreEncryptedKeyringBackup,
  verifyAnomaPayAddress,
  verifySelectiveDisclosureReceipt,
} from "../src/lib/privacy-wallet";
import type { SettlementReceipt, SubmissionRecord } from "../src/types/egoshield";

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

const hadWindowBefore = "window" in globalThis;
const previousWindow = (globalThis as { window?: unknown }).window;

before(() => {
  // Enable the browser-gated @anomaorg/anoma-app-sdk code paths inside privacy-wallet.ts
  // so tests exercise the real 135-byte CRC32 AnomaPay SDK in Node.js 22.
  (globalThis as { window?: unknown }).window = globalThis;
});

after(() => {
  if (hadWindowBefore) {
    (globalThis as { window?: unknown }).window = previousWindow;
  } else {
    delete (globalThis as { window?: unknown }).window;
  }
});

function makeSyntheticVideoBytes(length = 8192): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(length);
  const bytes = new Uint8Array(buffer);
  // WebM EBML header magic bytes followed by deterministic pseudo-frame data
  bytes[0] = 0x1a;
  bytes[1] = 0x45;
  bytes[2] = 0xdf;
  bytes[3] = 0xa3;
  for (let i = 4; i < length; i += 1) {
    bytes[i] = (i * 31 + 17) & 0xff;
  }
  return bytes;
}

function flipOneBase58Char(address: string, index: number): string {
  const original = address[index];
  const alphabetIdx = BASE58_ALPHABET.indexOf(original);
  assert.notEqual(
    alphabetIdx,
    -1,
    `Character "${original}" at index ${index} should be in Base58 alphabet`
  );
  const replacement =
    BASE58_ALPHABET[(alphabetIdx + 1) % BASE58_ALPHABET.length];
  return address.slice(0, index) + replacement + address.slice(index + 1);
}

test("1. encryptVideoBlob + decryptVideoBlob preserves exact bytes and matches SHA-256 commitment over ciphertext", async () => {
  const originalBytes = makeSyntheticVideoBytes(12_288);
  const originalBlob = new Blob([originalBytes], { type: "video/webm" });

  const encrypted = await encryptVideoBlob(originalBlob);
  const encryptedBuffer = await encrypted.encryptedBlob.arrayBuffer();

  assert.equal(encrypted.encryptedBlob.type, "application/octet-stream");
  assert.equal(encryptedBuffer.byteLength, originalBytes.byteLength + 16);
  assert.match(encrypted.encryptionIvHex, /^[0-9a-f]{24}$/);
  assert.match(encrypted.encryptionKeyFingerprint, /^[0-9a-f]{16}$/);
  assert.equal(base64ToBytes(encrypted.rawKeyBase64).byteLength, 32);

  const recomputedCommitment = await sha256Hex(encryptedBuffer);
  assert.equal(encrypted.contentCommitmentSha256, recomputedCommitment);

  const decryptedBlob = await decryptVideoBlob(
    encryptedBuffer,
    encrypted.encryptionIvHex,
    encrypted.rawKeyBase64,
    "video/webm"
  );
  assert.equal(decryptedBlob.type, "video/webm");

  const decryptedBytes = new Uint8Array(await decryptedBlob.arrayBuffer());
  assert.deepEqual(decryptedBytes, originalBytes);
});

test("2. AES-256-GCM produces fresh random IVs and distinct ciphertexts for identical input bytes", async () => {
  const originalBytes = makeSyntheticVideoBytes(4096);
  const blobA = new Blob([originalBytes], { type: "video/webm" });
  const blobB = new Blob([originalBytes], { type: "video/webm" });

  const [encA, encB] = await Promise.all([
    encryptVideoBlob(blobA),
    encryptVideoBlob(blobB),
  ]);

  assert.notEqual(encA.encryptionIvHex, encB.encryptionIvHex);
  assert.notEqual(encA.rawKeyBase64, encB.rawKeyBase64);
  assert.notEqual(encA.contentCommitmentSha256, encB.contentCommitmentSha256);

  const cipherA = new Uint8Array(await encA.encryptedBlob.arrayBuffer());
  const cipherB = new Uint8Array(await encB.encryptedBlob.arrayBuffer());
  assert.notDeepEqual(cipherA, cipherB);
});

test("3. AES-256-GCM decryption throws when 1 byte of ciphertext is tampered", async () => {
  const originalBytes = makeSyntheticVideoBytes(2048);
  const encrypted = await encryptVideoBlob(
    new Blob([originalBytes], { type: "video/webm" })
  );

  const tamperedBuffer = (await encrypted.encryptedBlob.arrayBuffer()).slice(0);
  const tamperedView = new Uint8Array(tamperedBuffer);
  tamperedView[42] ^= 0x01;

  await assert.rejects(
    decryptVideoBlob(
      tamperedBuffer,
      encrypted.encryptionIvHex,
      encrypted.rawKeyBase64
    ),
    (err: unknown) => err instanceof Error
  );
});

test("4. AES-256-GCM decryption throws when 1 byte of the IV is tampered", async () => {
  const originalBytes = makeSyntheticVideoBytes(2048);
  const encrypted = await encryptVideoBlob(
    new Blob([originalBytes], { type: "video/webm" })
  );
  const encryptedBuffer = await encrypted.encryptedBlob.arrayBuffer();

  const firstByte = Number.parseInt(encrypted.encryptionIvHex.slice(0, 2), 16);
  const flippedByte = (firstByte ^ 0x01).toString(16).padStart(2, "0");
  const tamperedIvHex = flippedByte + encrypted.encryptionIvHex.slice(2);
  assert.notEqual(tamperedIvHex, encrypted.encryptionIvHex);

  await assert.rejects(
    decryptVideoBlob(encryptedBuffer, tamperedIvHex, encrypted.rawKeyBase64),
    (err: unknown) => err instanceof Error
  );
});

test("5. wrapAesKeyWithLabPublicKey + unwrapAesKeyWithLabPrivateKey produces 256-byte RSA-OAEP-256 ciphertext and recovers exact 32-byte AES key", async () => {
  const encrypted = await encryptVideoBlob(
    new Blob([makeSyntheticVideoBytes(1024)], { type: "video/webm" })
  );
  const demoPubJwk = getDemoLabPublicJwk();
  const expectedFingerprint = await getLabPublicKeyFingerprint(demoPubJwk);

  const wrapped = await wrapAesKeyWithLabPublicKey(
    encrypted.rawKeyBase64,
    demoPubJwk
  );

  assert.equal(wrapped.algorithm, LAB_KEY_ALGORITHM);
  assert.equal(wrapped.labKeyFingerprint, expectedFingerprint);
  assert.equal(base64ToBytes(wrapped.wrappedKeyBase64).byteLength, 256);

  const unwrappedBase64 = await unwrapAesKeyWithLabPrivateKey(
    wrapped.wrappedKeyBase64
  );
  assert.equal(unwrappedBase64, encrypted.rawKeyBase64);
  assert.equal(base64ToBytes(unwrappedBase64).byteLength, 32);
});

test("6. RSA-OAEP-256 unwrap fails with OperationError when using a different ephemeral Lab private key", async () => {
  const encrypted = await encryptVideoBlob(
    new Blob([makeSyntheticVideoBytes(1024)], { type: "video/webm" })
  );
  const wrappedForDemoLab = await wrapAesKeyWithLabPublicKey(
    encrypted.rawKeyBase64,
    getDemoLabPublicJwk()
  );

  const otherLabKeypair = await generateEphemeralLabKeypair();
  assert.match(otherLabKeypair.fingerprint, /^[0-9a-f]{16}$/);

  await assert.rejects(
    unwrapAesKeyWithLabPrivateKey(
      wrappedForDemoLab.wrappedKeyBase64,
      otherLabKeypair.privateJwk
    ),
    (err: unknown) => err instanceof Error && err.name === "OperationError"
  );

  // Confirm the ephemeral keypair itself works for keys wrapped to its own public key
  const wrappedForOther = await wrapAesKeyWithLabPublicKey(
    encrypted.rawKeyBase64,
    otherLabKeypair.publicJwk
  );
  const recovered = await unwrapAesKeyWithLabPrivateKey(
    wrappedForOther.wrappedKeyBase64,
    otherLabKeypair.privateJwk
  );
  assert.equal(recovered, encrypted.rawKeyBase64);
});

test("7. End-to-end Fair-Exchange pipeline: encrypt -> RSA wrap -> sanitizeSubmissionForClient strips keys in both statuses -> Lab unwrap -> byte-exact decrypt", async () => {
  const originalBytes = makeSyntheticVideoBytes(16_384);
  const originalBlob = new Blob([originalBytes], { type: "video/webm" });

  // Contributor client-side AES-256-GCM encryption + RSA-OAEP-256 key wrapping
  const encrypted = await encryptVideoBlob(originalBlob);
  const encryptedBuffer = await encrypted.encryptedBlob.arrayBuffer();
  const labKeypair = await generateEphemeralLabKeypair();
  const wrapped = await wrapAesKeyWithLabPublicKey(
    encrypted.rawKeyBase64,
    labKeypair.publicJwk
  );

  const pendingSubmission: SubmissionRecord = {
    id: `sub_${randomHex(6)}`,
    taskId: "task_laundry_01",
    taskTitle: "Folding Mixed Laundry",
    labAlias: "Confidential Lab #04",
    createdAt: new Date().toISOString(),
    durationSec: 45,
    payoutUsd: 0.41,
    payoutBnbEstimate: 0.00068,
    videoSizeBytes: originalBytes.byteLength,
    encryptedSizeBytes: encryptedBuffer.byteLength,
    contentCommitmentSha256: encrypted.contentCommitmentSha256,
    encryptionIvHex: encrypted.encryptionIvHex,
    encryptionKeyFingerprint: encrypted.encryptionKeyFingerprint,
    wrappedKeyBase64: wrapped.wrappedKeyBase64,
    keyWrapAlgorithm: wrapped.algorithm,
    labKeyFingerprint: wrapped.labKeyFingerprint,
    clipMimeType: "video/webm",
    privacyChecklist: {
      faceRedactionEnabled: true,
      audioStripped: true,
      exifMetadataRemoved: true,
      clientSideEncrypted: true,
      nymMixnetRouted: true,
    },
    qa: {
      durationSec: 45,
      motionScore: 88,
      redactedRegionsCount: 2,
      passed: true,
      notes: "Clear hands-on-task framing",
    },
    status: "pending_payout",
  };

  // Before settlement: wrapped key MUST be stripped and marked keyEscrowed: true
  const sanitizedPending = sanitizeSubmissionForClient(pendingSubmission);
  assert.equal(sanitizedPending.wrappedKeyBase64, undefined);
  assert.equal("wrappedKeyBase64" in sanitizedPending, false);
  assert.equal(sanitizedPending.keyEscrowed, true);
  // Original server-side record must remain intact
  assert.equal(pendingSubmission.wrappedKeyBase64, wrapped.wrappedKeyBase64);

  // After settlement: submission list API STILL strips wrappedKeyBase64 (zero key leakage)
  const settledSubmission: SubmissionRecord = {
    ...pendingSubmission,
    status: "settled_privately",
    settlementReceiptId: `rcpt_${randomHex(6)}`,
  };
  const sanitizedSettled = sanitizeSubmissionForClient(settledSubmission);
  assert.equal(sanitizedSettled.wrappedKeyBase64, undefined);
  assert.equal("wrappedKeyBase64" in sanitizedSettled, false);
  assert.equal(sanitizedSettled.keyEscrowed, true);

  // Authorized fair-exchange key release via Lab private key -> byte-exact video decryption
  const releasedWrappedKey = settledSubmission.wrappedKeyBase64;
  assert.ok(releasedWrappedKey);
  const recoveredAesKeyBase64 = await unwrapAesKeyWithLabPrivateKey(
    releasedWrappedKey,
    labKeypair.privateJwk
  );
  const decryptedBlob = await decryptVideoBlob(
    encryptedBuffer,
    settledSubmission.encryptionIvHex,
    recoveredAesKeyBase64,
    settledSubmission.clipMimeType
  );
  const decryptedBytes = new Uint8Array(await decryptedBlob.arrayBuffer());
  assert.deepEqual(decryptedBytes, originalBytes);
});

test("8. Real @anomaorg/anoma-app-sdk generateShieldedKeyring() generates a 4-key SDK-backed keyring with valid 135-byte Base58 CRC32 PayAddress", async () => {
  const keyring = await generateShieldedKeyring();

  assert.equal(keyring.sdkBacked, true);
  assert.equal(typeof keyring.sdkKeyringJson, "string");
  assert.ok((keyring.sdkKeyringJson ?? "").length > 0);

  // 33-byte compressed public keys (66 hex chars) + 32-byte nullifier key commitment (64 hex chars)
  assert.match(keyring.authorityKeyHex, /^[0-9a-f]{66}$/);
  assert.match(keyring.discoveryKeyHex, /^[0-9a-f]{66}$/);
  assert.match(keyring.encryptionKeyHex, /^[0-9a-f]{66}$/);
  assert.match(keyring.nullifierKeyHex, /^[0-9a-f]{64}$/);
  assert.match(keyring.payAddress, /^[1-9A-HJ-NP-Za-km-z]{170,195}$/);

  const verified = await verifyAnomaPayAddress(keyring.payAddress);
  assert.equal(verified.valid, true);
  assert.equal(verified.byteLength, 135);
  assert.equal(verified.sdkVerified, true);
});

test("9. inspectAnomaPayAddress() validates the generated 135-byte PayAddress with CRC32 checksum and decodes all 4 keys", async () => {
  const keyring = await generateShieldedKeyring();
  const inspected = await inspectAnomaPayAddress(keyring.payAddress);

  assert.equal(inspected.valid, true);
  assert.equal(inspected.sdkVerified, true);
  assert.equal(inspected.format, "anoma_135_byte");
  assert.equal(inspected.totalBytes, 135);
  assert.equal(inspected.crc32Valid, true);
  assert.equal(inspected.authorityPublicKeyHex, keyring.authorityKeyHex);
  assert.equal(inspected.discoveryPublicKeyHex, keyring.discoveryKeyHex);
  assert.equal(inspected.encryptionPublicKeyHex, keyring.encryptionKeyHex);
  assert.equal(inspected.nullifierKeyCommitmentHex, keyring.nullifierKeyHex);
});

test("10. Flipping 1 character of an AnomaPay PayAddress fails inspectAnomaPayAddress() CRC32 validation", async () => {
  const keyring = await generateShieldedKeyring();
  const tamperedPayAddress = flipOneBase58Char(
    keyring.payAddress,
    Math.floor(keyring.payAddress.length / 2)
  );
  assert.notEqual(tamperedPayAddress, keyring.payAddress);
  assert.equal(tamperedPayAddress.length, keyring.payAddress.length);

  const inspected = await inspectAnomaPayAddress(tamperedPayAddress);
  assert.equal(inspected.valid, false);
  assert.equal(inspected.sdkVerified, true);
  assert.equal(inspected.format, "invalid");
  assert.equal(inspected.crc32Valid, false);
  assert.ok(inspected.error && inspected.error.length > 0);
});

test("11. exportEncryptedKeyringBackup + restoreEncryptedKeyringBackup restores identical 4 keys & PayAddress and rejects wrong passphrase", async () => {
  const keyring = await generateShieldedKeyring();
  const passphrase = "EgoShield-Vault-Passphrase-2026!";

  const backup = await exportEncryptedKeyringBackup(keyring, passphrase);
  assert.equal(backup.schema, "egoshield.anomapay-keyring-backup.v1");
  assert.equal(backup.kdf, "PBKDF2-SHA256");
  assert.equal(backup.iterations, 120_000);
  assert.equal(backup.payAddress, keyring.payAddress);
  assert.equal(backup.sdkBacked, true);
  assert.match(backup.saltHex, /^[0-9a-f]{32}$/);
  assert.match(backup.ivHex, /^[0-9a-f]{24}$/);

  const backupJson = JSON.stringify(backup);
  const restored = await restoreEncryptedKeyringBackup(backupJson, passphrase);

  assert.equal(restored.payAddress, keyring.payAddress);
  assert.equal(restored.authorityKeyHex, keyring.authorityKeyHex);
  assert.equal(restored.nullifierKeyHex, keyring.nullifierKeyHex);
  assert.equal(restored.discoveryKeyHex, keyring.discoveryKeyHex);
  assert.equal(restored.encryptionKeyHex, keyring.encryptionKeyHex);
  assert.equal(restored.sdkKeyringJson, keyring.sdkKeyringJson);
  assert.equal(restored.sdkBacked, true);

  await assert.rejects(
    restoreEncryptedKeyringBackup(backupJson, "Incorrect-Passphrase-999!"),
    /Incorrect passphrase/i
  );
});

test("12. verifySelectiveDisclosureReceipt() validates canonical SHA-256 audit proof and rejects +$0.01 tampering on totalAmountUsd", async () => {
  const keyring = await generateShieldedKeyring();
  const settledAt = "2026-12-31T05:00:00.000Z";
  const submissionIds = ["sub_alpha_01", "sub_beta_02"];
  const totalAmountUsd = 14.25;
  const totalAmountBnb = 0.02375;
  const nullifierHash = randomHex(32);
  const poolCommitment = randomHex(32);
  const protocol = "Nym + AnomaPay" as const;

  const selectiveDisclosureProof = await sha256Hex(
    JSON.stringify({
      schema: "egoshield.selective-disclosure.v1",
      protocol,
      chainId: BSC_TESTNET_CONFIG.chainId,
      recipientPayAddress: keyring.payAddress,
      submissionIds,
      totalAmountUsd,
      totalAmountBnb,
      nullifierHash,
      poolCommitment,
      settledAt,
    })
  );

  const receipt: SettlementReceipt = {
    id: `rcpt_${randomHex(8)}`,
    settledAt,
    chainId: BSC_TESTNET_CONFIG.chainId,
    chainName: BSC_TESTNET_CONFIG.chainName,
    protocol,
    txHash: `0x${randomHex(32)}`,
    isLiveTestnetTx: true,
    settlementMode: "relayer",
    nullifierHash,
    poolCommitment,
    recipientPayAddress: keyring.payAddress,
    submissionIds,
    totalAmountUsd,
    totalAmountBnb,
    selectiveDisclosureProof,
  };

  const validExportJson = JSON.stringify({
    schema: "egoshield.selective-disclosure.v1",
    receipt,
  });

  const validResult = await verifySelectiveDisclosureReceipt(validExportJson);
  assert.equal(validResult.valid, true);
  assert.equal(validResult.proofHashMatches, true);
  assert.equal(validResult.payAddressValid, true);
  assert.equal(validResult.recomputedProofHash, selectiveDisclosureProof);
  assert.equal(validResult.claimedProofHash, selectiveDisclosureProof);

  // Tamper totalAmountUsd by +$0.01 without recomputing selectiveDisclosureProof
  const tamperedReceipt: SettlementReceipt = {
    ...receipt,
    totalAmountUsd: Number((receipt.totalAmountUsd + 0.01).toFixed(2)),
  };
  const tamperedExportJson = JSON.stringify({
    schema: "egoshield.selective-disclosure.v1",
    receipt: tamperedReceipt,
  });

  const tamperedResult =
    await verifySelectiveDisclosureReceipt(tamperedExportJson);
  assert.equal(tamperedResult.valid, false);
  assert.equal(tamperedResult.proofHashMatches, false);
  assert.equal(tamperedResult.payAddressValid, true);
  assert.notEqual(
    tamperedResult.recomputedProofHash,
    tamperedResult.claimedProofHash
  );
  assert.match(tamperedResult.error ?? "", /SHA-256 proof mismatch/i);
});
