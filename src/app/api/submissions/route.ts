import { NextResponse } from "next/server";
import { sanitizeSubmissionForClient } from "@/lib/lab-keys";
import {
  addServerSubmission,
  getStorageMode,
  markServerSubmissionsSettled,
  readServerSubmissions,
} from "@/lib/server-store";
import type { SubmissionRecord } from "@/types/egoshield";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isSubmissionRecord(raw: unknown): raw is SubmissionRecord {
  if (typeof raw !== "object" || raw === null) {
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
    typeof r.encryptionIvHex === "string" &&
    typeof r.encryptionKeyFingerprint === "string";

  const hasNumbers =
    typeof r.durationSec === "number" &&
    Number.isFinite(r.durationSec) &&
    r.durationSec >= 0 &&
    typeof r.payoutUsd === "number" &&
    Number.isFinite(r.payoutUsd) &&
    typeof r.payoutBnbEstimate === "number" &&
    Number.isFinite(r.payoutBnbEstimate) &&
    typeof r.videoSizeBytes === "number" &&
    Number.isFinite(r.videoSizeBytes) &&
    typeof r.encryptedSizeBytes === "number" &&
    Number.isFinite(r.encryptedSizeBytes);

  const hasStatus =
    r.status === "pending_payout" || r.status === "settled_privately";

  const hasObjects =
    typeof r.privacyChecklist === "object" &&
    r.privacyChecklist !== null &&
    typeof r.qa === "object" &&
    r.qa !== null;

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
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to load submissions.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  if (!isSubmissionRecord(rawBody)) {
    return NextResponse.json(
      { error: "Invalid SubmissionRecord payload." },
      { status: 400 }
    );
  }

  try {
    const submissions = await addServerSubmission(rawBody);
    return NextResponse.json(
      {
        submissions: submissions.map(sanitizeSubmissionForClient),
        storageMode: getStorageMode(),
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to save submission.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

interface PatchSubmissionsBody {
  submissionIds?: unknown;
  receiptId?: unknown;
}

export async function PATCH(request: Request) {
  let rawBody: PatchSubmissionsBody;
  try {
    rawBody = (await request.json()) as PatchSubmissionsBody;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const submissionIds = Array.isArray(rawBody?.submissionIds)
    ? rawBody.submissionIds.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0
      )
    : [];

  const receiptId =
    typeof rawBody?.receiptId === "string" ? rawBody.receiptId.trim() : "";

  if (submissionIds.length === 0 || !receiptId) {
    return NextResponse.json(
      {
        error:
          "Fields 'submissionIds' (non-empty string[]) and 'receiptId' (non-empty string) are required.",
      },
      { status: 400 }
    );
  }

  try {
    const submissions = await markServerSubmissionsSettled(
      submissionIds,
      receiptId
    );
    return NextResponse.json(
      {
        submissions: submissions.map(sanitizeSubmissionForClient),
        storageMode: getStorageMode(),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to update submissions.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
