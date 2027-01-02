import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import {
  createPublicClient,
  createWalletClient,
  fallback,
  http,
  keccak256,
  parseEther,
  toBytes,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import {
  isValidEcP256PublicJwk,
  stripPrivateJwkFields,
} from "@/lib/auth-signature";
import {
  EGOSHIELD_POOL_ABI,
  EGOSHIELD_POOL_ADDRESS,
} from "@/lib/egoshield-contract";
import {
  createServerTask,
  findRegisteredLabKey,
  getStorageMode,
  PrivateBlobConfigurationError,
  PrivateBlobUnavailableError,
  readServerTasks,
} from "@/lib/server-store";
import type {
  PovTask,
  PrivacyProtocol,
  TaskCategory,
} from "@/types/egoshield";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIMARY_BSC_TESTNET_RPC =
  process.env.BSC_TESTNET_RPC_URL?.trim() ||
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545";

const FALLBACK_BSC_TESTNET_RPC = "https://bsc-testnet-rpc.publicnode.com";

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

function getRelayerPrivateKey(): Hex | null {
  const raw = process.env.BSC_TESTNET_RELAYER_PRIVATE_KEY?.trim();
  if (!raw) return null;
  const normalized = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalized)) {
    return null;
  }
  return normalized as Hex;
}

function createBscTransport(timeoutMs: number) {
  const transports = [http(PRIMARY_BSC_TESTNET_RPC, { timeout: timeoutMs })];
  if (PRIMARY_BSC_TESTNET_RPC !== FALLBACK_BSC_TESTNET_RPC) {
    transports.push(http(FALLBACK_BSC_TESTNET_RPC, { timeout: timeoutMs }));
  }
  return fallback(transports);
}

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

  const labKeyId =
    typeof record.labKeyId === "string" && record.labKeyId.trim().length > 0
      ? record.labKeyId.trim()
      : undefined;

  let labAuthPublicKeyJwk: JsonWebKey | undefined;
  if (record.labAuthPublicKeyJwk !== undefined) {
    if (!isValidEcP256PublicJwk(record.labAuthPublicKeyJwk)) {
      return {
        ok: false,
        error:
          "Field 'labAuthPublicKeyJwk' must be a valid public-only ECDSA P-256 JWK (never include private 'd').",
      };
    }
    labAuthPublicKeyJwk = stripPrivateJwkFields(record.labAuthPublicKeyJwk);
  }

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
      ...(labKeyId ? { labKeyId } : {}),
      ...(labAuthPublicKeyJwk ? { labAuthPublicKeyJwk } : {}),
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
    if (
      err instanceof PrivateBlobConfigurationError ||
      err instanceof PrivateBlobUnavailableError
    ) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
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
    // If the bounty specifies a labKeyId, verify public-key binding against registered Lab keys
    let resolvedLabAuthPubKey = parsed.data.labAuthPublicKeyJwk;
    if (parsed.data.labKeyId) {
      const registered = await findRegisteredLabKey(parsed.data.labKeyId);
      if (registered) {
        if (
          resolvedLabAuthPubKey &&
          (resolvedLabAuthPubKey.x !== registered.publicKeyJwk.x ||
            resolvedLabAuthPubKey.y !== registered.publicKeyJwk.y)
        ) {
          return NextResponse.json(
            {
              error: `Forbidden: labAuthPublicKeyJwk does not match registered Lab key '${parsed.data.labKeyId}'.`,
            },
            { status: 403 }
          );
        }
        resolvedLabAuthPubKey = stripPrivateJwkFields(registered.publicKeyJwk);
      }
    }

    const taskId = `task_${randomBytes(6).toString("hex")}`;
    const bountyIdBytes32 = keccak256(toBytes(taskId));
    const commitmentBytes32 = keccak256(
      toBytes(
        `egoshield:bounty:v1:${taskId}:${parsed.data.labAlias}:${parsed.data.ratePerMinUsd}:${parsed.data.targetMinutes}`
      )
    );

    let escrowTxHash: `0x${string}` | undefined;
    const privateKey = getRelayerPrivateKey();

    if (privateKey) {
      try {
        const account = privateKeyToAccount(privateKey);
        const transport = createBscTransport(20_000);
        const publicClient = createPublicClient({
          chain: bscTestnet,
          transport,
        });
        const walletClient = createWalletClient({
          account,
          chain: bscTestnet,
          transport,
        });

        const rateCents = BigInt(
          Math.max(1, Math.round(parsed.data.ratePerMinUsd * 100))
        );
        const targetMinutesUint32 = Math.min(
          0xffffffff,
          Math.max(1, Math.round(parsed.data.targetMinutes))
        );

        const relayerBalanceWei = await publicClient.getBalance({
          address: account.address,
        });
        const escrowDepositWei =
          relayerBalanceWei > parseEther("0.003")
            ? parseEther("0.0005")
            : BigInt(0);

        const txHash = await walletClient.writeContract({
          address: EGOSHIELD_POOL_ADDRESS,
          abi: EGOSHIELD_POOL_ABI,
          functionName: "registerBountyCommitment",
          args: [
            bountyIdBytes32,
            commitmentBytes32,
            rateCents,
            targetMinutesUint32,
          ],
          value: escrowDepositWei,
        });

        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
          confirmations: 1,
          timeout: 60_000,
        });

        if (receipt.status === "success") {
          escrowTxHash = txHash;
        }
      } catch {
        // Keep deterministic keccak256 commitment without fabricating a tx hash
        escrowTxHash = undefined;
      }
    }

    const task = await createServerTask({
      ...parsed.data,
      ...(resolvedLabAuthPubKey
        ? { labAuthPublicKeyJwk: resolvedLabAuthPubKey }
        : {}),
      id: taskId,
      escrowCommitment: commitmentBytes32,
      ...(escrowTxHash ? { escrowTxHash } : {}),
    });

    return NextResponse.json(
      {
        task,
        storageMode: getStorageMode(),
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    if (
      err instanceof PrivateBlobConfigurationError ||
      err instanceof PrivateBlobUnavailableError
    ) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    const message =
      err instanceof Error ? err.message : "Failed to create task.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
