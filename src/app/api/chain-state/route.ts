import { NextResponse } from "next/server";
import { createPublicClient, fallback, formatEther, http } from "viem";
import { bscTestnet } from "viem/chains";
import {
  EGOSHIELD_POOL_ABI,
  EGOSHIELD_POOL_ADDRESS,
  EGOSHIELD_POOL_CHAIN_ID,
  EGOSHIELD_POOL_DEPLOY_TX,
} from "@/lib/egoshield-contract";
import type {
  OnChainPoolStats,
  OnChainSettlementEntry,
} from "@/types/egoshield";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIMARY_BSC_TESTNET_RPC =
  process.env.BSC_TESTNET_RPC_URL?.trim() ||
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545";

const FALLBACK_BSC_TESTNET_RPC = "https://bsc-testnet-rpc.publicnode.com";
const ZERO_ADDRESS: `0x${string}` = "0x0000000000000000000000000000000000000000";

type ChainStateSettlementEntry = OnChainSettlementEntry & {
  relayer: string;
};

type ChainStatePoolStatsResponse = OnChainPoolStats & {
  recentSettlements: ChainStateSettlementEntry[];
  escrowBalanceBnb: string;
  totalEscrowedBnb: string;
  totalReleasedBnb: string;
  totalWithdrawals: number;
};

function createBscPublicClient() {
  const transports = [http(PRIMARY_BSC_TESTNET_RPC, { timeout: 10_000 })];
  if (PRIMARY_BSC_TESTNET_RPC !== FALLBACK_BSC_TESTNET_RPC) {
    transports.push(http(FALLBACK_BSC_TESTNET_RPC, { timeout: 10_000 }));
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

function formatBnbFromWei(wei: bigint): string {
  return Number(formatEther(wei)).toFixed(6);
}

function mapSettlementRecord(raw: {
  poolCommitment: `0x${string}`;
  nullifierHash: `0x${string}`;
  contentRoot: `0x${string}`;
  clipCount: number;
  settledAt: bigint;
  relayer?: `0x${string}`;
  submitter?: `0x${string}`;
}): ChainStateSettlementEntry {
  const relayerAddress = raw.relayer ?? raw.submitter ?? ZERO_ADDRESS;
  return {
    nullifierHash: raw.nullifierHash,
    poolCommitment: raw.poolCommitment,
    contentRoot: raw.contentRoot,
    clipCount: Number(raw.clipCount),
    settledAt: Number(raw.settledAt),
    submitter: relayerAddress,
    relayer: relayerAddress,
  };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const rawNullifier = searchParams.get("nullifier");
  const publicClient = createBscPublicClient();

  if (rawNullifier !== null) {
    const nullifierBytes32 = normalizeBytes32(rawNullifier);
    if (!nullifierBytes32) {
      return NextResponse.json(
        {
          used: false,
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          settlement: null,
          rpcHealthy: true,
          error: "Invalid nullifier parameter (expected 32-byte hex).",
        },
        { status: 400 }
      );
    }

    try {
      const [used, rawSettlement] = await Promise.all([
        publicClient.readContract({
          address: EGOSHIELD_POOL_ADDRESS,
          abi: EGOSHIELD_POOL_ABI,
          functionName: "isNullifierUsed",
          args: [nullifierBytes32],
        }),
        publicClient.readContract({
          address: EGOSHIELD_POOL_ADDRESS,
          abi: EGOSHIELD_POOL_ABI,
          functionName: "getSettlement",
          args: [nullifierBytes32],
        }),
      ]);

      return NextResponse.json({
        used: Boolean(used),
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        settlement: used ? mapSettlementRecord(rawSettlement) : null,
        rpcHealthy: true,
      });
    } catch {
      return NextResponse.json({
        used: false,
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        settlement: null,
        rpcHealthy: false,
      });
    }
  }

  try {
    const [poolStats, recentNullifiers, escrowStats] = await Promise.all([
      publicClient.readContract({
        address: EGOSHIELD_POOL_ADDRESS,
        abi: EGOSHIELD_POOL_ABI,
        functionName: "getPoolStats",
      }),
      publicClient.readContract({
        address: EGOSHIELD_POOL_ADDRESS,
        abi: EGOSHIELD_POOL_ABI,
        functionName: "getRecentSettlementNullifiers",
        args: [BigInt(10)],
      }),
      publicClient
        .readContract({
          address: EGOSHIELD_POOL_ADDRESS,
          abi: EGOSHIELD_POOL_ABI,
          functionName: "getEscrowStats",
        })
        .catch(() => null),
    ]);

    const settlementRecords = await Promise.all(
      recentNullifiers.map((nullifier) =>
        publicClient.readContract({
          address: EGOSHIELD_POOL_ADDRESS,
          abi: EGOSHIELD_POOL_ABI,
          functionName: "getSettlement",
          args: [nullifier],
        })
      )
    );

    const recentSettlements: ChainStateSettlementEntry[] = settlementRecords
      .map(mapSettlementRecord)
      .filter((entry) => entry.settledAt > 0 || entry.clipCount > 0);

    const [bountiesCount, settlementsCount, clipsCount] = poolStats;
    const [
      contractBalanceWei,
      escrowedWei,
      releasedWei,
      withdrawalsCount,
    ] = escrowStats ?? [BigInt(0), BigInt(0), BigInt(0), BigInt(0)];

    const responseBody: ChainStatePoolStatsResponse = {
      contractAddress: EGOSHIELD_POOL_ADDRESS,
      deployTxHash: EGOSHIELD_POOL_DEPLOY_TX,
      chainId: EGOSHIELD_POOL_CHAIN_ID,
      chainName: "BNB Smart Chain Testnet",
      totalBounties: Number(bountiesCount),
      totalSettlements: Number(settlementsCount),
      totalSettledClips: Number(clipsCount),
      escrowBalanceBnb: formatBnbFromWei(contractBalanceWei),
      totalEscrowedBnb: formatBnbFromWei(escrowedWei),
      totalReleasedBnb: formatBnbFromWei(releasedWei),
      totalWithdrawals: Number(withdrawalsCount),
      recentSettlements,
      fetchedAt: new Date().toISOString(),
      rpcHealthy: true,
    };

    return NextResponse.json(responseBody);
  } catch {
    const fallbackBody: ChainStatePoolStatsResponse = {
      contractAddress: EGOSHIELD_POOL_ADDRESS,
      deployTxHash: EGOSHIELD_POOL_DEPLOY_TX,
      chainId: EGOSHIELD_POOL_CHAIN_ID,
      chainName: "BNB Smart Chain Testnet",
      totalBounties: 0,
      totalSettlements: 0,
      totalSettledClips: 0,
      escrowBalanceBnb: "0.000000",
      totalEscrowedBnb: "0.000000",
      totalReleasedBnb: "0.000000",
      totalWithdrawals: 0,
      recentSettlements: [],
      fetchedAt: new Date().toISOString(),
      rpcHealthy: false,
    };

    return NextResponse.json(fallbackBody);
  }
}
