import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { extractGatewayId as extractGatewayIdFromClient } from "../src/lib/nym-client";
import {
  OUTBOUND_NETWORK_FLOWS,
  SIMULATED_LEAK_PROBE_URLS,
  auditBrowserNetworkEntries,
  computeLatencyStats,
  extractGatewayId,
} from "../src/lib/nym-audit";

const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const SRC_DIR = path.join(PROJECT_ROOT, "src");
const API_DIR = path.join(SRC_DIR, "app", "api");

/**
 * Strips single-line (//) and multi-line (/* ... *\/) comments while preserving
 * string and template literals so URLs like "https://..." and code like
 * `headers.get("x-forwarded-for")` remain intact for static privacy auditing.
 */
function stripCommentsPreservingStrings(source: string): string {
  let out = "";
  let i = 0;
  let state:
    | "normal"
    | "single"
    | "double"
    | "template"
    | "line_comment"
    | "block_comment" = "normal";

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (state === "normal") {
      if (ch === "/" && next === "/") {
        state = "line_comment";
        i += 2;
        continue;
      }
      if (ch === "/" && next === "*") {
        state = "block_comment";
        i += 2;
        continue;
      }
      if (ch === "'") {
        state = "single";
        out += ch;
        i += 1;
        continue;
      }
      if (ch === '"') {
        state = "double";
        out += ch;
        i += 1;
        continue;
      }
      if (ch === "`") {
        state = "template";
        out += ch;
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }

    if (state === "line_comment") {
      if (ch === "\n") {
        out += "\n";
        state = "normal";
      }
      i += 1;
      continue;
    }

    if (state === "block_comment") {
      if (ch === "*" && next === "/") {
        state = "normal";
        i += 2;
        continue;
      }
      if (ch === "\n") {
        out += "\n";
      }
      i += 1;
      continue;
    }

    // String / template literal states
    if (ch === "\\") {
      out += ch;
      if (i + 1 < source.length) {
        out += source[i + 1];
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }

    out += ch;
    if (
      (state === "single" && ch === "'") ||
      (state === "double" && ch === '"') ||
      (state === "template" && ch === "`")
    ) {
      state = "normal";
    }
    i += 1;
  }

  return out;
}

function walkFiles(
  dir: string,
  predicate: (filePath: string) => boolean
): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, predicate));
    } else if (entry.isFile() && predicate(fullPath)) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

const FORBIDDEN_IP_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "x-forwarded-for", regex: /x-forwarded-for/i },
  { label: "x-real-ip", regex: /x-real-ip/i },
  { label: "cf-connecting-ip", regex: /cf-connecting-ip/i },
  { label: "true-client-ip", regex: /true-client-ip/i },
  { label: "x-client-ip", regex: /x-client-ip/i },
  { label: "request.ip", regex: /\brequest\.ip\b/i },
];

function findForbiddenIpUsages(source: string): string[] {
  const codeOnly = stripCommentsPreservingStrings(source);
  const hits: string[] = [];
  for (const pattern of FORBIDDEN_IP_PATTERNS) {
    if (pattern.regex.test(codeOnly)) {
      hits.push(pattern.label);
    }
  }
  return hits;
}

test("1. Static Zero-IP Header Audit: every src/app/api/**/route.ts has ZERO IP header reads or request.ip accesses (ignoring privacy invariant comments)", () => {
  // Sanity self-test: prove our scanner catches a planted IP read while ignoring comments
  assert.deepEqual(
    findForbiddenIpUsages(
      '// Privacy invariant: never read x-forwarded-for or request.ip\nexport async function GET() { return null; }'
    ),
    []
  );
  assert.deepEqual(
    findForbiddenIpUsages(
      'export async function POST(request: Request) { const ip = request.headers.get("x-forwarded-for") ?? request.ip; return ip; }'
    ),
    ["x-forwarded-for", "request.ip"]
  );

  const routeFiles = walkFiles(
    API_DIR,
    (filePath) => path.basename(filePath) === "route.ts"
  );

  assert.ok(
    routeFiles.length >= 11,
    `Expected at least 11 API route files under src/app/api, found ${routeFiles.length}`
  );

  const violations: string[] = [];
  for (const routeFile of routeFiles) {
    const source = fs.readFileSync(routeFile, "utf8");
    const hits = findForbiddenIpUsages(source);
    if (hits.length > 0) {
      violations.push(
        `${path.relative(PROJECT_ROOT, routeFile)}: ${hits.join(", ")}`
      );
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found forbidden contributor IP header/property accesses in API routes:\n${violations.join("\n")}`
  );
});

test("2. Static Third-Party Font & Tracker Audit: src/ has ZERO references to Google Fonts, GTM, Google Analytics, or Segment outside src/lib/nym-audit.ts", () => {
  const forbiddenTrackers = [
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "googletagmanager.com",
    "google-analytics.com",
    "segment.io",
  ];

  const allowlistedBlocklistFile = path.join(SRC_DIR, "lib", "nym-audit.ts");
  const sourceFiles = walkFiles(SRC_DIR, (filePath) =>
    /\.(ts|tsx|js|jsx|mjs|cjs|css)$/.test(filePath)
  );

  assert.ok(
    sourceFiles.length >= 15,
    `Expected to scan at least 15 files under src/, scanned ${sourceFiles.length}`
  );

  const violations: string[] = [];
  for (const filePath of sourceFiles) {
    if (path.resolve(filePath) === path.resolve(allowlistedBlocklistFile)) {
      continue;
    }
    const content = fs.readFileSync(filePath, "utf8").toLowerCase();
    for (const domain of forbiddenTrackers) {
      if (content.includes(domain)) {
        violations.push(`${path.relative(PROJECT_ROOT, filePath)}: ${domain}`);
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found forbidden third-party font/tracker domain references in src/:\n${violations.join("\n")}`
  );
});

test("3. Outbound Flow Inventory Completeness: every actual API route under src/app/api/ and all Nym + server-isolated flows are documented in OUTBOUND_NETWORK_FLOWS", () => {
  const routeFiles = walkFiles(
    API_DIR,
    (filePath) => path.basename(filePath) === "route.ts"
  );

  const discoveredEndpoints = routeFiles.map((filePath) => {
    const relDir = path
      .relative(API_DIR, path.dirname(filePath))
      .split(path.sep)
      .join("/");
    return `/api/${relDir}`;
  });

  const documentedEndpoints = new Set(
    OUTBOUND_NETWORK_FLOWS.map((flow) => flow.endpoint)
  );

  const undocumented = discoveredEndpoints.filter(
    (endpoint) => !documentedEndpoints.has(endpoint)
  );

  assert.deepEqual(
    undocumented,
    [],
    `Undocumented API route(s) missing from OUTBOUND_NETWORK_FLOWS: ${undocumented.join(", ")}`
  );

  // Confirm Nym Mixnet browser flows are documented
  const nymFlows = OUTBOUND_NETWORK_FLOWS.filter(
    (flow) => flow.originSide === "browser_nym_wasm"
  );
  assert.ok(
    nymFlows.length >= 3,
    "Expected at least 3 Nym Mixnet browser flows in OUTBOUND_NETWORK_FLOWS"
  );
  assert.ok(
    nymFlows.some((f) => f.endpoint.includes("validator.nymtech.net")),
    "Expected Nym Validator API flow in OUTBOUND_NETWORK_FLOWS"
  );

  // Confirm server-side isolated flows (BSC RPC, Gemini Vision, Vercel Blob) mark originSide="server_relayer"
  const serverFlows = OUTBOUND_NETWORK_FLOWS.filter(
    (flow) => flow.originSide === "server_relayer"
  );
  assert.ok(
    serverFlows.length >= 3,
    "Expected at least 3 server-side isolated flows (BSC RPC, Gemini Vision, Private Vercel Blob)"
  );
  for (const flow of serverFlows) {
    assert.equal(
      flow.contributorIpVisibleToDestination,
      false,
      `Server-isolated flow ${flow.id} must never expose contributor IP to destination`
    );
  }
});

test("4. auditBrowserNetworkEntries passes clean=true for valid same-origin APIs + validator.nymtech.net + Nym gateway WSS + local blob/data URLs", () => {
  const pageOrigin = "https://egoshield.vercel.app";
  const result = auditBrowserNetworkEntries(
    [
      "https://egoshield.vercel.app/api/tasks",
      "https://egoshield.vercel.app/api/submissions",
      {
        name: "https://egoshield.vercel.app/api/relayer-settle",
        initiatorType: "fetch",
      },
      "/api/chain-state",
      "blob:https://egoshield.vercel.app/8e73a9b1-1234-4567-89ab-cdef01234567",
      "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==",
      "https://validator.nymtech.net/api/v1/gateways/described",
      "wss://gateway-eu.nymtech.net:9000",
      "wss://198.51.100.42:9000",
    ],
    pageOrigin
  );

  assert.equal(result.clean, true);
  assert.equal(result.leaks.length, 0);
  assert.equal(result.totalEntries, 9);
  assert.equal(result.sameOriginCount, 6);
  assert.equal(result.nymInfraCount, 3);
  assert.equal(result.directRpcBypassDetected, false);
  assert.equal(result.directAiApiLeakDetected, false);
  assert.equal(result.trackerLeakDetected, false);
});

test("5. auditBrowserNetworkEntries catches planted direct BSC/EVM RPC bypasses with directRpcBypassDetected=true and clean=false", () => {
  const pageOrigin = "https://egoshield.vercel.app";
  const result = auditBrowserNetworkEntries(
    [
      "https://egoshield.vercel.app/api/tasks",
      "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
      "https://bsc-testnet-rpc.publicnode.com",
      "https://api-testnet.bscscan.com/api?module=proxy",
      "https://bsc-mainnet.nodereal.io/v1/demo",
      "https://mainnet.infura.io/v3/demo",
      "https://bnb-testnet.g.alchemy.com/v2/demo",
      "https://rpc.ankr.com/bsc_testnet_chapel",
    ],
    pageOrigin
  );

  assert.equal(result.clean, false);
  assert.equal(result.directRpcBypassDetected, true);
  assert.equal(result.directAiApiLeakDetected, false);
  assert.equal(result.trackerLeakDetected, false);
  assert.equal(result.sameOriginCount, 1);
  assert.equal(result.leaks.length, 7);
  assert.ok(
    result.leaks.every((leak) => leak.category === "direct_rpc_bypass")
  );
});

test("6. auditBrowserNetworkEntries catches planted Google Fonts, analytics trackers, and unknown third-party hosts with trackerLeakDetected=true", () => {
  const pageOrigin = "https://egoshield.vercel.app";
  const result = auditBrowserNetworkEntries(
    [
      "https://egoshield.vercel.app/api/tasks",
      "https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap",
      "https://fonts.gstatic.com/s/inter/v18/inter.woff2",
      "https://www.googletagmanager.com/gtm.js?id=GTM-TEST",
      "https://www.google-analytics.com/g/collect",
      "https://cdn.segment.io/analytics.js/v1/key/analytics.min.js",
      "https://api-js.mixpanel.com/track/",
      "https://api2.amplitude.com/2/httpapi",
      "https://stats.g.doubleclick.net/j/collect",
      "https://unapproved-cdn.example.net/telemetry.js",
    ],
    pageOrigin
  );

  assert.equal(result.clean, false);
  assert.equal(result.trackerLeakDetected, true);
  assert.equal(result.directRpcBypassDetected, false);
  assert.equal(result.directAiApiLeakDetected, false);
  assert.equal(result.sameOriginCount, 1);
  assert.equal(result.leaks.length, 9);
  assert.equal(
    result.leaks.filter((l) => l.category === "tracker_or_font_leak").length,
    8
  );
  assert.equal(
    result.leaks.filter((l) => l.category === "unknown_third_party").length,
    1
  );
});

test("7. auditBrowserNetworkEntries catches planted direct browser Gemini Vision & OpenAI API calls with directAiApiLeakDetected=true", () => {
  const pageOrigin = "https://egoshield.vercel.app";
  const result = auditBrowserNetworkEntries(
    [
      "https://egoshield.vercel.app/api/verify-clip",
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
      "https://api.openai.com/v1/chat/completions",
    ],
    pageOrigin
  );

  assert.equal(result.clean, false);
  assert.equal(result.directAiApiLeakDetected, true);
  assert.equal(result.directRpcBypassDetected, false);
  assert.equal(result.trackerLeakDetected, false);
  assert.equal(result.leaks.length, 2);
  assert.ok(
    result.leaks.every((leak) => leak.category === "direct_ai_api_leak")
  );
});

test("8. extractGatewayId accurately parses Nym addresses (client.key@gateway) and returns null for malformed or unreachable strings", () => {
  assert.equal(extractGatewayId, extractGatewayIdFromClient);

  const validAddress =
    "4sH8p2mN7qR9vL3xK5wJ1yT6uC8bF0dA.9aB2cD4eF6gH8jK0mN2pQ4rS6tU8vW0x@6Gb7ft8151rB7S7f3z1n9y5L2x3V4c5B6n7M8k9J0h1G";
  assert.equal(
    extractGatewayId(validAddress),
    "6Gb7ft8151rB7S7f3z1n9y5L2x3V4c5B6n7M8k9J0h1G"
  );
  assert.equal(extractGatewayId("client.key@gateway"), "gateway");
  assert.equal(extractGatewayId("client.key@  gw-trimmed  "), "gw-trimmed");

  // Malformed / offline / unreachable strings MUST return null
  assert.equal(extractGatewayId("gateway-unreachable"), null);
  assert.equal(extractGatewayId("no-at-symbol"), null);
  assert.equal(extractGatewayId("client.key@"), null);
  assert.equal(extractGatewayId("client.key@   "), null);
  assert.equal(extractGatewayId(""), null);
  assert.equal(extractGatewayId(null), null);
  assert.equal(extractGatewayId(undefined), null);
});

test("9. SIMULATED_LEAK_PROBE_URLS triggers both directRpcBypassDetected and trackerLeakDetected for interactive panel verification", () => {
  const result = auditBrowserNetworkEntries(
    ["https://egoshield.vercel.app/api/tasks", ...SIMULATED_LEAK_PROBE_URLS],
    "https://egoshield.vercel.app"
  );

  assert.equal(result.clean, false);
  assert.equal(result.directRpcBypassDetected, true);
  assert.equal(result.trackerLeakDetected, true);
  assert.equal(result.leaks.length, SIMULATED_LEAK_PROBE_URLS.length);
});

test("10. computeLatencyStats computes exact min/median/max without fabricating values on empty input", () => {
  assert.deepEqual(computeLatencyStats([]), {
    count: 0,
    minMs: null,
    medianMs: null,
    maxMs: null,
  });

  assert.deepEqual(computeLatencyStats([412, 189, 265]), {
    count: 3,
    minMs: 189,
    medianMs: 265,
    maxMs: 412,
  });

  assert.deepEqual(computeLatencyStats([100, 400, 200, 300]), {
    count: 4,
    minMs: 100,
    medianMs: 250,
    maxMs: 400,
  });
});
