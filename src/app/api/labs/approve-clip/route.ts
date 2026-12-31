import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import {
  createPublicClient,
  createWalletClient,
  fallback,
  http,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import {
  EGOSHIELD_POOL_ABI,
  EGOSHIELD_POOL_ADDRESS,
} from "@/lib/egoshield-contract";
import {
  addServerReceipt,
  addServerSubmission,
  markServerSubmissionsSettled,
  readServerReceipts,
  readServerSubmissions,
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
const CHAIN_ID = 97;
const CHAIN_NAME = "BNB Smart Chain Testnet";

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

interface ApproveClipRequestBody {
  submissionId?: unknown;
}

// Privacy invariant: never read or log x-forwarded-for or contributor IP addresses.
export async function POST(request: Request) {
  let body: ApproveClipRequestBody;
  try {
    body = (await request.json()) as ApproveClipRequestBody;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const submissionId =
    typeof body?.submissionId === "string" ? body.submissionId.trim() : "";
  if (!submissionId) {
    return NextResponse.json(
      {
        ok: false,
        error: "Field 'submissionId' (non-empty string) is required.",
      },
      { status: 400 }
    );
  }

  let submissions: SubmissionRecord[];
  try {
    submissions = await readServerSubmissions();
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to load submissions.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }

  const sub = submissions.find((item) => item.id === submissionId);
  if (!sub) {
    return NextResponse.json(
      { ok: false, error: `Submission '${submissionId}' not found.` },
      { status: 404 }
    );
  }

  if (sub.status === "settled_privately") {
    const receipts = await readServerReceipts();
    const existingReceipt =
      (sub.settlementReceiptId
        ? receipts.find((r) => r.id === sub.settlementReceiptId)
        : undefined) ??
      receipts.find((r) => r.submissionIds.includes(sub.id)) ??
      null;

    return NextResponse.json(
      {
        ok: true,
        alreadySettled: true,
        submission: sub,
        receipt: existingReceipt,
        ...(existingReceipt?.txHash
          ? {
              explorerUrl: `https://testnet.bscscan.com/tx/${existingReceipt.txHash}`,
            }
          : {}),
      },
      { status: 200 }
    );
  }

  const privateKey = getRelayerPrivateKey();
  if (!privateKey) {
    return NextResponse.json(
      {
        ok: false,
        error: "BSC_TESTNET_RELAYER_PRIVATE_KEY is not configured on server.",
      },
      { status: 503 }
    );
  }

  const settledAt = new Date().toISOString();
  const recipientPayAddress =
    sub.contributorPayAddress?.trim() || "anoma1-egoshield-pool";
  const submissionIds = [sub.id];
  const totalAmountUsd = Number(sub.payoutUsd.toFixed(2));
  const totalAmountBnb = Number(
    (sub.payoutBnbEstimate || sub.payoutUsd / 620).toFixed(6)
  );

  const contentRoot = sha256(JSON.stringify([sub.contentCommitmentSha256]));
  const nullifierHash = sha256(
    JSON.stringify({ submissionIds, recipientPayAddress, settledAt })
  );
  const poolCommitment = sha256(
    JSON.stringify({
      protocol: PROTOCOL,
      chainId: CHAIN_ID,
      contentCommitments: [sub.contentCommitmentSha256],
      totalAmountUsd,
      totalAmountBnb,
      nullifierHash,
    })
  );
  const selectiveDisclosureProof = sha256(
    JSON.stringify({
      schema: "egoshield.selective-disclosure.v1",
      protocol: PROTOCOL,
      chainId: CHAIN_ID,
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
      args: [nullifierHashBytes32],
    });

    if (alreadyUsed) {
      return NextResponse.json(
        {
          ok: false,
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
      args: [
        poolCommitmentBytes32,
        nullifierHashBytes32,
        contentRootBytes32,
        1,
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
          txHash,
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error: "On-chain settleShieldedBatch transaction reverted.",
        },
        { status: 500 }
      );
    }

    const receipt: SettlementReceipt = {
      id: `rcpt_${randomBytes(8).toString("hex")}`,
      settledAt,
      chainId: CHAIN_ID,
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
      submissionIds,
      totalAmountUsd,
      totalAmountBnb,
      selectiveDisclosureProof,
      approvedByLab: true,
    };

    await addServerReceipt(receipt);
    const settledList = await markServerSubmissionsSettled(
      [sub.id],
      receipt.id
    );
    const settledSub = settledList.find((item) => item.id === sub.id) ?? {
      ...sub,
      status: "settled_privately" as const,
      settlementReceiptId: receipt.id,
    };
    const updatedSub: SubmissionRecord = {
      ...settledSub,
      status: "settled_privately",
      settlementReceiptId: receipt.id,
      labApprovedAt: settledAt,
    };
    await addServerSubmission(updatedSub);

    const explorerUrl = `https://testnet.bscscan.com/tx/${txHash}`;

    return NextResponse.json(
      {
        ok: true,
        receipt,
        submission: updatedSub,
        explorerUrl,
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : "Relayer failed to broadcast EgoShieldPool.settleShieldedBatch on BSC Testnet.";

    if (message.includes("NullifierAlreadyUsed")) {
      return NextResponse.json(
        {
          ok: false,
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error: "This payout nullifier was already settled on-chain.",
        },
        { status: 409 }
      );
    }

    return NextResponse.json(
      {
        ok: false,
        contractAddress: EGOSHIELD_POOL_ADDRESS,
        error: message,
      },
      { status: 500 }
    );
  }
}
