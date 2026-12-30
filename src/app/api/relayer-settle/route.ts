import { NextResponse } from "next/server";
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  http,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BSC_TESTNET_RPC =
  process.env.BSC_TESTNET_RPC_URL ||
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545";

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
      chainId: bscTestnet.id,
      chainName: bscTestnet.name,
    });
  }

  try {
    const account = privateKeyToAccount(privateKey);
    const publicClient = createPublicClient({
      chain: bscTestnet,
      transport: http(BSC_TESTNET_RPC, { timeout: 5000 }),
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
      relayerAddress: account.address,
      balanceBnb,
      chainId: bscTestnet.id,
      chainName: bscTestnet.name,
    });
  } catch {
    return NextResponse.json({
      configured: false,
      chainId: bscTestnet.id,
      chainName: bscTestnet.name,
    });
  }
}

interface RelayerSettleRequestBody {
  poolCommitment?: string;
  nullifierHash?: string;
  recipientPayAddress?: string;
  submissionIds?: string[];
}

export async function POST(request: Request) {
  const privateKey = getRelayerPrivateKey();
  if (!privateKey) {
    return NextResponse.json({
      ok: false,
      configured: false,
      error:
        "Gasless BSC Testnet relayer is not configured yet (set BSC_TESTNET_RELAYER_PRIVATE_KEY in Vercel).",
    });
  }

  let body: RelayerSettleRequestBody;
  try {
    body = (await request.json()) as RelayerSettleRequestBody;
  } catch {
    return NextResponse.json(
      { ok: false, configured: true, error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const rawCommitment = (body.poolCommitment ?? "").trim().replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(rawCommitment)) {
    return NextResponse.json(
      {
        ok: false,
        configured: true,
        error: "Invalid poolCommitment (expected 64-char SHA-256 hex).",
      },
      { status: 400 }
    );
  }

  try {
    const account = privateKeyToAccount(privateKey);
    const walletClient = createWalletClient({
      account,
      chain: bscTestnet,
      transport: http(BSC_TESTNET_RPC, { timeout: 15000 }),
    });

    const dataHex = `0x${rawCommitment}` as Hex;

    // 0-value shielded pool commitment transaction paid by the relayer on BSC Testnet
    const txHash = await walletClient.sendTransaction({
      to: account.address,
      value: BigInt(0),
      data: dataHex,
    });

    return NextResponse.json({
      ok: true,
      configured: true,
      txHash,
      relayerAddress: account.address,
      chainId: bscTestnet.id,
      explorerUrl: `https://testnet.bscscan.com/tx/${txHash}`,
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : "Relayer failed to broadcast BSC Testnet commitment.";
    return NextResponse.json(
      { ok: false, configured: true, error: message },
      { status: 500 }
    );
  }
}
