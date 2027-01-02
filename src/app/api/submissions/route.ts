import { NextResponse } from "next/server";
import {
  buildSubmissionAuthMessage,
  isFreshTimestamp,
  isValidEcP256PublicJwk,
  stripPrivateJwkFields,
  verifyCanonicalSignature,
} from "@/lib/auth-signature";
import { sanitizeSubmissionForClient } from "@/lib/lab-keys";
import {
  addServerSubmission,
  findAuthPublicKeyForPayAddress,
  getStorageMode,
  PrivateBlobConfigurationError,
  PrivateBlobUnavailableError,
  readServerSubmissions,
  readServerTasks,
} from "@/lib/server-store";
import type { SubmissionRecord } from "@/types/egoshield";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

const BNB_USD_RATE = 620;

function isSubmissionRecordCandidate(raw: unknown): raw is SubmissionRecord {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return false;
  }
  const r = raw as Record<string, unknown>;
  const hasStrings =
    typeof r.id === "string" &&
    r.id.trim().length > 0 &&
    typeof r.taskId === "string" &&
    r.taskId.trim().length > 0 &&
    typeof r.taskTitle === "string" &&
    typeof r.labAlias === "string" &&
    typeof r.createdAt === "string" &&
    typeof r.contentCommitmentSha256 === "string" &&
    r.contentCommitmentSha256.trim().length > 0 &&
    typeof r.encryptionIvHex === "string" &&
    typeof r.encryptionKeyFingerprint === "string";

  const hasNumbers =
    typeof r.durationSec === "number" &&
    Number.isFinite(r.durationSec) &&
    r.durationSec >= 0 &&
    (r.payoutUsd === undefined ||
      (typeof r.payoutUsd === "number" && Number.isFinite(r.payoutUsd))) &&
    (r.payoutBnbEstimate === undefined ||
      (typeof r.payoutBnbEstimate === "number" &&
        Number.isFinite(r.payoutBnbEstimate))) &&
    typeof r.videoSizeBytes === "number" &&
    Number.isFinite(r.videoSizeBytes) &&
    r.videoSizeBytes >= 0 &&
    typeof r.encryptedSizeBytes === "number" &&
    Number.isFinite(r.encryptedSizeBytes) &&
    r.encryptedSizeBytes >= 0;

  const hasStatus =
    r.status === undefined ||
    r.status === "pending_payout" ||
    r.status === "settled_privately";

  const hasObjects =
    typeof r.privacyChecklist === "object" &&
    r.privacyChecklist !== null &&
    !Array.isArray(r.privacyChecklist) &&
    typeof r.qa === "object" &&
    r.qa !== null &&
    !Array.isArray(r.qa);

  return hasStrings && hasNumbers && hasStatus && hasObjects;
}

export async function GET() {
  try {
    const submissions = await readServerSubmissions();
    return NextResponse.json(
      {
        submissions: submissions.map(sanitizeSubmissionForClient),
        storageMode: getStorageMode(),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    if (
      err instanceof PrivateBlobConfigurationError ||
      err instanceof PrivateBlobUnavailableError
    ) {
      return NextResponse.json(
        { ok: false, error: err.message },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to load submissions.";
    return NextResponse.json(
      { ok: false, error: message },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

// Privacy invariant: never read or log contributor IP headers.
export async function POST(request: Request) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON request body." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (typeof rawBody !== "object" || rawBody === null || Array.isArray(rawBody)) {
    return NextResponse.json(
      { ok: false, error: "Request body must be a JSON object." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const envelope = rawBody as Record<string, unknown>;
  const candidate =
    typeof envelope.submission === "object" &&
    envelope.submission !== null &&
    !Array.isArray(envelope.submission)
      ? envelope.submission
      : rawBody;

  if (!isSubmissionRecordCandidate(candidate)) {
    return NextResponse.json(
      { ok: false, error: "Invalid SubmissionRecord payload." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const candidateObj = candidate as unknown as Record<string, unknown>;

  const submissionId = candidate.id.trim();
  const taskId = candidate.taskId.trim();
  const contentCommitmentSha256 = candidate.contentCommitmentSha256.trim();

  const contributorPayAddressRaw =
    typeof candidate.contributorPayAddress === "string"
      ? candidate.contributorPayAddress
      : typeof envelope.contributorPayAddress === "string"
        ? envelope.contributorPayAddress
        : "";
  const contributorPayAddress = contributorPayAddressRaw.trim();

  const rawPubKey =
    candidateObj.contributorAuthPublicKeyJwk ??
    envelope.contributorAuthPublicKeyJwk;

  const authTimestamp =
    envelope.authTimestamp !== undefined
      ? envelope.authTimestamp
      : candidateObj.authTimestamp;

  const authSignatureRaw =
    typeof envelope.authSignatureBase64 === "string"
      ? envelope.authSignatureBase64
      : typeof candidateObj.authSignatureBase64 === "string"
        ? candidateObj.authSignatureBase64
        : "";
  const authSignatureBase64 = authSignatureRaw.trim();

  // Cryptographic Contributor Key Binding & Auth
  if (
    !contributorPayAddress ||
    !isValidEcP256PublicJwk(rawPubKey) ||
    !isFreshTimestamp(authTimestamp) ||
    !authSignatureBase64
  ) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Unauthorized: contributorPayAddress, valid ECDSA P-256 contributorAuthPublicKeyJwk, fresh authTimestamp, and authSignatureBase64 are required.",
      },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const authMessage = buildSubmissionAuthMessage({
    submissionId,
    taskId,
    contentCommitmentSha256,
    contributorPayAddress,
    authTimestamp: authTimestamp as number,
  });

  const signatureValid = await verifyCanonicalSignature(
    authMessage,
    authSignatureBase64,
    rawPubKey
  );
  if (!signatureValid) {
    return NextResponse.json(
      {
        ok: false,
        error: "Unauthorized: invalid contributor ECDSA P-256 signature.",
      },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  try {
    // Anti-Hijack Check: reject if PayAddress is already bound to a different device key
    const existingBoundKey = await findAuthPublicKeyForPayAddress(
      contributorPayAddress
    );
    if (
      existingBoundKey &&
      (existingBoundKey.x !== rawPubKey.x || existingBoundKey.y !== rawPubKey.y)
    ) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "PayAddress is already bound to a different contributor device key.",
        },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const [tasks, existingSubmissions] = await Promise.all([
      readServerTasks(),
      readServerSubmissions(),
    ]);

    const task = tasks.find((t) => t.id === taskId);
    if (!task) {
      return NextResponse.json(
        { ok: false, error: `Task '${taskId}' does not exist.` },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const existingSub = existingSubmissions.find((s) => s.id === submissionId);
    if (existingSub) {
      if (
        existingSub.contributorPayAddress &&
        existingSub.contributorPayAddress !== contributorPayAddress
      ) {
        return NextResponse.json(
          {
            ok: false,
            error: "Submission ID is already owned by another contributor.",
          },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }
      if (existingSub.status === "settled_privately") {
        return NextResponse.json(
          {
            ok: false,
            error: "Submission is already settled and cannot be overwritten.",
          },
          { status: 409, headers: NO_STORE_HEADERS }
        );
      }
    }

    // Server-Authoritative Payout & Status (ignore client-supplied payout or settlement fields)
    const clampedDurationSec = Math.max(
      1,
      Math.min(task.maxDurationSec, Math.round(candidate.durationSec))
    );
    const serverPayoutUsd = Math.max(
      0.05,
      Number(((clampedDurationSec / 60) * task.ratePerMinUsd).toFixed(2))
    );
    const serverPayoutBnbEstimate = Number(
      (serverPayoutUsd / BNB_USD_RATE).toFixed(6)
    );

    const serverSubmission: SubmissionRecord = {
      id: submissionId,
      taskId: task.id,
      taskTitle: task.title,
      labAlias: task.labAlias,
      createdAt: candidate.createdAt,
      durationSec: clampedDurationSec,
      payoutUsd: serverPayoutUsd,
      payoutBnbEstimate: serverPayoutBnbEstimate,
      videoSizeBytes: candidate.videoSizeBytes,
      encryptedSizeBytes: candidate.encryptedSizeBytes,
      contentCommitmentSha256,
      encryptionIvHex: candidate.encryptionIvHex,
      encryptionKeyFingerprint: candidate.encryptionKeyFingerprint,
      ...(typeof candidate.wrappedKeyBase64 === "string"
        ? { wrappedKeyBase64: candidate.wrappedKeyBase64 }
        : {}),
      ...(candidate.keyWrapAlgorithm === "RSA-OAEP-256" ||
      candidate.keyWrapAlgorithm === "legacy-raw"
        ? { keyWrapAlgorithm: candidate.keyWrapAlgorithm }
        : {}),
      ...(typeof candidate.keyEscrowed === "boolean"
        ? { keyEscrowed: candidate.keyEscrowed }
        : {}),
      ...(typeof candidate.labKeyFingerprint === "string"
        ? { labKeyFingerprint: candidate.labKeyFingerprint }
        : {}),
      ...(typeof candidate.encryptedClipUrl === "string"
        ? { encryptedClipUrl: candidate.encryptedClipUrl }
        : {}),
      ...(typeof candidate.clipMimeType === "string"
        ? { clipMimeType: candidate.clipMimeType }
        : {}),
      privacyChecklist: candidate.privacyChecklist,
      qa: {
        ...candidate.qa,
        durationSec: clampedDurationSec,
      },
      ...(candidate.aiVerification
        ? { aiVerification: candidate.aiVerification }
        : {}),
      ...(candidate.nymRouting ? { nymRouting: candidate.nymRouting } : {}),
      status: "pending_payout",
      contributorPayAddress,
      contributorAuthPublicKeyJwk: stripPrivateJwkFields(rawPubKey),
    };

    const submissions = await addServerSubmission(serverSubmission);
    return NextResponse.json(
      {
        ok: true,
        submission: sanitizeSubmissionForClient(serverSubmission),
        submissions: submissions.map(sanitizeSubmissionForClient),
        storageMode: getStorageMode(),
      },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    if (
      err instanceof PrivateBlobConfigurationError ||
      err instanceof PrivateBlobUnavailableError
    ) {
      return NextResponse.json(
        { ok: false, error: err.message },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to save submission.";
    return NextResponse.json(
      { ok: false, error: message },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function PATCH() {
  return NextResponse.json(
    {
      ok: false,
      error:
        "Direct client settlement mutation is disabled. Submissions settle strictly server-side after verified EgoShieldPool on-chain confirmation.",
    },
    { status: 403, headers: NO_STORE_HEADERS }
  );
}
