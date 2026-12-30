import { NextResponse } from "next/server";
import {
  createServerTask,
  getStorageMode,
  readServerTasks,
} from "@/lib/server-store";
import type {
  PovTask,
  PrivacyProtocol,
  TaskCategory,
} from "@/types/egoshield";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_CATEGORIES: ReadonlySet<TaskCategory> = new Set([
  "Kitchen",
  "Laundry",
  "Workshop",
  "Organizing",
  "Cleaning",
]);

const VALID_PROTOCOLS: ReadonlySet<PrivacyProtocol> = new Set([
  "AnomaPay Shielded",
  "Nym + AnomaPay",
]);

type CreateTaskPayload = Omit<
  PovTask,
  "id" | "completedMinutes" | "escrowCommitment" | "createdAt"
>;

function parseCreateTaskBody(
  raw: unknown
): { ok: true; data: CreateTaskPayload } | { ok: false; error: string } {
  if (typeof raw !== "object" || raw === null) {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  const record = raw as Record<string, unknown>;

  const title = typeof record.title === "string" ? record.title.trim() : "";
  if (title.length < 2 || title.length > 160) {
    return {
      ok: false,
      error: "Field 'title' must be a string between 2 and 160 characters.",
    };
  }

  const category = record.category;
  if (
    typeof category !== "string" ||
    !VALID_CATEGORIES.has(category as TaskCategory)
  ) {
    return {
      ok: false,
      error:
        "Field 'category' must be one of Kitchen, Laundry, Workshop, Organizing, Cleaning.",
    };
  }

  const labAlias =
    typeof record.labAlias === "string" ? record.labAlias.trim() : "";
  if (labAlias.length < 2 || labAlias.length > 120) {
    return {
      ok: false,
      error: "Field 'labAlias' must be a string between 2 and 120 characters.",
    };
  }

  const ratePerMinUsd =
    typeof record.ratePerMinUsd === "number" ? record.ratePerMinUsd : Number.NaN;
  if (!Number.isFinite(ratePerMinUsd) || ratePerMinUsd <= 0) {
    return {
      ok: false,
      error: "Field 'ratePerMinUsd' must be a positive number.",
    };
  }

  const minDurationSec =
    typeof record.minDurationSec === "number"
      ? record.minDurationSec
      : Number.NaN;
  if (!Number.isFinite(minDurationSec) || minDurationSec <= 0) {
    return {
      ok: false,
      error: "Field 'minDurationSec' must be a positive number.",
    };
  }

  const maxDurationSec =
    typeof record.maxDurationSec === "number"
      ? record.maxDurationSec
      : Number.NaN;
  if (!Number.isFinite(maxDurationSec) || maxDurationSec < minDurationSec) {
    return {
      ok: false,
      error:
        "Field 'maxDurationSec' must be a number greater than or equal to minDurationSec.",
    };
  }

  const targetMinutes =
    typeof record.targetMinutes === "number" ? record.targetMinutes : Number.NaN;
  if (!Number.isFinite(targetMinutes) || targetMinutes <= 0) {
    return {
      ok: false,
      error: "Field 'targetMinutes' must be a positive number.",
    };
  }

  const description =
    typeof record.description === "string" ? record.description.trim() : "";
  if (description.length < 5 || description.length > 2000) {
    return {
      ok: false,
      error:
        "Field 'description' must be a string between 5 and 2000 characters.",
    };
  }

  const rawGuidelines = record.framingGuidelines;
  if (!Array.isArray(rawGuidelines)) {
    return {
      ok: false,
      error: "Field 'framingGuidelines' must be an array of strings.",
    };
  }
  const framingGuidelines = rawGuidelines
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (framingGuidelines.length === 0) {
    return {
      ok: false,
      error:
        "Field 'framingGuidelines' must contain at least one non-empty guideline.",
    };
  }

  const privacyProtocol: PrivacyProtocol =
    typeof record.privacyProtocol === "string" &&
    VALID_PROTOCOLS.has(record.privacyProtocol as PrivacyProtocol)
      ? (record.privacyProtocol as PrivacyProtocol)
      : "Nym + AnomaPay";

  return {
    ok: true,
    data: {
      title,
      category: category as TaskCategory,
      labAlias,
      ratePerMinUsd,
      minDurationSec,
      maxDurationSec,
      targetMinutes,
      description,
      framingGuidelines,
      privacyProtocol,
    },
  };
}

export async function GET() {
  try {
    const tasks = await readServerTasks();
    return NextResponse.json({
      tasks,
      storageMode: getStorageMode(),
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to load tasks.";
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

  const parsed = parseCreateTaskBody(rawBody);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const task = await createServerTask(parsed.data);
    return NextResponse.json(
      {
        task,
        storageMode: getStorageMode(),
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to create task.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
