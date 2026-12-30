import { NextResponse } from "next/server";
import {
  createPublicClient,
  createWalletClient,
  fallback,
  formatEther,
  http,
  keccak256,
  toBytes,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import {
  EGOSHIELD_POOL_ABI,
  EGOSHIELD_POOL_ADDRESS,
} from "@/lib/egoshield-contract";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIMARY_BSC_TESTNET_RPC =
  process.env.BSC_TESTNET_RPC_URL?.trim() ||
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545";

const FALLBACK_BSC_TESTNET_RPC = "https://bsc-testnet-rpc.publicnode.com";

const ZERO_BYTES32: `0x${string}` = `0x${"0".repeat(64)}`;

function createBscTransport(timeoutMs: number) {
  const transports = [http(PRIMARY_BSC_TESTNET_RPC, { timeout: timeoutMs })];
  if (PRIMARY_BSC_TESTNET_RPC !== FALLBACK_BSC_TESTNET_RPC) {
    transports.push(http(FALLBACK_BSC_TESTNET_RPC, { timeout: timeoutMs }));
  }
  return fallback(transports);
}

function getRelayerPrivateKey(): Hex | null {
  const raw = process.env.BSC_TESTNET_RELAYER_PRIVATE_KEY?.trim();
  if (!raw) return null;
  const normalized = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalized)) {
    return null;
  }
  return normalized as Hex;
}

function normalizeBytes32(value: unknown): `0x${string}` | null {
  if (typeof value !== "string") return null;
  const stripped = value.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(stripped)) {
    return null;
  }
  return `0x${stripped}`;
}

export async function GET() {
  const privateKey = getRelayerPrivateKey();
  if (!privateKey) {
    return NextResponse.json({
      configured: false,
      contractAddress: EGOSHIELD_POOL_ADDRESS,
      chainId: bscTestnet.id,
      chainName: "BNB Smart Chain Testnet",
    });
  }

  try {
    const account = privateKeyToAccount(privateKey);
    const publicClient = createPublicClient({
      chain: bscTestnet,
      transport: createBscTransport(8_000),
    });

    let balanceBnb = "0.0000";
    try {
      const wei = await publicClient.getBalance({ address: account.address });
      balanceBnb = Number(formatEther(wei)).toFixed(4);
    } catch {
      balanceBnb = "0.0000";
    }

    return NextResponse.json({
      configured: true,
      contractAddress: EGOSHIELD_POOL_ADDRESS,
      relayerAddress: account.address,
      balanceBnb,
      chainId: bscTestnet.id,
      chainName: "BNB Smart Chain Testnet",
    });
  } catch {
    return NextResponse.json({
      configured: false,
      contractAddress: EGOSHIELD_POOL_ADDRESS,
      chainId: bscTestnet.id,
      chainName: "BNB Smart Chain Testnet",
    });
  }
}

interface RelayerSettleRequestBody {
  poolCommitment?: unknown;
  nullifierHash?: unknown;
  contentRoot?: unknown;
  clipCount?: unknown;
  recipientPayAddress?: unknown;
  submissionIds?: unknown;
}

// Privacy invariant: never read or log x-forwarded-for or contributor IP addresses.
export async function POST(request: Request) {
  const privateKey = getRelayerPrivateKey();
  if (!privateKey) {
    return NextResponse.json(
      {
        ok: false,
        configured: false,
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        error:
          "Gasless BSC Testnet relayer is not configured yet (set BSC_TESTNET_RELAYER_PRIVATE_KEY in Vercel).",
      },
      { status: 503 }
    );
  }

  let body: RelayerSettleRequestBody;
  try {
    body = (await request.json()) as RelayerSettleRequestBody;
  } catch {
    return NextResponse.json(
      {
        ok: false,
        configured: true,
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        error: "Invalid JSON request body.",
      },
      { status: 400 }
    );
  }

  const poolCommitment = normalizeBytes32(body.poolCommitment);
  if (!poolCommitment || poolCommitment === ZERO_BYTES32) {
    return NextResponse.json(
      {
        ok: false,
        configured: true,
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        error:
          "Invalid poolCommitment (expected non-zero 32-byte hex bytes32).",
      },
      { status: 400 }
    );
  }

  const nullifierHash = normalizeBytes32(body.nullifierHash);
  if (!nullifierHash || nullifierHash === ZERO_BYTES32) {
    return NextResponse.json(
      {
        ok: false,
        configured: true,
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        error:
          "Invalid nullifierHash (expected non-zero 32-byte hex bytes32).",
      },
      { status: 400 }
    );
  }

  const submissionIds = Array.isArray(body.submissionIds)
    ? body.submissionIds.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0
      )
    : [];

  let contentRoot: `0x${string}`;
  if (body.contentRoot !== undefined && body.contentRoot !== null && body.contentRoot !== "") {
    const parsedRoot = normalizeBytes32(body.contentRoot);
    if (!parsedRoot) {
      return NextResponse.json(
        {
          ok: false,
          configured: true,
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error: "Invalid contentRoot (expected 32-byte hex bytes32).",
        },
        { status: 400 }
      );
    }
    contentRoot = parsedRoot;
  } else {
    contentRoot = keccak256(
      toBytes(
        `egoshield:content-root:v1:${poolCommitment}:${submissionIds.join(",")}`
      )
    );
  }

  let clipCount: number;
  if (body.clipCount !== undefined && body.clipCount !== null) {
    if (
      typeof body.clipCount !== "number" ||
      !Number.isInteger(body.clipCount) ||
      body.clipCount < 1 ||
      body.clipCount > 65535
    ) {
      return NextResponse.json(
        {
          ok: false,
          configured: true,
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error: "Invalid clipCount (expected integer between 1 and 65535).",
        },
        { status: 400 }
      );
    }
    clipCount = body.clipCount;
  } else if (submissionIds.length > 0) {
    clipCount = Math.min(submissionIds.length, 65535);
  } else {
    return NextResponse.json(
      {
        ok: false,
        configured: true,
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        error: "Field 'clipCount' (or non-empty 'submissionIds') is required.",
      },
      { status: 400 }
    );
  }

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

    const alreadyUsed = await publicClient.readContract({
      address: EGOSHIELD_POOL_ADDRESS,
      abi: EGOSHIELD_POOL_ABI,
      functionName: "isNullifierUsed",
      args: [nullifierHash],
    });

    if (alreadyUsed) {
      return NextResponse.json(
        {
          ok: false,
          configured: true,
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error: "This payout nullifier was already settled on-chain.",
        },
        { status: 409 }
      );
    }

    const txHash = await walletClient.writeContract({
      address: EGOSHIELD_POOL_ADDRESS,
      abi: EGOSHIELD_POOL_ABI,
      functionName: "settleShieldedBatch",
      args: [poolCommitment, nullifierHash, contentRoot, clipCount],
    });

    const receipt = await publicClient.waitForTransactionReceipt({
      hash: txHash,
      confirmations: 1,
      timeout: 60_000,
    });

    if (receipt.status !== "success") {
      return NextResponse.json(
        {
          ok: false,
          configured: true,
          txHash,
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error: "On-chain settleShieldedBatch transaction reverted.",
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      configured: true,
      txHash,
      blockNumber: Number(receipt.blockNumber),
      contractAddress: EGOSHIELD_POOL_ADDRESS,
      relayerAddress: account.address,
      chainId: bscTestnet.id,
      explorerUrl: `https://testnet.bscscan.com/tx/${txHash}`,
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : "Relayer failed to broadcast EgoShieldPool.settleShieldedBatch on BSC Testnet.";

    if (message.includes("NullifierAlreadyUsed")) {
      return NextResponse.json(
        {
          ok: false,
          configured: true,
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error: "This payout nullifier was already settled on-chain.",
        },
        { status: 409 }
      );
    }

    return NextResponse.json(
      {
        ok: false,
        configured: true,
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        error: message,
      },
      { status: 500 }
    );
  }
}
