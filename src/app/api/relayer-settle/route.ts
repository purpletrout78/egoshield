import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import {
  createPublicClient,
  createWalletClient,
  fallback,
  formatEther,
  http,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import {
  buildSettleAuthMessage,
  computeDeterministicSettlementNullifier,
  isFreshTimestamp,
  isValidEcP256PublicJwk,
  stripPrivateJwkFields,
  verifyCanonicalSignature,
} from "@/lib/auth-signature";
import {
  EGOSHIELD_POOL_ABI,
  EGOSHIELD_POOL_ADDRESS,
} from "@/lib/egoshield-contract";
import {
  addServerReceipt,
  findAuthPublicKeyForPayAddress,
  markServerSubmissionsSettled,
  PrivateBlobConfigurationError,
  readServerSubmissions,
  readServerTasks,
  releaseSettlementReservations,
  reserveSubmissionsForSettlement,
  transitionSettlementLocks,
} from "@/lib/server-store";
import type {
  PrivacyProtocol,
  SettlementReceipt,
  SubmissionRecord,
} from "@/types/egoshield";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIMARY_BSC_TESTNET_RPC =
  process.env.BSC_TESTNET_RPC_URL?.trim() ||
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545";

const FALLBACK_BSC_TESTNET_RPC = "https://bsc-testnet-rpc.publicnode.com";

const PROTOCOL: PrivacyProtocol = "Nym + AnomaPay";
const CHAIN_NAME = "BNB Smart Chain Testnet";
const BNB_USD_RATE = 620;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

const inFlightSettlementSubmissionIds = new Set<string>();

function sha256(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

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

export async function GET() {
  const privateKey = getRelayerPrivateKey();
  if (!privateKey) {
    return NextResponse.json({
      configured: false,
      contractAddress: EGOSHIELD_POOL_ADDRESS,
      chainId: bscTestnet.id,
      chainName: CHAIN_NAME,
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
      chainName: CHAIN_NAME,
    });
  } catch {
    return NextResponse.json({
      configured: false,
      contractAddress: EGOSHIELD_POOL_ADDRESS,
      chainId: bscTestnet.id,
      chainName: CHAIN_NAME,
    });
  }
}

interface RelayerSettleRequestBody {
  submissionIds?: unknown;
  recipientPayAddress?: unknown;
  authTimestamp?: unknown;
  authSignatureBase64?: unknown;
}

// Privacy invariant: never read or log contributor IP addresses.
export async function POST(request: Request) {
  let body: RelayerSettleRequestBody;
  try {
    body = (await request.json()) as RelayerSettleRequestBody;
  } catch {
    return NextResponse.json(
      {
        ok: false,
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        error: "Invalid JSON request body.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (
    !Array.isArray(body?.submissionIds) ||
    body.submissionIds.length === 0 ||
    body.submissionIds.length > 65_535 ||
    !body.submissionIds.every(
      (id): id is string => typeof id === "string" && id.trim().length > 0
    )
  ) {
    return NextResponse.json(
      {
        ok: false,
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        error:
          "Field 'submissionIds' must be a non-empty array of unique submission IDs (max 65,535).",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const submissionIds = body.submissionIds.map((id) => id.trim());
  if (new Set(submissionIds).size !== submissionIds.length) {
    return NextResponse.json(
      {
        ok: false,
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        error: "Field 'submissionIds' must not contain duplicate IDs.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const recipientPayAddress =
    typeof body.recipientPayAddress === "string"
      ? body.recipientPayAddress.trim()
      : "";
  if (!recipientPayAddress) {
    return NextResponse.json(
      {
        ok: false,
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        error: "Field 'recipientPayAddress' (non-empty string) is required.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const authSignatureBase64 =
    typeof body.authSignatureBase64 === "string"
      ? body.authSignatureBase64.trim()
      : "";
  if (!isFreshTimestamp(body.authTimestamp) || !authSignatureBase64) {
    return NextResponse.json(
      {
        ok: false,
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        error:
          "Unauthorized: fresh authTimestamp and valid authSignatureBase64 are required.",
      },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }
  const authTimestamp = body.authTimestamp as number;

  let acquiredLock = false;
  let durableSettlementId: string | null = null;
  let durableReservedIds: string[] = [];
  let broadcastStarted = false;
  try {
    const [allSubmissions, allTasks] = await Promise.all([
      readServerSubmissions(),
      readServerTasks(),
    ]);

    const submissionMap = new Map<string, SubmissionRecord>(
      allSubmissions.map((s) => [s.id, s])
    );
    const taskMap = new Map(allTasks.map((t) => [t.id, t]));

    // Authenticate contributor ECDSA P-256 signature BEFORE inspecting business state (401 before 403/404)
    const rawPubKey =
      allSubmissions.find(
        (s) =>
          s.contributorPayAddress === recipientPayAddress &&
          isValidEcP256PublicJwk(s.contributorAuthPublicKeyJwk)
      )?.contributorAuthPublicKeyJwk ??
      (await findAuthPublicKeyForPayAddress(recipientPayAddress));

    if (!rawPubKey || !isValidEcP256PublicJwk(rawPubKey)) {
      return NextResponse.json(
        {
          ok: false,
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error:
            "Unauthorized: no contributor ECDSA P-256 public key is bound to this PayAddress.",
        },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const authMessage = buildSettleAuthMessage({
      submissionIds,
      recipientPayAddress,
      authTimestamp,
    });
    const sigValid = await verifyCanonicalSignature(
      authMessage,
      authSignatureBase64,
      rawPubKey
    );
    if (!sigValid) {
      return NextResponse.json(
        {
          ok: false,
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error:
            "Unauthorized: invalid contributor ECDSA P-256 settlement signature.",
        },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const subs: SubmissionRecord[] = [];
    for (const id of submissionIds) {
      const sub = submissionMap.get(id);
      if (!sub) {
        return NextResponse.json(
          {
            ok: false,
            contractAddress: EGOSHIELD_POOL_ADDRESS,
            error: `Submission '${id}' not found on server.`,
          },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }
      if (sub.contributorPayAddress !== recipientPayAddress) {
        return NextResponse.json(
          {
            ok: false,
            contractAddress: EGOSHIELD_POOL_ADDRESS,
            error: `Submission '${id}' does not belong to recipientPayAddress.`,
          },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }
      if (sub.status !== "pending_payout") {
        return NextResponse.json(
          {
            ok: false,
            contractAddress: EGOSHIELD_POOL_ADDRESS,
            error: `Submission '${id}' is already settled and cannot be settled again.`,
          },
          { status: 409, headers: NO_STORE_HEADERS }
        );
      }
      if (!sub.labApprovedAt) {
        return NextResponse.json(
          {
            ok: false,
            contractAddress: EGOSHIELD_POOL_ADDRESS,
            error:
              "Fair-Exchange Enforcement: clip must be approved by the Robotics Lab before payout settlement. Once approved in /labs, earnings settle automatically on EgoShieldPool.",
          },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }
      subs.push(sub);
    }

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
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    for (const id of submissionIds) {
      if (inFlightSettlementSubmissionIds.has(id)) {
        return NextResponse.json(
          {
            ok: false,
            configured: true,
            contractAddress: EGOSHIELD_POOL_ADDRESS,
            error: `Settlement for submission '${id}' is already in progress.`,
          },
          { status: 409, headers: NO_STORE_HEADERS }
        );
      }
    }
    for (const id of submissionIds) {
      inFlightSettlementSubmissionIds.add(id);
    }
    acquiredLock = true;

    // 100% Server-Authoritative Pricing & Commitment Derivation
    let sumUsd = 0;
    let sumBnb = 0;
    for (const sub of subs) {
      const task = taskMap.get(sub.taskId);
      const durationSec = task
        ? Math.max(1, Math.min(task.maxDurationSec, Math.round(sub.durationSec)))
        : Math.max(1, Math.round(sub.durationSec));
      const subUsd = task
        ? Math.max(
            0.05,
            Number(((durationSec / 60) * task.ratePerMinUsd).toFixed(2))
          )
        : Math.max(0.05, Number(sub.payoutUsd.toFixed(2)));
      const subBnb = Number((subUsd / BNB_USD_RATE).toFixed(6));
      sumUsd += subUsd;
      sumBnb += subBnb;
    }

    const totalAmountUsd = Number(sumUsd.toFixed(2));
    const totalAmountBnb = Number(sumBnb.toFixed(6));
    const settledAt = new Date().toISOString();

    const sortedContentCommitments = subs
      .map((s) => s.contentCommitmentSha256)
      .sort();
    const contentRoot = sha256(JSON.stringify(sortedContentCommitments));
    // Deterministic, timestamp-FREE nullifier guarantees idempotent replay protection on-chain
    const nullifierHash = await computeDeterministicSettlementNullifier({
      submissionIds,
      recipientPayAddress,
    });

    // Durable Cross-Instance Per-Submission Lock BEFORE pre-flight or broadcast
    const candidateSettlementId = `stl_${randomBytes(8).toString("hex")}`;
    const reservation = await reserveSubmissionsForSettlement(
      submissionIds,
      candidateSettlementId,
      nullifierHash
    );
    if (!reservation.ok) {
      return NextResponse.json(
        {
          ok: false,
          configured: true,
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error: `Submission '${reservation.conflictingSubmissionId}' is already locked for approval or settlement by another request.`,
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }
    durableSettlementId = candidateSettlementId;
    durableReservedIds = reservation.reservedIds;

    const poolCommitment = sha256(
      JSON.stringify({
        protocol: PROTOCOL,
        chainId: bscTestnet.id,
        contentCommitments: subs.map((s) => s.contentCommitmentSha256),
        totalAmountUsd,
        totalAmountBnb,
        nullifierHash,
      })
    );
    const selectiveDisclosureProof = sha256(
      JSON.stringify({
        schema: "egoshield.selective-disclosure.v1",
        protocol: PROTOCOL,
        chainId: bscTestnet.id,
        recipientPayAddress,
        submissionIds,
        totalAmountUsd,
        totalAmountBnb,
        nullifierHash,
        poolCommitment,
        settledAt,
      })
    );

    const poolCommitmentBytes32 = `0x${poolCommitment}` as `0x${string}`;
    const nullifierHashBytes32 = `0x${nullifierHash}` as `0x${string}`;
    const contentRootBytes32 = `0x${contentRoot}` as `0x${string}`;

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
      args: [nullifierHashBytes32],
    });

    if (alreadyUsed) {
      await transitionSettlementLocks(
        durableReservedIds,
        durableSettlementId,
        "settled"
      );
      broadcastStarted = true;
      return NextResponse.json(
        {
          ok: false,
          configured: true,
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error: "This payout nullifier was already settled on-chain.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    // Point of no return: advance durable lock to broadcast_pending BEFORE writeContract
    await transitionSettlementLocks(
      durableReservedIds,
      durableSettlementId,
      "broadcast_pending"
    );
    broadcastStarted = true;

    const txHash = await walletClient.writeContract({
      address: EGOSHIELD_POOL_ADDRESS,
      abi: EGOSHIELD_POOL_ABI,
      functionName: "settleShieldedBatch",
      args: [
        poolCommitmentBytes32,
        nullifierHashBytes32,
        contentRootBytes32,
        subs.length,
      ],
    });

    const txReceipt = await publicClient.waitForTransactionReceipt({
      hash: txHash,
      confirmations: 1,
      timeout: 60_000,
    });

    if (txReceipt.status !== "success") {
      return NextResponse.json(
        {
          ok: false,
          configured: true,
          txHash,
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error: "On-chain settleShieldedBatch transaction reverted.",
        },
        { status: 500, headers: NO_STORE_HEADERS }
      );
    }

    await transitionSettlementLocks(
      durableReservedIds,
      durableSettlementId,
      "settled",
      txHash
    );

    const receipt: SettlementReceipt = {
      id: `rcpt_${randomBytes(8).toString("hex")}`,
      settledAt,
      chainId: bscTestnet.id,
      chainName: CHAIN_NAME,
      protocol: PROTOCOL,
      contractAddress: EGOSHIELD_POOL_ADDRESS,
      txHash,
      blockNumber: Number(txReceipt.blockNumber),
      isLiveTestnetTx: true,
      settlementMode: "relayer",
      relayerAddress: account.address,
      nullifierHash,
      poolCommitment,
      contentRoot,
      recipientPayAddress,
      contributorAuthPublicKeyJwk: stripPrivateJwkFields(rawPubKey),
      submissionIds,
      totalAmountUsd,
      totalAmountBnb,
      selectiveDisclosureProof,
    };

    await addServerReceipt(receipt);
    await markServerSubmissionsSettled(submissionIds, receipt.id);

    const { contributorAuthPublicKeyJwk: _omitKey, ...clientReceipt } = receipt;
    void _omitKey;

    return NextResponse.json(
      {
        ok: true,
        configured: true,
        receipt: clientReceipt,
        txHash,
        blockNumber: Number(txReceipt.blockNumber),
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        relayerAddress: account.address,
        chainId: bscTestnet.id,
        explorerUrl: `https://testnet.bscscan.com/tx/${txHash}`,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    if (err instanceof PrivateBlobConfigurationError) {
      return NextResponse.json(
        {
          ok: false,
          configured: true,
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error: err.message,
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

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
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        ok: false,
        configured: true,
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        error: message,
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  } finally {
    if (!broadcastStarted && durableSettlementId && durableReservedIds.length > 0) {
      await releaseSettlementReservations(durableReservedIds, durableSettlementId);
    }
    if (acquiredLock) {
      for (const id of submissionIds) {
        inFlightSettlementSubmissionIds.delete(id);
      }
    }
  }
}
