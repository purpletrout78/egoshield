import { NextResponse } from "next/server";
import { createPublicClient, fallback, http } from "viem";
import { bscTestnet } from "viem/chains";
import {
  EGOSHIELD_POOL_ABI,
  EGOSHIELD_POOL_ADDRESS,
} from "@/lib/egoshield-contract";
import {
  PrivateBlobConfigurationError,
  PrivateBlobUnavailableError,
  readServerReceipts,
  readServerSubmissions,
  sanitizeClipId,
} from "@/lib/server-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIMARY_BSC_TESTNET_RPC =
  process.env.BSC_TESTNET_RPC_URL?.trim() ||
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545";

const FALLBACK_BSC_TESTNET_RPC = "https://bsc-testnet-rpc.publicnode.com";
const RPC_TIMEOUT_MS = 5_000;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

function createBscPublicClient() {
  const transports = [
    http(PRIMARY_BSC_TESTNET_RPC, {
      timeout: RPC_TIMEOUT_MS,
      retryCount: 0,
    }),
  ];
  if (PRIMARY_BSC_TESTNET_RPC !== FALLBACK_BSC_TESTNET_RPC) {
    transports.push(
      http(FALLBACK_BSC_TESTNET_RPC, {
        timeout: RPC_TIMEOUT_MS,
        retryCount: 0,
      })
    );
  }
  return createPublicClient({
    chain: bscTestnet,
    transport: fallback(transports),
  });
}

function normalizeBytes32(value: string): `0x${string}` | null {
  const stripped = value.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(stripped)) {
    return null;
  }
  return `0x${stripped}`;
}

async function checkNullifierUsedOnChain(
  nullifierBytes32: `0x${string}`
): Promise<boolean> {
  const publicClient = createBscPublicClient();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const rpcCall = publicClient.readContract({
      address: EGOSHIELD_POOL_ADDRESS,
      abi: EGOSHIELD_POOL_ABI,
      functionName: "isNullifierUsed",
      args: [nullifierBytes32],
    });
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("BSC Testnet RPC verification timed out.")),
        RPC_TIMEOUT_MS
      );
    });
    const used = await Promise.race([rpcCall, timeoutPromise]);
    return Boolean(used);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Privacy invariant: never read or log contributor IP headers.
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;

  let safeId: string;
  try {
    safeId = sanitizeClipId(id);
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid clip identifier." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const submissions = await readServerSubmissions();
    const sub = submissions.find((s) => {
      try {
        return sanitizeClipId(s.id) === safeId;
      } catch {
        return false;
      }
    });

    if (!sub) {
      return NextResponse.json(
        { ok: false, error: "Submission not found." },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    // Fair-Exchange Lock Check #1: Server Settlement State
    if (sub.status !== "settled_privately") {
      return NextResponse.json(
        {
          ok: false,
          locked: true,
          error:
            "Fair-Exchange Lock: payment has not settled on EgoShieldPool yet. Approve & pay the contributor to unlock the decryption key.",
        },
        { status: 402, headers: NO_STORE_HEADERS }
      );
    }

    // Fair-Exchange Lock Check #2: Mandatory Receipt + Live On-Chain Nullifier Verification (Strictly Fail-Closed)
    const receipts = await readServerReceipts();
    const receipt =
      (sub.settlementReceiptId
        ? receipts.find((r) => r.id === sub.settlementReceiptId)
        : undefined) ??
      receipts.find((r) => r.submissionIds.includes(sub.id)) ??
      null;

    if (!receipt || !receipt.nullifierHash) {
      return NextResponse.json(
        {
          ok: false,
          locked: true,
          onChainVerified: false,
          error:
            "Fair-Exchange Lock: no settlement receipt with an on-chain nullifier exists for this clip. Key release refused.",
        },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const nullifierBytes32 = normalizeBytes32(receipt.nullifierHash);
    if (!nullifierBytes32) {
      return NextResponse.json(
        {
          ok: false,
          locked: true,
          onChainVerified: false,
          error: "On-chain nullifier verification failed on EgoShieldPool.",
        },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    try {
      const used = await checkNullifierUsedOnChain(nullifierBytes32);
      if (!used) {
        return NextResponse.json(
          {
            ok: false,
            locked: true,
            onChainVerified: false,
            error: "On-chain nullifier verification failed on EgoShieldPool.",
          },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }
    } catch {
      return NextResponse.json(
        {
          ok: false,
          locked: true,
          onChainVerified: false,
          error:
            "Fail-closed: unable to verify settlement nullifier on EgoShieldPool (BSC Testnet RPC unavailable). Key release refused.",
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    if (!sub.wrappedKeyBase64 || !sub.wrappedKeyBase64.trim()) {
      return NextResponse.json(
        {
          ok: false,
          error: "No wrapped decryption key stored for this clip.",
        },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        submissionId: sub.id,
        wrappedKeyBase64: sub.wrappedKeyBase64,
        keyWrapAlgorithm: sub.keyWrapAlgorithm ?? "legacy-raw",
        labKeyFingerprint: sub.labKeyFingerprint,
        encryptionIvHex: sub.encryptionIvHex,
        encryptionKeyFingerprint: sub.encryptionKeyFingerprint,
        clipMimeType: sub.clipMimeType,
        onChainVerified: true,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    if (
      err instanceof PrivateBlobConfigurationError ||
      err instanceof PrivateBlobUnavailableError
    ) {
      return NextResponse.json(
        { ok: false, locked: true, onChainVerified: false, error: err.message },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    const message =
      err instanceof Error
        ? err.message
        : "Failed to verify settlement and release decryption key.";
    return NextResponse.json(
      { ok: false, error: message },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
