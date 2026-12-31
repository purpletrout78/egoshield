import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { get, put } from "@vercel/blob";
import { keccak256, toBytes } from "viem";
import { EGOSHIELD_GENESIS_ONCHAIN_BOUNTIES } from "@/lib/egoshield-contract";
import { DEFAULT_TASKS } from "@/lib/store";
import type {
  BackendStorageMode,
  PovTask,
  PrivacyProtocol,
  SettlementReceipt,
  SubmissionRecord,
  WithdrawalRecord,
} from "@/types/egoshield";

const BLOB_TASKS_PATH = "egoshield/tasks.json";
const BLOB_SUBMISSIONS_PATH = "egoshield/submissions.json";
const BLOB_RECEIPTS_PATH = "egoshield/receipts.json";
const BLOB_WITHDRAWALS_PATH = "egoshield/withdrawals.json";
const BLOB_CLIPS_PREFIX = "egoshield/clips";

const LOCAL_STORE_DIR = "/tmp/egoshield-store";
const LOCAL_TASKS_FILE = path.join(LOCAL_STORE_DIR, "tasks.json");
const LOCAL_SUBMISSIONS_FILE = path.join(LOCAL_STORE_DIR, "submissions.json");
const LOCAL_RECEIPTS_FILE = path.join(LOCAL_STORE_DIR, "receipts.json");
const LOCAL_WITHDRAWALS_FILE = path.join(LOCAL_STORE_DIR, "withdrawals.json");
const LOCAL_CLIPS_DIR = path.join(LOCAL_STORE_DIR, "clips");

const LEGACY_MOCK_TASK_IDS: ReadonlySet<string> = new Set([
  "task_groceries_03",
  "task_cables_05",
  "task_coffee_06",
]);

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

function computeCompletedMinutesByTask(
  submissions: SubmissionRecord[]
): Map<string, number> {
  const secondsByTask = new Map<string, number>();
  for (const sub of submissions) {
    if (
      typeof sub.taskId === "string" &&
      typeof sub.durationSec === "number" &&
      Number.isFinite(sub.durationSec) &&
      sub.durationSec > 0
    ) {
      secondsByTask.set(
        sub.taskId,
        (secondsByTask.get(sub.taskId) ?? 0) + sub.durationSec
      );
    }
  }

  const minutesByTask = new Map<string, number>();
  for (const [taskId, totalSec] of secondsByTask.entries()) {
    minutesByTask.set(taskId, Number((totalSec / 60).toFixed(1)));
  }
  return minutesByTask;
}

function mergeTasksWithDefaults(
  stored: PovTask[] | null,
  submissions: SubmissionRecord[]
): PovTask[] {
  const minutesByTask = computeCompletedMinutesByTask(submissions);

  const baseTasks: PovTask[] =
    !stored || !Array.isArray(stored) || stored.length === 0
      ? DEFAULT_TASKS.map((task) => ({ ...task }))
      : stored
          .filter((task) => !LEGACY_MOCK_TASK_IDS.has(task.id))
          .map((task) => {
            const genesis = EGOSHIELD_GENESIS_ONCHAIN_BOUNTIES[task.id];
            return {
              ...task,
              privacyProtocol: normalizePrivacyProtocol(task.privacyProtocol),
              ...(genesis
                ? {
                    escrowCommitment: genesis.commitment,
                    escrowTxHash: genesis.escrowTxHash,
                  }
                : {}),
            };
          });

  const existingIds = new Set(baseTasks.map((task) => task.id));
  const missingDefaults = DEFAULT_TASKS.filter(
    (def) => !existingIds.has(def.id)
  ).map((task) => ({ ...task }));

  return [...baseTasks, ...missingDefaults].map((task) => {
    const genesis = EGOSHIELD_GENESIS_ONCHAIN_BOUNTIES[task.id];
    return {
      ...task,
      privacyProtocol: normalizePrivacyProtocol(task.privacyProtocol),
      ...(genesis
        ? {
            escrowCommitment: genesis.commitment,
            escrowTxHash: genesis.escrowTxHash,
          }
        : {}),
      completedMinutes: minutesByTask.get(task.id) ?? 0,
    };
  });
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

type BlobAccessMode = "private" | "public";

let detectedBlobAccess: BlobAccessMode = "private";

function isAccessMismatchError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("private store") ||
    msg.includes("public store") ||
    msg.includes("cannot use public access") ||
    msg.includes("cannot use private access")
  );
}

async function putBlobAdaptive(
  pathname: string,
  body: string | Buffer,
  contentType: string,
  cacheControlMaxAge?: number
): Promise<void> {
  const order: BlobAccessMode[] =
    detectedBlobAccess === "private" ? ["private", "public"] : ["public", "private"];

  let lastErr: unknown;
  for (const access of order) {
    try {
      await put(pathname, body, {
        access,
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType,
        ...(cacheControlMaxAge !== undefined ? { cacheControlMaxAge } : {}),
      });
      detectedBlobAccess = access;
      return;
    } catch (err: unknown) {
      lastErr = err;
      if (!isAccessMismatchError(err)) {
        throw err;
      }
    }
  }
  throw lastErr;
}

async function getBlobResponseAdaptive(
  pathname: string
): Promise<Response | null> {
  const order: BlobAccessMode[] =
    detectedBlobAccess === "private" ? ["private", "public"] : ["public", "private"];

  for (const access of order) {
    try {
      const result = await get(pathname, { access, useCache: false });
      detectedBlobAccess = access;
      if (!result || result.statusCode !== 200 || !result.stream) {
        return null;
      }
      return new Response(result.stream);
    } catch (err: unknown) {
      if (isAccessMismatchError(err)) {
        continue;
      }
      const msg = err instanceof Error ? err.message.toLowerCase() : "";
      if (msg.includes("not found") || msg.includes("404") || msg.includes("does not exist")) {
        return null;
      }
      return null;
    }
  }
  return null;
}

async function readJsonState<T>(
  blobPathname: string,
  localFilePath: string
): Promise<T | null> {
  if (getStorageMode() === "vercel_blob") {
    const response = await getBlobResponseAdaptive(blobPathname);
    if (!response) {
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
    await putBlobAdaptive(blobPathname, jsonString, "application/json", 60);
    return;
  }

  await writeLocalAtomic(localFilePath, jsonString);
}

export async function readServerSubmissions(): Promise<SubmissionRecord[]> {
  const stored = await readJsonState<SubmissionRecord[]>(
    BLOB_SUBMISSIONS_PATH,
    LOCAL_SUBMISSIONS_FILE
  );
  return Array.isArray(stored) ? stored : [];
}

export async function readServerTasks(): Promise<PovTask[]> {
  const [storedTasks, submissions] = await Promise.all([
    readJsonState<PovTask[]>(BLOB_TASKS_PATH, LOCAL_TASKS_FILE),
    readServerSubmissions(),
  ]);
  return mergeTasksWithDefaults(storedTasks, submissions);
}

export type CreateServerTaskInput = Omit<
  PovTask,
  "id" | "completedMinutes" | "escrowCommitment" | "createdAt"
> & {
  id?: string;
  escrowCommitment?: string;
  escrowTxHash?: string;
};

export async function createServerTask(
  taskInput: CreateServerTaskInput
): Promise<PovTask> {
  const taskId = taskInput.id?.trim() || `task_${randomBytes(6).toString("hex")}`;
  const escrowCommitment =
    taskInput.escrowCommitment?.trim() ||
    keccak256(
      toBytes(
        `egoshield:bounty:v1:${taskId}:${taskInput.labAlias}:${taskInput.ratePerMinUsd}:${taskInput.targetMinutes}`
      )
    );
  const escrowTxHash = taskInput.escrowTxHash?.trim();

  const newTask: PovTask = {
    title: taskInput.title,
    category: taskInput.category,
    labAlias: taskInput.labAlias,
    ratePerMinUsd: taskInput.ratePerMinUsd,
    minDurationSec: taskInput.minDurationSec,
    maxDurationSec: taskInput.maxDurationSec,
    targetMinutes: taskInput.targetMinutes,
    description: taskInput.description,
    framingGuidelines: taskInput.framingGuidelines,
    privacyProtocol: normalizePrivacyProtocol(taskInput.privacyProtocol),
    id: taskId,
    completedMinutes: 0,
    escrowCommitment,
    ...(escrowTxHash ? { escrowTxHash } : {}),
    createdAt: new Date().toISOString(),
  };

  const existing = (await readServerTasks()).filter(
    (task) => task.id !== newTask.id
  );
  const updated = [newTask, ...existing];
  await writeJsonState(BLOB_TASKS_PATH, LOCAL_TASKS_FILE, updated);
  return newTask;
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

  const storedTasks = await readJsonState<PovTask[]>(
    BLOB_TASKS_PATH,
    LOCAL_TASKS_FILE
  );
  const recomputedTasks = mergeTasksWithDefaults(storedTasks, updated);
  await writeJsonState(BLOB_TASKS_PATH, LOCAL_TASKS_FILE, recomputedTasks);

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

export async function readServerReceipts(): Promise<SettlementReceipt[]> {
  const stored = await readJsonState<SettlementReceipt[]>(
    BLOB_RECEIPTS_PATH,
    LOCAL_RECEIPTS_FILE
  );
  if (!Array.isArray(stored)) {
    return [];
  }
  return stored
    .map((receipt) => ({
      ...receipt,
      protocol: normalizePrivacyProtocol(receipt.protocol),
    }))
    .sort((a, b) => Date.parse(b.settledAt) - Date.parse(a.settledAt));
}

export async function addServerReceipt(
  receipt: SettlementReceipt
): Promise<SettlementReceipt[]> {
  const normalized: SettlementReceipt = {
    ...receipt,
    protocol: normalizePrivacyProtocol(receipt.protocol),
  };

  const existing = await readServerReceipts();
  const deduped = existing.filter((item) => item.id !== normalized.id);
  const updated = [normalized, ...deduped].sort(
    (a, b) => Date.parse(b.settledAt) - Date.parse(a.settledAt)
  );

  await writeJsonState(BLOB_RECEIPTS_PATH, LOCAL_RECEIPTS_FILE, updated);
  return updated;
}

export async function readServerWithdrawals(): Promise<WithdrawalRecord[]> {
  const stored = await readJsonState<WithdrawalRecord[]>(
    BLOB_WITHDRAWALS_PATH,
    LOCAL_WITHDRAWALS_FILE
  );
  if (!Array.isArray(stored)) {
    return [];
  }
  return [...stored].sort(
    (a, b) => Date.parse(b.withdrawnAt) - Date.parse(a.withdrawnAt)
  );
}

export async function addServerWithdrawal(
  record: WithdrawalRecord
): Promise<WithdrawalRecord[]> {
  const existing = await readServerWithdrawals();
  const deduped = existing.filter((item) => item.id !== record.id);
  const updated = [record, ...deduped].sort(
    (a, b) => Date.parse(b.withdrawnAt) - Date.parse(a.withdrawnAt)
  );

  await writeJsonState(BLOB_WITHDRAWALS_PATH, LOCAL_WITHDRAWALS_FILE, updated);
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
    await putBlobAdaptive(pathname, buffer, "application/octet-stream");
    // Serve private encrypted clips via authenticated server proxy `/api/clips/${safeId}`
    return {
      url: `/api/clips/${safeId}`,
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
    const response = await getBlobResponseAdaptive(pathname);
    if (!response) {
      return null;
    }
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }

  return null;
}
