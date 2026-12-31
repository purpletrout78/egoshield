import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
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
  buildLabApproveAuthMessage,
  computeDeterministicSettlementNullifier,
  isFreshTimestamp,
  isValidEcP256PublicJwk,
  parseConfiguredLabPublicJwk,
  stripPrivateJwkFields,
  verifyCanonicalSignature,
} from "@/lib/auth-signature";
import {
  EGOSHIELD_POOL_ABI,
  EGOSHIELD_POOL_ADDRESS,
} from "@/lib/egoshield-contract";
import { sanitizeSubmissionForClient } from "@/lib/lab-keys";
import {
  addServerReceipt,
  addServerSubmission,
  findAuthPublicKeyForPayAddress,
  findRegisteredLabKey,
  markServerSubmissionsSettled,
  PrivateBlobConfigurationError,
  readServerReceipts,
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
const CHAIN_ID = 97;
const CHAIN_NAME = "BNB Smart Chain Testnet";
const BNB_USD_RATE = 620;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

const inFlightApproveSubmissionIds = new Set<string>();

function sha256(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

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

function getRelayerPrivateKey(): Hex | null {
  const raw = process.env.BSC_TESTNET_RELAYER_PRIVATE_KEY?.trim();
  if (!raw) return null;
  const normalized = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalized)) {
    return null;
  }
  return normalized as Hex;
}

function sanitizeReceiptForResponse(
  receipt: SettlementReceipt | null
): SettlementReceipt | null {
  if (!receipt) return null;
  const { contributorAuthPublicKeyJwk: _omitKey, ...clean } = receipt;
  void _omitKey;
  return clean;
}

interface ApproveClipRequestBody {
  submissionId?: unknown;
  labKeyId?: unknown;
  authTimestamp?: unknown;
  labSignatureBase64?: unknown;
}

// Privacy invariant: never read or log contributor IP addresses.
export async function POST(request: Request) {
  // Lab Auth Gate #1: Production Lab API Secret (strictly fail-closed when production flag is set)
  const strictProdAuth =
    process.env.EGOSHIELD_PRODUCTION_LAB_AUTH?.trim().toLowerCase() === "true";
  const requiredLabApiKey = process.env.EGOSHIELD_LAB_API_KEY?.trim();
  if (strictProdAuth && !requiredLabApiKey) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Strict production Lab auth is enabled (EGOSHIELD_PRODUCTION_LAB_AUTH=true) but EGOSHIELD_LAB_API_KEY is not configured on the server.",
      },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }
  if (requiredLabApiKey) {
    const providedLabKey =
      request.headers.get("x-egoshield-lab-key")?.trim() ?? "";
    if (
      !providedLabKey ||
      !isTimingSafeStringEqual(providedLabKey, requiredLabApiKey)
    ) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Unauthorized: missing or invalid x-egoshield-lab-key credential.",
        },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
  }

  let body: ApproveClipRequestBody;
  try {
    body = (await request.json()) as ApproveClipRequestBody;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON request body." },
      { status: 400, headers: NO_STORE_HEADERS }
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
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  // Lab Auth Gate #2: Registered Lab ECDSA P-256 Signature (Zero Hardcoded Private Keys)
  const labKeyId =
    typeof body?.labKeyId === "string" ? body.labKeyId.trim() : "";
  const labSignatureBase64 =
    typeof body.labSignatureBase64 === "string"
      ? body.labSignatureBase64.trim()
      : "";
  if (!labKeyId || !isFreshTimestamp(body.authTimestamp) || !labSignatureBase64) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Unauthorized: labKeyId, fresh authTimestamp, and valid labSignatureBase64 are required.",
      },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  let acquiredLock = false;
  let durableSettlementId: string | null = null;
  let durableReservedIds: string[] = [];
  let broadcastStarted = false;
  try {
    const [submissions, tasks, registeredKey] = await Promise.all([
      readServerSubmissions(),
      readServerTasks(),
      findRegisteredLabKey(labKeyId),
    ]);

    const configuredEnvPubKey = parseConfiguredLabPublicJwk(
      process.env.EGOSHIELD_LAB_AUTH_PUBLIC_JWK
    );

    const sub = submissions.find((item) => item.id === submissionId);
    const task = sub ? tasks.find((t) => t.id === sub.taskId) : undefined;

    // Resolve authoritative public key strictly from server-side trust sources
    let authoritativePubKey: JsonWebKey | null = null;
    if (task?.labKeyId && isValidEcP256PublicJwk(task.labAuthPublicKeyJwk)) {
      // Custom Lab-created bounty: strictly bound to its owning Lab's registered key
      if (labKeyId !== task.labKeyId) {
        return NextResponse.json(
          {
            ok: false,
            error: `Forbidden: bounty '${task.id}' is owned by Lab key '${task.labKeyId}', not '${labKeyId}'.`,
          },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }
      authoritativePubKey = stripPrivateJwkFields(task.labAuthPublicKeyJwk);
    } else if (configuredEnvPubKey && !registeredKey) {
      authoritativePubKey = configuredEnvPubKey;
    } else if (registeredKey) {
      // In strict mode with EGOSHIELD_LAB_AUTH_PUBLIC_JWK set and no API key, reject sandbox keys
      if (
        configuredEnvPubKey &&
        !requiredLabApiKey &&
        registeredKey.mode !== "production_authorized"
      ) {
        authoritativePubKey = configuredEnvPubKey;
      } else {
        authoritativePubKey = stripPrivateJwkFields(registeredKey.publicKeyJwk);
      }
    }

    if (!authoritativePubKey) {
      return NextResponse.json(
        {
          ok: false,
          error: `Unauthorized: Robotics Lab key '${labKeyId}' is not registered on the server.`,
        },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const labAuthMessage = buildLabApproveAuthMessage({
      submissionId,
      labKeyId,
      authTimestamp: body.authTimestamp as number,
    });
    const labSigValid = await verifyCanonicalSignature(
      labAuthMessage,
      labSignatureBase64,
      authoritativePubKey
    );
    if (!labSigValid) {
      return NextResponse.json(
        {
          ok: false,
          error: "Unauthorized: invalid Robotics Lab ECDSA P-256 signature.",
        },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const authMode = requiredLabApiKey
      ? "production_api_key_plus_registered_ecdsa"
      : configuredEnvPubKey
        ? "production_env_public_key_ecdsa"
        : "sandbox_registered_public_key";

    if (!sub) {
      return NextResponse.json(
        { ok: false, error: `Submission '${submissionId}' not found.` },
        { status: 404, headers: NO_STORE_HEADERS }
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
          authMode,
          submission: sanitizeSubmissionForClient(sub),
          receipt: sanitizeReceiptForResponse(existingReceipt),
          ...(existingReceipt?.txHash
            ? {
                explorerUrl: `https://testnet.bscscan.com/tx/${existingReceipt.txHash}`,
              }
            : {}),
        },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }

    const privateKey = getRelayerPrivateKey();
    if (!privateKey) {
      return NextResponse.json(
        {
          ok: false,
          error: "BSC_TESTNET_RELAYER_PRIVATE_KEY is not configured on server.",
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    if (inFlightApproveSubmissionIds.has(sub.id)) {
      return NextResponse.json(
        {
          ok: false,
          error: `Approval settlement for submission '${sub.id}' is already in progress.`,
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }
    inFlightApproveSubmissionIds.add(sub.id);
    acquiredLock = true;

    // Server-Authoritative Payout Recomputation from stored submission + task
    const durationSec = task
      ? Math.max(1, Math.min(task.maxDurationSec, Math.round(sub.durationSec)))
      : Math.max(1, Math.round(sub.durationSec));
    const totalAmountUsd = task
      ? Math.max(
          0.05,
          Number(((durationSec / 60) * task.ratePerMinUsd).toFixed(2))
        )
      : Math.max(0.05, Number(sub.payoutUsd.toFixed(2)));
    const totalAmountBnb = Number((totalAmountUsd / BNB_USD_RATE).toFixed(6));

    const settledAt = new Date().toISOString();
    const recipientPayAddress =
      sub.contributorPayAddress?.trim() || "anoma1-egoshield-pool";
    const submissionIds = [sub.id];

    const boundContributorPubKey =
      sub.contributorAuthPublicKeyJwk &&
      isValidEcP256PublicJwk(sub.contributorAuthPublicKeyJwk)
        ? stripPrivateJwkFields(sub.contributorAuthPublicKeyJwk)
        : sub.contributorPayAddress?.trim()
          ? await findAuthPublicKeyForPayAddress(
              sub.contributorPayAddress.trim()
            )
          : null;

    const contentRoot = sha256(JSON.stringify([sub.contentCommitmentSha256]));
    // Deterministic, timestamp-FREE nullifier prevents concurrent double-settlement on-chain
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
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error: "This payout nullifier was already settled on-chain.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    // Point of no return: mark durable settlement lock broadcast_pending BEFORE writeContract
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
      ...(boundContributorPubKey &&
      isValidEcP256PublicJwk(boundContributorPubKey)
        ? {
            contributorAuthPublicKeyJwk: stripPrivateJwkFields(
              boundContributorPubKey
            ),
          }
        : {}),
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
      durationSec,
      payoutUsd: totalAmountUsd,
      payoutBnbEstimate: totalAmountBnb,
      status: "settled_privately",
      settlementReceiptId: receipt.id,
      labApprovedAt: settledAt,
    };
    await addServerSubmission(updatedSub);

    const explorerUrl = `https://testnet.bscscan.com/tx/${txHash}`;

    return NextResponse.json(
      {
        ok: true,
        authMode,
        receipt: sanitizeReceiptForResponse(receipt),
        submission: sanitizeSubmissionForClient(updatedSub),
        explorerUrl,
      },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    if (err instanceof PrivateBlobConfigurationError) {
      return NextResponse.json(
        {
          ok: false,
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
          contractAddress: EGOSHIELD_POOL_ADDRESS,
          error: "This payout nullifier was already settled on-chain.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        ok: false,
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
      inFlightApproveSubmissionIds.delete(submissionId);
    }
  }
}
