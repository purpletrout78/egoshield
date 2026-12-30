import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { list, put } from "@vercel/blob";
import { DEFAULT_TASKS } from "@/lib/store";
import type {
  BackendStorageMode,
  PovTask,
  PrivacyProtocol,
  SubmissionRecord,
} from "@/types/egoshield";

const BLOB_TASKS_PATH = "egoshield/tasks.json";
const BLOB_SUBMISSIONS_PATH = "egoshield/submissions.json";
const BLOB_CLIPS_PREFIX = "egoshield/clips";

const LOCAL_STORE_DIR = "/tmp/egoshield-store";
const LOCAL_TASKS_FILE = path.join(LOCAL_STORE_DIR, "tasks.json");
const LOCAL_SUBMISSIONS_FILE = path.join(LOCAL_STORE_DIR, "submissions.json");
const LOCAL_CLIPS_DIR = path.join(LOCAL_STORE_DIR, "clips");

export function getStorageMode(): BackendStorageMode {
  return Boolean(
    process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID
  )
    ? "vercel_blob"
    : "local_fallback";
}

export function sanitizeClipId(submissionId: string): string {
  const cleaned = submissionId.trim().replace(/[^a-zA-Z0-9_-]/g, "");
  if (!cleaned) {
    throw new Error("Invalid submissionId for clip storage.");
  }
  return cleaned.slice(0, 128);
}

function normalizePrivacyProtocol(protocol: unknown): PrivacyProtocol {
  if (protocol === "AnomaPay Shielded" || protocol === "Nym + AnomaPay") {
    return protocol;
  }
  return "Nym + AnomaPay";
}

function mergeTasksWithDefaults(stored: PovTask[] | null): PovTask[] {
  if (!stored || !Array.isArray(stored) || stored.length === 0) {
    return DEFAULT_TASKS.map((task) => ({ ...task }));
  }

  const normalized = stored.map((task) => ({
    ...task,
    privacyProtocol: normalizePrivacyProtocol(task.privacyProtocol),
  }));

  const existingIds = new Set(normalized.map((task) => task.id));
  const missingDefaults = DEFAULT_TASKS.filter(
    (def) => !existingIds.has(def.id)
  ).map((task) => ({ ...task }));

  return [...normalized, ...missingDefaults];
}

async function ensureDir(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
}

async function writeLocalAtomic(
  filePath: string,
  data: string | Buffer
): Promise<void> {
  await ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${randomBytes(4).toString("hex")}.tmp`;
  await fs.writeFile(tmpPath, data);
  await fs.rename(tmpPath, filePath);
}

async function readJsonState<T>(
  blobPathname: string,
  localFilePath: string
): Promise<T | null> {
  if (getStorageMode() === "vercel_blob") {
    const { blobs } = await list({ prefix: blobPathname });
    const match = blobs.find((b) => b.pathname === blobPathname);
    if (!match) {
      return null;
    }
    const response = await fetch(match.url, { cache: "no-store" });
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as T;
  }

  try {
    const raw = await fs.readFile(localFilePath, "utf8");
    return JSON.parse(raw) as T;
  } catch (err: unknown) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: string }).code
        : undefined;
    if (code === "ENOENT") {
      return null;
    }
    return null;
  }
}

async function writeJsonState<T>(
  blobPathname: string,
  localFilePath: string,
  data: T
): Promise<void> {
  const jsonString = JSON.stringify(data, null, 2);

  if (getStorageMode() === "vercel_blob") {
    await put(blobPathname, jsonString, {
      access: "public",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
      cacheControlMaxAge: 60,
    });
    return;
  }

  await writeLocalAtomic(localFilePath, jsonString);
}

export async function readServerTasks(): Promise<PovTask[]> {
  const stored = await readJsonState<PovTask[]>(
    BLOB_TASKS_PATH,
    LOCAL_TASKS_FILE
  );
  return mergeTasksWithDefaults(stored);
}

export async function createServerTask(
  taskInput: Omit<
    PovTask,
    "id" | "completedMinutes" | "escrowCommitment" | "createdAt"
  >
): Promise<PovTask> {
  const newTask: PovTask = {
    ...taskInput,
    privacyProtocol: normalizePrivacyProtocol(taskInput.privacyProtocol),
    id: `task_${randomBytes(6).toString("hex")}`,
    completedMinutes: 0,
    escrowCommitment: `0x${randomBytes(32).toString("hex")}`,
    createdAt: new Date().toISOString(),
  };

  const existing = await readServerTasks();
  const updated = [newTask, ...existing];
  await writeJsonState(BLOB_TASKS_PATH, LOCAL_TASKS_FILE, updated);
  return newTask;
}

export async function readServerSubmissions(): Promise<SubmissionRecord[]> {
  const stored = await readJsonState<SubmissionRecord[]>(
    BLOB_SUBMISSIONS_PATH,
    LOCAL_SUBMISSIONS_FILE
  );
  return Array.isArray(stored) ? stored : [];
}

export async function addServerSubmission(
  sub: SubmissionRecord
): Promise<SubmissionRecord[]> {
  const existing = await readServerSubmissions();
  const alreadyExists = existing.some((item) => item.id === sub.id);
  const updated = alreadyExists
    ? existing.map((item) => (item.id === sub.id ? sub : item))
    : [sub, ...existing];

  await writeJsonState(BLOB_SUBMISSIONS_PATH, LOCAL_SUBMISSIONS_FILE, updated);

  if (!alreadyExists) {
    const tasks = await readServerTasks();
    const taskIndex = tasks.findIndex((task) => task.id === sub.taskId);
    if (taskIndex !== -1) {
      const addedMin = Number((sub.durationSec / 60).toFixed(2));
      tasks[taskIndex] = {
        ...tasks[taskIndex],
        completedMinutes: Number(
          (tasks[taskIndex].completedMinutes + addedMin).toFixed(2)
        ),
      };
      await writeJsonState(BLOB_TASKS_PATH, LOCAL_TASKS_FILE, tasks);
    }
  }

  return updated;
}

export async function markServerSubmissionsSettled(
  submissionIds: string[],
  receiptId: string
): Promise<SubmissionRecord[]> {
  const idSet = new Set(submissionIds);
  const existing = await readServerSubmissions();
  const updated = existing.map((sub) =>
    idSet.has(sub.id)
      ? {
          ...sub,
          status: "settled_privately" as const,
          settlementReceiptId: receiptId,
        }
      : sub
  );

  await writeJsonState(BLOB_SUBMISSIONS_PATH, LOCAL_SUBMISSIONS_FILE, updated);
  return updated;
}

export async function saveServerClip(
  submissionId: string,
  bytes: Uint8Array
): Promise<{
  url: string;
  sizeBytes: number;
  storageMode: BackendStorageMode;
}> {
  const safeId = sanitizeClipId(submissionId);
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const storageMode = getStorageMode();

  if (storageMode === "vercel_blob") {
    const pathname = `${BLOB_CLIPS_PREFIX}/${safeId}.enc`;
    const blob = await put(pathname, buffer, {
      access: "public",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/octet-stream",
    });
    return {
      url: blob.url,
      sizeBytes: buffer.byteLength,
      storageMode: "vercel_blob",
    };
  }

  const filePath = path.join(LOCAL_CLIPS_DIR, `${safeId}.enc`);
  await writeLocalAtomic(filePath, buffer);
  return {
    url: `/api/clips/${safeId}`,
    sizeBytes: buffer.byteLength,
    storageMode: "local_fallback",
  };
}

export async function readServerClip(
  submissionId: string
): Promise<Buffer | null> {
  let safeId: string;
  try {
    safeId = sanitizeClipId(submissionId);
  } catch {
    return null;
  }

  const localPath = path.join(LOCAL_CLIPS_DIR, `${safeId}.enc`);
  try {
    return await fs.readFile(localPath);
  } catch (err: unknown) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: string }).code
        : undefined;
    if (code !== "ENOENT") {
      return null;
    }
  }

  if (getStorageMode() === "vercel_blob") {
    const pathname = `${BLOB_CLIPS_PREFIX}/${safeId}.enc`;
    const { blobs } = await list({ prefix: pathname });
    const match = blobs.find((b) => b.pathname === pathname);
    if (!match) {
      return null;
    }
    const response = await fetch(match.url, { cache: "no-store" });
    if (!response.ok) {
      return null;
    }
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }

  return null;
}
