import { NextResponse } from "next/server";
import {
  addServerReceipt,
  getStorageMode,
  readServerReceipts,
} from "@/lib/server-store";
import type { PrivacyProtocol, SettlementReceipt } from "@/types/egoshield";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_PROTOCOLS: ReadonlySet<PrivacyProtocol> = new Set([
  "AnomaPay Shielded",
  "Nym + AnomaPay",
]);

function parseSettlementReceipt(
  raw: unknown
): { ok: true; data: SettlementReceipt } | { ok: false; error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  const r = raw as Record<string, unknown>;

  const id = typeof r.id === "string" ? r.id.trim() : "";
  const settledAt = typeof r.settledAt === "string" ? r.settledAt.trim() : "";
  const chainName = typeof r.chainName === "string" ? r.chainName.trim() : "";
  const txHash = typeof r.txHash === "string" ? r.txHash.trim() : "";
  const nullifierHash =
    typeof r.nullifierHash === "string" ? r.nullifierHash.trim() : "";
  const poolCommitment =
    typeof r.poolCommitment === "string" ? r.poolCommitment.trim() : "";
  const recipientPayAddress =
    typeof r.recipientPayAddress === "string"
      ? r.recipientPayAddress.trim()
      : "";
  const selectiveDisclosureProof =
    typeof r.selectiveDisclosureProof === "string"
      ? r.selectiveDisclosureProof.trim()
      : "";

  if (
    !id ||
    !settledAt ||
    !chainName ||
    !txHash ||
    !nullifierHash ||
    !poolCommitment ||
    !recipientPayAddress ||
    !selectiveDisclosureProof
  ) {
    return {
      ok: false,
      error:
        "Missing required string fields on SettlementReceipt (id, settledAt, chainName, txHash, nullifierHash, poolCommitment, recipientPayAddress, selectiveDisclosureProof).",
    };
  }

  if (
    typeof r.protocol !== "string" ||
    !VALID_PROTOCOLS.has(r.protocol as PrivacyProtocol)
  ) {
    return {
      ok: false,
      error:
        "Field 'protocol' must be 'AnomaPay Shielded' or 'Nym + AnomaPay'.",
    };
  }

  if (typeof r.chainId !== "number" || !Number.isFinite(r.chainId)) {
    return { ok: false, error: "Field 'chainId' must be a finite number." };
  }

  if (typeof r.isLiveTestnetTx !== "boolean") {
    return {
      ok: false,
      error: "Field 'isLiveTestnetTx' must be a boolean.",
    };
  }

  if (
    typeof r.totalAmountUsd !== "number" ||
    !Number.isFinite(r.totalAmountUsd) ||
    r.totalAmountUsd < 0
  ) {
    return {
      ok: false,
      error: "Field 'totalAmountUsd' must be a non-negative finite number.",
    };
  }

  if (
    typeof r.totalAmountBnb !== "number" ||
    !Number.isFinite(r.totalAmountBnb) ||
    r.totalAmountBnb < 0
  ) {
    return {
      ok: false,
      error: "Field 'totalAmountBnb' must be a non-negative finite number.",
    };
  }

  if (
    !Array.isArray(r.submissionIds) ||
    r.submissionIds.length === 0 ||
    !r.submissionIds.every(
      (item): item is string => typeof item === "string" && item.trim().length > 0
    )
  ) {
    return {
      ok: false,
      error: "Field 'submissionIds' must be a non-empty array of strings.",
    };
  }

  const submissionIds = r.submissionIds.map((item) => item.trim());

  if (
    r.contractAddress !== undefined &&
    typeof r.contractAddress !== "string"
  ) {
    return {
      ok: false,
      error: "Optional field 'contractAddress' must be a string.",
    };
  }

  if (
    r.blockNumber !== undefined &&
    (typeof r.blockNumber !== "number" || !Number.isFinite(r.blockNumber))
  ) {
    return {
      ok: false,
      error: "Optional field 'blockNumber' must be a finite number.",
    };
  }

  if (
    r.settlementMode !== undefined &&
    r.settlementMode !== "relayer" &&
    r.settlementMode !== "wallet"
  ) {
    return {
      ok: false,
      error: "Optional field 'settlementMode' must be 'relayer' or 'wallet'.",
    };
  }

  if (
    r.relayerAddress !== undefined &&
    typeof r.relayerAddress !== "string"
  ) {
    return {
      ok: false,
      error: "Optional field 'relayerAddress' must be a string.",
    };
  }

  if (r.contentRoot !== undefined && typeof r.contentRoot !== "string") {
    return {
      ok: false,
      error: "Optional field 'contentRoot' must be a string.",
    };
  }

  const receipt: SettlementReceipt = {
    id,
    settledAt,
    chainId: r.chainId,
    chainName,
    protocol: r.protocol as PrivacyProtocol,
    ...(typeof r.contractAddress === "string" && r.contractAddress.trim()
      ? { contractAddress: r.contractAddress.trim() }
      : {}),
    txHash,
    ...(typeof r.blockNumber === "number" ? { blockNumber: r.blockNumber } : {}),
    isLiveTestnetTx: r.isLiveTestnetTx,
    ...(r.settlementMode === "relayer" || r.settlementMode === "wallet"
      ? { settlementMode: r.settlementMode }
      : {}),
    ...(typeof r.relayerAddress === "string" && r.relayerAddress.trim()
      ? { relayerAddress: r.relayerAddress.trim() }
      : {}),
    nullifierHash,
    poolCommitment,
    ...(typeof r.contentRoot === "string" && r.contentRoot.trim()
      ? { contentRoot: r.contentRoot.trim() }
      : {}),
    recipientPayAddress,
    submissionIds,
    totalAmountUsd: r.totalAmountUsd,
    totalAmountBnb: r.totalAmountBnb,
    selectiveDisclosureProof,
  };

  return { ok: true, data: receipt };
}

export async function GET() {
  try {
    const receipts = await readServerReceipts();
    return NextResponse.json({
      receipts,
      storageMode: getStorageMode(),
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to load receipts.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const parsed = parseSettlementReceipt(rawBody);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const receipts = await addServerReceipt(parsed.data);
    return NextResponse.json(
      {
        receipts,
        storageMode: getStorageMode(),
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to save receipt.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
