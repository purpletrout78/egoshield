import { NextResponse } from "next/server";
import {
  PrivateBlobConfigurationError,
  PrivateBlobUnavailableError,
  sanitizeClipId,
  saveServerClip,
} from "@/lib/server-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CLIP_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB

export async function POST(request: Request) {
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Expected multipart/form-data request body." },
      { status: 400 }
    );
  }

  const rawSubmissionId = formData.get("submissionId");
  if (typeof rawSubmissionId !== "string" || rawSubmissionId.trim().length === 0) {
    return NextResponse.json(
      { error: "Form field 'submissionId' is required." },
      { status: 400 }
    );
  }

  let safeId: string;
  try {
    safeId = sanitizeClipId(rawSubmissionId);
  } catch {
    return NextResponse.json(
      { error: "Form field 'submissionId' contains no valid characters." },
      { status: 400 }
    );
  }

  const fileEntry = formData.get("file");
  if (!(fileEntry instanceof Blob)) {
    return NextResponse.json(
      { error: "Form field 'file' must be an uploaded File or Blob." },
      { status: 400 }
    );
  }

  if (fileEntry.size <= 0) {
    return NextResponse.json(
      { error: "Uploaded encrypted clip is empty." },
      { status: 400 }
    );
  }

  if (fileEntry.size > MAX_CLIP_SIZE_BYTES) {
    return NextResponse.json(
      { error: "Encrypted clip exceeds the 15 MB upload limit." },
      { status: 413 }
    );
  }

  try {
    const arrayBuffer = await fileEntry.arrayBuffer();
    if (arrayBuffer.byteLength > MAX_CLIP_SIZE_BYTES) {
      return NextResponse.json(
        { error: "Encrypted clip exceeds the 15 MB upload limit." },
        { status: 413 }
      );
    }

    const saved = await saveServerClip(safeId, new Uint8Array(arrayBuffer));
    return NextResponse.json(saved, { status: 201 });
  } catch (err: unknown) {
    if (
      err instanceof PrivateBlobConfigurationError ||
      err instanceof PrivateBlobUnavailableError
    ) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    const message =
      err instanceof Error
        ? err.message
        : "Failed to store encrypted clip.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
