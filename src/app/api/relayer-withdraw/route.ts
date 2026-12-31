import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import {
  createPublicClient,
  createWalletClient,
  fallback,
  http,
  parseEther,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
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
    const relayerBalanceWei = await publicClient.getBalance({
      address: account.address,
    });

    if (relayerBalanceWei <= valueWei) {
      return NextResponse.json(
        {
          ok: false,
          error: `BSC Testnet relayer has insufficient tBNB balance to send ${sendAmountBnb.toFixed(
            6
          )} tBNB plus gas.`,
        },
        { status: 503 }
      );
    }

    const txHash = await walletClient.sendTransaction({
      account,
      chain: bscTestnet,
      to: recipientWalletAddress as `0x${string}`,
      value: valueWei,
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
          error: "On-chain tBNB withdrawal transaction reverted.",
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
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : "Relayer failed to broadcast native tBNB withdrawal on BSC Testnet.";

    return NextResponse.json(
      {
        ok: false,
        error: message,
      },
      { status: 500 }
    );
  }
}
