import { randomHex, sha256Hex } from "@/lib/crypto";
import { extractGatewayId } from "@/lib/nym-client";
import type { NymRoutingProof } from "@/types/egoshield";

export { extractGatewayId };

export type FlowOriginSide =
  | "browser_client"
  | "browser_nym_wasm"
  | "server_relayer";

export type FlowTransport =
  | "HTTPS"
  | "WSS"
  | "Sphinx-3-Hop"
  | "JSON-RPC"
  | "Blob-API";

export type FlowIpExposure =
  | "first_party_zero_ip_logged"
  | "nym_entry_gateway_only"
  | "unlinkable_3_hop_mixnet"
  | "server_egress_only";

export interface OutboundFlowEntry {
  id: string;
  endpoint: string;
  methods: string[];
  originSide: FlowOriginSide;
  destination: string;
  transport: FlowTransport;
  mixnetProtected: boolean;
  contributorIpVisibleToDestination: boolean;
  ipExposure: FlowIpExposure;
  payloadSummary: string;
  privacyInvariant: string;
}

/**
 * Exhaustive inventory of every first-party API route, Nym Mixnet browser flow,
 * and server-isolated egress connection in EgoShield.
 *
 * Automated tests verify that every route directory under `src/app/api/`
 * is documented here and that zero API routes inspect contributor IP headers.
 */
export const OUTBOUND_NETWORK_FLOWS: OutboundFlowEntry[] = [
  // --- First-Party Same-Origin API Routes (13 routes) ---
  {
    id: "api_tasks",
    endpoint: "/api/tasks",
    methods: ["GET", "POST"],
    originSide: "browser_client",
    destination: "First-party EgoShield Next.js API",
    transport: "HTTPS",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "first_party_zero_ip_logged",
    payloadSummary:
      "Confidential POV robotics bounty listings and lab bounty creation requests.",
    privacyInvariant:
      "Zero IP header reads or logging; on-chain registerBountyCommitment executes server-side via relayer.",
  },
  {
    id: "api_submissions",
    endpoint: "/api/submissions",
    methods: ["GET", "POST", "PATCH"],
    originSide: "browser_client",
    destination: "First-party EgoShield Next.js API",
    transport: "HTTPS",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "first_party_zero_ip_logged",
    payloadSummary:
      "Sanitized clip metadata, SHA-256 ciphertext commitments, QA metrics, and Nym Sphinx routing proofs.",
    privacyInvariant:
      "Zero IP logging; sanitizeSubmissionForClient strips wrappedKeyBase64 from every client response.",
  },
  {
    id: "api_clips_upload",
    endpoint: "/api/clips",
    methods: ["POST"],
    originSide: "browser_client",
    destination: "First-party EgoShield Next.js API",
    transport: "HTTPS",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "first_party_zero_ip_logged",
    payloadSummary:
      "Client-side AES-256-GCM encrypted video ciphertext (faces redacted & audio stripped on device, <= 15 MB).",
    privacyInvariant:
      "Server receives opaque ciphertext only; raw unredacted video and plaintext AES keys never leave the browser.",
  },
  {
    id: "api_clips_download",
    endpoint: "/api/clips/[id]",
    methods: ["GET"],
    originSide: "browser_client",
    destination: "First-party EgoShield Next.js API",
    transport: "HTTPS",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "first_party_zero_ip_logged",
    payloadSummary:
      "Streams raw AES-256-GCM encrypted clip ciphertext (*.enc) for lab decryption.",
    privacyInvariant:
      "Ciphertext is cryptographically useless without fair-exchange key release after on-chain settlement.",
  },
  {
    id: "api_clips_key_release",
    endpoint: "/api/clips/[id]/key",
    methods: ["GET"],
    originSide: "browser_client",
    destination: "First-party EgoShield Next.js API",
    transport: "HTTPS",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "first_party_zero_ip_logged",
    payloadSummary:
      "Fair-Exchange RSA-OAEP-256 wrapped AES key release after settlement verification.",
    privacyInvariant:
      "Fail-closed HTTP 402/403 until payment settles and EgoShieldPool.isNullifierUsed verifies server-side.",
  },
  {
    id: "api_receipts",
    endpoint: "/api/receipts",
    methods: ["GET", "POST"],
    originSide: "browser_client",
    destination: "First-party EgoShield Next.js API",
    transport: "HTTPS",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "first_party_zero_ip_logged",
    payloadSummary:
      "Shielded settlement receipts (poolCommitment, nullifierHash, selectiveDisclosureProof).",
    privacyInvariant:
      "Stores cryptographic settlement commitments only; zero IP addresses or personal identity fields.",
  },
  {
    id: "api_verify_clip",
    endpoint: "/api/verify-clip",
    methods: ["GET", "POST"],
    originSide: "browser_client",
    destination: "First-party EgoShield Next.js API",
    transport: "HTTPS",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "first_party_zero_ip_logged",
    payloadSummary:
      "Up to 4 already-redacted JPEG frames + motion metrics for task match & PII safety verification.",
    privacyInvariant:
      "Proxies VLM verification server-side so contributor browsers never connect to Gemini or OpenAI directly.",
  },
  {
    id: "api_labs_register_key",
    endpoint: "/api/labs/register-key",
    methods: ["GET", "POST"],
    originSide: "browser_client",
    destination: "First-party EgoShield Next.js API",
    transport: "HTTPS",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "first_party_zero_ip_logged",
    payloadSummary:
      "Multi-Lab public ECDSA P-256 JWK registration and auth policy inspection (strictly rejects private 'd' fields).",
    privacyInvariant:
      "Zero IP header reads or logging; stores public ECDSA JWKs only with anti-hijacking key binding.",
  },
  {
    id: "api_labs_approve_clip",
    endpoint: "/api/labs/approve-clip",
    methods: ["POST"],
    originSide: "browser_client",
    destination: "First-party EgoShield Next.js API",
    transport: "HTTPS",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "first_party_zero_ip_logged",
    payloadSummary:
      "Lab approval trigger submitting EgoShieldPool.settleShieldedBatch via gasless server relayer.",
    privacyInvariant:
      "Explicit zero-IP invariant; broadcasts on-chain settlement using server relayer egress only.",
  },
  {
    id: "api_relayer_settle",
    endpoint: "/api/relayer-settle",
    methods: ["GET", "POST"],
    originSide: "browser_client",
    destination: "First-party EgoShield Next.js API",
    transport: "HTTPS",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "first_party_zero_ip_logged",
    payloadSummary:
      "Gasless shielded settlement payload (poolCommitment, nullifierHash, contentRoot, clipCount).",
    privacyInvariant:
      "Explicit zero-IP invariant; contributor browsers never contact BSC RPC nodes or expose a wallet.",
  },
  {
    id: "api_relayer_withdraw",
    endpoint: "/api/relayer-withdraw",
    methods: ["GET", "POST"],
    originSide: "browser_client",
    destination: "First-party EgoShield Next.js API",
    transport: "HTTPS",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "first_party_zero_ip_logged",
    payloadSummary:
      "ECDSA-authenticated unshielding withdrawal request (destination 0x wallet, server-priced receipt IDs, durable locks & daily quota).",
    privacyInvariant:
      "Explicit zero-IP invariant; EgoShieldPool.unshieldPayout executes strictly from server relayer and stores hashed PayAddresses only.",
  },
  {
    id: "api_relayer_withdraw_reconcile",
    endpoint: "/api/relayer-withdraw/reconcile",
    methods: ["POST"],
    originSide: "browser_client",
    destination: "First-party EgoShield Next.js API",
    transport: "HTTPS",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "first_party_zero_ip_logged",
    payloadSummary:
      "Authenticated reconciliation of stale abandoned withdrawal reservations verified live against EgoShieldPool.",
    privacyInvariant:
      "Explicit zero-IP invariant; BSC Testnet RPC checks execute strictly server-side with fail-closed semantics.",
  },
  {
    id: "api_chain_state",
    endpoint: "/api/chain-state",
    methods: ["GET"],
    originSide: "browser_client",
    destination: "First-party EgoShield Next.js API",
    transport: "HTTPS",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "first_party_zero_ip_logged",
    payloadSummary:
      "Read-only EgoShieldPool stats and on-chain nullifier verification (?nullifier=...).",
    privacyInvariant:
      "Server-proxied RPC reads prevent contributor browsers from leaking IP addresses to public BSC RPC providers.",
  },

  // --- Nym Mixnet Browser Flows (3 flows) ---
  {
    id: "nym_validator_discovery",
    endpoint: "https://validator.nymtech.net/api",
    methods: ["GET"],
    originSide: "browser_nym_wasm",
    destination: "Nym Mainnet Validator API",
    transport: "HTTPS",
    mixnetProtected: true,
    contributorIpVisibleToDestination: true,
    ipExposure: "nym_entry_gateway_only",
    payloadSummary:
      "Read-only Nym mixnet topology and active gateway directory fetched by @nymproject/sdk-full-fat WASM.",
    privacyInvariant:
      "Public network topology bootstrap only; contains zero contributor clip data, wallet addresses, or commitments.",
  },
  {
    id: "nym_gateway_websocket",
    endpoint: "wss://<nym-gateway>:9000",
    methods: ["WSS"],
    originSide: "browser_nym_wasm",
    destination: "Live Nym Mainnet Entry Gateway",
    transport: "WSS",
    mixnetProtected: true,
    contributorIpVisibleToDestination: true,
    ipExposure: "nym_entry_gateway_only",
    payloadSummary:
      "Authenticated Sphinx packet tunnel between the browser WASM client and selected Nym entry gateway.",
    privacyInvariant:
      "Entry gateway observes encrypted constant-size Sphinx packets only; cannot inspect payload or final destination.",
  },
  {
    id: "nym_sphinx_3hop_routing",
    endpoint: "nym://sphinx-3-hop-mixnet",
    methods: ["SPHINX"],
    originSide: "browser_nym_wasm",
    destination: "Nym 3-Hop Mixnet (Layer 1 -> Layer 2 -> Layer 3 Mixnodes)",
    transport: "Sphinx-3-Hop",
    mixnetProtected: true,
    contributorIpVisibleToDestination: false,
    ipExposure: "unlinkable_3_hop_mixnet",
    payloadSummary:
      "Onion-encrypted SHA-256 clip commitment & nonce envelopes routed through 3 independent mixnodes with cover traffic.",
    privacyInvariant:
      "Sender IP and timing correlation are cryptographically broken across 3 mix hops; verified via real decrypted echo.",
  },

  // --- Server-Side Isolated Flows (3 flows: Browser NEVER touches these directly) ---
  {
    id: "server_bsc_testnet_rpc",
    endpoint: "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
    methods: ["POST"],
    originSide: "server_relayer",
    destination:
      "BNB Smart Chain Testnet RPC (Chain 97, fallback bsc-testnet-rpc.publicnode.com)",
    transport: "JSON-RPC",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "server_egress_only",
    payloadSummary:
      "Server-relayed EgoShieldPool calls (registerBountyCommitment, settleShieldedBatch, unshieldPayout, isNullifierUsed).",
    privacyInvariant:
      "originSide=server_relayer: contributor browsers NEVER call BSC RPC directly, eliminating RPC-layer IP correlation.",
  },
  {
    id: "server_gemini_vision_api",
    endpoint: "https://generativelanguage.googleapis.com",
    methods: ["POST"],
    originSide: "server_relayer",
    destination:
      "Gemini Vision API (server-side proxy from /api/verify-clip, optional OpenAI fallback)",
    transport: "HTTPS",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "server_egress_only",
    payloadSummary:
      "Server-proxied chore verification and PII safety audit over already-redacted JPEG frames.",
    privacyInvariant:
      "originSide=server_relayer: contributor browser IP and API keys are completely isolated from external AI APIs.",
  },
  {
    id: "server_private_vercel_blob",
    endpoint: "vercel-blob://egoshield/*",
    methods: ["GET", "PUT"],
    originSide: "server_relayer",
    destination: "Private Vercel Blob Store (or local server /tmp fallback)",
    transport: "Blob-API",
    mixnetProtected: false,
    contributorIpVisibleToDestination: false,
    ipExposure: "server_egress_only",
    payloadSummary:
      "Encrypted AES-256-GCM clip ciphertexts and JSON registries accessed strictly via server-side BLOB_READ_WRITE_TOKEN.",
    privacyInvariant:
      "originSide=server_relayer: contributor browsers never connect to third-party object storage directly.",
  },
];

export const DIRECT_RPC_BYPASS_DOMAINS: readonly string[] = [
  "bnbchain.org",
  "publicnode.com",
  "bscscan.com",
  "infura.io",
  "alchemy.com",
  "ankr.com",
  "nodereal.io",
];

export const DIRECT_AI_API_LEAK_DOMAINS: readonly string[] = [
  "generativelanguage.googleapis.com",
  "api.openai.com",
];

export const TRACKER_OR_FONT_LEAK_DOMAINS: readonly string[] = [
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  "google-analytics.com",
  "googletagmanager.com",
  "segment.io",
  "segment.com",
  "mixpanel.com",
  "amplitude.com",
  "doubleclick.net",
];

export const NYM_INFRA_DOMAINS: readonly string[] = ["nymtech.net"];

/**
 * Synthetic bypass/tracker URLs used exclusively by the interactive
 * "Simulate Bypass Leak Test" control in NymAuditPanel so reviewers can verify
 * the detector flags direct RPC bypasses and third-party font/tracker leaks.
 */
export const SIMULATED_LEAK_PROBE_URLS: readonly string[] = [
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
  "https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap",
];

export type NetworkEntryInput =
  | string
  | {
      name: string;
      initiatorType?: string;
      duration?: number;
    };

export type NetworkLeakCategory =
  | "direct_rpc_bypass"
  | "direct_ai_api_leak"
  | "tracker_or_font_leak"
  | "unknown_third_party";

export interface NetworkLeakEntry {
  url: string;
  host: string;
  category: NetworkLeakCategory;
  reason: string;
  initiatorType?: string;
}

export interface BrowserNetworkAuditResult {
  clean: boolean;
  totalEntries: number;
  sameOriginCount: number;
  nymInfraCount: number;
  leaks: NetworkLeakEntry[];
  directRpcBypassDetected: boolean;
  directAiApiLeakDetected: boolean;
  trackerLeakDetected: boolean;
  auditedAt: string;
}

function hostMatchesDomain(hostname: string, domain: string): boolean {
  const normalizedHost = hostname.toLowerCase();
  const normalizedDomain = domain.toLowerCase();
  return (
    normalizedHost === normalizedDomain ||
    normalizedHost.endsWith(`.${normalizedDomain}`)
  );
}

function hostMatchesAny(
  hostname: string,
  domains: readonly string[]
): string | null {
  for (const domain of domains) {
    if (hostMatchesDomain(hostname, domain)) {
      return domain;
    }
  }
  return null;
}

function isNymGatewayWebSocket(parsed: URL): boolean {
  if (parsed.protocol !== "wss:" && parsed.protocol !== "ws:") {
    return false;
  }
  if (hostMatchesAny(parsed.hostname, NYM_INFRA_DOMAINS)) {
    return true;
  }
  // Nym mixnet gateways listen on port 9000 (plain) or 9001 (TLS WSS) by default, or Nym-labeled proxies
  if (parsed.port === "9000" || parsed.port === "9001") {
    return true;
  }
  if (/(^|[.-])nym([.-]|$)/i.test(parsed.hostname)) {
    return true;
  }
  return false;
}

/**
 * Classifies every browser PerformanceResourceTiming / URL entry against EgoShield's
 * strict zero-IP-leak policy into `same_origin_api`, `nym_mixnet_infra`, or `leaks`.
 *
 * Explicitly detects:
 * - Direct browser RPC bypasses (bnbchain.org, publicnode.com, bscscan.com, infura.io, alchemy.com, ankr.com, nodereal.io)
 * - Direct browser AI API leaks (generativelanguage.googleapis.com, api.openai.com)
 * - Third-party font/tracker leaks (fonts.googleapis.com, fonts.gstatic.com, GA/GTM, Segment, Mixpanel, Amplitude, DoubleClick, or unknown external hosts)
 */
export function auditBrowserNetworkEntries(
  entries: readonly NetworkEntryInput[],
  pageOrigin: string
): BrowserNetworkAuditResult {
  let originUrl: URL | null = null;
  try {
    originUrl = new URL(pageOrigin);
  } catch {
    originUrl = null;
  }

  let totalEntries = 0;
  let sameOriginCount = 0;
  let nymInfraCount = 0;
  let directRpcBypassDetected = false;
  let directAiApiLeakDetected = false;
  let trackerLeakDetected = false;
  const leaks: NetworkLeakEntry[] = [];

  for (const rawEntry of entries) {
    const rawUrl =
      typeof rawEntry === "string" ? rawEntry.trim() : rawEntry?.name?.trim();
    const initiatorType =
      typeof rawEntry === "string" ? undefined : rawEntry?.initiatorType;

    if (!rawUrl) {
      continue;
    }

    let parsed: URL;
    try {
      parsed = originUrl ? new URL(rawUrl, originUrl.origin) : new URL(rawUrl);
    } catch {
      continue;
    }

    totalEntries += 1;

    // Local browser-only blob: / data: / about: resources never leave the device
    if (
      parsed.protocol === "blob:" ||
      parsed.protocol === "data:" ||
      parsed.protocol === "about:"
    ) {
      sameOriginCount += 1;
      continue;
    }

    // Same-origin HTTP(S) or same-host WebSocket (e.g. local dev HMR)
    if (
      originUrl &&
      (parsed.origin === originUrl.origin ||
        ((parsed.protocol === "ws:" || parsed.protocol === "wss:") &&
          parsed.host === originUrl.host))
    ) {
      sameOriginCount += 1;
      continue;
    }

    const hostname = parsed.hostname.toLowerCase();

    // 1. Direct RPC Bypass check (always evaluated before WSS/Nym allowlist)
    const matchedRpc = hostMatchesAny(hostname, DIRECT_RPC_BYPASS_DOMAINS);
    if (matchedRpc) {
      directRpcBypassDetected = true;
      leaks.push({
        url: parsed.href,
        host: hostname,
        category: "direct_rpc_bypass",
        reason: `Direct browser blockchain RPC/explorer request to ${matchedRpc} bypasses EgoShield server relayer isolation.`,
        initiatorType,
      });
      continue;
    }

    // 2. Direct AI Vision API Leak check
    const matchedAi = hostMatchesAny(hostname, DIRECT_AI_API_LEAK_DOMAINS);
    if (matchedAi) {
      directAiApiLeakDetected = true;
      leaks.push({
        url: parsed.href,
        host: hostname,
        category: "direct_ai_api_leak",
        reason: `Direct browser AI API request to ${matchedAi} bypasses /api/verify-clip server proxy.`,
        initiatorType,
      });
      continue;
    }

    // 3. Known Font / Analytics Tracker Leak check
    const matchedTracker = hostMatchesAny(
      hostname,
      TRACKER_OR_FONT_LEAK_DOMAINS
    );
    if (matchedTracker) {
      trackerLeakDetected = true;
      leaks.push({
        url: parsed.href,
        host: hostname,
        category: "tracker_or_font_leak",
        reason: `Third-party tracker or external font request to ${matchedTracker} exposes contributor IP metadata.`,
        initiatorType,
      });
      continue;
    }

    // 4. Nym Mixnet Infrastructure allowlist (Validator API + Gateway WebSockets)
    if (
      hostMatchesAny(hostname, NYM_INFRA_DOMAINS) ||
      isNymGatewayWebSocket(parsed)
    ) {
      nymInfraCount += 1;
      continue;
    }

    // 5. Any other unknown third-party external host is treated as a leak
    trackerLeakDetected = true;
    leaks.push({
      url: parsed.href,
      host: hostname,
      category: "unknown_third_party",
      reason: `Unapproved external third-party host (${hostname}) outside same-origin APIs and Nym Mixnet infrastructure.`,
      initiatorType,
    });
  }

  return {
    clean: leaks.length === 0,
    totalEntries,
    sameOriginCount,
    nymInfraCount,
    leaks,
    directRpcBypassDetected,
    directAiApiLeakDetected,
    trackerLeakDetected,
    auditedAt: new Date().toISOString(),
  };
}

export interface LatencyStats {
  count: number;
  minMs: number | null;
  medianMs: number | null;
  maxMs: number | null;
}

export function computeLatencyStats(samplesMs: readonly number[]): LatencyStats {
  const valid = samplesMs
    .filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);

  if (valid.length === 0) {
    return {
      count: 0,
      minMs: null,
      medianMs: null,
      maxMs: null,
    };
  }

  const mid = Math.floor(valid.length / 2);
  const medianRaw =
    valid.length % 2 === 1
      ? valid[mid]
      : (valid[mid - 1] + valid[mid]) / 2;

  return {
    count: valid.length,
    minMs: Math.round(valid[0]),
    medianMs: Math.round(medianRaw),
    maxMs: Math.round(valid[valid.length - 1]),
  };
}

/**
 * Routes a SHA-256 commitment through EgoShield's live 3-hop Nym Mixnet client
 * and waits for a real decrypted Sphinx round-trip echo.
 */
export async function routeCommitmentViaNym(
  commitment: string,
  metadata: Record<string, unknown> = {}
): Promise<NymRoutingProof> {
  const { sendMetadataViaNym } = await import("@/lib/nym-client");
  return sendMetadataViaNym({
    type: "egoshield_nym_audit_commit",
    commitment,
    ...metadata,
  });
}

export interface DirectProbeSample {
  probeIndex: number;
  ok: boolean;
  httpStatus: number | null;
  latencyMs: number | null;
  error?: string;
}

export interface DirectBaselineFlowResult {
  endpoint: string;
  hops: 0;
  status: "measured" | "failed";
  probes: DirectProbeSample[];
  minMs: number | null;
  medianMs: number | null;
  maxMs: number | null;
  error?: string;
}

export interface NymHandshakeFlowResult {
  validatorApiUrl: string;
  status: "live" | "gateway_unreachable";
  handshakeMs: number | null;
  gatewayId: string | null;
  selfAddress: string | null;
  isLiveMixnet: boolean;
  reusedExistingSession: boolean;
  error?: string;
}

export interface SphinxProbeSample {
  probeIndex: number;
  commitment: string;
  packetSent: boolean;
  sphinxEchoVerified: boolean;
  hops: number;
  latencyMs: number | null;
  isLiveMixnet: boolean;
}

export interface NymSphinxFlowResult {
  status: "verified" | "partial" | "gateway_unreachable";
  hops: 3;
  probes: SphinxProbeSample[];
  verifiedCount: number;
  totalProbes: number;
  sphinxEchoVerified: boolean;
  minMs: number | null;
  medianMs: number | null;
  maxMs: number | null;
  overheadVsDirectMs: number | null;
  overheadMultiplier: number | null;
  error?: string;
}

export interface NymThreeFlowBenchmarkResult {
  startedAt: string;
  completedAt: string;
  flow1DirectBaseline: DirectBaselineFlowResult;
  flow2NymHandshake: NymHandshakeFlowResult;
  flow3NymSphinxRoundTrip: NymSphinxFlowResult;
  browserLeakAudit: BrowserNetworkAuditResult;
}

export interface NymBenchmarkOptions {
  directEndpoint?: string;
  directProbeCount?: number;
  sphinxProbeCount?: number;
  connectTimeoutMs?: number;
  extraAuditUrls?: readonly string[];
}

function nowMs(): number {
  if (
    typeof performance !== "undefined" &&
    typeof performance.now === "function"
  ) {
    return performance.now();
  }
  return Date.now();
}

/**
 * Executes a real, non-fabricated 3-flow privacy & latency benchmark in the browser:
 * 1. Direct Same-Origin HTTPS Baseline (`GET /api/tasks`, 3 probes, median ms, 0 hops)
 * 2. Nym Validator Discovery & Gateway WebSocket Handshake (`connectNymMixnet(9000)`)
 * 3. Nym 3-Hop Sphinx Encrypted Commitment Round-Trip (3 sequential SHA-256 commitments)
 * Plus attaches a live `auditBrowserNetworkEntries` snapshot from `performance.getEntriesByType("resource")`.
 */
export async function runNymThreeFlowBenchmark(
  options: NymBenchmarkOptions = {}
): Promise<NymThreeFlowBenchmarkResult> {
  const startedAt = new Date().toISOString();
  const directEndpoint = options.directEndpoint ?? "/api/tasks";
  const directProbeCount = Math.max(1, options.directProbeCount ?? 3);
  const sphinxProbeCount = Math.max(1, options.sphinxProbeCount ?? 3);
  const connectTimeoutMs = Math.max(2000, options.connectTimeoutMs ?? 9000);

  // --- Flow 1: Direct Same-Origin HTTPS Baseline ---
  const directProbes: DirectProbeSample[] = [];
  const directLatencies: number[] = [];

  for (let i = 0; i < directProbeCount; i += 1) {
    const t0 = nowMs();
    try {
      const separator = directEndpoint.includes("?") ? "&" : "?";
      const probeUrl = `${directEndpoint}${separator}nymAuditProbe=${i + 1}&ts=${Date.now()}`;
      const res = await fetch(probeUrl, { cache: "no-store" });
      // Consume response body so full transfer time is measured honestly
      await res.text();
      const elapsed = Math.max(1, Math.round(nowMs() - t0));
      directProbes.push({
        probeIndex: i + 1,
        ok: res.ok,
        httpStatus: res.status,
        latencyMs: elapsed,
        ...(res.ok ? {} : { error: `HTTP ${res.status}` }),
      });
      if (res.ok) {
        directLatencies.push(elapsed);
      }
    } catch (err: unknown) {
      directProbes.push({
        probeIndex: i + 1,
        ok: false,
        httpStatus: null,
        latencyMs: null,
        error:
          err instanceof Error ? err.message : "Direct baseline request failed.",
      });
    }
  }

  const directStats = computeLatencyStats(directLatencies);
  const flow1DirectBaseline: DirectBaselineFlowResult = {
    endpoint: directEndpoint,
    hops: 0,
    status: directStats.count > 0 ? "measured" : "failed",
    probes: directProbes,
    minMs: directStats.minMs,
    medianMs: directStats.medianMs,
    maxMs: directStats.maxMs,
    ...(directStats.count === 0
      ? {
          error:
            directProbes.find((p) => p.error)?.error ??
            "All direct HTTPS baseline probes failed.",
        }
      : {}),
  };

  // --- Flow 2: Nym Validator Discovery & Gateway WebSocket Handshake ---
  const { connectNymMixnet, getNymClientInfo } = await import(
    "@/lib/nym-client"
  );
  const preConnectInfo = getNymClientInfo();
  const reusedExistingSession =
    preConnectInfo.state === "connected" && preConnectInfo.isLiveMixnet;

  const handshakeStart = nowMs();
  const connectResult = await connectNymMixnet(connectTimeoutMs);
  const handshakeElapsed = Math.max(1, Math.round(nowMs() - handshakeStart));

  const isLiveGateway =
    connectResult.state === "connected" && connectResult.isLiveMixnet;

  const flow2NymHandshake: NymHandshakeFlowResult = {
    validatorApiUrl: "https://validator.nymtech.net/api",
    status: isLiveGateway ? "live" : "gateway_unreachable",
    handshakeMs: isLiveGateway ? handshakeElapsed : null,
    gatewayId: isLiveGateway
      ? connectResult.gatewayId ?? extractGatewayId(connectResult.selfAddress)
      : null,
    selfAddress: isLiveGateway ? connectResult.selfAddress : null,
    isLiveMixnet: isLiveGateway,
    reusedExistingSession: isLiveGateway && reusedExistingSession,
    ...(isLiveGateway
      ? {}
      : {
          error:
            connectResult.error ??
            "Nym Mixnet gateway unreachable (network or firewall blocked validator.nymtech.net).",
        }),
  };

  // --- Flow 3: Nym 3-Hop Sphinx Encrypted Commitment Round-Trip ---
  const sphinxProbes: SphinxProbeSample[] = [];
  const verifiedSphinxLatencies: number[] = [];
  const auditRunId = randomHex(6);

  for (let i = 0; i < sphinxProbeCount; i += 1) {
    const commitment = await sha256Hex(
      `egoshield:nym-audit:v1:${auditRunId}:${i + 1}:${randomHex(16)}`
    );

    if (!isLiveGateway) {
      sphinxProbes.push({
        probeIndex: i + 1,
        commitment,
        packetSent: false,
        sphinxEchoVerified: false,
        hops: 3,
        latencyMs: null,
        isLiveMixnet: false,
      });
      continue;
    }

    const proof = await routeCommitmentViaNym(commitment, {
      auditRunId,
      probeIndex: i + 1,
    });

    const verified = Boolean(proof.isLiveMixnet && proof.sphinxEchoVerified);
    const measuredMs =
      verified && typeof proof.latencyMs === "number" && Number.isFinite(proof.latencyMs)
        ? Math.max(1, Math.round(proof.latencyMs))
        : null;

    if (measuredMs !== null) {
      verifiedSphinxLatencies.push(measuredMs);
    }

    sphinxProbes.push({
      probeIndex: i + 1,
      commitment,
      packetSent: Boolean(proof.packetSent),
      sphinxEchoVerified: verified,
      hops: proof.hops ?? 3,
      latencyMs: measuredMs,
      isLiveMixnet: Boolean(proof.isLiveMixnet),
    });
  }

  const sphinxStats = computeLatencyStats(verifiedSphinxLatencies);
  const verifiedCount = sphinxStats.count;

  const sphinxStatus: NymSphinxFlowResult["status"] =
    verifiedCount === sphinxProbeCount
      ? "verified"
      : verifiedCount > 0
        ? "partial"
        : "gateway_unreachable";

  const overheadVsDirectMs =
    sphinxStats.medianMs !== null && flow1DirectBaseline.medianMs !== null
      ? Math.round(sphinxStats.medianMs - flow1DirectBaseline.medianMs)
      : null;

  const overheadMultiplier =
    sphinxStats.medianMs !== null &&
    flow1DirectBaseline.medianMs !== null &&
    flow1DirectBaseline.medianMs > 0
      ? Number(
          (sphinxStats.medianMs / flow1DirectBaseline.medianMs).toFixed(2)
        )
      : null;

  const flow3NymSphinxRoundTrip: NymSphinxFlowResult = {
    status: sphinxStatus,
    hops: 3,
    probes: sphinxProbes,
    verifiedCount,
    totalProbes: sphinxProbeCount,
    sphinxEchoVerified: verifiedCount > 0,
    minMs: sphinxStats.minMs,
    medianMs: sphinxStats.medianMs,
    maxMs: sphinxStats.maxMs,
    overheadVsDirectMs,
    overheadMultiplier,
    ...(verifiedCount === 0
      ? {
          error:
            flow2NymHandshake.error ??
            "No decrypted 3-hop Sphinx echo received before timeout (gateway_unreachable).",
        }
      : {}),
  };

  // --- Live Browser Network Leak Audit Snapshot ---
  const pageOrigin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "http://localhost:3000";

  const resourceEntries: NetworkEntryInput[] =
    typeof performance !== "undefined" &&
    typeof performance.getEntriesByType === "function"
      ? performance.getEntriesByType("resource").map((entry) => ({
          name: entry.name,
          initiatorType:
            "initiatorType" in entry && typeof entry.initiatorType === "string"
              ? entry.initiatorType
              : undefined,
          duration: entry.duration,
        }))
      : [];

  if (options.extraAuditUrls && options.extraAuditUrls.length > 0) {
    for (const url of options.extraAuditUrls) {
      resourceEntries.push(url);
    }
  }

  const browserLeakAudit = auditBrowserNetworkEntries(
    resourceEntries,
    pageOrigin
  );

  return {
    startedAt,
    completedAt: new Date().toISOString(),
    flow1DirectBaseline,
    flow2NymHandshake,
    flow3NymSphinxRoundTrip,
    browserLeakAudit,
  };
}
