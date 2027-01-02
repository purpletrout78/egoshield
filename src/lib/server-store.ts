import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  BlobNotFoundError,
  BlobPreconditionFailedError,
  BlobStoreNotFoundError,
  del,
  get,
  put,
} from "@vercel/blob";
import { keccak256, toBytes } from "viem";
import {
  hashPayAddress,
  isValidEcP256PublicJwk,
  stripPrivateJwkFields,
} from "@/lib/auth-signature";
import { EGOSHIELD_GENESIS_ONCHAIN_BOUNTIES } from "@/lib/egoshield-contract";
import { DEFAULT_TASKS } from "@/lib/store";
import type {
  BackendStorageMode,
  PovTask,
  PrivacyProtocol,
  RegisteredLabKeyRecord,
  SettlementReceipt,
  SubmissionRecord,
  WithdrawalRecord,
} from "@/types/egoshield";

const BLOB_TASKS_PATH = "egoshield/tasks.json";
const BLOB_SUBMISSIONS_PATH = "egoshield/submissions.json";
const BLOB_RECEIPTS_PATH = "egoshield/receipts.json";
const BLOB_WITHDRAWALS_PATH = "egoshield/withdrawals.json";
const BLOB_LAB_KEYS_PATH = "egoshield/lab-keys.json";
const BLOB_WITHDRAWAL_LOCKS_PREFIX = "egoshield/withdrawal-locks";
const BLOB_SETTLEMENT_LOCKS_PREFIX = "egoshield/settlement-locks";
const BLOB_QUOTA_PREFIX = "egoshield/quota";
const BLOB_QUOTA_LOCKS_PREFIX = "egoshield/quota-locks";
const BLOB_STATE_LOCKS_PREFIX = "egoshield/state-locks";
const BLOB_CLIPS_PREFIX = "egoshield/clips";

const LOCAL_STORE_DIR = "/tmp/egoshield-store";
const LOCAL_TASKS_FILE = path.join(LOCAL_STORE_DIR, "tasks.json");
const LOCAL_SUBMISSIONS_FILE = path.join(LOCAL_STORE_DIR, "submissions.json");
const LOCAL_RECEIPTS_FILE = path.join(LOCAL_STORE_DIR, "receipts.json");
const LOCAL_WITHDRAWALS_FILE = path.join(LOCAL_STORE_DIR, "withdrawals.json");
const LOCAL_LAB_KEYS_FILE = path.join(LOCAL_STORE_DIR, "lab-keys.json");
const LOCAL_WITHDRAWAL_LOCKS_DIR = path.join(LOCAL_STORE_DIR, "withdrawal-locks");
const LOCAL_SETTLEMENT_LOCKS_DIR = path.join(LOCAL_STORE_DIR, "settlement-locks");
const LOCAL_QUOTA_DIR = path.join(LOCAL_STORE_DIR, "quota");
const LOCAL_QUOTA_LOCKS_DIR = path.join(LOCAL_STORE_DIR, "quota-locks");
const LOCAL_STATE_LOCKS_DIR = path.join(LOCAL_STORE_DIR, "state-locks");
const LOCAL_CLIPS_DIR = path.join(LOCAL_STORE_DIR, "clips");

export const STALE_RESERVED_LOCK_TTL_MS = 5 * 60 * 1000; // 5 minutes pre-broadcast crash window
export const STALE_BROADCAST_LOCK_TTL_MS = 10 * 60 * 1000; // 10 minutes post-broadcast reconcile window
const QUOTA_MUTEX_STALE_MS = 30 * 1000; // 30 seconds stale mutex recovery
const STATE_MUTEX_STALE_MS = 30 * 1000; // 30 seconds stale state mutex recovery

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

export class PrivateBlobConfigurationError extends Error {
  readonly statusCode = 503;

  constructor(message: string) {
    super(message);
    this.name = "PrivateBlobConfigurationError";
  }
}

export class PrivateBlobUnavailableError extends Error {
  readonly statusCode = 503;

  constructor(message: string) {
    super(message);
    this.name = "PrivateBlobUnavailableError";
  }
}

export class DuplicateWithdrawalReceiptError extends Error {
  readonly duplicateReceiptIds: string[];

  constructor(message: string, duplicateReceiptIds: string[] = []) {
    super(message);
    this.name = "DuplicateWithdrawalReceiptError";
    this.duplicateReceiptIds = duplicateReceiptIds;
  }
}

function isPrivateBlobAccessMismatchError(err: unknown): boolean {
  const msg =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("public store") ||
    msg.includes("cannot use private access") ||
    (msg.includes("store") && msg.includes("access") && msg.includes("public"))
  );
}

function isNotFoundBlobError(err: unknown): boolean {
  if (
    err instanceof BlobStoreNotFoundError ||
    (err instanceof Error && err.name === "BlobStoreNotFoundError")
  ) {
    return false;
  }
  if (
    err instanceof BlobNotFoundError ||
    (err instanceof Error && err.name === "BlobNotFoundError")
  ) {
    return true;
  }
  const msg =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("404") ||
    msg.includes("not found") ||
    msg.includes("blob does not exist") ||
    msg.includes("no such")
  );
}

function isPreconditionFailedBlobError(err: unknown): boolean {
  if (
    err instanceof BlobPreconditionFailedError ||
    (err instanceof Error && err.name === "BlobPreconditionFailedError")
  ) {
    return true;
  }
  const msg =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("precondition") ||
    msg.includes("412") ||
    msg.includes("if-match") ||
    msg.includes("ifmatch") ||
    msg.includes("etag")
  );
}

export async function putPrivateBlob(
  pathname: string,
  body: string | Buffer,
  contentType: string,
  cacheControlMaxAge?: number
): Promise<void> {
  try {
    await put(pathname, body, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType,
      ...(cacheControlMaxAge !== undefined ? { cacheControlMaxAge } : {}),
    });
  } catch (err: unknown) {
    if (isPrivateBlobAccessMismatchError(err)) {
      throw new PrivateBlobConfigurationError(
        "Private Vercel Blob storage is required. Refusing to downgrade to public storage."
      );
    }
    throw err;
  }
}

export async function getPrivateBlobResponse(
  pathname: string
): Promise<Response | null> {
  try {
    const result = await get(pathname, { access: "private", useCache: false });
    if (result === null) {
      return null;
    }
    if (result.statusCode !== 200 || !result.stream) {
      throw new PrivateBlobUnavailableError(
        `Private Vercel Blob returned unexpected status ${String(result.statusCode)} for '${pathname}'.`
      );
    }
    return new Response(result.stream);
  } catch (err: unknown) {
    if (
      err instanceof PrivateBlobConfigurationError ||
      err instanceof PrivateBlobUnavailableError
    ) {
      throw err;
    }
    if (isPrivateBlobAccessMismatchError(err)) {
      throw new PrivateBlobConfigurationError(
        "Private Vercel Blob storage is required. Refusing to downgrade to public storage."
      );
    }
    if (isNotFoundBlobError(err)) {
      return null;
    }
    throw new PrivateBlobUnavailableError(
      `Private Vercel Blob read failed for '${pathname}': ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

async function readJsonState<T>(
  blobPathname: string,
  localFilePath: string
): Promise<T | null> {
  if (getStorageMode() === "vercel_blob") {
    const response = await getPrivateBlobResponse(blobPathname);
    if (!response) {
      return null;
    }
    try {
      return (await response.json()) as T;
    } catch (err: unknown) {
      throw new PrivateBlobUnavailableError(
        `Failed to parse JSON state from private blob '${blobPathname}': ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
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
    throw new PrivateBlobUnavailableError(
      `Failed to read local JSON state '${path.basename(localFilePath)}': ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

async function writeJsonState<T>(
  blobPathname: string,
  localFilePath: string,
  data: T
): Promise<void> {
  const jsonString = JSON.stringify(data, null, 2);

  if (getStorageMode() === "vercel_blob") {
    await putPrivateBlob(blobPathname, jsonString, "application/json", 60);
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

  const labKeyId = taskInput.labKeyId?.trim();
  const labAuthPublicKeyJwk = isValidEcP256PublicJwk(
    taskInput.labAuthPublicKeyJwk
  )
    ? stripPrivateJwkFields(taskInput.labAuthPublicKeyJwk)
    : undefined;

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
    ...(labKeyId ? { labKeyId } : {}),
    ...(labAuthPublicKeyJwk ? { labAuthPublicKeyJwk } : {}),
    createdAt: new Date().toISOString(),
  };

  return withStateMutex("tasks", async () => {
    const existing = (await readServerTasks()).filter(
      (task) => task.id !== newTask.id
    );
    const updated = [newTask, ...existing];
    await writeJsonState(BLOB_TASKS_PATH, LOCAL_TASKS_FILE, updated);
    return newTask;
  });
}

export async function addServerSubmission(
  sub: SubmissionRecord
): Promise<SubmissionRecord[]> {
  const updated = await withStateMutex("submissions", async () => {
    const existing = await readServerSubmissions();
    const alreadyExists = existing.some((item) => item.id === sub.id);
    const next = alreadyExists
      ? existing.map((item) => (item.id === sub.id ? sub : item))
      : [sub, ...existing];

    await writeJsonState(BLOB_SUBMISSIONS_PATH, LOCAL_SUBMISSIONS_FILE, next);
    return next;
  });

  // Acquire the tasks mutex sequentially (never nested inside the submissions mutex)
  // and re-read latest submissions so concurrent task/submission updates never race or deadlock.
  await withStateMutex("tasks", async () => {
    const [storedTasks, latestSubmissions] = await Promise.all([
      readJsonState<PovTask[]>(BLOB_TASKS_PATH, LOCAL_TASKS_FILE),
      readServerSubmissions(),
    ]);
    const recomputedTasks = mergeTasksWithDefaults(
      storedTasks,
      latestSubmissions
    );
    await writeJsonState(BLOB_TASKS_PATH, LOCAL_TASKS_FILE, recomputedTasks);
  });

  return updated;
}

export async function markServerSubmissionsSettled(
  submissionIds: string[],
  receiptId: string
): Promise<SubmissionRecord[]> {
  const idSet = new Set(submissionIds);
  return withStateMutex("submissions", async () => {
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
  });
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

  return withStateMutex("receipts", async () => {
    const existing = await readServerReceipts();
    const deduped = existing.filter((item) => item.id !== normalized.id);
    const updated = [normalized, ...deduped].sort(
      (a, b) => Date.parse(b.settledAt) - Date.parse(a.settledAt)
    );

    await writeJsonState(BLOB_RECEIPTS_PATH, LOCAL_RECEIPTS_FILE, updated);
    return updated;
  });
}

async function sanitizeWithdrawalForPersistence(
  record: WithdrawalRecord
): Promise<WithdrawalRecord> {
  const { sourcePayAddress, ...rest } = record;
  const sourcePayAddressHash =
    typeof rest.sourcePayAddressHash === "string" &&
    rest.sourcePayAddressHash.trim().length > 0
      ? rest.sourcePayAddressHash.trim()
      : typeof sourcePayAddress === "string" && sourcePayAddress.trim().length > 0
        ? await hashPayAddress(sourcePayAddress)
        : "";
  return {
    ...rest,
    sourcePayAddressHash,
  };
}

export async function findAuthPublicKeyForPayAddress(
  payAddress: string
): Promise<JsonWebKey | null> {
  const normalized = typeof payAddress === "string" ? payAddress.trim() : "";
  if (!normalized) {
    return null;
  }

  const [submissions, receipts] = await Promise.all([
    readServerSubmissions(),
    readServerReceipts(),
  ]);

  for (const sub of submissions) {
    if (
      typeof sub.contributorPayAddress === "string" &&
      sub.contributorPayAddress.trim() === normalized &&
      isValidEcP256PublicJwk(sub.contributorAuthPublicKeyJwk)
    ) {
      return stripPrivateJwkFields(sub.contributorAuthPublicKeyJwk);
    }
  }

  for (const receipt of receipts) {
    if (
      typeof receipt.recipientPayAddress === "string" &&
      receipt.recipientPayAddress.trim() === normalized &&
      isValidEcP256PublicJwk(receipt.contributorAuthPublicKeyJwk)
    ) {
      return stripPrivateJwkFields(receipt.contributorAuthPublicKeyJwk);
    }
  }

  return null;
}

export async function readServerWithdrawals(): Promise<WithdrawalRecord[]> {
  const stored = await readJsonState<WithdrawalRecord[]>(
    BLOB_WITHDRAWALS_PATH,
    LOCAL_WITHDRAWALS_FILE
  );
  if (!Array.isArray(stored)) {
    return [];
  }
  const sanitized = await Promise.all(
    stored.map((item) => sanitizeWithdrawalForPersistence(item))
  );
  return sanitized.sort(
    (a, b) => Date.parse(b.withdrawnAt) - Date.parse(a.withdrawnAt)
  );
}

export async function getWithdrawnReceiptIdSet(): Promise<Set<string>> {
  const withdrawals = await readServerWithdrawals();
  const ids = new Set<string>();
  for (const w of withdrawals) {
    if (Array.isArray(w.receiptIds)) {
      for (const id of w.receiptIds) {
        if (typeof id === "string" && id.trim().length > 0) {
          ids.add(id.trim());
        }
      }
    }
  }
  return ids;
}

export async function getRecentWithdrawalsStats(
  windowMs: number,
  sourcePayAddressHash?: string
): Promise<{ globalBnb: number; accountCount: number; accountBnb: number }> {
  const withdrawals = await readServerWithdrawals();
  const now = Date.now();
  const targetHash =
    typeof sourcePayAddressHash === "string"
      ? sourcePayAddressHash.trim()
      : "";

  let globalBnb = 0;
  let accountCount = 0;
  let accountBnb = 0;

  for (const w of withdrawals) {
    const ts = Date.parse(w.withdrawnAt);
    if (!Number.isFinite(ts) || now - ts > windowMs) {
      continue;
    }
    const amount =
      typeof w.amountBnb === "number" && Number.isFinite(w.amountBnb)
        ? w.amountBnb
        : 0;
    globalBnb += amount;

    if (targetHash && w.sourcePayAddressHash === targetHash) {
      accountCount += 1;
      accountBnb += amount;
    }
  }

  return {
    globalBnb: Number(globalBnb.toFixed(8)),
    accountCount,
    accountBnb: Number(accountBnb.toFixed(8)),
  };
}

export async function recordServerWithdrawalAtomic(
  record: WithdrawalRecord
): Promise<WithdrawalRecord[]> {
  return withStateMutex("withdrawals", async () => {
    const existing = await readServerWithdrawals();
    const spentIds = new Set<string>();
    for (const w of existing) {
      if (Array.isArray(w.receiptIds)) {
        for (const id of w.receiptIds) {
          if (typeof id === "string" && id.trim().length > 0) {
            spentIds.add(id.trim());
          }
        }
      }
    }

    const requestedIds = Array.isArray(record.receiptIds)
      ? record.receiptIds
          .filter(
            (id): id is string => typeof id === "string" && id.trim().length > 0
          )
          .map((id) => id.trim())
      : [];

    const duplicates = requestedIds.filter((id) => spentIds.has(id));
    if (duplicates.length > 0) {
      throw new DuplicateWithdrawalReceiptError(
        `One or more settlement receipts have already been withdrawn: ${duplicates.join(", ")}`,
        duplicates
      );
    }

    const sanitized = await sanitizeWithdrawalForPersistence({
      ...record,
      receiptIds: Array.from(new Set(requestedIds)),
    });

    const deduped = existing.filter((item) => item.id !== sanitized.id);
    const updated = [sanitized, ...deduped].sort(
      (a, b) => Date.parse(b.withdrawnAt) - Date.parse(a.withdrawnAt)
    );

    await writeJsonState(BLOB_WITHDRAWALS_PATH, LOCAL_WITHDRAWALS_FILE, updated);
    return updated;
  });
}

export type WithdrawalLockState =
  | "reserved"
  | "broadcast_pending"
  | "confirmed";

export interface WithdrawalLockRecord {
  receiptId: string;
  withdrawalId: string;
  withdrawalNullifier?: string;
  state: WithdrawalLockState;
  reservedAt: string;
  updatedAt: string;
  txHash?: string;
}

function getWithdrawalLockPaths(receiptId: string): {
  safeId: string;
  blobPath: string;
  localPath: string;
} {
  const safeId = sanitizeClipId(receiptId);
  return {
    safeId,
    blobPath: `${BLOB_WITHDRAWAL_LOCKS_PREFIX}/${safeId}.json`,
    localPath: path.join(LOCAL_WITHDRAWAL_LOCKS_DIR, `${safeId}.json`),
  };
}

function isBlobAlreadyExistsError(err: unknown): boolean {
  const msg =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("already exists") ||
    msg.includes("allowoverwrite") ||
    msg.includes("409") ||
    msg.includes("conflict")
  );
}

export async function readWithdrawalLock(
  receiptId: string
): Promise<WithdrawalLockRecord | null> {
  const { blobPath, localPath } = getWithdrawalLockPaths(receiptId);
  if (getStorageMode() === "vercel_blob") {
    const response = await getPrivateBlobResponse(blobPath);
    if (!response) return null;
    try {
      return (await response.json()) as WithdrawalLockRecord;
    } catch (err: unknown) {
      throw new PrivateBlobUnavailableError(
        `Corrupted withdrawal lock JSON for '${receiptId}': ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }
  try {
    const raw = await fs.readFile(localPath, "utf8");
    return JSON.parse(raw) as WithdrawalLockRecord;
  } catch (err: unknown) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: string }).code
        : undefined;
    if (code === "ENOENT") {
      return null;
    }
    throw new PrivateBlobUnavailableError(
      `Failed to read local withdrawal lock '${receiptId}': ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

async function createExclusiveWithdrawalLock(
  record: WithdrawalLockRecord
): Promise<boolean> {
  const { blobPath, localPath } = getWithdrawalLockPaths(record.receiptId);
  const payload = JSON.stringify(record, null, 2);

  if (getStorageMode() === "vercel_blob") {
    try {
      await put(blobPath, payload, {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: false,
        contentType: "application/json",
      });
      return true;
    } catch (err: unknown) {
      if (isPrivateBlobAccessMismatchError(err)) {
        throw new PrivateBlobConfigurationError(
          "Private Vercel Blob storage is required. Refusing to downgrade to public storage."
        );
      }
      if (isBlobAlreadyExistsError(err)) {
        return false;
      }
      throw err;
    }
  }

  await ensureDir(LOCAL_WITHDRAWAL_LOCKS_DIR);
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  try {
    handle = await fs.open(localPath, "wx");
    await handle.writeFile(payload, "utf8");
    return true;
  } catch (err: unknown) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: string }).code
        : undefined;
    if (code === "EEXIST") {
      return false;
    }
    throw err;
  } finally {
    if (handle) {
      await handle.close();
    }
  }
}

/**
 * Distributed atomic per-receipt withdrawal reservation across serverless instances.
 * Acquires exclusive locks in deterministic sorted order BEFORE broadcasting any
 * on-chain transaction. Uses Vercel Blob `allowOverwrite: false` (or POSIX O_EXCL `wx`
 * locally) so overlapping concurrent batches like `[R1, R2]` and `[R1]` can never
 * both proceed. On any conflict, releases only locks acquired by this `withdrawalId`.
 */
export async function reserveReceiptsForWithdrawal(
  receiptIds: string[],
  withdrawalId: string,
  withdrawalNullifier?: string
): Promise<
  | { ok: true; reservedIds: string[] }
  | { ok: false; conflictingReceiptId: string }
> {
  const sortedUnique = Array.from(
    new Set(
      receiptIds
        .filter((id) => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim())
    )
  ).sort();

  const acquired: string[] = [];
  const now = new Date().toISOString();

  for (const receiptId of sortedUnique) {
    const created = await createExclusiveWithdrawalLock({
      receiptId,
      withdrawalId,
      ...(withdrawalNullifier ? { withdrawalNullifier } : {}),
      state: "reserved",
      reservedAt: now,
      updatedAt: now,
    });
    if (!created) {
      if (acquired.length > 0) {
        await releaseWithdrawalReservations(acquired, withdrawalId);
      }
      return { ok: false, conflictingReceiptId: receiptId };
    }
    acquired.push(receiptId);
  }

  return { ok: true, reservedIds: acquired };
}

/**
 * Advances reserved receipt locks owned by `withdrawalId` to `"broadcast_pending"`
 * (point of no return immediately before `unshieldPayout` broadcast) or `"confirmed"`.
 */
export async function transitionWithdrawalLocks(
  receiptIds: string[],
  withdrawalId: string,
  nextState: "broadcast_pending" | "confirmed",
  txHash?: string
): Promise<void> {
  const now = new Date().toISOString();
  for (const receiptId of receiptIds) {
    const current = await readWithdrawalLock(receiptId);
    if (!current || current.withdrawalId !== withdrawalId) {
      continue;
    }
    const updated: WithdrawalLockRecord = {
      ...current,
      state: nextState,
      updatedAt: now,
      ...(txHash ? { txHash } : {}),
    };
    const { blobPath, localPath } = getWithdrawalLockPaths(receiptId);
    const payload = JSON.stringify(updated, null, 2);
    if (getStorageMode() === "vercel_blob") {
      await putPrivateBlob(blobPath, payload, "application/json");
    } else {
      await writeLocalAtomic(localPath, payload);
    }
  }
}

/**
 * Releases pre-broadcast `"reserved"` locks owned by `withdrawalId` when validation
 * or pre-flight RPC checks fail before transaction submission.
 * NEVER releases `"broadcast_pending"` or `"confirmed"` locks (fail-closed against
 * indeterminate broadcast double-spend).
 */
export async function releaseWithdrawalReservations(
  receiptIds: string[],
  withdrawalId: string
): Promise<void> {
  for (const receiptId of receiptIds) {
    try {
      const current = await readWithdrawalLock(receiptId);
      if (
        !current ||
        current.withdrawalId !== withdrawalId ||
        current.state !== "reserved"
      ) {
        continue;
      }
      const { blobPath, localPath } = getWithdrawalLockPaths(receiptId);
      if (getStorageMode() === "vercel_blob") {
        await del(blobPath);
      } else {
        await fs.unlink(localPath).catch(() => {});
      }
    } catch {
      // Best-effort cleanup of pre-broadcast locks only
    }
  }
}

export async function addServerWithdrawal(
  record: WithdrawalRecord
): Promise<WithdrawalRecord[]> {
  return withStateMutex("withdrawals", async () => {
    const sanitized = await sanitizeWithdrawalForPersistence(record);
    const existing = await readServerWithdrawals();
    const deduped = existing.filter((item) => item.id !== sanitized.id);
    const updated = [sanitized, ...deduped].sort(
      (a, b) => Date.parse(b.withdrawnAt) - Date.parse(a.withdrawnAt)
    );

    await writeJsonState(BLOB_WITHDRAWALS_PATH, LOCAL_WITHDRAWALS_FILE, updated);
    return updated;
  });
}

// ---------------------------------------------------------------------------
// Multi-Lab Public-Key Registry (Zero Private Keys in Repository)
// ---------------------------------------------------------------------------

export async function readRegisteredLabKeys(): Promise<RegisteredLabKeyRecord[]> {
  const stored = await readJsonState<RegisteredLabKeyRecord[]>(
    BLOB_LAB_KEYS_PATH,
    LOCAL_LAB_KEYS_FILE
  );
  if (!Array.isArray(stored)) {
    return [];
  }
  return stored
    .filter(
      (item) =>
        item &&
        typeof item.labKeyId === "string" &&
        isValidEcP256PublicJwk(item.publicKeyJwk)
    )
    .map((item) => ({
      ...item,
      publicKeyJwk: stripPrivateJwkFields(item.publicKeyJwk),
    }));
}

export async function findRegisteredLabKey(
  labKeyId: string
): Promise<RegisteredLabKeyRecord | null> {
  const normalized = typeof labKeyId === "string" ? labKeyId.trim() : "";
  if (!normalized) return null;
  const keys = await readRegisteredLabKeys();
  return keys.find((k) => k.labKeyId === normalized) ?? null;
}

export async function registerServerLabKey(
  record: RegisteredLabKeyRecord
): Promise<
  | { ok: true; record: RegisteredLabKeyRecord; existed: boolean }
  | { ok: false; reason: "invalid_public_key" | "hijack_conflict" }
> {
  if (!isValidEcP256PublicJwk(record.publicKeyJwk)) {
    return { ok: false, reason: "invalid_public_key" };
  }

  return withStateMutex("lab-keys", async () => {
    const existingList = await readRegisteredLabKeys();
    const cleanPublicJwk = stripPrivateJwkFields(record.publicKeyJwk);
    const existing = existingList.find((k) => k.labKeyId === record.labKeyId);

    if (existing) {
      const sameKey =
        existing.publicKeyJwk.x === cleanPublicJwk.x &&
        existing.publicKeyJwk.y === cleanPublicJwk.y;
      if (!sameKey) {
        return { ok: false, reason: "hijack_conflict" };
      }
      return { ok: true, record: existing, existed: true };
    }

    const cleanRecord: RegisteredLabKeyRecord = {
      labKeyId: record.labKeyId.trim(),
      labAlias: record.labAlias.trim(),
      publicKeyJwk: cleanPublicJwk,
      registeredAt: record.registeredAt || new Date().toISOString(),
      mode: record.mode,
    };

    const updated = [cleanRecord, ...existingList];
    await writeJsonState(BLOB_LAB_KEYS_PATH, LOCAL_LAB_KEYS_FILE, updated);
    return { ok: true, record: cleanRecord, existed: false };
  });
}

// ---------------------------------------------------------------------------
// Durable Cross-Instance Per-Submission Settlement Locks
// State Machine: approving -> broadcast_pending -> settled
// ---------------------------------------------------------------------------

export type SettlementLockState =
  | "approving"
  | "broadcast_pending"
  | "settled";

export interface SettlementLockRecord {
  submissionId: string;
  settlementId: string;
  nullifierHash: string;
  state: SettlementLockState;
  reservedAt: string;
  updatedAt: string;
  txHash?: string;
}

function getSettlementLockPaths(submissionId: string): {
  safeId: string;
  blobPath: string;
  localPath: string;
} {
  const safeId = sanitizeClipId(submissionId);
  return {
    safeId,
    blobPath: `${BLOB_SETTLEMENT_LOCKS_PREFIX}/${safeId}.json`,
    localPath: path.join(LOCAL_SETTLEMENT_LOCKS_DIR, `${safeId}.json`),
  };
}

export async function readSettlementLock(
  submissionId: string
): Promise<SettlementLockRecord | null> {
  const { blobPath, localPath } = getSettlementLockPaths(submissionId);
  if (getStorageMode() === "vercel_blob") {
    const response = await getPrivateBlobResponse(blobPath);
    if (!response) return null;
    try {
      return (await response.json()) as SettlementLockRecord;
    } catch (err: unknown) {
      throw new PrivateBlobUnavailableError(
        `Corrupted settlement lock JSON for '${submissionId}': ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }
  try {
    const raw = await fs.readFile(localPath, "utf8");
    return JSON.parse(raw) as SettlementLockRecord;
  } catch (err: unknown) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: string }).code
        : undefined;
    if (code === "ENOENT") {
      return null;
    }
    throw new PrivateBlobUnavailableError(
      `Failed to read local settlement lock '${submissionId}': ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

async function createExclusiveSettlementLock(
  record: SettlementLockRecord
): Promise<boolean> {
  const { blobPath, localPath } = getSettlementLockPaths(record.submissionId);
  const payload = JSON.stringify(record, null, 2);

  if (getStorageMode() === "vercel_blob") {
    try {
      await put(blobPath, payload, {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: false,
        contentType: "application/json",
      });
      return true;
    } catch (err: unknown) {
      if (isPrivateBlobAccessMismatchError(err)) {
        throw new PrivateBlobConfigurationError(
          "Private Vercel Blob storage is required. Refusing to downgrade to public storage."
        );
      }
      if (isBlobAlreadyExistsError(err)) {
        return false;
      }
      throw err;
    }
  }

  await ensureDir(LOCAL_SETTLEMENT_LOCKS_DIR);
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  try {
    handle = await fs.open(localPath, "wx");
    await handle.writeFile(payload, "utf8");
    return true;
  } catch (err: unknown) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: string }).code
        : undefined;
    if (code === "EEXIST") {
      return false;
    }
    throw err;
  } finally {
    if (handle) {
      await handle.close();
    }
  }
}

export async function reserveSubmissionsForSettlement(
  submissionIds: string[],
  settlementId: string,
  nullifierHash: string
): Promise<
  | { ok: true; reservedIds: string[] }
  | { ok: false; conflictingSubmissionId: string }
> {
  const sortedUnique = Array.from(
    new Set(
      submissionIds
        .filter((id) => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim())
    )
  ).sort();

  const acquired: string[] = [];
  const now = new Date().toISOString();

  for (const submissionId of sortedUnique) {
    const created = await createExclusiveSettlementLock({
      submissionId,
      settlementId,
      nullifierHash,
      state: "approving",
      reservedAt: now,
      updatedAt: now,
    });
    if (!created) {
      if (acquired.length > 0) {
        await releaseSettlementReservations(acquired, settlementId);
      }
      return { ok: false, conflictingSubmissionId: submissionId };
    }
    acquired.push(submissionId);
  }

  return { ok: true, reservedIds: acquired };
}

export async function transitionSettlementLocks(
  submissionIds: string[],
  settlementId: string,
  nextState: "broadcast_pending" | "settled",
  txHash?: string
): Promise<void> {
  const now = new Date().toISOString();
  for (const submissionId of submissionIds) {
    const current = await readSettlementLock(submissionId);
    if (!current || current.settlementId !== settlementId) {
      continue;
    }
    const updated: SettlementLockRecord = {
      ...current,
      state: nextState,
      updatedAt: now,
      ...(txHash ? { txHash } : {}),
    };
    const { blobPath, localPath } = getSettlementLockPaths(submissionId);
    const payload = JSON.stringify(updated, null, 2);
    if (getStorageMode() === "vercel_blob") {
      await putPrivateBlob(blobPath, payload, "application/json");
    } else {
      await writeLocalAtomic(localPath, payload);
    }
  }
}

export async function releaseSettlementReservations(
  submissionIds: string[],
  settlementId: string
): Promise<void> {
  for (const submissionId of submissionIds) {
    try {
      const current = await readSettlementLock(submissionId);
      if (
        !current ||
        current.settlementId !== settlementId ||
        current.state !== "approving"
      ) {
        continue;
      }
      const { blobPath, localPath } = getSettlementLockPaths(submissionId);
      if (getStorageMode() === "vercel_blob") {
        await del(blobPath);
      } else {
        await fs.unlink(localPath).catch(() => {});
      }
    } catch {
      // Best-effort cleanup of pre-broadcast locks only
    }
  }
}

// ---------------------------------------------------------------------------
// Safe Fail-Closed Abandoned Reservation Reconciliation
// ---------------------------------------------------------------------------

export type LockReconciliationAction =
  | "not_found"
  | "already_finalized"
  | "still_active"
  | "promoted_finalized"
  | "released_abandoned"
  | "released_confirmed_revert"
  | "kept_locked_indeterminate"
  | "rpc_unavailable_kept_locked";

async function deleteLockFile(blobPath: string, localPath: string): Promise<void> {
  if (getStorageMode() === "vercel_blob") {
    await del(blobPath);
  } else {
    await fs.unlink(localPath).catch(() => {});
  }
}

export async function reconcileAbandonedWithdrawalLock(params: {
  receiptId: string;
  checkOnChainUsed: (withdrawalNullifier: string) => Promise<boolean>;
  getTxReceiptStatus?: (
    txHash: string
  ) => Promise<"success" | "reverted" | "not_found">;
  nowMs?: number;
  reservedTtlMs?: number;
  broadcastTtlMs?: number;
}): Promise<{
  action: LockReconciliationAction;
  lock: WithdrawalLockRecord | null;
}> {
  const lock = await readWithdrawalLock(params.receiptId);
  if (!lock) {
    return { action: "not_found", lock: null };
  }
  if (lock.state === "confirmed") {
    return { action: "already_finalized", lock };
  }

  const nowMs = params.nowMs ?? Date.now();
  const updatedMs = Date.parse(lock.updatedAt || lock.reservedAt);
  const ageMs = Number.isFinite(updatedMs) ? nowMs - updatedMs : 0;
  const ttlMs =
    lock.state === "reserved"
      ? (params.reservedTtlMs ?? STALE_RESERVED_LOCK_TTL_MS)
      : (params.broadcastTtlMs ?? STALE_BROADCAST_LOCK_TTL_MS);

  if (ageMs < ttlMs) {
    return { action: "still_active", lock };
  }

  if (!lock.withdrawalNullifier) {
    return { action: "kept_locked_indeterminate", lock };
  }

  let usedOnChain: boolean;
  try {
    usedOnChain = await params.checkOnChainUsed(lock.withdrawalNullifier);
  } catch {
    return { action: "rpc_unavailable_kept_locked", lock };
  }

  if (usedOnChain) {
    await transitionWithdrawalLocks(
      [lock.receiptId],
      lock.withdrawalId,
      "confirmed",
      lock.txHash
    );
    const updated = await readWithdrawalLock(lock.receiptId);
    return { action: "promoted_finalized", lock: updated };
  }

  const { blobPath, localPath } = getWithdrawalLockPaths(lock.receiptId);

  if (lock.state === "reserved") {
    await deleteLockFile(blobPath, localPath);
    return { action: "released_abandoned", lock: null };
  }

  // broadcast_pending: ONLY release if on-chain receipt explicitly confirms revert
  if (lock.txHash && params.getTxReceiptStatus) {
    try {
      const receiptStatus = await params.getTxReceiptStatus(lock.txHash);
      if (receiptStatus === "reverted") {
        await deleteLockFile(blobPath, localPath);
        return { action: "released_confirmed_revert", lock: null };
      }
    } catch {
      return { action: "rpc_unavailable_kept_locked", lock };
    }
  }

  return { action: "kept_locked_indeterminate", lock };
}

export async function reconcileAbandonedSettlementLock(params: {
  submissionId: string;
  checkOnChainUsed: (nullifierHash: string) => Promise<boolean>;
  getTxReceiptStatus?: (
    txHash: string
  ) => Promise<"success" | "reverted" | "not_found">;
  nowMs?: number;
  approvingTtlMs?: number;
  broadcastTtlMs?: number;
}): Promise<{
  action: LockReconciliationAction;
  lock: SettlementLockRecord | null;
}> {
  const lock = await readSettlementLock(params.submissionId);
  if (!lock) {
    return { action: "not_found", lock: null };
  }
  if (lock.state === "settled") {
    return { action: "already_finalized", lock };
  }

  const nowMs = params.nowMs ?? Date.now();
  const updatedMs = Date.parse(lock.updatedAt || lock.reservedAt);
  const ageMs = Number.isFinite(updatedMs) ? nowMs - updatedMs : 0;
  const ttlMs =
    lock.state === "approving"
      ? (params.approvingTtlMs ?? STALE_RESERVED_LOCK_TTL_MS)
      : (params.broadcastTtlMs ?? STALE_BROADCAST_LOCK_TTL_MS);

  if (ageMs < ttlMs) {
    return { action: "still_active", lock };
  }

  if (!lock.nullifierHash) {
    return { action: "kept_locked_indeterminate", lock };
  }

  let usedOnChain: boolean;
  try {
    usedOnChain = await params.checkOnChainUsed(lock.nullifierHash);
  } catch {
    return { action: "rpc_unavailable_kept_locked", lock };
  }

  if (usedOnChain) {
    await transitionSettlementLocks(
      [lock.submissionId],
      lock.settlementId,
      "settled",
      lock.txHash
    );
    const updated = await readSettlementLock(lock.submissionId);
    return { action: "promoted_finalized", lock: updated };
  }

  const { blobPath, localPath } = getSettlementLockPaths(lock.submissionId);

  if (lock.state === "approving") {
    await deleteLockFile(blobPath, localPath);
    return { action: "released_abandoned", lock: null };
  }

  if (lock.txHash && params.getTxReceiptStatus) {
    try {
      const receiptStatus = await params.getTxReceiptStatus(lock.txHash);
      if (receiptStatus === "reverted") {
        await deleteLockFile(blobPath, localPath);
        return { action: "released_confirmed_revert", lock: null };
      }
    } catch {
      return { action: "rpc_unavailable_kept_locked", lock };
    }
  }

  return { action: "kept_locked_indeterminate", lock };
}

// ---------------------------------------------------------------------------
// Atomic Cross-Instance Daily Withdrawal Quota Ledger
// ---------------------------------------------------------------------------

interface DailyQuotaEntry {
  withdrawalId: string;
  sourcePayAddressHash: string;
  amountBnb: number;
  state: "reserved" | "confirmed";
  reservedAt: string;
}

interface DailyQuotaDocument {
  dateKey: string;
  entries: DailyQuotaEntry[];
}

export function getUtcDateKey(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function getQuotaPaths(dateKey: string): {
  docBlobPath: string;
  docLocalPath: string;
  lockBlobPath: string;
  lockLocalPath: string;
} {
  const safeKey = sanitizeClipId(dateKey);
  return {
    docBlobPath: `${BLOB_QUOTA_PREFIX}/${safeKey}.json`,
    docLocalPath: path.join(LOCAL_QUOTA_DIR, `${safeKey}.json`),
    lockBlobPath: `${BLOB_QUOTA_LOCKS_PREFIX}/${safeKey}.lock.json`,
    lockLocalPath: path.join(LOCAL_QUOTA_LOCKS_DIR, `${safeKey}.lock.json`),
  };
}

export async function readDistributedMutex(
  blobPath: string,
  localPath: string
): Promise<{ ownerToken: string; acquiredAt: string; etag?: string } | null> {
  if (getStorageMode() === "vercel_blob") {
    try {
      const result = await get(blobPath, {
        access: "private",
        useCache: false,
      });
      if (!result || result.statusCode !== 200 || !result.stream) {
        return null;
      }
      const parsed = (await new Response(result.stream).json()) as {
        ownerToken?: unknown;
        acquiredAt?: unknown;
      };
      if (
        typeof parsed?.ownerToken !== "string" ||
        typeof parsed?.acquiredAt !== "string"
      ) {
        return null;
      }
      return {
        ownerToken: parsed.ownerToken,
        acquiredAt: parsed.acquiredAt,
        etag: result.blob.etag,
      };
    } catch (err: unknown) {
      if (isPrivateBlobAccessMismatchError(err)) {
        throw new PrivateBlobConfigurationError(
          "Private Vercel Blob storage is required. Refusing to downgrade to public storage."
        );
      }
      if (isNotFoundBlobError(err) || err instanceof SyntaxError) {
        return null;
      }
      throw new PrivateBlobUnavailableError(
        `Private Vercel Blob mutex read failed for '${blobPath}': ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  try {
    const raw = await fs.readFile(localPath, "utf8");
    const parsed = JSON.parse(raw) as {
      ownerToken?: unknown;
      acquiredAt?: unknown;
    };
    if (
      typeof parsed?.ownerToken !== "string" ||
      typeof parsed?.acquiredAt !== "string"
    ) {
      return null;
    }
    return {
      ownerToken: parsed.ownerToken,
      acquiredAt: parsed.acquiredAt,
    };
  } catch (err: unknown) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: string }).code
        : undefined;
    if (code === "ENOENT" || err instanceof SyntaxError) {
      return null;
    }
    throw new PrivateBlobUnavailableError(
      `Failed to read local mutex '${path.basename(localPath)}': ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

export async function tryAcquireDistributedMutex(
  blobPath: string,
  localPath: string,
  ownerToken: string
): Promise<boolean> {
  const payload = JSON.stringify({
    ownerToken,
    acquiredAt: new Date().toISOString(),
  });

  if (getStorageMode() === "vercel_blob") {
    try {
      await put(blobPath, payload, {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: false,
        contentType: "application/json",
      });
      return true;
    } catch (err: unknown) {
      if (isPrivateBlobAccessMismatchError(err)) {
        throw new PrivateBlobConfigurationError(
          "Private Vercel Blob storage is required. Refusing to downgrade to public storage."
        );
      }
      if (isBlobAlreadyExistsError(err)) {
        return false;
      }
      throw err;
    }
  }

  await ensureDir(path.dirname(localPath));
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  try {
    handle = await fs.open(localPath, "wx");
    await handle.writeFile(payload, "utf8");
    return true;
  } catch (err: unknown) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: string }).code
        : undefined;
    if (code === "EEXIST") {
      return false;
    }
    throw err;
  } finally {
    if (handle) {
      await handle.close();
    }
  }
}

export async function releaseDistributedMutexIfOwner(
  blobPath: string,
  localPath: string,
  expectedOwnerToken: string
): Promise<boolean> {
  const current = await readDistributedMutex(blobPath, localPath);
  if (!current || current.ownerToken !== expectedOwnerToken) {
    return false;
  }

  if (getStorageMode() === "vercel_blob") {
    try {
      await del(blobPath, current.etag ? { ifMatch: current.etag } : undefined);
      return true;
    } catch (err: unknown) {
      if (isPrivateBlobAccessMismatchError(err)) {
        throw new PrivateBlobConfigurationError(
          "Private Vercel Blob storage is required. Refusing to downgrade to public storage."
        );
      }
      if (
        isPreconditionFailedBlobError(err) ||
        isNotFoundBlobError(err)
      ) {
        return false;
      }
      throw new PrivateBlobUnavailableError(
        `Private Vercel Blob mutex release failed for '${blobPath}': ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  const verified = await readDistributedMutex(blobPath, localPath);
  if (!verified || verified.ownerToken !== expectedOwnerToken) {
    return false;
  }
  try {
    await fs.unlink(localPath);
    return true;
  } catch (err: unknown) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: string }).code
        : undefined;
    if (code === "ENOENT") {
      return false;
    }
    throw err;
  }
}

export async function maybeClearStaleMutex(
  blobPath: string,
  localPath: string,
  staleMs = QUOTA_MUTEX_STALE_MS
): Promise<boolean> {
  try {
    const current = await readDistributedMutex(blobPath, localPath);
    if (!current) {
      return false;
    }
    const ts = Date.parse(current.acquiredAt);
    if (!Number.isFinite(ts) || Date.now() - ts <= staleMs) {
      return false;
    }

    if (getStorageMode() === "vercel_blob") {
      try {
        await del(
          blobPath,
          current.etag ? { ifMatch: current.etag } : undefined
        );
        return true;
      } catch (err: unknown) {
        if (isPrivateBlobAccessMismatchError(err)) {
          throw new PrivateBlobConfigurationError(
            "Private Vercel Blob storage is required. Refusing to downgrade to public storage."
          );
        }
        if (
          isPreconditionFailedBlobError(err) ||
          isNotFoundBlobError(err)
        ) {
          return false;
        }
        return false;
      }
    }

    const verified = await readDistributedMutex(blobPath, localPath);
    if (!verified || verified.ownerToken !== current.ownerToken) {
      return false;
    }
    const verifiedTs = Date.parse(verified.acquiredAt);
    if (!Number.isFinite(verifiedTs) || Date.now() - verifiedTs <= staleMs) {
      return false;
    }
    try {
      await fs.unlink(localPath);
      return true;
    } catch {
      return false;
    }
  } catch (err: unknown) {
    if (err instanceof PrivateBlobConfigurationError) {
      throw err;
    }
    return false;
  }
}

function getStateLockPaths(collectionName: string): {
  lockBlobPath: string;
  lockLocalPath: string;
} {
  const safeCollection = sanitizeClipId(collectionName);
  return {
    lockBlobPath: `${BLOB_STATE_LOCKS_PREFIX}/${safeCollection}.lock.json`,
    lockLocalPath: path.join(LOCAL_STATE_LOCKS_DIR, `${safeCollection}.lock.json`),
  };
}

/**
 * Cross-instance distributed mutex for shared JSON state collections
 * (`tasks`, `submissions`, `receipts`, `withdrawals`, `lab-keys`).
 * Uses exclusive lock creation (`allowOverwrite: false` in Private Vercel Blob
 * / POSIX `O_EXCL` `wx` locally) with bounded jittered retries, owner-token +
 * ETag (`ifMatch`) conditional release, and stale-lock recovery so concurrent
 * serverless instances never suffer lost updates or delete a newer owner's lock.
 */
export async function withStateMutex<T>(
  collectionName: string,
  fn: () => Promise<T>
): Promise<T> {
  const { lockBlobPath, lockLocalPath } = getStateLockPaths(collectionName);
  const ownerToken = `st_${randomBytes(6).toString("hex")}`;
  let acquired = false;

  for (let attempt = 0; attempt < 80; attempt += 1) {
    acquired = await tryAcquireDistributedMutex(
      lockBlobPath,
      lockLocalPath,
      ownerToken
    );
    if (acquired) break;
    if (attempt > 0 && attempt % 10 === 0) {
      await maybeClearStaleMutex(
        lockBlobPath,
        lockLocalPath,
        STATE_MUTEX_STALE_MS
      );
    }
    const baseDelayMs = Math.min(8 + attempt * 2, 40);
    const jitterMs = baseDelayMs + Math.floor(Math.random() * 20);
    await new Promise((resolve) => setTimeout(resolve, jitterMs));
  }

  if (!acquired) {
    throw new Error(
      `Shared state collection "${collectionName}" is temporarily busy. Please retry shortly.`
    );
  }

  try {
    return await fn();
  } finally {
    await releaseDistributedMutexIfOwner(
      lockBlobPath,
      lockLocalPath,
      ownerToken
    ).catch(() => false);
  }
}

async function withDailyQuotaMutex<T>(
  dateKey: string,
  fn: () => Promise<T>
): Promise<T> {
  const { lockBlobPath, lockLocalPath } = getQuotaPaths(dateKey);
  const ownerToken = `q_${randomBytes(6).toString("hex")}`;
  let acquired = false;

  for (let attempt = 0; attempt < 40; attempt += 1) {
    acquired = await tryAcquireDistributedMutex(
      lockBlobPath,
      lockLocalPath,
      ownerToken
    );
    if (acquired) break;
    if (attempt > 0 && attempt % 10 === 0) {
      await maybeClearStaleMutex(lockBlobPath, lockLocalPath);
    }
    const jitterMs = 8 + Math.floor(Math.random() * 18);
    await new Promise((resolve) => setTimeout(resolve, jitterMs));
  }

  if (!acquired) {
    throw new Error(
      "Daily withdrawal quota ledger is temporarily busy. Please retry shortly."
    );
  }

  try {
    return await fn();
  } finally {
    await releaseDistributedMutexIfOwner(
      lockBlobPath,
      lockLocalPath,
      ownerToken
    ).catch(() => false);
  }
}

async function readDailyQuotaDoc(dateKey: string): Promise<DailyQuotaDocument> {
  const { docBlobPath, docLocalPath } = getQuotaPaths(dateKey);
  const stored = await readJsonState<DailyQuotaDocument>(
    docBlobPath,
    docLocalPath
  );
  if (!stored || !Array.isArray(stored.entries)) {
    return { dateKey, entries: [] };
  }
  return {
    dateKey: stored.dateKey || dateKey,
    entries: stored.entries,
  };
}

async function writeDailyQuotaDoc(doc: DailyQuotaDocument): Promise<void> {
  const { docBlobPath, docLocalPath } = getQuotaPaths(doc.dateKey);
  await writeJsonState(docBlobPath, docLocalPath, doc);
}

/**
 * Atomically checks AND reserves daily per-account and global tBNB withdrawal quota
 * across concurrent serverless instances, preventing parallel requests from slipping
 * past daily pool limits.
 */
export async function reserveDailyWithdrawalQuota(params: {
  withdrawalId: string;
  sourcePayAddressHash: string;
  amountBnb: number;
  maxAccountCount: number;
  maxAccountBnb: number;
  maxGlobalBnb: number;
  baselineStats?: {
    globalBnb: number;
    accountCount: number;
    accountBnb: number;
  };
  dateKey?: string;
}): Promise<
  | { ok: true; dateKey: string }
  | { ok: false; reason: "account_count_cap" | "account_bnb_cap" | "global_bnb_cap" }
> {
  const dateKey = params.dateKey ?? getUtcDateKey();
  return withDailyQuotaMutex(dateKey, async () => {
    const doc = await readDailyQuotaDoc(dateKey);

    let ledgerGlobalBnb = 0;
    let ledgerAccountCount = 0;
    let ledgerAccountBnb = 0;

    for (const entry of doc.entries) {
      if (entry.withdrawalId === params.withdrawalId) {
        return { ok: true, dateKey };
      }
      ledgerGlobalBnb += entry.amountBnb;
      if (entry.sourcePayAddressHash === params.sourcePayAddressHash) {
        ledgerAccountCount += 1;
        ledgerAccountBnb += entry.amountBnb;
      }
    }

    const base = params.baselineStats;
    const effectiveAccountCount = Math.max(
      ledgerAccountCount,
      base?.accountCount ?? 0
    );
    const effectiveAccountBnb = Math.max(
      ledgerAccountBnb,
      base?.accountBnb ?? 0
    );
    const effectiveGlobalBnb = Math.max(
      ledgerGlobalBnb,
      base?.globalBnb ?? 0
    );

    if (effectiveAccountCount + 1 > params.maxAccountCount) {
      return { ok: false, reason: "account_count_cap" };
    }
    if (effectiveAccountBnb + params.amountBnb > params.maxAccountBnb + 1e-9) {
      return { ok: false, reason: "account_bnb_cap" };
    }
    if (effectiveGlobalBnb + params.amountBnb > params.maxGlobalBnb + 1e-9) {
      return { ok: false, reason: "global_bnb_cap" };
    }

    doc.entries.push({
      withdrawalId: params.withdrawalId,
      sourcePayAddressHash: params.sourcePayAddressHash,
      amountBnb: Number(params.amountBnb.toFixed(8)),
      state: "reserved",
      reservedAt: new Date().toISOString(),
    });
    await writeDailyQuotaDoc(doc);
    return { ok: true, dateKey };
  });
}

export async function confirmDailyWithdrawalQuota(
  withdrawalId: string,
  dateKey = getUtcDateKey()
): Promise<void> {
  await withDailyQuotaMutex(dateKey, async () => {
    const doc = await readDailyQuotaDoc(dateKey);
    let changed = false;
    for (const entry of doc.entries) {
      if (entry.withdrawalId === withdrawalId && entry.state !== "confirmed") {
        entry.state = "confirmed";
        changed = true;
      }
    }
    if (changed) {
      await writeDailyQuotaDoc(doc);
    }
  });
}

export async function releaseDailyWithdrawalQuota(
  withdrawalId: string,
  dateKey = getUtcDateKey()
): Promise<void> {
  try {
    await withDailyQuotaMutex(dateKey, async () => {
      const doc = await readDailyQuotaDoc(dateKey);
      const nextEntries = doc.entries.filter(
        (entry) =>
          !(entry.withdrawalId === withdrawalId && entry.state === "reserved")
      );
      if (nextEntries.length !== doc.entries.length) {
        await writeDailyQuotaDoc({ ...doc, entries: nextEntries });
      }
    });
  } catch {
    // Best-effort cleanup of pre-broadcast quota reservations only
  }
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
    await putPrivateBlob(pathname, buffer, "application/octet-stream");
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
      throw new PrivateBlobUnavailableError(
        `Failed to read local encrypted clip '${safeId}': ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  if (getStorageMode() === "vercel_blob") {
    const pathname = `${BLOB_CLIPS_PREFIX}/${safeId}.enc`;
    const response = await getPrivateBlobResponse(pathname);
    if (!response) {
      return null;
    }
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }

  return null;
}
