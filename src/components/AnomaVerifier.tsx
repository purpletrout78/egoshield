"use client";

import { useRef, useState, type ChangeEvent, type DragEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileJson,
  KeyRound,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Upload,
  XCircle,
} from "lucide-react";
import { EGOSHIELD_POOL_ADDRESS } from "@/lib/egoshield-contract";
import {
  BSC_TESTNET_CONFIG,
  inspectAnomaPayAddress,
  verifySelectiveDisclosureReceipt,
  type InspectedPayAddress,
  type VerifiedAuditReceiptResult,
} from "@/lib/privacy-wallet";
import { verifyNullifierOnChain } from "@/lib/store";
import type { SettlementReceipt } from "@/types/egoshield";

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

type VerifierTab = "payaddress" | "receipt";

export interface AnomaVerifierProps {
  currentPayAddress?: string | null;
  latestReceipt?: SettlementReceipt | null;
}

function flipSingleBase58Char(address: string): {
  tampered: string;
  index: number;
  originalChar: string;
  replacementChar: string;
} {
  const trimmed = address.trim();
  const startOffset = trimmed.startsWith("anoma1") ? 6 : 0;
  const targetIdx = Math.min(
    trimmed.length - 1,
    Math.max(startOffset, Math.floor((startOffset + trimmed.length) / 2))
  );

  const originalChar = trimmed[targetIdx] ?? "1";
  const alphaIdx = BASE58_ALPHABET.indexOf(originalChar);
  const replacementChar =
    alphaIdx >= 0
      ? BASE58_ALPHABET[(alphaIdx + 1) % BASE58_ALPHABET.length]
      : "2";

  const tampered =
    trimmed.slice(0, targetIdx) +
    replacementChar +
    trimmed.slice(targetIdx + 1);

  return {
    tampered,
    index: targetIdx,
    originalChar,
    replacementChar,
  };
}

function buildAuditWrapperJson(receipt: SettlementReceipt): string {
  return JSON.stringify(
    {
      schema: "egoshield.selective-disclosure.v1",
      generatedAt: receipt.settledAt,
      receipt,
      note: "Private selective disclosure proof for contributor tax/compliance verification. Public BscScan observers only see EgoShieldPool poolCommitment and nullifierHash.",
    },
    null,
    2
  );
}

function shortenAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export default function AnomaVerifier({
  currentPayAddress = null,
  latestReceipt = null,
}: AnomaVerifierProps) {
  const [activeTab, setActiveTab] = useState<VerifierTab>("payaddress");

  // Tab 1: PayAddress Verifier state
  const [addressInput, setAddressInput] = useState<string>("");
  const [verifyingAddress, setVerifyingAddress] = useState<boolean>(false);
  const [addressResult, setAddressResult] =
    useState<InspectedPayAddress | null>(null);
  const [tamperNote, setTamperNote] = useState<string | null>(null);

  // Tab 2: Selective Disclosure Receipt Verifier state
  const [receiptJsonInput, setReceiptJsonInput] = useState<string>("");
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState<boolean>(false);
  const [verifyingReceipt, setVerifyingReceipt] = useState<boolean>(false);
  const [receiptResult, setReceiptResult] =
    useState<VerifiedAuditReceiptResult | null>(null);
  const [receiptTamperNote, setReceiptTamperNote] = useState<string | null>(
    null
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const runAddressVerification = async (value: string) => {
    setVerifyingAddress(true);
    try {
      const inspected = await inspectAnomaPayAddress(value);
      setAddressResult(inspected);
    } finally {
      setVerifyingAddress(false);
    }
  };

  const handleLoadMyPayAddress = async () => {
    if (!currentPayAddress) return;
    setTamperNote(null);
    setAddressInput(currentPayAddress);
    await runAddressVerification(currentPayAddress);
  };

  const handleTamperPayAddress = async () => {
    const base = addressInput.trim() || currentPayAddress?.trim() || "";
    if (!base) return;
    const { tampered, index, originalChar, replacementChar } =
      flipSingleBase58Char(base);
    setAddressInput(tampered);
    setTamperNote(
      `Tamper test flipped character #${index + 1} ('${originalChar}' -> '${replacementChar}')`
    );
    await runAddressVerification(tampered);
  };

  const handleVerifyAddressClick = async () => {
    await runAddressVerification(addressInput);
  };

  const runReceiptVerification = async (rawJson: string) => {
    setVerifyingReceipt(true);
    try {
      const verified = await verifySelectiveDisclosureReceipt(rawJson);
      let enriched: VerifiedAuditReceiptResult = verified;

      if (
        verified.receipt?.nullifierHash &&
        typeof verified.onChainNullifierUsed !== "boolean"
      ) {
        try {
          const onChain = await verifyNullifierOnChain(
            verified.receipt.nullifierHash
          );
          if (onChain.rpcHealthy) {
            enriched = {
              ...verified,
              onChainNullifierUsed: onChain.used,
              onChainContractAddress:
                verified.onChainContractAddress ?? onChain.contractAddress,
            };
          }
        } catch {
          // Preserve client-side verification when RPC is unavailable
        }
      }

      setReceiptResult(enriched);
    } finally {
      setVerifyingReceipt(false);
    }
  };

  const handleLoadLatestReceipt = async () => {
    if (!latestReceipt) return;
    const serialized = buildAuditWrapperJson(latestReceipt);
    setUploadedFileName(null);
    setReceiptTamperNote(null);
    setReceiptJsonInput(serialized);
    await runReceiptVerification(serialized);
  };

  const handleTamperReceiptCent = async () => {
    const raw =
      receiptJsonInput.trim() ||
      (latestReceipt ? buildAuditWrapperJson(latestReceipt) : "");
    if (!raw) return;

    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const target =
        typeof parsed.receipt === "object" &&
        parsed.receipt !== null &&
        !Array.isArray(parsed.receipt)
          ? (parsed.receipt as Record<string, unknown>)
          : parsed;

      if (typeof target.totalAmountUsd === "number") {
        const before = target.totalAmountUsd;
        const after = Number((before + 0.01).toFixed(2));
        target.totalAmountUsd = after;
        const modifiedJson = JSON.stringify(parsed, null, 2);
        setReceiptJsonInput(modifiedJson);
        setReceiptTamperNote(
          `Tamper test modified totalAmountUsd from $${before.toFixed(2)} to $${after.toFixed(2)}`
        );
        await runReceiptVerification(modifiedJson);
      }
    } catch {
      // Let verify handle malformed JSON directly
      await runReceiptVerification(raw);
    }
  };

  const handleJsonFileRead = async (file: File) => {
    const text = await file.text();
    setUploadedFileName(file.name);
    setReceiptTamperNote(null);
    setReceiptJsonInput(text);
    await runReceiptVerification(text);
  };

  const handleFileInputChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await handleJsonFileRead(file);
    e.target.value = "";
  };

  const handleFileDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    await handleJsonFileRead(file);
  };

  const verifiedContractAddress =
    receiptResult?.onChainContractAddress ||
    receiptResult?.receipt?.contractAddress ||
    EGOSHIELD_POOL_ADDRESS;

  return (
    <section className="mt-8 min-w-0 overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/70 sm:mt-10">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-zinc-800 bg-zinc-950/60 px-4 py-4 sm:flex-row sm:items-center sm:px-6 sm:py-5">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-500/30 bg-cyan-500/10 text-cyan-300">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-zinc-100 sm:text-lg">
                AnomaPay &amp; Selective Disclosure Cryptographic Verifier
              </h2>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
                Client-Side + On-Chain BSC Testnet Audit
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              Independently decode 135-byte CRC32 AnomaPay PayAddresses via{" "}
              <code className="break-all font-mono text-zinc-300">
                @anomaorg/anoma-app-sdk
              </code>{" "}
              and recompute SHA-256 selective disclosure audit receipts against{" "}
              <code className="font-mono text-amber-300">EgoShieldPool</code>{" "}
              nullifiers on BSC Testnet.
            </p>
          </div>
        </div>
      </div>

      {/* Interactive Tabs */}
      <div className="grid grid-cols-1 gap-2 border-b border-zinc-800 bg-zinc-950/40 px-4 py-3 sm:flex sm:flex-wrap sm:px-6">
        <button
          type="button"
          onClick={() => setActiveTab("payaddress")}
          className={`inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition sm:w-auto sm:justify-start ${
            activeTab === "payaddress"
              ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-200"
              : "border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
          }`}
        >
          <KeyRound className="h-3.5 w-3.5 shrink-0" />
          <span>Verify AnomaPay PayAddress (135-Byte CRC32)</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("receipt")}
          className={`inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition sm:w-auto sm:justify-start ${
            activeTab === "receipt"
              ? "border-cyan-500/45 bg-cyan-500/15 text-cyan-200"
              : "border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
          }`}
        >
          <FileJson className="h-3.5 w-3.5 shrink-0" />
          <span>Verify Selective Disclosure Audit Proof (JSON)</span>
        </button>
      </div>

      {/* Tab Body */}
      <div className="min-w-0 p-4 sm:p-6">
        {activeTab === "payaddress" ? (
          <div className="min-w-0 space-y-5">
            <div className="min-w-0">
              <label
                htmlFor="anoma-payaddress-input"
                className="block font-mono text-[11px] uppercase tracking-wider text-zinc-400"
              >
                AnomaPay PayAddress (Base58 135-Byte CRC32 or Fallback)
              </label>
              <input
                id="anoma-payaddress-input"
                type="text"
                value={addressInput}
                onChange={(e) => {
                  setAddressInput(e.target.value);
                  setTamperNote(null);
                }}
                placeholder="Paste a 135-byte AnomaPay PayAddress to decode its 4 public keys & CRC32 checksum..."
                spellCheck={false}
                className="mt-2 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-3 font-mono text-base text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/50 focus:outline-none focus:ring-1 focus:ring-emerald-500/30 sm:text-sm"
              />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-2.5">
              <button
                type="button"
                onClick={handleLoadMyPayAddress}
                disabled={!currentPayAddress || verifyingAddress}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-950/80 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:cursor-not-allowed disabled:opacity-45 sm:w-auto"
              >
                <KeyRound className="h-3.5 w-3.5 shrink-0" />
                <span>Load My PayAddress</span>
              </button>

              <button
                type="button"
                onClick={handleTamperPayAddress}
                disabled={
                  (!addressInput.trim() && !currentPayAddress) ||
                  verifyingAddress
                }
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-45 sm:w-auto"
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>Tamper Test (Flip 1 Char)</span>
              </button>

              <button
                type="button"
                onClick={handleVerifyAddressClick}
                disabled={verifyingAddress || !addressInput.trim()}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
              >
                {verifyingAddress ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>Verify Address</span>
              </button>
            </div>

            {tamperNote && (
              <p className="flex min-w-0 items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 font-mono text-[11px] text-amber-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 break-words">{tamperNote}</span>
              </p>
            )}

            {addressResult && (
              <div className="min-w-0 space-y-4">
                {/* Status Banner */}
                {addressResult.valid &&
                addressResult.format === "anoma_135_byte" ? (
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3.5">
                    <div className="flex min-w-0 items-start gap-2.5 sm:items-center">
                      <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400 sm:mt-0" />
                      <div className="min-w-0">
                        <p className="font-mono text-xs font-bold tracking-wide text-emerald-300">
                          VALID 135-BYTE ANOMAPAY PAYADDRESS (CRC32 OK)
                        </p>
                        <p className="mt-0.5 text-xs text-emerald-200/80">
                          Decoded 4 independent elliptic-curve / commitment keys
                          and verified 4-byte CRC32 integrity checksum.
                        </p>
                      </div>
                    </div>
                    <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10px] font-medium text-emerald-200">
                      {addressResult.sdkVerified
                        ? "@anomaorg/anoma-app-sdk"
                        : "Format Verified"}{" "}
                      · {addressResult.totalBytes ?? 135}B
                    </span>
                  </div>
                ) : addressResult.valid &&
                  addressResult.format === "fallback_anoma1" ? (
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-500/35 bg-cyan-500/10 px-4 py-3.5">
                    <div className="flex min-w-0 items-start gap-2.5 sm:items-center">
                      <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-cyan-300 sm:mt-0" />
                      <div className="min-w-0">
                        <p className="font-mono text-xs font-bold tracking-wide text-cyan-200">
                          VALID FALLBACK ANOMA1 PAYADDRESS (SHA-256 CHECKSUM OK)
                        </p>
                        <p className="mt-0.5 text-xs text-cyan-100/80">
                          Valid Web Crypto fallback address (
                          {addressResult.totalBytes ?? 37} bytes) generated when
                          WASM SDK bindings are unavailable.
                        </p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex min-w-0 items-start gap-2.5 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3.5">
                    <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-400" />
                    <div className="min-w-0">
                      <p className="font-mono text-xs font-bold tracking-wide text-red-300">
                        INVALID / CRC32 MISMATCH
                      </p>
                      <p className="mt-0.5 break-words text-xs text-red-200/85">
                        {addressResult.error ??
                          "CRC32 checksum mismatch or invalid 135-byte AnomaPay PayAddress encoding."}
                      </p>
                    </div>
                  </div>
                )}

                {/* 4-Row Cryptographic Breakdown */}
                {addressResult.valid &&
                  addressResult.format === "anoma_135_byte" &&
                  addressResult.authorityPublicKeyHex && (
                    <div className="min-w-0 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/85">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-3.5 py-2.5 sm:px-4">
                        <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                          Decoded 4-Key Cryptographic Payload
                        </span>
                        <span className="font-mono text-[11px] text-emerald-300">
                          33B + 33B + 33B + 32B + 4B CRC32 ={" "}
                          {addressResult.totalBytes ?? 135}B
                        </span>
                      </div>

                      <div className="divide-y divide-zinc-800/80 font-mono text-xs">
                        <div className="grid min-w-0 gap-1.5 px-3.5 py-3 sm:grid-cols-[210px_56px_1fr] sm:items-center sm:px-4">
                          <span className="min-w-0 text-zinc-400">
                            Authority Public Key
                          </span>
                          <span className="w-fit rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/25">
                            33B
                          </span>
                          <code className="min-w-0 break-all text-zinc-200">
                            {addressResult.authorityPublicKeyHex}
                          </code>
                        </div>

                        <div className="grid min-w-0 gap-1.5 px-3.5 py-3 sm:grid-cols-[210px_56px_1fr] sm:items-center sm:px-4">
                          <span className="min-w-0 text-zinc-400">
                            Discovery Public Key
                          </span>
                          <span className="w-fit rounded bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-300 ring-1 ring-cyan-500/25">
                            33B
                          </span>
                          <code className="min-w-0 break-all text-cyan-200/90">
                            {addressResult.discoveryPublicKeyHex}
                          </code>
                        </div>

                        <div className="grid min-w-0 gap-1.5 px-3.5 py-3 sm:grid-cols-[210px_56px_1fr] sm:items-center sm:px-4">
                          <span className="min-w-0 text-zinc-400">
                            Encryption Public Key
                          </span>
                          <span className="w-fit rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/25">
                            33B
                          </span>
                          <code className="min-w-0 break-all text-emerald-300/90">
                            {addressResult.encryptionPublicKeyHex}
                          </code>
                        </div>

                        <div className="grid min-w-0 gap-1.5 px-3.5 py-3 sm:grid-cols-[210px_56px_1fr] sm:items-center sm:px-4">
                          <span className="min-w-0 text-zinc-400">
                            Nullifier Key Commitment
                          </span>
                          <span className="w-fit rounded bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300 ring-1 ring-amber-500/25">
                            32B
                          </span>
                          <code className="min-w-0 break-all text-amber-300/90">
                            {addressResult.nullifierKeyCommitmentHex}
                          </code>
                        </div>
                      </div>
                    </div>
                  )}
              </div>
            )}
          </div>
        ) : (
          <div className="min-w-0 space-y-5">
            {/* JSON File Dropzone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFile(true);
              }}
              onDragLeave={() => setIsDraggingFile(false)}
              onDrop={handleFileDrop}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              className={`flex min-w-0 cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-4 py-5 text-center transition ${
                isDraggingFile
                  ? "border-cyan-400 bg-cyan-500/10"
                  : "border-zinc-700 bg-zinc-950/70 hover:border-cyan-500/50 hover:bg-zinc-950"
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleFileInputChange}
                className="hidden"
              />
              <Upload className="h-5 w-5 text-cyan-300" />
              <p className="mt-2 text-xs font-medium text-zinc-200">
                Drop an exported{" "}
                <code className="break-all font-mono text-cyan-300">
                  egoshield-audit-proof-*.json
                </code>{" "}
                file here, or tap to upload
              </p>
              <p className="mt-1 max-w-full truncate font-mono text-[11px] text-zinc-500">
                {uploadedFileName
                  ? `Loaded file: ${uploadedFileName}`
                  : "Supports both wrapped audit files and raw SettlementReceipt JSON"}
              </p>
            </div>

            {/* Raw JSON Textarea */}
            <div className="min-w-0">
              <label
                htmlFor="audit-proof-json-input"
                className="block font-mono text-[11px] uppercase tracking-wider text-zinc-400"
              >
                Selective Disclosure Audit Proof JSON
              </label>
              <textarea
                id="audit-proof-json-input"
                rows={7}
                value={receiptJsonInput}
                onChange={(e) => {
                  setReceiptJsonInput(e.target.value);
                  setReceiptTamperNote(null);
                }}
                placeholder='Paste downloaded audit JSON here (e.g. { "schema": "egoshield.selective-disclosure.v1", "receipt": { ... } })...'
                spellCheck={false}
                className="mt-2 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 p-3.5 font-mono text-base text-zinc-200 placeholder:text-zinc-600 focus:border-cyan-500/50 focus:outline-none focus:ring-1 focus:ring-cyan-500/30 sm:text-sm"
              />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-2.5">
              <button
                type="button"
                onClick={handleLoadLatestReceipt}
                disabled={!latestReceipt || verifyingReceipt}
                title={
                  latestReceipt
                    ? `Load receipt ${latestReceipt.id}`
                    : "Claim a shielded payout above first to generate a receipt"
                }
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-950/80 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:border-cyan-500/50 hover:text-cyan-300 disabled:cursor-not-allowed disabled:opacity-45 sm:w-auto"
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                <span>Load Latest Receipt</span>
              </button>

              <button
                type="button"
                onClick={handleTamperReceiptCent}
                disabled={
                  (!receiptJsonInput.trim() && !latestReceipt) ||
                  verifyingReceipt
                }
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-45 sm:w-auto"
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>Tamper Test (+$0.01)</span>
              </button>

              <button
                type="button"
                onClick={() => runReceiptVerification(receiptJsonInput)}
                disabled={verifyingReceipt || !receiptJsonInput.trim()}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
              >
                {verifyingReceipt ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>Verify Audit Proof</span>
              </button>
            </div>

            {receiptTamperNote && (
              <p className="flex min-w-0 items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 font-mono text-[11px] text-amber-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 break-words">{receiptTamperNote}</span>
              </p>
            )}

            {receiptResult && (
              <div className="min-w-0 space-y-4">
                {/* Verification Result Banner */}
                {receiptResult.valid ? (
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3.5">
                    <div className="flex min-w-0 items-start gap-2.5 sm:items-center">
                      <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400 sm:mt-0" />
                      <div className="min-w-0">
                        <p className="font-mono text-xs font-bold tracking-wide text-emerald-300">
                          PROOF VERIFIED (UNMODIFIED)
                        </p>
                        <p className="mt-0.5 text-xs text-emerald-200/80">
                          Recomputed canonical SHA-256 matches the selective
                          disclosure proof and the recipient PayAddress is
                          cryptographically valid.
                        </p>
                      </div>
                    </div>

                    {typeof receiptResult.onChainNullifierUsed === "boolean" && (
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-mono text-[11px] font-semibold ring-1 ${
                          receiptResult.onChainNullifierUsed
                            ? "bg-emerald-500/20 text-emerald-200 ring-emerald-400/40"
                            : "bg-amber-500/15 text-amber-200 ring-amber-400/40"
                        }`}
                      >
                        {receiptResult.onChainNullifierUsed ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                        )}
                        <span>
                          {receiptResult.onChainNullifierUsed
                            ? "On-Chain Nullifier: SPENT ON BSC TESTNET"
                            : "On-Chain Nullifier: NOT FOUND"}
                        </span>
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3.5">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-400" />
                      <div className="min-w-0">
                        <p className="font-mono text-xs font-bold tracking-wide text-red-300">
                          {receiptResult.proofHashMatches
                            ? "INVALID PAYADDRESS / AUDIT FAILED"
                            : "TAMPERED / HASH MISMATCH"}
                        </p>
                        <p className="mt-0.5 break-words text-xs text-red-200/85">
                          {receiptResult.error ??
                            "Recomputed SHA-256 proof digest does not match the claimed selectiveDisclosureProof."}
                        </p>
                      </div>
                    </div>

                    {typeof receiptResult.onChainNullifierUsed === "boolean" && (
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-mono text-[11px] font-semibold ring-1 ${
                          receiptResult.onChainNullifierUsed
                            ? "bg-emerald-500/20 text-emerald-200 ring-emerald-400/40"
                            : "bg-amber-500/15 text-amber-200 ring-amber-400/40"
                        }`}
                      >
                        {receiptResult.onChainNullifierUsed
                          ? "On-Chain Nullifier: SPENT ON BSC TESTNET"
                          : "On-Chain Nullifier: NOT FOUND"}
                      </span>
                    )}
                  </div>
                )}

                {/* Hash Comparison Panel */}
                {(receiptResult.claimedProofHash ||
                  receiptResult.recomputedProofHash) && (
                  <div className="min-w-0 space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/85 p-3.5 font-mono text-xs sm:p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/90 pb-2.5">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                        SHA-256 Proof &amp; On-Chain Integrity Comparison
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ring-1 ${
                            receiptResult.proofHashMatches
                              ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30"
                              : "bg-red-500/15 text-red-300 ring-red-500/30"
                          }`}
                        >
                          {receiptResult.proofHashMatches
                            ? "SHA-256: MATCH"
                            : "SHA-256: MISMATCH"}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ring-1 ${
                            receiptResult.payAddressValid
                              ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30"
                              : "bg-red-500/15 text-red-300 ring-red-500/30"
                          }`}
                        >
                          {receiptResult.payAddressValid
                            ? "PayAddress: VALID"
                            : "PayAddress: INVALID"}
                        </span>
                        {typeof receiptResult.onChainNullifierUsed ===
                          "boolean" && (
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ring-1 ${
                              receiptResult.onChainNullifierUsed
                                ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30"
                                : "bg-amber-500/15 text-amber-300 ring-amber-500/30"
                            }`}
                          >
                            {receiptResult.onChainNullifierUsed
                              ? "On-Chain Nullifier: SPENT ON BSC TESTNET"
                              : "On-Chain Nullifier: NOT FOUND"}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="min-w-0">
                      <span className="text-[11px] text-zinc-500">
                        Claimed Proof SHA-256
                      </span>
                      <p className="mt-0.5 min-w-0 break-all text-zinc-200">
                        {receiptResult.claimedProofHash || "—"}
                      </p>
                    </div>

                    <div className="min-w-0">
                      <span className="text-[11px] text-zinc-500">
                        Recomputed SHA-256
                      </span>
                      <p
                        className={`mt-0.5 min-w-0 break-all ${
                          receiptResult.proofHashMatches
                            ? "text-emerald-300"
                            : "text-red-300"
                        }`}
                      >
                        {receiptResult.recomputedProofHash || "—"}
                      </p>
                    </div>
                  </div>
                )}

                {/* Receipt Summary + EgoShieldPool & BscScan Links */}
                {receiptResult.receipt && (
                  <div className="flex min-w-0 flex-col justify-between gap-4 rounded-xl border border-zinc-800 bg-zinc-950/75 p-4 lg:flex-row lg:items-center">
                    <div className="grid min-w-0 gap-3 font-mono text-xs sm:grid-cols-3 sm:gap-6">
                      <div className="min-w-0">
                        <p className="text-[10px] uppercase tracking-wider text-zinc-500">
                          Settled Total
                        </p>
                        <p className="mt-0.5 font-semibold text-emerald-400">
                          ${receiptResult.receipt.totalAmountUsd.toFixed(2)}{" "}
                          <span className="text-amber-300">
                            ({receiptResult.receipt.totalAmountBnb.toFixed(5)}{" "}
                            tBNB)
                          </span>
                        </p>
                      </div>
                      <div className="min-w-0">
                        <p className="text-[10px] uppercase tracking-wider text-zinc-500">
                          Protocol &amp; Batch
                        </p>
                        <p className="mt-0.5 text-zinc-200">
                          {receiptResult.receipt.protocol} ·{" "}
                          {receiptResult.receipt.submissionIds.length} clip
                          {receiptResult.receipt.submissionIds.length === 1
                            ? ""
                            : "s"}
                        </p>
                      </div>
                      <div className="min-w-0">
                        <p className="text-[10px] uppercase tracking-wider text-zinc-500">
                          Receipt ID
                        </p>
                        <p className="mt-0.5 min-w-0 truncate text-zinc-300">
                          {receiptResult.receipt.id}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                      <a
                        href={`${BSC_TESTNET_CONFIG.explorerUrl}/address/${verifiedContractAddress}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex min-h-[44px] w-full shrink-0 items-center justify-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2 font-mono text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/20 sm:w-auto"
                        title={verifiedContractAddress}
                      >
                        <span>
                          EgoShieldPool ({shortenAddress(verifiedContractAddress)})
                        </span>
                        <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                      </a>

                      {receiptResult.receipt.isLiveTestnetTx &&
                        receiptResult.receipt.txHash && (
                          <a
                            href={`${BSC_TESTNET_CONFIG.explorerUrl}/tx/${receiptResult.receipt.txHash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex min-h-[44px] w-full shrink-0 items-center justify-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25 sm:w-auto"
                          >
                            <span>Verify Tx on BscScan</span>
                            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                          </a>
                        )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
