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
  buildReadWithdrawalsAuthMessage,
  buildWithdrawAuthMessage,
  hashPayAddress,
  isFreshTimestamp,
  verifyCanonicalSignature,
} from "@/lib/auth-signature";
import {
  EGOSHIELD_POOL_ABI,
  EGOSHIELD_POOL_ADDRESS,
} from "@/lib/egoshield-contract";
import {
  confirmDailyWithdrawalQuota,
  DuplicateWithdrawalReceiptError,
  findAuthPublicKeyForPayAddress,
  getRecentWithdrawalsStats,
  getStorageMode,
  getWithdrawnReceiptIdSet,
  PrivateBlobConfigurationError,
  readServerReceipts,
  readServerWithdrawals,
  recordServerWithdrawalAtomic,
  releaseDailyWithdrawalQuota,
  releaseWithdrawalReservations,
  reserveDailyWithdrawalQuota,
  reserveReceiptsForWithdrawal,
  transitionWithdrawalLocks,
} from "@/lib/server-store";
import type { SettlementReceipt, WithdrawalRecord } from "@/types/egoshield";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIMARY_BSC_TESTNET_RPC =
  process.env.BSC_TESTNET_RPC_URL?.trim() ||
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545";

const FALLBACK_BSC_TESTNET_RPC = "https://bsc-testnet-rpc.publicnode.com";

const EVM_ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;
const MAX_TESTNET_WITHDRAW_BNB = 0.005;
const MIN_TESTNET_WITHDRAW_BNB = 0.00005;

const RATE_LIMIT_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_ACCOUNT_WITHDRAWALS_24H = 10;
const MAX_ACCOUNT_BNB_24H = 0.01;
const MAX_GLOBAL_BNB_24H = 0.025;
const ENTITLEMENT_RPC_TIMEOUT_MS = 10_000;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

const inFlightReceiptIds = new Set<string>();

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

function normalizeBytes32(value: string): `0x${string}` | null {
  const stripped = value.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(stripped)) {
    return null;
  }
  return `0x${stripped}`;
}

async function checkSettlementNullifierUsedOnChain(
  publicClient: ReturnType<typeof createPublicClient>,
  nullifierBytes32: `0x${string}`
): Promise<boolean> {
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
        () => reject(new Error("BSC Testnet RPC nullifier verification timed out.")),
        ENTITLEMENT_RPC_TIMEOUT_MS
      );
    });
    const used = await Promise.race([rpcCall, timeoutPromise]);
    return Boolean(used);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface RelayerWithdrawRequestBody {
  recipientWalletAddress?: unknown;
  sourcePayAddress?: unknown;
  receiptIds?: unknown;
  authTimestamp?: unknown;
  authSignatureBase64?: unknown;
}

// Privacy invariant: never read or log contributor IP addresses.
export async function GET(request: Request) {
  try {
    const allWithdrawals = await readServerWithdrawals();

    const payAddress =
      request.headers.get("x-egoshield-pay-address")?.trim() ?? "";
    const rawAuthTs = request.headers.get("x-egoshield-auth-ts")?.trim() ?? "";
    const authSig = request.headers.get("x-egoshield-auth-sig")?.trim() ?? "";

    if (!payAddress || !rawAuthTs || !authSig) {
      return NextResponse.json(
        {
          withdrawals: [],
          authenticated: false,
          aggregateCount: allWithdrawals.length,
          storageMode: getStorageMode(),
        },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }

    const authTimestamp = Number(rawAuthTs);
    if (!isFreshTimestamp(authTimestamp)) {
      return NextResponse.json(
        {
          withdrawals: [],
          authenticated: false,
          aggregateCount: allWithdrawals.length,
          storageMode: getStorageMode(),
        },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }

    const pubKey = await findAuthPublicKeyForPayAddress(payAddress);
    if (!pubKey) {
      return NextResponse.json(
        {
          withdrawals: [],
          authenticated: false,
          aggregateCount: allWithdrawals.length,
          storageMode: getStorageMode(),
        },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }

    const message = buildReadWithdrawalsAuthMessage({
      payAddress,
      authTimestamp,
    });
    const isValid = await verifyCanonicalSignature(message, authSig, pubKey);
    if (!isValid) {
      return NextResponse.json(
        {
          withdrawals: [],
          authenticated: false,
          aggregateCount: allWithdrawals.length,
          storageMode: getStorageMode(),
        },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }

    const payAddressHash = await hashPayAddress(payAddress);
    const mine = allWithdrawals
      .filter((w) => w.sourcePayAddressHash === payAddressHash)
      .map((w) => {
        const { sourcePayAddress: _omitLegacyPayAddress, ...safe } = w;
        void _omitLegacyPayAddress;
        return safe;
      });

    return NextResponse.json(
      {
        withdrawals: mine,
        authenticated: true,
        aggregateCount: allWithdrawals.length,
        storageMode: getStorageMode(),
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    if (err instanceof PrivateBlobConfigurationError) {
      return NextResponse.json(
        { ok: false, error: err.message },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to load withdrawals.";
    return NextResponse.json(
      { ok: false, error: message },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

// Privacy invariant: never read or log contributor IP addresses.
export async function POST(request: Request) {
  let body: RelayerWithdrawRequestBody;
  try {
    body = (await request.json()) as RelayerWithdrawRequestBody;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON request body." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const recipientWalletAddress =
    typeof body?.recipientWalletAddress === "string"
      ? body.recipientWalletAddress.trim()
      : "";
  if (!EVM_ADDRESS_REGEX.test(recipientWalletAddress)) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Invalid recipientWalletAddress (expected a 0x-prefixed 40-hex-character BSC address).",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const sourcePayAddress =
    typeof body?.sourcePayAddress === "string"
      ? body.sourcePayAddress.trim()
      : "";
  if (!sourcePayAddress) {
    return NextResponse.json(
      {
        ok: false,
        error: "Field 'sourcePayAddress' (non-empty string) is required.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (
    !Array.isArray(body?.receiptIds) ||
    body.receiptIds.length === 0 ||
    !body.receiptIds.every(
      (id): id is string => typeof id === "string" && id.trim().length > 0
    )
  ) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Field 'receiptIds' must be a non-empty array of unique settlement receipt IDs.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const trimmedReceiptIds = body.receiptIds.map((id) => id.trim());
  if (new Set(trimmedReceiptIds).size !== trimmedReceiptIds.length) {
    return NextResponse.json(
      {
        ok: false,
        error: "Field 'receiptIds' must not contain duplicate receipt IDs.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
  const sortedReceiptIds = [...trimmedReceiptIds].sort();

  const authSignatureBase64 =
    typeof body?.authSignatureBase64 === "string"
      ? body.authSignatureBase64.trim()
      : "";
  if (!isFreshTimestamp(body?.authTimestamp) || !authSignatureBase64) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Unauthorized: fresh authTimestamp and valid authSignatureBase64 are required.",
      },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }
  const authTimestamp = body.authTimestamp as number;

  let acquiredLock = false;
  let durableWithdrawalId: string | null = null;
  let durableReservedIds: string[] = [];
  let reservedQuotaDateKey: string | null = null;
  let broadcastStarted = false;
  try {
    // Cryptographic Contributor Authentication
    const pubKey = await findAuthPublicKeyForPayAddress(sourcePayAddress);
    const authMessage = buildWithdrawAuthMessage({
      recipientWalletAddress,
      sourcePayAddress,
      receiptIds: sortedReceiptIds,
      authTimestamp,
    });
    if (
      !pubKey ||
      !(await verifyCanonicalSignature(authMessage, authSignatureBase64, pubKey))
    ) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Unauthorized: invalid or unregistered contributor ECDSA P-256 withdrawal signature.",
        },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    // Atomic In-Flight Lock per receiptId
    for (const rid of sortedReceiptIds) {
      if (inFlightReceiptIds.has(rid)) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "A withdrawal involving one or more of these receipts is already in progress.",
          },
          { status: 409, headers: NO_STORE_HEADERS }
        );
      }
    }
    for (const rid of sortedReceiptIds) {
      inFlightReceiptIds.add(rid);
    }
    acquiredLock = true;

    // Server Receipt Verification & Double-Withdraw Prevention
    const [receipts, alreadyWithdrawn] = await Promise.all([
      readServerReceipts(),
      getWithdrawnReceiptIdSet(),
    ]);

    const receiptMap = new Map<string, SettlementReceipt>(
      receipts.map((r: SettlementReceipt) => [r.id, r])
    );

    const matchedReceipts: SettlementReceipt[] = [];
    for (const rid of sortedReceiptIds) {
      const r = receiptMap.get(rid);
      if (!r) {
        return NextResponse.json(
          {
            ok: false,
            error: `Settlement receipt '${rid}' not found.`,
          },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }
      if (r.recipientPayAddress !== sourcePayAddress) {
        return NextResponse.json(
          {
            ok: false,
            error: `Receipt '${rid}' does not belong to the authenticated PayAddress.`,
          },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }
      if (alreadyWithdrawn.has(rid)) {
        return NextResponse.json(
          {
            ok: false,
            error: "One or more receipts have already been withdrawn.",
          },
          { status: 409, headers: NO_STORE_HEADERS }
        );
      }
      matchedReceipts.push(r);
    }

    // 100% Server-Priced Withdrawal Calculation (ignoring any client amountBnb/amountUsd)
    const verifiedTotalUsd = Number(
      matchedReceipts
        .reduce((sum, r) => sum + r.totalAmountUsd, 0)
        .toFixed(2)
    );
    const verifiedTotalBnb = Number(
      matchedReceipts
        .reduce((sum, r) => sum + r.totalAmountBnb, 0)
        .toFixed(6)
    );

    if (!Number.isFinite(verifiedTotalBnb) || verifiedTotalBnb <= 0) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Verified server receipts have a non-positive withdrawable tBNB balance.",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const sendAmountBnb = Number(
      Math.min(
        MAX_TESTNET_WITHDRAW_BNB,
        Math.max(MIN_TESTNET_WITHDRAW_BNB, verifiedTotalBnb)
      ).toFixed(6)
    );

    // Rate Limit & Daily Cap Enforcement
    const sourcePayAddressHash = await hashPayAddress(sourcePayAddress);
    const stats = await getRecentWithdrawalsStats(
      RATE_LIMIT_WINDOW_MS,
      sourcePayAddressHash
    );
    if (
      stats.accountCount >= MAX_ACCOUNT_WITHDRAWALS_24H ||
      stats.accountBnb + sendAmountBnb > MAX_ACCOUNT_BNB_24H + 1e-9 ||
      stats.globalBnb + sendAmountBnb > MAX_GLOBAL_BNB_24H + 1e-9
    ) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Withdrawal rate limit or 24-hour shielded pool cap exceeded. Please try again later.",
        },
        { status: 429, headers: NO_STORE_HEADERS }
      );
    }

    // On-Chain Entitlement Check (Strictly Fail-Closed!)
    const nullifierBytes32List: `0x${string}`[] = [];
    for (const r of matchedReceipts) {
      const normalized = r.nullifierHash
        ? normalizeBytes32(r.nullifierHash)
        : null;
      if (!normalized) {
        return NextResponse.json(
          {
            ok: false,
            error: `Receipt '${r.id}' does not contain a valid settlement nullifierHash.`,
          },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }
      nullifierBytes32List.push(normalized);
    }

    const transport = createBscTransport(20_000);
    const publicClient = createPublicClient({
      chain: bscTestnet,
      transport,
    });

    try {
      const usedFlags = await Promise.all(
        nullifierBytes32List.map((n) =>
          checkSettlementNullifierUsedOnChain(publicClient, n)
        )
      );
      if (usedFlags.some((used) => !used)) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "On-chain entitlement check failed: one or more settlement receipt nullifiers are not burned on EgoShieldPool.",
          },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }
    } catch {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Fail-closed: unable to verify settlement nullifiers on EgoShieldPool (BSC Testnet RPC unavailable).",
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    // Deterministic Withdrawal Nullifier (mathematically prevents duplicate unshielding)
    const withdrawalNullifier = keccak256(
      toBytes(
        `egoshield:unshield:v1:${sourcePayAddressHash}:${sortedReceiptIds.join(",")}`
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
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const account = privateKeyToAccount(privateKey);
    const walletClient = createWalletClient({
      account,
      chain: bscTestnet,
      transport,
    });

    const valueWei = parseEther(sendAmountBnb.toFixed(6));

    // Durable Cross-Instance Atomic Per-Receipt Reservation BEFORE any broadcast
    const candidateWithdrawalId = `wd_${randomBytes(8).toString("hex")}`;
    const reservation = await reserveReceiptsForWithdrawal(
      sortedReceiptIds,
      candidateWithdrawalId,
      withdrawalNullifier
    );
    if (!reservation.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: `Receipt '${reservation.conflictingReceiptId}' is already reserved or withdrawn by another request.`,
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }
    durableWithdrawalId = candidateWithdrawalId;
    durableReservedIds = reservation.reservedIds;

    // Atomic Cross-Instance Daily Quota Reservation (prevents concurrent cap bypass)
    const quotaReservation = await reserveDailyWithdrawalQuota({
      withdrawalId: candidateWithdrawalId,
      sourcePayAddressHash,
      amountBnb: sendAmountBnb,
      maxAccountCount: MAX_ACCOUNT_WITHDRAWALS_24H,
      maxAccountBnb: MAX_ACCOUNT_BNB_24H,
      maxGlobalBnb: MAX_GLOBAL_BNB_24H,
      baselineStats: stats,
    });
    if (!quotaReservation.ok) {
      await releaseWithdrawalReservations(durableReservedIds, durableWithdrawalId);
      return NextResponse.json(
        {
          ok: false,
          error:
            "Withdrawal rate limit or 24-hour shielded pool cap exceeded. Please try again later.",
        },
        { status: 429, headers: NO_STORE_HEADERS }
      );
    }
    reservedQuotaDateKey = quotaReservation.dateKey;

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
      await releaseWithdrawalReservations(durableReservedIds, durableWithdrawalId);
      return NextResponse.json(
        {
          ok: false,
          error: "This withdrawal nullifier was already unshielded on-chain.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    // Strictly NO Relayer Auto-Drain: fail closed if EgoShieldPool escrow is insufficient
    if (poolBalanceWei < valueWei) {
      await releaseWithdrawalReservations(durableReservedIds, durableWithdrawalId);
      return NextResponse.json(
        {
          ok: false,
          error:
            "EgoShieldPool escrow balance is insufficient to cover this withdrawal.",
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    if (relayerBalanceWei === BigInt(0)) {
      await releaseWithdrawalReservations(durableReservedIds, durableWithdrawalId);
      return NextResponse.json(
        {
          ok: false,
          error:
            "BSC Testnet relayer has 0 tBNB to cover gas for EgoShieldPool.unshieldPayout.",
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    // Point of no return: transition durable locks to broadcast_pending BEFORE tx dispatch
    await transitionWithdrawalLocks(
      durableReservedIds,
      durableWithdrawalId,
      "broadcast_pending"
    );
    broadcastStarted = true;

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
          error: "On-chain EgoShieldPool.unshieldPayout transaction reverted.",
        },
        { status: 500, headers: NO_STORE_HEADERS }
      );
    }

    const explorerUrl = `https://testnet.bscscan.com/tx/${txHash}`;
    const withdrawal: WithdrawalRecord = {
      id: durableWithdrawalId,
      withdrawnAt: new Date().toISOString(),
      recipientWalletAddress,
      sourcePayAddressHash,
      amountUsd: verifiedTotalUsd,
      amountBnb: sendAmountBnb,
      txHash,
      blockNumber: Number(txReceipt.blockNumber),
      chainId: bscTestnet.id,
      explorerUrl,
      receiptIds: sortedReceiptIds,
    };

    await transitionWithdrawalLocks(
      durableReservedIds,
      durableWithdrawalId,
      "confirmed",
      txHash
    );
    if (reservedQuotaDateKey) {
      await confirmDailyWithdrawalQuota(
        durableWithdrawalId,
        reservedQuotaDateKey
      );
    }
    await recordServerWithdrawalAtomic(withdrawal);

    return NextResponse.json(
      {
        ok: true,
        withdrawal,
        explorerUrl,
        withdrawalNullifier,
        escrowContractAddress: EGOSHIELD_POOL_ADDRESS,
      },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    if (err instanceof DuplicateWithdrawalReceiptError) {
      return NextResponse.json(
        {
          ok: false,
          error: err.message || "One or more receipts have already been withdrawn.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    if (err instanceof PrivateBlobConfigurationError) {
      return NextResponse.json(
        { ok: false, error: err.message },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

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
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    if (message.includes("InsufficientEscrow")) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "EgoShieldPool escrow balance is insufficient to cover this withdrawal.",
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    if (message.includes("Unauthorized")) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Configured relayer key is not authorized as EgoShieldPool operator.",
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { ok: false, error: message },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  } finally {
    if (!broadcastStarted && durableWithdrawalId) {
      if (reservedQuotaDateKey) {
        await releaseDailyWithdrawalQuota(
          durableWithdrawalId,
          reservedQuotaDateKey
        );
      }
      if (durableReservedIds.length > 0) {
        await releaseWithdrawalReservations(
          durableReservedIds,
          durableWithdrawalId
        );
      }
    }
    if (acquiredLock) {
      for (const rid of sortedReceiptIds) {
        inFlightReceiptIds.delete(rid);
      }
    }
  }
}
