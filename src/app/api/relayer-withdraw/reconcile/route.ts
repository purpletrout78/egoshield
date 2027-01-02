import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createPublicClient, fallback, http } from "viem";
import { bscTestnet } from "viem/chains";
import {
  buildReconcileWithdrawalsAuthMessage,
  isFreshTimestamp,
  verifyCanonicalSignature,
} from "@/lib/auth-signature";
import {
  EGOSHIELD_POOL_ABI,
  EGOSHIELD_POOL_ADDRESS,
} from "@/lib/egoshield-contract";
import {
  findAuthPublicKeyForPayAddress,
  PrivateBlobConfigurationError,
  PrivateBlobUnavailableError,
  readServerReceipts,
  reconcileAbandonedWithdrawalLock,
} from "@/lib/server-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIMARY_BSC_TESTNET_RPC =
  process.env.BSC_TESTNET_RPC_URL?.trim() ||
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545";

const FALLBACK_BSC_TESTNET_RPC = "https://bsc-testnet-rpc.publicnode.com";
const RECONCILE_RPC_TIMEOUT_MS = 10_000;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

function isTimingSafeStringEqual(provided: string, expected: string): boolean {
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function createBscTransport(timeoutMs: number) {
  const transports = [http(PRIMARY_BSC_TESTNET_RPC, { timeout: timeoutMs })];
  if (PRIMARY_BSC_TESTNET_RPC !== FALLBACK_BSC_TESTNET_RPC) {
    transports.push(http(FALLBACK_BSC_TESTNET_RPC, { timeout: timeoutMs }));
  }
  return fallback(transports);
}

function normalizeBytes32(value: string): `0x${string}` | null {
  const stripped = value.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(stripped)) {
    return null;
  }
  return `0x${stripped}`;
}

interface ReconcileRequestBody {
  receiptIds?: unknown;
  sourcePayAddress?: unknown;
  authTimestamp?: unknown;
  authSignatureBase64?: unknown;
}

// Privacy invariant: never read or log contributor IP addresses.
export async function POST(request: Request) {
  let body: ReconcileRequestBody;
  try {
    body = (await request.json()) as ReconcileRequestBody;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON request body." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (
    !Array.isArray(body?.receiptIds) ||
    body.receiptIds.length === 0 ||
    body.receiptIds.length > 25 ||
    !body.receiptIds.every(
      (id): id is string => typeof id === "string" && id.trim().length > 0
    )
  ) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Field 'receiptIds' must be a non-empty array of up to 25 receipt IDs.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const sortedReceiptIds = Array.from(
    new Set(body.receiptIds.map((id) => id.trim()))
  ).sort();

  // Auth option 1: Server-side operator API key
  const configuredOperatorKey = process.env.EGOSHIELD_LAB_API_KEY?.trim();
  const providedOperatorKey =
    request.headers.get("x-egoshield-lab-key")?.trim() ?? "";
  const isOperatorAuthorized = Boolean(
    configuredOperatorKey &&
      providedOperatorKey &&
      isTimingSafeStringEqual(providedOperatorKey, configuredOperatorKey)
  );

  try {
    if (!isOperatorAuthorized) {
      // Auth option 2: Contributor ECDSA P-256 signature + receipt ownership
      const sourcePayAddress =
        typeof body?.sourcePayAddress === "string"
          ? body.sourcePayAddress.trim()
          : "";
      const authSignatureBase64 =
        typeof body?.authSignatureBase64 === "string"
          ? body.authSignatureBase64.trim()
          : "";
      if (
        !sourcePayAddress ||
        !isFreshTimestamp(body?.authTimestamp) ||
        !authSignatureBase64
      ) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "Unauthorized: fresh contributor ECDSA P-256 signature or operator key is required to reconcile withdrawal locks.",
          },
          { status: 401, headers: NO_STORE_HEADERS }
        );
      }

      const pubKey = await findAuthPublicKeyForPayAddress(sourcePayAddress);
      const authMessage = buildReconcileWithdrawalsAuthMessage({
        payAddress: sourcePayAddress,
        receiptIds: sortedReceiptIds,
        authTimestamp: body.authTimestamp as number,
      });
      if (
        !pubKey ||
        !(await verifyCanonicalSignature(
          authMessage,
          authSignatureBase64,
          pubKey
        ))
      ) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "Unauthorized: invalid contributor ECDSA P-256 reconciliation signature.",
          },
          { status: 401, headers: NO_STORE_HEADERS }
        );
      }

      const receipts = await readServerReceipts();
      const receiptMap = new Map(receipts.map((r) => [r.id, r]));
      for (const rid of sortedReceiptIds) {
        const receipt = receiptMap.get(rid);
        if (!receipt || receipt.recipientPayAddress !== sourcePayAddress) {
          return NextResponse.json(
            {
              ok: false,
              error: `Forbidden: receipt '${rid}' does not belong to the authenticated PayAddress.`,
            },
            { status: 403, headers: NO_STORE_HEADERS }
          );
        }
      }
    }

    const publicClient = createPublicClient({
      chain: bscTestnet,
      transport: createBscTransport(RECONCILE_RPC_TIMEOUT_MS),
    });

    const checkOnChainUsed = async (
      withdrawalNullifier: string
    ): Promise<boolean> => {
      const normalized = normalizeBytes32(withdrawalNullifier);
      if (!normalized) {
        throw new Error("Malformed withdrawal nullifier.");
      }
      const used = await publicClient.readContract({
        address: EGOSHIELD_POOL_ADDRESS,
        abi: EGOSHIELD_POOL_ABI,
        functionName: "isWithdrawalNullifierUsed",
        args: [normalized],
      });
      return Boolean(used);
    };

    const getTxReceiptStatus = async (
      txHash: string
    ): Promise<"success" | "reverted" | "not_found"> => {
      const normalized = normalizeBytes32(txHash);
      if (!normalized) return "not_found";
      try {
        const receipt = await publicClient.getTransactionReceipt({
          hash: normalized,
        });
        return receipt.status === "success" ? "success" : "reverted";
      } catch {
        return "not_found";
      }
    };

    const results = [];
    for (const receiptId of sortedReceiptIds) {
      const outcome = await reconcileAbandonedWithdrawalLock({
        receiptId,
        checkOnChainUsed,
        getTxReceiptStatus,
      });
      results.push({
        receiptId,
        action: outcome.action,
        state: outcome.lock?.state ?? null,
      });
    }

    return NextResponse.json(
      {
        ok: true,
        results,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    if (
      err instanceof PrivateBlobConfigurationError ||
      err instanceof PrivateBlobUnavailableError
    ) {
      return NextResponse.json(
        { ok: false, error: err.message },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    const message =
      err instanceof Error
        ? err.message
        : "Failed to reconcile withdrawal reservations.";
    return NextResponse.json(
      { ok: false, error: message },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
