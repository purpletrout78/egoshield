import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import {
  createPublicClient,
  createWalletClient,
  fallback,
  formatEther,
  http,
  keccak256,
  parseEther,
  toBytes,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import {
  EGOSHIELD_POOL_ABI,
  EGOSHIELD_POOL_ADDRESS,
} from "@/lib/egoshield-contract";
import {
  addServerWithdrawal,
  getStorageMode,
  readServerWithdrawals,
} from "@/lib/server-store";
import type { WithdrawalRecord } from "@/types/egoshield";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIMARY_BSC_TESTNET_RPC =
  process.env.BSC_TESTNET_RPC_URL?.trim() ||
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545";

const FALLBACK_BSC_TESTNET_RPC = "https://bsc-testnet-rpc.publicnode.com";

const EVM_ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;
const MAX_TESTNET_WITHDRAW_BNB = 0.005;
const MIN_TESTNET_WITHDRAW_BNB = 0.00005;
const MIN_TOPUP_GAS_BUFFER_WEI = parseEther("0.0005");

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

interface RelayerWithdrawRequestBody {
  recipientWalletAddress?: unknown;
  amountBnb?: unknown;
  amountUsd?: unknown;
  sourcePayAddress?: unknown;
  receiptIds?: unknown;
  withdrawalNonce?: unknown;
}

export async function GET() {
  try {
    const withdrawals = await readServerWithdrawals();
    return NextResponse.json({
      withdrawals,
      storageMode: getStorageMode(),
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to load withdrawals.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// Privacy invariant: never read or log x-forwarded-for or contributor IP addresses.
export async function POST(request: Request) {
  let body: RelayerWithdrawRequestBody;
  try {
    body = (await request.json()) as RelayerWithdrawRequestBody;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const recipientWalletAddress =
    typeof body.recipientWalletAddress === "string"
      ? body.recipientWalletAddress.trim()
      : "";
  if (!EVM_ADDRESS_REGEX.test(recipientWalletAddress)) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Invalid recipientWalletAddress (expected a 0x-prefixed 40-hex-character BSC address).",
      },
      { status: 400 }
    );
  }

  if (
    typeof body.amountBnb !== "number" ||
    !Number.isFinite(body.amountBnb) ||
    body.amountBnb <= 0
  ) {
    return NextResponse.json(
      {
        ok: false,
        error: "Invalid amountBnb (expected a finite number greater than 0).",
      },
      { status: 400 }
    );
  }

  const amountUsd =
    typeof body.amountUsd === "number" &&
    Number.isFinite(body.amountUsd) &&
    body.amountUsd >= 0
      ? Number(body.amountUsd.toFixed(2))
      : 0;

  const sourcePayAddress =
    typeof body.sourcePayAddress === "string"
      ? body.sourcePayAddress.trim()
      : "";

  const receiptIds = Array.isArray(body.receiptIds)
    ? Array.from(
        new Set(
          body.receiptIds
            .filter(
              (id): id is string =>
                typeof id === "string" && id.trim().length > 0
            )
            .map((id) => id.trim())
        )
      )
    : [];

  const sendAmountBnb = Number(
    Math.min(
      MAX_TESTNET_WITHDRAW_BNB,
      Math.max(MIN_TESTNET_WITHDRAW_BNB, body.amountBnb)
    ).toFixed(6)
  );

  const nonce =
    typeof body.withdrawalNonce === "string" &&
    body.withdrawalNonce.trim().length > 0
      ? body.withdrawalNonce.trim()
      : randomBytes(16).toString("hex");

  const sortedReceiptIds = [...receiptIds].sort();
  const withdrawalNullifier = keccak256(
    toBytes(
      JSON.stringify({
        recipientWalletAddress: recipientWalletAddress.toLowerCase(),
        sendAmountBnb: sendAmountBnb.toFixed(6),
        sourcePayAddress,
        receiptIds: sortedReceiptIds,
        nonce,
      })
    )
  );

  const privateKey = getRelayerPrivateKey();
  if (!privateKey) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "BSC_TESTNET_RELAYER_PRIVATE_KEY is not configured on the server.",
      },
      { status: 503 }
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

    const valueWei = parseEther(sendAmountBnb.toFixed(6));

    const [alreadyUsed, poolBalanceWei, relayerBalanceWei] = await Promise.all([
      publicClient.readContract({
        address: EGOSHIELD_POOL_ADDRESS,
        abi: EGOSHIELD_POOL_ABI,
        functionName: "isWithdrawalNullifierUsed",
        args: [withdrawalNullifier],
      }),
      publicClient.getBalance({ address: EGOSHIELD_POOL_ADDRESS }),
      publicClient.getBalance({ address: account.address }),
    ]);

    if (alreadyUsed) {
      return NextResponse.json(
        {
          ok: false,
          error: "This withdrawal nullifier was already unshielded on-chain.",
        },
        { status: 409 }
      );
    }

    let escrowTopUpTxHash: `0x${string}` | undefined;
    if (poolBalanceWei < valueWei) {
      const deficitWei = valueWei - poolBalanceWei;
      if (relayerBalanceWei < deficitWei + MIN_TOPUP_GAS_BUFFER_WEI) {
        return NextResponse.json(
          {
            ok: false,
            error: `EgoShieldPool escrow (${formatEther(
              poolBalanceWei
            )} tBNB) and relayer (${formatEther(
              relayerBalanceWei
            )} tBNB) have insufficient tBNB to fund and unshield ${sendAmountBnb.toFixed(
              6
            )} tBNB plus gas.`,
          },
          { status: 503 }
        );
      }

      const topUpHash = await walletClient.sendTransaction({
        account,
        chain: bscTestnet,
        to: EGOSHIELD_POOL_ADDRESS,
        value: deficitWei,
      });

      const topUpReceipt = await publicClient.waitForTransactionReceipt({
        hash: topUpHash,
        confirmations: 1,
        timeout: 60_000,
      });

      if (topUpReceipt.status !== "success") {
        return NextResponse.json(
          {
            ok: false,
            txHash: topUpHash,
            error:
              "Failed to top up EgoShieldPool escrow contract before unshielding payout.",
          },
          { status: 500 }
        );
      }
      escrowTopUpTxHash = topUpHash;
    } else if (relayerBalanceWei === BigInt(0)) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "BSC Testnet relayer has 0 tBNB to cover gas for EgoShieldPool.unshieldPayout.",
        },
        { status: 503 }
      );
    }

    const txHash = await walletClient.writeContract({
      address: EGOSHIELD_POOL_ADDRESS,
      abi: EGOSHIELD_POOL_ABI,
      functionName: "unshieldPayout",
      args: [
        withdrawalNullifier,
        recipientWalletAddress as `0x${string}`,
        valueWei,
      ],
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
          txHash,
          error: "On-chain EgoShieldPool.unshieldPayout transaction reverted.",
        },
        { status: 500 }
      );
    }

    const explorerUrl = `https://testnet.bscscan.com/tx/${txHash}`;
    const withdrawal: WithdrawalRecord = {
      id: `wd_${randomBytes(8).toString("hex")}`,
      withdrawnAt: new Date().toISOString(),
      recipientWalletAddress,
      sourcePayAddress,
      amountUsd,
      amountBnb: sendAmountBnb,
      txHash,
      blockNumber: Number(receipt.blockNumber),
      chainId: bscTestnet.id,
      explorerUrl,
      receiptIds,
    };

    await addServerWithdrawal(withdrawal);

    return NextResponse.json(
      {
        ok: true,
        withdrawal,
        explorerUrl,
        withdrawalNullifier,
        escrowContractAddress: EGOSHIELD_POOL_ADDRESS,
        ...(escrowTopUpTxHash ? { escrowTopUpTxHash } : {}),
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : "Relayer failed to broadcast EgoShieldPool.unshieldPayout on BSC Testnet.";

    if (message.includes("WithdrawalNullifierAlreadyUsed")) {
      return NextResponse.json(
        {
          ok: false,
          error: "This withdrawal nullifier was already unshielded on-chain.",
        },
        { status: 409 }
      );
    }

    if (message.includes("InsufficientEscrow")) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "EgoShieldPool escrow contract has insufficient tBNB balance to release this payout.",
        },
        { status: 503 }
      );
    }

    if (message.includes("Unauthorized")) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Configured relayer key is not authorized as EgoShieldPool operator.",
        },
        { status: 503 }
      );
    }

    return NextResponse.json(
      {
        ok: false,
        error: message,
      },
      { status: 500 }
    );
  }
}
