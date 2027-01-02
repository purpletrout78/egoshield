import { NextResponse } from "next/server";
import {
  buildReadWithdrawalsAuthMessage,
  isFreshTimestamp,
  verifyCanonicalSignature,
} from "@/lib/auth-signature";
import {
  findAuthPublicKeyForPayAddress,
  getStorageMode,
  PrivateBlobConfigurationError,
  PrivateBlobUnavailableError,
  readServerReceipts,
} from "@/lib/server-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

const REDACTED_PAY_ADDRESS = "REDACTED_SHIELDED_PAYADDRESS";

// Privacy invariant: never read or log contributor IP headers.
export async function GET(request: Request) {
  try {
    const rawPayAddress =
      request.headers.get("x-egoshield-pay-address")?.trim() ?? "";
    const rawAuthTs = request.headers.get("x-egoshield-auth-ts")?.trim() ?? "";
    const rawAuthSig =
      request.headers.get("x-egoshield-auth-sig")?.trim() ?? "";

    let authenticatedPayAddress: string | null = null;

    if (rawPayAddress && rawAuthTs && rawAuthSig) {
      const authTimestamp = Number(rawAuthTs);
      if (isFreshTimestamp(authTimestamp)) {
        const pubKey = await findAuthPublicKeyForPayAddress(rawPayAddress);
        if (pubKey) {
          const message = buildReadWithdrawalsAuthMessage({
            payAddress: rawPayAddress,
            authTimestamp,
          });
          const valid = await verifyCanonicalSignature(
            message,
            rawAuthSig,
            pubKey
          );
          if (valid) {
            authenticatedPayAddress = rawPayAddress;
          }
        }
      }
    }

    const receipts = await readServerReceipts();
    const sanitizedReceipts = receipts.map((receipt) => {
      const { contributorAuthPublicKeyJwk: _omitKey, ...withoutKey } = receipt;
      void _omitKey;

      if (
        authenticatedPayAddress &&
        withoutKey.recipientPayAddress === authenticatedPayAddress
      ) {
        return withoutKey;
      }

      return {
        ...withoutKey,
        recipientPayAddress: REDACTED_PAY_ADDRESS,
      };
    });

    return NextResponse.json(
      {
        receipts: sanitizedReceipts,
        authenticated: Boolean(authenticatedPayAddress),
        storageMode: getStorageMode(),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    if (
      err instanceof PrivateBlobConfigurationError ||
      err instanceof PrivateBlobUnavailableError
    ) {
      return NextResponse.json(
        { ok: false, error: err.message },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to load receipts.";
    return NextResponse.json(
      { ok: false, error: message },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function POST() {
  return NextResponse.json(
    {
      ok: false,
      error:
        "Direct client receipt minting is disabled. Settlement receipts are created strictly server-side after EgoShieldPool confirmation.",
    },
    { status: 403, headers: NO_STORE_HEADERS }
  );
}
