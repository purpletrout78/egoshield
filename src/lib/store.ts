import {
  buildReadWithdrawalsAuthMessage,
  signCanonicalPayload,
} from "@/lib/auth-signature";
import {
  EGOSHIELD_GENESIS_ONCHAIN_BOUNTIES,
  EGOSHIELD_POOL_ADDRESS,
  EGOSHIELD_POOL_CHAIN_ID,
  EGOSHIELD_POOL_DEPLOY_TX,
} from "@/lib/egoshield-contract";
import { randomHex } from "@/lib/crypto";
import type {
  BackendStorageMode,
  OnChainPoolStats,
  OnChainSettlementEntry,
  PovTask,
  PrivacyProtocol,
  SettlementReceipt,
  ShieldedKeyring,
  SubmissionRecord,
  WithdrawalRecord,
} from "@/types/egoshield";

export const BNB_USD_RATE = 620;

const STORAGE_KEYS = {
  tasks: "egoshield_tasks_v2",
  submissions: "egoshield_submissions_v1",
  keyring: "egoshield_keyring_v1",
  receipts: "egoshield_receipts_v1",
  withdrawals: "egoshield_withdrawals_v1",
} as const;

const LEGACY_MOCK_TASK_IDS: ReadonlySet<string> = new Set([
  "task_groceries_03",
  "task_cables_05",
  "task_coffee_06",
]);

export const DEFAULT_TASKS: PovTask[] = [
  {
    id: "task_laundry_01",
    title: "Folding Mixed Laundry",
    category: "Laundry",
    labAlias: "Confidential Lab #04",
    ratePerMinUsd: 0.55,
    minDurationSec: 30,
    maxDurationSec: 300,
    targetMinutes: 120,
    completedMinutes: 0,
    description:
      "Record chest- or head-mounted egocentric footage of picking, smoothing, and folding everyday garments (t-shirts, towels, and socks) on a flat surface for bimanual deformable-object manipulation training.",
    framingGuidelines: [
      "Keep both hands and the garment surface inside the center 70% of the frame.",
      "Avoid mirrors, reflective screens, or family photos in the background.",
      "Maintain steady overhead or natural daylight without harsh backlight.",
    ],
    privacyProtocol: "Nym + AnomaPay",
    escrowCommitment:
      EGOSHIELD_GENESIS_ONCHAIN_BOUNTIES["task_laundry_01"].commitment,
    escrowTxHash:
      EGOSHIELD_GENESIS_ONCHAIN_BOUNTIES["task_laundry_01"].escrowTxHash,
    createdAt: "2026-03-10T14:00:00.000Z",
  },
  {
    id: "task_dishwashing_02",
    title: "Dishwashing & Sink Prep",
    category: "Cleaning",
    labAlias: "Confidential Lab #09",
    ratePerMinUsd: 0.62,
    minDurationSec: 30,
    maxDurationSec: 240,
    targetMinutes: 90,
    completedMinutes: 0,
    description:
      "Capture first-person hand trajectories while rinsing plates, applying soap, scrubbing utensils, and placing clean dishes into a drying rack for wet-grasp robotics datasets.",
    framingGuidelines: [
      "Angle camera downward ~40 degrees so sink basin and both wrists stay visible.",
      "Keep faucets, sponge, and drying rack within view during transfers.",
      "Ensure audio stripping is active; running water noise is automatically removed.",
    ],
    privacyProtocol: "Nym + AnomaPay",
    escrowCommitment:
      EGOSHIELD_GENESIS_ONCHAIN_BOUNTIES["task_dishwashing_02"].commitment,
    escrowTxHash:
      EGOSHIELD_GENESIS_ONCHAIN_BOUNTIES["task_dishwashing_02"].escrowTxHash,
    createdAt: "2026-03-11T09:30:00.000Z",
  },
  {
    id: "task_workbench_04",
    title: "Hand-Tool Workbench Assembly",
    category: "Workshop",
    labAlias: "Confidential Lab #11",
    ratePerMinUsd: 0.75,
    minDurationSec: 45,
    maxDurationSec: 300,
    targetMinutes: 80,
    completedMinutes: 0,
    description:
      "Demonstrate fine-motor tool manipulation: fastening bolts with a hex key or screwdriver, organizing hardware trays, and aligning brackets on a home workbench.",
    framingGuidelines: [
      "Keep fasteners, tool tips, and both hands clearly visible against the bench.",
      "Avoid glossy reflections that obscure finger contact points.",
      "Keep camera movement smooth when reaching for tools.",
    ],
    privacyProtocol: "Nym + AnomaPay",
    escrowCommitment:
      EGOSHIELD_GENESIS_ONCHAIN_BOUNTIES["task_workbench_04"].commitment,
    escrowTxHash:
      EGOSHIELD_GENESIS_ONCHAIN_BOUNTIES["task_workbench_04"].escrowTxHash,
    createdAt: "2026-03-13T16:45:00.000Z",
  },
];

function readStorage<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") {
    return fallback;
  }
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) {
      return fallback;
    }
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeStorage<T>(key: string, value: T): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota or private-browsing storage errors gracefully
  }
}

function normalizePrivacyProtocol(protocol: unknown): PrivacyProtocol {
  if (protocol === "AnomaPay Shielded" || protocol === "Nym + AnomaPay") {
    return protocol;
  }
  return "Nym + AnomaPay";
}

function alignTaskWithGenesis(task: PovTask): PovTask {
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
}

export function loadTasks(): PovTask[] {
  const stored = readStorage<PovTask[] | null>(STORAGE_KEYS.tasks, null);
  if (!stored || !Array.isArray(stored) || stored.length === 0) {
    return DEFAULT_TASKS.map((task) => ({ ...task }));
  }

  const cleaned = stored
    .filter((task) => !LEGACY_MOCK_TASK_IDS.has(task.id))
    .map(alignTaskWithGenesis);

  const existingIds = new Set(cleaned.map((task) => task.id));
  const missingDefaults = DEFAULT_TASKS.filter(
    (def) => !existingIds.has(def.id)
  ).map((task) => ({ ...task }));

  return [...cleaned, ...missingDefaults];
}

export function saveCustomTask(
  task: Omit<
    PovTask,
    "id" | "completedMinutes" | "escrowCommitment" | "createdAt"
  >
): PovTask {
  const newTask: PovTask = {
    ...task,
    privacyProtocol: normalizePrivacyProtocol(task.privacyProtocol),
    id: `task_${randomHex(6)}`,
    completedMinutes: 0,
    escrowCommitment: `0x${randomHex(32)}`,
    createdAt: new Date().toISOString(),
  };

  const existing = loadTasks();
  const updated = [newTask, ...existing];
  writeStorage(STORAGE_KEYS.tasks, updated);
  return newTask;
}

export function getTaskById(id: string): PovTask | undefined {
  return loadTasks().find((t) => t.id === id);
}

export function loadSubmissions(): SubmissionRecord[] {
  const stored = readStorage<SubmissionRecord[]>(STORAGE_KEYS.submissions, []);
  return Array.isArray(stored) ? stored : [];
}

export function addSubmission(sub: SubmissionRecord): SubmissionRecord[] {
  const existing = loadSubmissions();
  const alreadyExists = existing.some((item) => item.id === sub.id);
  const updated = alreadyExists
    ? existing.map((item) => (item.id === sub.id ? sub : item))
    : [sub, ...existing];
  writeStorage(STORAGE_KEYS.submissions, updated);

  // Reflect recorded duration in the matching task's completedMinutes
  if (!alreadyExists) {
    const tasks = loadTasks();
    const taskIndex = tasks.findIndex((t) => t.id === sub.taskId);
    if (taskIndex !== -1) {
      const addedMin = sub.durationSec / 60;
      tasks[taskIndex] = {
        ...tasks[taskIndex],
        completedMinutes: Number(
          (tasks[taskIndex].completedMinutes + addedMin).toFixed(1)
        ),
      };
      writeStorage(STORAGE_KEYS.tasks, tasks);
    }
  }

  return updated;
}

export function markSubmissionsSettled(
  submissionIds: string[],
  receipt: SettlementReceipt
): SubmissionRecord[] {
  const idSet = new Set(submissionIds);
  const updated = loadSubmissions().map((sub) =>
    idSet.has(sub.id)
      ? {
          ...sub,
          status: "settled_privately" as const,
          settlementReceiptId: receipt.id,
        }
      : sub
  );
  writeStorage(STORAGE_KEYS.submissions, updated);
  return updated;
}

export function loadKeyring(): ShieldedKeyring | null {
  return readStorage<ShieldedKeyring | null>(STORAGE_KEYS.keyring, null);
}

export function saveKeyring(keyring: ShieldedKeyring): void {
  writeStorage(STORAGE_KEYS.keyring, keyring);
}

export function loadReceipts(): SettlementReceipt[] {
  const stored = readStorage<SettlementReceipt[]>(STORAGE_KEYS.receipts, []);
  if (!Array.isArray(stored)) {
    return [];
  }
  return stored.map((receipt) => ({
    ...receipt,
    protocol: normalizePrivacyProtocol(receipt.protocol),
  }));
}

export function addReceipt(receipt: SettlementReceipt): SettlementReceipt[] {
  const normalized: SettlementReceipt = {
    ...receipt,
    protocol: normalizePrivacyProtocol(receipt.protocol),
  };
  const existing = loadReceipts().filter((item) => item.id !== normalized.id);
  const updated = [normalized, ...existing].sort(
    (a, b) => Date.parse(b.settledAt) - Date.parse(a.settledAt)
  );
  writeStorage(STORAGE_KEYS.receipts, updated);
  return updated;
}

export function loadWithdrawals(): WithdrawalRecord[] {
  const stored = readStorage<WithdrawalRecord[]>(STORAGE_KEYS.withdrawals, []);
  if (!Array.isArray(stored)) {
    return [];
  }
  return [...stored].sort(
    (a, b) => Date.parse(b.withdrawnAt) - Date.parse(a.withdrawnAt)
  );
}

export function addWithdrawalLocal(
  record: WithdrawalRecord
): WithdrawalRecord[] {
  const existing = loadWithdrawals().filter((item) => item.id !== record.id);
  const updated = [record, ...existing].sort(
    (a, b) => Date.parse(b.withdrawnAt) - Date.parse(a.withdrawnAt)
  );
  writeStorage(STORAGE_KEYS.withdrawals, updated);
  return updated;
}

function mergeWithdrawals(
  serverWithdrawals: WithdrawalRecord[],
  localWithdrawals: WithdrawalRecord[]
): WithdrawalRecord[] {
  const byId = new Map<string, WithdrawalRecord>();
  for (const item of localWithdrawals) {
    byId.set(item.id, item);
  }
  for (const item of serverWithdrawals) {
    byId.set(item.id, item);
  }
  return Array.from(byId.values()).sort(
    (a, b) => Date.parse(b.withdrawnAt) - Date.parse(a.withdrawnAt)
  );
}

function isBackendStorageMode(value: unknown): value is BackendStorageMode {
  return value === "vercel_blob" || value === "local_fallback";
}

function mergeSubmissions(
  serverSubmissions: SubmissionRecord[],
  localSubmissions: SubmissionRecord[]
): SubmissionRecord[] {
  const byId = new Map<string, SubmissionRecord>();
  for (const sub of localSubmissions) {
    byId.set(sub.id, sub);
  }
  for (const sub of serverSubmissions) {
    byId.set(sub.id, sub);
  }
  return Array.from(byId.values()).sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
  );
}

function isRedactedPayAddress(address: unknown): boolean {
  if (typeof address !== "string") return true;
  const trimmed = address.trim();
  if (!trimmed) return true;
  return (
    trimmed.includes("...") ||
    trimmed.includes("…") ||
    trimmed.toLowerCase().includes("redacted")
  );
}

function mergeReceipts(
  serverReceipts: SettlementReceipt[],
  localReceipts: SettlementReceipt[]
): SettlementReceipt[] {
  const byId = new Map<string, SettlementReceipt>();
  for (const receipt of localReceipts) {
    byId.set(receipt.id, {
      ...receipt,
      protocol: normalizePrivacyProtocol(receipt.protocol),
    });
  }
  for (const receipt of serverReceipts) {
    const existing = byId.get(receipt.id);
    byId.set(receipt.id, {
      ...existing,
      ...receipt,
      protocol: normalizePrivacyProtocol(receipt.protocol),
      recipientPayAddress: !isRedactedPayAddress(receipt.recipientPayAddress)
        ? receipt.recipientPayAddress
        : existing && !isRedactedPayAddress(existing.recipientPayAddress)
          ? existing.recipientPayAddress
          : receipt.recipientPayAddress,
    });
  }
  return Array.from(byId.values()).sort(
    (a, b) => Date.parse(b.settledAt) - Date.parse(a.settledAt)
  );
}

async function buildSignedContributorReadHeaders(
  keyring?: ShieldedKeyring | null
): Promise<Record<string, string>> {
  if (
    !keyring ||
    typeof keyring.payAddress !== "string" ||
    !keyring.payAddress.trim() ||
    !keyring.authPrivateKeyJwk
  ) {
    return {};
  }

  try {
    const payAddress = keyring.payAddress.trim();
    const authTimestamp = Date.now();
    const message = buildReadWithdrawalsAuthMessage({
      payAddress,
      authTimestamp,
    });
    const sig = await signCanonicalPayload(message, keyring.authPrivateKeyJwk);
    return {
      "x-egoshield-pay-address": payAddress,
      "x-egoshield-auth-ts": String(authTimestamp),
      "x-egoshield-auth-sig": sig,
    };
  } catch {
    return {};
  }
}

export async function fetchTasksFromBackend(): Promise<{
  tasks: PovTask[];
  storageMode: BackendStorageMode;
}> {
  try {
    const response = await fetch("/api/tasks", { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`GET /api/tasks failed with status ${response.status}`);
    }
    const payload = (await response.json()) as {
      tasks?: unknown;
      storageMode?: unknown;
    };
    if (!Array.isArray(payload.tasks)) {
      throw new Error("Malformed tasks payload from backend.");
    }

    const storageMode: BackendStorageMode = isBackendStorageMode(
      payload.storageMode
    )
      ? payload.storageMode
      : "local_fallback";

    const serverTasks = (payload.tasks as PovTask[])
      .filter((task) => !LEGACY_MOCK_TASK_IDS.has(task.id))
      .map(alignTaskWithGenesis);

    const serverIds = new Set(serverTasks.map((t) => t.id));
    const defaultIds = new Set(DEFAULT_TASKS.map((t) => t.id));
    const localOnlyCustom = loadTasks().filter(
      (t) =>
        !serverIds.has(t.id) &&
        !defaultIds.has(t.id) &&
        !LEGACY_MOCK_TASK_IDS.has(t.id)
    );

    const merged = [...localOnlyCustom, ...serverTasks];
    writeStorage(STORAGE_KEYS.tasks, merged);
    return { tasks: merged, storageMode };
  } catch {
    return { tasks: loadTasks(), storageMode: "local_fallback" };
  }
}

export async function fetchTaskByIdFromBackend(
  id: string
): Promise<PovTask | undefined> {
  const { tasks } = await fetchTasksFromBackend();
  return tasks.find((task) => task.id === id) ?? getTaskById(id);
}

export async function createTaskOnBackend(
  task: Omit<
    PovTask,
    "id" | "completedMinutes" | "escrowCommitment" | "createdAt"
  >
): Promise<{ task: PovTask; storageMode: BackendStorageMode }> {
  try {
    const response = await fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(task),
    });
    if (!response.ok) {
      throw new Error(`POST /api/tasks failed with status ${response.status}`);
    }
    const payload = (await response.json()) as {
      task?: PovTask;
      storageMode?: unknown;
    };
    if (!payload.task || typeof payload.task.id !== "string") {
      throw new Error("Malformed task response from backend.");
    }

    const createdTask = alignTaskWithGenesis(payload.task);
    const storageMode: BackendStorageMode = isBackendStorageMode(
      payload.storageMode
    )
      ? payload.storageMode
      : "local_fallback";

    const existing = loadTasks().filter((t) => t.id !== createdTask.id);
    writeStorage(STORAGE_KEYS.tasks, [createdTask, ...existing]);
    return { task: createdTask, storageMode };
  } catch {
    const localTask = saveCustomTask(task);
    return { task: localTask, storageMode: "local_fallback" };
  }
}

export async function fetchSubmissionsFromBackend(): Promise<{
  submissions: SubmissionRecord[];
  storageMode: BackendStorageMode;
}> {
  try {
    const response = await fetch("/api/submissions", { cache: "no-store" });
    if (!response.ok) {
      throw new Error(
        `GET /api/submissions failed with status ${response.status}`
      );
    }
    const payload = (await response.json()) as {
      submissions?: unknown;
      storageMode?: unknown;
    };
    if (!Array.isArray(payload.submissions)) {
      throw new Error("Malformed submissions payload from backend.");
    }

    const storageMode: BackendStorageMode = isBackendStorageMode(
      payload.storageMode
    )
      ? payload.storageMode
      : "local_fallback";

    const merged = mergeSubmissions(
      payload.submissions as SubmissionRecord[],
      loadSubmissions()
    );
    writeStorage(STORAGE_KEYS.submissions, merged);
    return { submissions: merged, storageMode };
  } catch {
    return { submissions: loadSubmissions(), storageMode: "local_fallback" };
  }
}

export async function uploadEncryptedClip(
  submissionId: string,
  encryptedBlob: Blob
): Promise<{
  url: string;
  sizeBytes: number;
  storageMode: BackendStorageMode;
}> {
  const formData = new FormData();
  formData.append("submissionId", submissionId);
  formData.append("file", encryptedBlob, `${submissionId}.enc`);

  const response = await fetch("/api/clips", {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    let errorMessage = `Encrypted clip upload failed with status ${response.status}.`;
    try {
      const errorPayload = (await response.json()) as { error?: unknown };
      if (typeof errorPayload.error === "string" && errorPayload.error.trim()) {
        errorMessage = errorPayload.error;
      }
    } catch {
      // Keep default status message
    }
    throw new Error(errorMessage);
  }

  const payload = (await response.json()) as {
    url?: unknown;
    sizeBytes?: unknown;
    storageMode?: unknown;
  };

  if (typeof payload.url !== "string" || typeof payload.sizeBytes !== "number") {
    throw new Error("Malformed upload response from /api/clips.");
  }

  const storageMode: BackendStorageMode = isBackendStorageMode(
    payload.storageMode
  )
    ? payload.storageMode
    : "local_fallback";

  return {
    url: payload.url,
    sizeBytes: payload.sizeBytes,
    storageMode,
  };
}

export async function submitRecordToBackend(
  sub: SubmissionRecord,
  auth?: { authTimestamp: number; authSignatureBase64: string }
): Promise<{
  submissions: SubmissionRecord[];
  storageMode: BackendStorageMode;
}> {
  const localBefore = loadSubmissions();
  const existedLocally = localBefore.some((item) => item.id === sub.id);
  const requestBody = {
    ...sub,
    ...(auth
      ? {
          authTimestamp: auth.authTimestamp,
          authSignatureBase64: auth.authSignatureBase64,
        }
      : {}),
  };

  try {
    const response = await fetch("/api/submissions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
    });
    if (!response.ok) {
      throw new Error(
        `POST /api/submissions failed with status ${response.status}`
      );
    }

    const payload = (await response.json()) as {
      submissions?: unknown;
      storageMode?: unknown;
    };
    if (!Array.isArray(payload.submissions)) {
      throw new Error("Malformed submissions response from backend.");
    }

    const storageMode: BackendStorageMode = isBackendStorageMode(
      payload.storageMode
    )
      ? payload.storageMode
      : "local_fallback";

    const merged = mergeSubmissions(
      payload.submissions as SubmissionRecord[],
      localBefore
    );
    writeStorage(STORAGE_KEYS.submissions, merged);

    if (!existedLocally) {
      const tasks = loadTasks();
      const taskIndex = tasks.findIndex((t) => t.id === sub.taskId);
      if (taskIndex !== -1) {
        const addedMin = sub.durationSec / 60;
        tasks[taskIndex] = {
          ...tasks[taskIndex],
          completedMinutes: Number(
            (tasks[taskIndex].completedMinutes + addedMin).toFixed(1)
          ),
        };
        writeStorage(STORAGE_KEYS.tasks, tasks);
      }
    }

    return { submissions: merged, storageMode };
  } catch {
    const updated = addSubmission(sub);
    return { submissions: updated, storageMode: "local_fallback" };
  }
}

export async function syncSettledSubmissionsToBackend(
  submissionIds: string[],
  receipt: SettlementReceipt
): Promise<SubmissionRecord[]> {
  // Server-side settlement state is updated atomically by POST /api/relayer-settle
  // and POST /api/labs/approve-clip; keep local cache synchronized without calling
  // disabled PATCH /api/submissions.
  return markSubmissionsSettled(submissionIds, receipt);
}

export async function fetchReceiptsFromBackend(
  keyring?: ShieldedKeyring | null
): Promise<{
  receipts: SettlementReceipt[];
  storageMode: BackendStorageMode;
}> {
  try {
    const headers = await buildSignedContributorReadHeaders(keyring);
    const response = await fetch("/api/receipts", {
      cache: "no-store",
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    });
    if (!response.ok) {
      throw new Error(
        `GET /api/receipts failed with status ${response.status}`
      );
    }
    const payload = (await response.json()) as {
      receipts?: unknown;
      storageMode?: unknown;
    };
    if (!Array.isArray(payload.receipts)) {
      throw new Error("Malformed receipts payload from backend.");
    }

    const storageMode: BackendStorageMode = isBackendStorageMode(
      payload.storageMode
    )
      ? payload.storageMode
      : "local_fallback";

    const merged = mergeReceipts(
      payload.receipts as SettlementReceipt[],
      loadReceipts()
    );
    writeStorage(STORAGE_KEYS.receipts, merged);
    return { receipts: merged, storageMode };
  } catch {
    return { receipts: loadReceipts(), storageMode: "local_fallback" };
  }
}

export async function saveReceiptToBackend(
  receipt: SettlementReceipt
): Promise<SettlementReceipt[]> {
  // Server-side receipts are minted exclusively by authenticated settlement endpoints;
  // keep local cache synchronized without calling disabled POST /api/receipts.
  return addReceipt(receipt);
}

export async function fetchWithdrawalsFromBackend(
  keyring?: ShieldedKeyring | null
): Promise<{
  withdrawals: WithdrawalRecord[];
  storageMode: BackendStorageMode;
}> {
  try {
    const headers = await buildSignedContributorReadHeaders(keyring);
    const response = await fetch("/api/relayer-withdraw", {
      cache: "no-store",
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    });
    if (!response.ok) {
      throw new Error(
        `GET /api/relayer-withdraw failed with status ${response.status}`
      );
    }
    const payload = (await response.json()) as {
      withdrawals?: unknown;
      storageMode?: unknown;
    };
    if (!Array.isArray(payload.withdrawals)) {
      throw new Error("Malformed withdrawals payload from backend.");
    }

    const storageMode: BackendStorageMode = isBackendStorageMode(
      payload.storageMode
    )
      ? payload.storageMode
      : "local_fallback";

    const localWithdrawals = loadWithdrawals().filter(
      (w) =>
        !keyring ||
        !w.sourcePayAddress ||
        w.sourcePayAddress === keyring.payAddress
    );
    const merged = mergeWithdrawals(
      payload.withdrawals as WithdrawalRecord[],
      localWithdrawals
    );
    if (merged.length > 0 || !keyring) {
      writeStorage(STORAGE_KEYS.withdrawals, merged);
    }
    return { withdrawals: merged, storageMode };
  } catch {
    return { withdrawals: loadWithdrawals(), storageMode: "local_fallback" };
  }
}

export async function fetchOnChainPoolStats(): Promise<OnChainPoolStats> {
  try {
    const response = await fetch("/api/chain-state", { cache: "no-store" });
    if (!response.ok) {
      throw new Error(
        `GET /api/chain-state failed with status ${response.status}`
      );
    }
    const payload = (await response.json()) as OnChainPoolStats;
    if (
      typeof payload !== "object" ||
      payload === null ||
      typeof payload.contractAddress !== "string"
    ) {
      throw new Error("Malformed chain-state payload.");
    }
    return payload;
  } catch {
    return {
      contractAddress: EGOSHIELD_POOL_ADDRESS,
      deployTxHash: EGOSHIELD_POOL_DEPLOY_TX,
      chainId: EGOSHIELD_POOL_CHAIN_ID,
      chainName: "BNB Smart Chain Testnet",
      totalBounties: 0,
      totalSettlements: 0,
      totalSettledClips: 0,
      recentSettlements: [],
      fetchedAt: new Date().toISOString(),
      rpcHealthy: false,
    };
  }
}

export async function verifyNullifierOnChain(
  nullifierHash: string
): Promise<{
  used: boolean;
  contractAddress: string;
  settlement?: OnChainSettlementEntry | null;
  rpcHealthy: boolean;
}> {
  const trimmed = nullifierHash.trim();
  if (!trimmed) {
    return {
      used: false,
      contractAddress: EGOSHIELD_POOL_ADDRESS,
      settlement: null,
      rpcHealthy: false,
    };
  }

  try {
    const response = await fetch(
      `/api/chain-state?nullifier=${encodeURIComponent(trimmed)}`,
      { cache: "no-store" }
    );
    if (!response.ok) {
      throw new Error(
        `GET /api/chain-state?nullifier failed with status ${response.status}`
      );
    }
    const payload = (await response.json()) as {
      used?: unknown;
      contractAddress?: unknown;
      settlement?: OnChainSettlementEntry | null;
      rpcHealthy?: unknown;
    };

    return {
      used: Boolean(payload.used),
      contractAddress:
        typeof payload.contractAddress === "string"
          ? payload.contractAddress
          : EGOSHIELD_POOL_ADDRESS,
      settlement: payload.settlement ?? null,
      rpcHealthy: Boolean(payload.rpcHealthy),
    };
  } catch {
    return {
      used: false,
      contractAddress: EGOSHIELD_POOL_ADDRESS,
      settlement: null,
      rpcHealthy: false,
    };
  }
}
