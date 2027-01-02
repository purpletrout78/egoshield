import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import {
  buildLabRegisterAuthMessage,
  isFreshTimestamp,
  isValidEcP256PublicJwk,
  parseConfiguredLabPublicJwk,
  stripPrivateJwkFields,
  verifyCanonicalSignature,
} from "@/lib/auth-signature";
import {
  PrivateBlobConfigurationError,
  PrivateBlobUnavailableError,
  readRegisteredLabKeys,
  registerServerLabKey,
} from "@/lib/server-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

const LAB_KEY_ID_REGEX = /^[a-zA-Z0-9_-]{6,64}$/;

function isTimingSafeStringEqual(provided: string, expected: string): boolean {
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function getAuthPolicySummary() {
  const productionStrict =
    process.env.EGOSHIELD_PRODUCTION_LAB_AUTH?.trim().toLowerCase() === "true";
  const apiKeyRequired = Boolean(process.env.EGOSHIELD_LAB_API_KEY?.trim());
  const configuredEnvPublicKey = Boolean(
    parseConfiguredLabPublicJwk(process.env.EGOSHIELD_LAB_AUTH_PUBLIC_JWK)
  );
  const openSandboxEnrollment =
    !productionStrict && !apiKeyRequired && !configuredEnvPublicKey;

  return {
    productionStrict,
    apiKeyRequired,
    configuredEnvPublicKey,
    openSandboxEnrollment,
  };
}

// Privacy invariant: never read or log contributor IP addresses.
export async function GET() {
  try {
    const keys = await readRegisteredLabKeys();
    return NextResponse.json(
      {
        ok: true,
        authPolicy: getAuthPolicySummary(),
        registeredLabCount: keys.length,
      },
      { status: 200, headers: NO_STORE_HEADERS }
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
      err instanceof Error
        ? err.message
        : "Failed to read Robotics Lab key registry.";
    return NextResponse.json(
      { ok: false, error: message },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

interface RegisterLabKeyRequestBody {
  labKeyId?: unknown;
  labAlias?: unknown;
  publicKeyJwk?: unknown;
  authTimestamp?: unknown;
  registrationSignatureBase64?: unknown;
}

// Privacy invariant: never read or log contributor IP addresses.
export async function POST(request: Request) {
  const policy = getAuthPolicySummary();
  const requiredLabApiKey = process.env.EGOSHIELD_LAB_API_KEY?.trim();

  if (policy.productionStrict && !requiredLabApiKey) {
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
            "Unauthorized: missing or invalid x-egoshield-lab-key credential required for Lab key registration.",
        },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
  }

  let body: RegisterLabKeyRequestBody;
  try {
    body = (await request.json()) as RegisterLabKeyRequestBody;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON request body." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const labKeyId =
    typeof body?.labKeyId === "string" ? body.labKeyId.trim() : "";
  if (!LAB_KEY_ID_REGEX.test(labKeyId)) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Field 'labKeyId' must be 6-64 characters using letters, numbers, hyphens, or underscores.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const labAlias =
    typeof body?.labAlias === "string" ? body.labAlias.trim() : "";
  if (labAlias.length < 2 || labAlias.length > 120) {
    return NextResponse.json(
      {
        ok: false,
        error: "Field 'labAlias' must be a string between 2 and 120 characters.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  // Strictly reject private JWK fields ('d') — only public ECDSA P-256 keys may ever be sent
  if (!isValidEcP256PublicJwk(body?.publicKeyJwk)) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Field 'publicKeyJwk' must be a valid public-only ECDSA P-256 JWK (private key 'd' is strictly forbidden).",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const registrationSignatureBase64 =
    typeof body?.registrationSignatureBase64 === "string"
      ? body.registrationSignatureBase64.trim()
      : "";
  if (!isFreshTimestamp(body?.authTimestamp) || !registrationSignatureBase64) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Unauthorized: fresh authTimestamp and valid registrationSignatureBase64 proof of key possession are required.",
      },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const cleanPublicJwk = stripPrivateJwkFields(body.publicKeyJwk);
  const proofMessage = buildLabRegisterAuthMessage({
    labKeyId,
    labAlias,
    authTimestamp: body.authTimestamp as number,
  });
  const proofValid = await verifyCanonicalSignature(
    proofMessage,
    registrationSignatureBase64,
    cleanPublicJwk
  );
  if (!proofValid) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Unauthorized: invalid ECDSA P-256 proof-of-possession signature for publicKeyJwk.",
      },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const result = await registerServerLabKey({
      labKeyId,
      labAlias,
      publicKeyJwk: cleanPublicJwk,
      registeredAt: new Date().toISOString(),
      mode: requiredLabApiKey
        ? "production_authorized"
        : "sandbox_open_enrollment",
    });

    if (!result.ok) {
      if (result.reason === "hijack_conflict") {
        return NextResponse.json(
          {
            ok: false,
            error: `Forbidden: labKeyId '${labKeyId}' is already bound to a different ECDSA P-256 public key.`,
          },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }
      return NextResponse.json(
        { ok: false, error: "Invalid public ECDSA P-256 key." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        existed: result.existed,
        labKey: result.record,
        authPolicy: policy,
      },
      { status: result.existed ? 200 : 201, headers: NO_STORE_HEADERS }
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
      err instanceof Error ? err.message : "Failed to register Lab public key.";
    return NextResponse.json(
      { ok: false, error: message },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
