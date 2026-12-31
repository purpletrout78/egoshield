import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { del, get, put } from "@vercel/blob";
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
  SettlementReceipt,
  SubmissionRecord,
  WithdrawalRecord,
} from "@/types/egoshield";

const BLOB_TASKS_PATH = "egoshield/tasks.json";
const BLOB_SUBMISSIONS_PATH = "egoshield/submissions.json";
const BLOB_RECEIPTS_PATH = "egoshield/receipts.json";
const BLOB_WITHDRAWALS_PATH = "egoshield/withdrawals.json";
const BLOB_WITHDRAWAL_LOCKS_PREFIX = "egoshield/withdrawal-locks";
const BLOB_CLIPS_PREFIX = "egoshield/clips";

const LOCAL_STORE_DIR = "/tmp/egoshield-store";
const LOCAL_TASKS_FILE = path.join(LOCAL_STORE_DIR, "tasks.json");
const LOCAL_SUBMISSIONS_FILE = path.join(LOCAL_STORE_DIR, "submissions.json");
const LOCAL_RECEIPTS_FILE = path.join(LOCAL_STORE_DIR, "receipts.json");
const LOCAL_WITHDRAWALS_FILE = path.join(LOCAL_STORE_DIR, "withdrawals.json");
const LOCAL_WITHDRAWAL_LOCKS_DIR = path.join(LOCAL_STORE_DIR, "withdrawal-locks");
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

export class PrivateBlobConfigurationError extends Error {
  readonly statusCode = 503;

  constructor(message: string) {
    super(message);
    this.name = "PrivateBlobConfigurationError";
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
    if (!result || result.statusCode !== 200 || !result.stream) {
      return null;
    }
    return new Response(result.stream);
  } catch (err: unknown) {
    if (isPrivateBlobAccessMismatchError(err)) {
      throw new PrivateBlobConfigurationError(
        "Private Vercel Blob storage is required. Refusing to downgrade to public storage."
      );
    }
    const msg = err instanceof Error ? err.message.toLowerCase() : "";
    if (
      msg.includes("not found") ||
      msg.includes("404") ||
      msg.includes("does not exist")
    ) {
      return null;
    }
    return null;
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

let withdrawalWriteQueue: Promise<void> = Promise.resolve();

async function withWithdrawalLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = withdrawalWriteQueue;
  let release!: () => void;
  withdrawalWriteQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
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
  return withWithdrawalLock(async () => {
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
    } catch {
      return null;
    }
  }
  try {
    const raw = await fs.readFile(localPath, "utf8");
    return JSON.parse(raw) as WithdrawalLockRecord;
  } catch {
    return null;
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
  withdrawalId: string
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
  return withWithdrawalLock(async () => {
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
      return null;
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
