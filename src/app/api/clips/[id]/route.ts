import { NextResponse } from "next/server";
import {
  PrivateBlobConfigurationError,
  PrivateBlobUnavailableError,
  readServerClip,
  sanitizeClipId,
} from "@/lib/server-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;

  let safeId: string;
  try {
    safeId = sanitizeClipId(id);
  } catch {
    return NextResponse.json(
      { error: "Invalid clip identifier." },
      { status: 400 }
    );
  }

  try {
    const buffer = await readServerClip(safeId);
    if (!buffer) {
      return NextResponse.json(
        { error: "Encrypted clip not found." },
        { status: 404 }
      );
    }

    const bytes = new Uint8Array(buffer.byteLength);
    bytes.set(buffer);

    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(bytes.byteLength),
        "Content-Disposition": `attachment; filename="${safeId}.enc"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err: unknown) {
    if (
      err instanceof PrivateBlobConfigurationError ||
      err instanceof PrivateBlobUnavailableError
    ) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    const message =
      err instanceof Error ? err.message : "Failed to read encrypted clip.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
