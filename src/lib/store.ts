import type {
  BackendStorageMode,
  PovTask,
  PrivacyProtocol,
  SettlementReceipt,
  ShieldedKeyring,
  SubmissionRecord,
} from "@/types/egoshield";
import { randomHex } from "@/lib/crypto";

export const BNB_USD_RATE = 620;

const STORAGE_KEYS = {
  tasks: "egoshield_tasks_v1",
  submissions: "egoshield_submissions_v1",
  keyring: "egoshield_keyring_v1",
  receipts: "egoshield_receipts_v1",
} as const;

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
    completedMinutes: 46,
    description:
      "Record chest- or head-mounted egocentric footage of picking, smoothing, and folding everyday garments (t-shirts, towels, and socks) on a flat surface for bimanual deformable-object manipulation training.",
    framingGuidelines: [
      "Keep both hands and the garment surface inside the center 70% of the frame.",
      "Avoid mirrors, reflective screens, or family photos in the background.",
      "Maintain steady overhead or natural daylight without harsh backlight.",
    ],
    privacyProtocol: "Nym + AnomaPay",
    escrowCommitment:
      "0x7f4c9a1e3b28d6f052c4a8e91d3b70f4a6c2e8d19b5f3a7c0e4d8b2a6f1c9e30",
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
    completedMinutes: 31,
    description:
      "Capture first-person hand trajectories while rinsing plates, applying soap, scrubbing utensils, and placing clean dishes into a drying rack for wet-grasp robotics datasets.",
    framingGuidelines: [
      "Angle camera downward ~40 degrees so sink basin and both wrists stay visible.",
      "Keep faucets, sponge, and drying rack within view during transfers.",
      "Ensure audio stripping is active; running water noise is automatically removed.",
    ],
    privacyProtocol: "Nym + AnomaPay",
    escrowCommitment:
      "0x2d8a4f6c91e3b507a1c8d4e2f90b3a6c5d7e1f4a8b2c6d9e0f3a5b7c1d4e8f21",
    createdAt: "2026-03-11T09:30:00.000Z",
  },
  {
    id: "task_groceries_03",
    title: "Kitchen Counter Grocery Unpacking",
    category: "Kitchen",
    labAlias: "Confidential Lab #02",
    ratePerMinUsd: 0.5,
    minDurationSec: 30,
    maxDurationSec: 300,
    targetMinutes: 150,
    completedMinutes: 82,
    description:
      "Unpack mixed grocery bags onto a kitchen counter, sorting produce, cartons, and pantry items into tidy clusters to train generalist pick-and-place vision-language-action policies.",
    framingGuidelines: [
      "Position bags on one side of the counter and clear sorting space beside them.",
      "Turn receipts or address labels face-down before starting capture.",
      "Use natural grasping motions—no need to slow down artificially.",
    ],
    privacyProtocol: "Nym + AnomaPay",
    escrowCommitment:
      "0x9e1b3d5f7a2c4e608b1d3f5a7c9e204b6d8f1a3c5e709b2d4f6a8c0e2b4d6f82",
    createdAt: "2026-03-12T11:15:00.000Z",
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
    completedMinutes: 24,
    description:
      "Demonstrate fine-motor tool manipulation: fastening bolts with a hex key or screwdriver, organizing hardware trays, and aligning brackets on a home workbench.",
    framingGuidelines: [
      "Keep fasteners, tool tips, and both hands clearly visible against the bench.",
      "Avoid glossy reflections that obscure finger contact points.",
      "Keep camera movement smooth when reaching for tools.",
    ],
    privacyProtocol: "Nym + AnomaPay",
    escrowCommitment:
      "0x4a6c8e0f2b4d6a8c0e2f4b6d8a0c2e4f6b8d0a2c4e6f8b0d2a4c6e8f0b2d4a63",
    createdAt: "2026-03-13T16:45:00.000Z",
  },
  {
    id: "task_cables_05",
    title: "Desk Cable & Drawer Organizing",
    category: "Organizing",
    labAlias: "Confidential Lab #07",
    ratePerMinUsd: 0.45,
    minDurationSec: 30,
    maxDurationSec: 240,
    targetMinutes: 100,
    completedMinutes: 58,
    description:
      "Coil charging cables, secure velcro ties, and sort pens, adapters, and notebooks into desk drawer compartments for deformable-wire and clutter-clearing benchmarks.",
    framingGuidelines: [
      "Keep monitor screens turned off or out of frame to protect desktop privacy.",
      "Show full cable coiling loops and drawer opening/closing motions.",
      "Maintain clear top-down visibility of drawer dividers.",
    ],
    privacyProtocol: "Nym + AnomaPay",
    escrowCommitment:
      "0x5c7e9a1b3d5f7092b4d6f8a0c2e4f6a8b0c2d4e6f8a0b2c4d6e8f0a2b4c6d8e4",
    createdAt: "2026-03-14T13:20:00.000Z",
  },
  {
    id: "task_coffee_06",
    title: "Coffee & Breakfast Prep",
    category: "Kitchen",
    labAlias: "Confidential Lab #05",
    ratePerMinUsd: 0.65,
    minDurationSec: 30,
    maxDurationSec: 300,
    targetMinutes: 110,
    completedMinutes: 41,
    description:
      "Record everyday morning kitchen workflows—scooping grounds, pouring water or milk, operating a kettle or coffee maker, and plating toast for multi-step domestic manipulation.",
    framingGuidelines: [
      "Keep pouring spouts, mug rims, and utensil grips clearly centered.",
      "Avoid reflective kettle surfaces pointing directly at your face.",
      "Complete at least two sequential steps (e.g., brew + pour + stir).",
    ],
    privacyProtocol: "Nym + AnomaPay",
    escrowCommitment:
      "0x1b3d5f7a9c0e2b4d6f8a1c3e5b7d9f0a2c4e6b8d0f1a3c5e7b9d1f3a5c7e9b05",
    createdAt: "2026-03-15T08:10:00.000Z",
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

function normalizePrivacyProtocol(_protocol: unknown): PrivacyProtocol {
  return "Nym + AnomaPay";
}

export function loadTasks(): PovTask[] {
  const stored = readStorage<PovTask[] | null>(STORAGE_KEYS.tasks, null);
  if (!stored || !Array.isArray(stored) || stored.length === 0) {
    return [...DEFAULT_TASKS];
  }
  return stored.map((task) => ({
    ...task,
    privacyProtocol: normalizePrivacyProtocol(task.privacyProtocol),
  }));
}

export function saveCustomTask(
  task: Omit<
    PovTask,
    "id" | "completedMinutes" | "escrowCommitment" | "createdAt"
  >
): PovTask {
  const newTask: PovTask = {
    ...task,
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
  const updated = [sub, ...existing];
  writeStorage(STORAGE_KEYS.submissions, updated);

  // Also reflect recorded duration in the matching task's completedMinutes
  const tasks = loadTasks();
  const taskIndex = tasks.findIndex((t) => t.id === sub.taskId);
  if (taskIndex !== -1) {
    const addedMin = Number((sub.durationSec / 60).toFixed(2));
    tasks[taskIndex] = {
      ...tasks[taskIndex],
      completedMinutes: Number(
        (tasks[taskIndex].completedMinutes + addedMin).toFixed(2)
      ),
    };
    writeStorage(STORAGE_KEYS.tasks, tasks);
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
  const existing = loadReceipts();
  const updated = [receipt, ...existing];
  writeStorage(STORAGE_KEYS.receipts, updated);
  return updated;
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

    const serverTasks = (payload.tasks as PovTask[]).map((task) => ({
      ...task,
      privacyProtocol: normalizePrivacyProtocol(task.privacyProtocol),
    }));

    const serverIds = new Set(serverTasks.map((t) => t.id));
    const defaultIds = new Set(DEFAULT_TASKS.map((t) => t.id));
    const localOnlyCustom = loadTasks().filter(
      (t) => !serverIds.has(t.id) && !defaultIds.has(t.id)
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

    const createdTask: PovTask = {
      ...payload.task,
      privacyProtocol: normalizePrivacyProtocol(payload.task.privacyProtocol),
    };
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
  sub: SubmissionRecord
): Promise<{
  submissions: SubmissionRecord[];
  storageMode: BackendStorageMode;
}> {
  const localBefore = loadSubmissions();
  const existedLocally = localBefore.some((item) => item.id === sub.id);

  try {
    const response = await fetch("/api/submissions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sub),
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
        const addedMin = Number((sub.durationSec / 60).toFixed(2));
        tasks[taskIndex] = {
          ...tasks[taskIndex],
          completedMinutes: Number(
            (tasks[taskIndex].completedMinutes + addedMin).toFixed(2)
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
  const localUpdated = markSubmissionsSettled(submissionIds, receipt);
  if (submissionIds.length === 0) {
    return localUpdated;
  }

  try {
    const response = await fetch("/api/submissions", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        submissionIds,
        receiptId: receipt.id,
      }),
    });
    if (!response.ok) {
      throw new Error(
        `PATCH /api/submissions failed with status ${response.status}`
      );
    }

    const payload = (await response.json()) as { submissions?: unknown };
    if (!Array.isArray(payload.submissions)) {
      throw new Error("Malformed submissions response from backend.");
    }

    const settledIdSet = new Set(submissionIds);
    const merged = mergeSubmissions(
      payload.submissions as SubmissionRecord[],
      localUpdated
    ).map((sub) =>
      settledIdSet.has(sub.id)
        ? {
            ...sub,
            status: "settled_privately" as const,
            settlementReceiptId: receipt.id,
          }
        : sub
    );

    writeStorage(STORAGE_KEYS.submissions, merged);
    return merged;
  } catch {
    return localUpdated;
  }
}
