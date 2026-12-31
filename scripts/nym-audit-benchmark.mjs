#!/usr/bin/env node
/**
 * EgoShield Reproducible Real-Network Nym Privacy & Latency Benchmark CLI
 *
 * Usage:
 *   node scripts/nym-audit-benchmark.mjs
 *   node scripts/nym-audit-benchmark.mjs --base-url http://127.0.0.1:3000
 *   node scripts/nym-audit-benchmark.mjs --base-url http://127.0.0.1:3000 --browser-url http://127.0.0.1:3000
 *   node scripts/nym-audit-benchmark.mjs --json
 *
 * Never fabricates Nym latencies or Gateway IDs: reports real measured values
 * or honest `gateway_unreachable` / `unreachable` states when offline.
 */

import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_DIR = path.join(ROOT, "src");
const API_DIR = path.join(SRC_DIR, "app", "api");

const NYM_VALIDATOR_BASE = "https://validator.nymtech.net/api";
const NYM_BASELINE_URL = `${NYM_VALIDATOR_BASE}/v1/network/details`;
const NYM_DIRECTORY_ENDPOINTS = [
  `${NYM_VALIDATOR_BASE}/v1/nym-nodes/described`,
  `${NYM_VALIDATOR_BASE}/v1/gateways/described`,
];

const FORBIDDEN_IP_PATTERNS = [
  { label: "x-forwarded-for", regex: /x-forwarded-for/i },
  { label: "x-real-ip", regex: /x-real-ip/i },
  { label: "cf-connecting-ip", regex: /cf-connecting-ip/i },
  { label: "true-client-ip", regex: /true-client-ip/i },
  { label: "x-client-ip", regex: /x-client-ip/i },
  { label: "request.ip", regex: /\brequest\.ip\b/i },
];

const FORBIDDEN_TRACKER_DOMAINS = [
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  "googletagmanager.com",
  "google-analytics.com",
  "segment.io",
];

const RPC_BYPASS_DOMAINS = [
  "bnbchain.org",
  "publicnode.com",
  "bscscan.com",
  "infura.io",
  "alchemy.com",
  "ankr.com",
  "nodereal.io",
];

const AI_API_LEAK_DOMAINS = [
  "generativelanguage.googleapis.com",
  "api.openai.com",
];

const TRACKER_OR_FONT_LEAK_DOMAINS = [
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

function parseArgs(argv) {
  const opts = {
    baseUrl: null,
    browserUrl: null,
    probes: 3,
    timeoutMs: 12000,
    jsonOnly: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--json") {
      opts.jsonOnly = true;
    } else if (arg === "--base-url" && argv[i + 1]) {
      opts.baseUrl = argv[++i].replace(/\/+$/, "");
    } else if (arg === "--browser-url" && argv[i + 1]) {
      opts.browserUrl = argv[++i].replace(/\/+$/, "");
    } else if (arg === "--probes" && argv[i + 1]) {
      const n = Number.parseInt(argv[++i], 10);
      if (Number.isInteger(n) && n >= 1 && n <= 20) {
        opts.probes = n;
      }
    } else if (arg === "--timeout-ms" && argv[i + 1]) {
      const ms = Number.parseInt(argv[++i], 10);
      if (Number.isInteger(ms) && ms >= 1000 && ms <= 60000) {
        opts.timeoutMs = ms;
      }
    }
  }

  return opts;
}

function stripCommentsPreservingStrings(source) {
  let out = "";
  let i = 0;
  let state = "normal";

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
      if (ch === "'" || ch === '"' || ch === "`") {
        state = ch;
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
    if (ch === state) {
      state = "normal";
    }
    i += 1;
  }

  return out;
}

function walkFiles(dir, predicate) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, predicate));
    } else if (entry.isFile() && predicate(full)) {
      results.push(full);
    }
  }
  return results.sort();
}

function computeStats(samples) {
  const valid = samples
    .filter((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)
    .sort((a, b) => a - b);
  if (valid.length === 0) {
    return { count: 0, minMs: null, medianMs: null, maxMs: null };
  }
  const mid = Math.floor(valid.length / 2);
  const median =
    valid.length % 2 === 1 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
  return {
    count: valid.length,
    minMs: Math.round(valid[0]),
    medianMs: Math.round(median),
    maxMs: Math.round(valid[valid.length - 1]),
  };
}

function runStaticZeroIpAudit() {
  const routeFiles = walkFiles(
    API_DIR,
    (f) => path.basename(f) === "route.ts"
  );
  const ipHeaderViolations = [];
  const discoveredRoutes = [];

  for (const routeFile of routeFiles) {
    const relRoute = `/api/${path
      .relative(API_DIR, path.dirname(routeFile))
      .split(path.sep)
      .join("/")}`;
    discoveredRoutes.push(relRoute);

    const codeOnly = stripCommentsPreservingStrings(
      fs.readFileSync(routeFile, "utf8")
    );
    const hits = FORBIDDEN_IP_PATTERNS.filter((p) => p.regex.test(codeOnly)).map(
      (p) => p.label
    );
    if (hits.length > 0) {
      ipHeaderViolations.push({
        file: path.relative(ROOT, routeFile),
        patterns: hits,
      });
    }
  }

  const allowlistedAuditLib = path.resolve(SRC_DIR, "lib", "nym-audit.ts");
  const srcFiles = walkFiles(SRC_DIR, (f) =>
    /\.(ts|tsx|js|jsx|mjs|cjs|css)$/.test(f)
  );
  const trackerViolations = [];
  for (const file of srcFiles) {
    if (path.resolve(file) === allowlistedAuditLib) continue;
    const text = fs.readFileSync(file, "utf8").toLowerCase();
    for (const domain of FORBIDDEN_TRACKER_DOMAINS) {
      if (text.includes(domain)) {
        trackerViolations.push({
          file: path.relative(ROOT, file),
          domain,
        });
      }
    }
  }

  return {
    passed: ipHeaderViolations.length === 0 && trackerViolations.length === 0,
    apiRoutesScanned: routeFiles.length,
    discoveredRoutes,
    ipHeaderViolations,
    sourceFilesScanned: srcFiles.length,
    trackerViolations,
  };
}

async function fetchWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function runFlowADirectBaseline(baseUrl, probeCount, timeoutMs) {
  const targetUrl = baseUrl ? `${baseUrl}/api/tasks` : NYM_BASELINE_URL;
  const probes = [];
  const okLatencies = [];

  for (let i = 0; i < probeCount; i += 1) {
    const t0 = performance.now();
    try {
      const res = await fetchWithTimeout(targetUrl, timeoutMs);
      await res.text();
      const latencyMs = Math.max(1, Math.round(performance.now() - t0));
      probes.push({
        probeIndex: i + 1,
        ok: res.ok,
        httpStatus: res.status,
        latencyMs,
      });
      if (res.ok) okLatencies.push(latencyMs);
    } catch (err) {
      probes.push({
        probeIndex: i + 1,
        ok: false,
        httpStatus: null,
        latencyMs: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const stats = computeStats(okLatencies);
  return {
    targetUrl,
    mode: baseUrl ? "local_or_deployed_api_tasks" : "nym_validator_baseline",
    status: stats.count > 0 ? "measured" : "unreachable",
    hops: 0,
    ...stats,
    probes,
  };
}

function extractGatewayDescriptor(item) {
  if (!item || typeof item !== "object") return null;
  const identityKey =
    item.description?.host_information?.keys?.ed25519 ||
    item.bond?.gateway?.identity_key ||
    item.gateway?.identity_key ||
    item.ed25519_identity_pubkey ||
    item.identity_key ||
    null;

  if (typeof identityKey !== "string" || identityKey.trim().length === 0) {
    return null;
  }

  const version =
    item.description?.build_information?.build_version ||
    item.self_described?.build_information?.build_version ||
    item.bond?.gateway?.version ||
    item.gateway?.version ||
    item.version ||
    "unknown";

  const isGateway =
    Boolean(item.description?.declared_role?.entry) ||
    Boolean(item.bond?.gateway) ||
    Boolean(item.gateway) ||
    Boolean(item.description?.entry_gateway);

  return {
    gatewayId: identityKey.trim(),
    version: String(version),
    isGateway,
  };
}

async function runFlowBNymGatewayDirectory(timeoutMs) {
  const errors = [];

  for (const endpoint of NYM_DIRECTORY_ENDPOINTS) {
    const t0 = performance.now();
    try {
      const res = await fetchWithTimeout(endpoint, timeoutMs);
      if (!res.ok) {
        errors.push(`${endpoint}: HTTP ${res.status}`);
        continue;
      }
      const data = await res.json();
      const latencyMs = Math.max(1, Math.round(performance.now() - t0));

      const rawList = Array.isArray(data)
        ? data
        : Array.isArray(data?.data)
          ? data.data
          : [];

      const parsed = rawList
        .map(extractGatewayDescriptor)
        .filter((entry) => entry !== null);

      const gateways = endpoint.includes("gateways/described")
        ? parsed
        : parsed.filter((entry) => entry.isGateway);

      const sampleGateways = (gateways.length > 0 ? gateways : parsed)
        .slice(0, 5)
        .map(({ gatewayId, version }) => ({ gatewayId, version }));

      return {
        status: "live",
        endpoint,
        latencyMs,
        totalDescribedNodes: rawList.length,
        activeGateways: gateways.length > 0 ? gateways.length : parsed.length,
        sampleGateways,
      };
    } catch (err) {
      errors.push(
        `${endpoint}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  return {
    status: "gateway_unreachable",
    endpoint: NYM_DIRECTORY_ENDPOINTS[0],
    latencyMs: null,
    totalDescribedNodes: null,
    activeGateways: null,
    sampleGateways: [],
    error: errors.join(" | "),
  };
}

function hostMatches(hostname, domains) {
  const h = hostname.toLowerCase();
  return domains.find((d) => h === d || h.endsWith(`.${d}`)) ?? null;
}

function auditCapturedUrls(urls, pageOrigin) {
  const originUrl = new URL(pageOrigin);
  let sameOriginCount = 0;
  let nymInfraCount = 0;
  const leaks = [];

  for (const rawUrl of urls) {
    let parsed;
    try {
      parsed = new URL(rawUrl, originUrl.origin);
    } catch {
      continue;
    }

    if (
      parsed.protocol === "blob:" ||
      parsed.protocol === "data:" ||
      parsed.protocol === "about:" ||
      parsed.origin === originUrl.origin ||
      ((parsed.protocol === "ws:" || parsed.protocol === "wss:") &&
        parsed.host === originUrl.host)
    ) {
      sameOriginCount += 1;
      continue;
    }

    const host = parsed.hostname.toLowerCase();
    const rpc = hostMatches(host, RPC_BYPASS_DOMAINS);
    if (rpc) {
      leaks.push({ url: parsed.href, category: "direct_rpc_bypass", host });
      continue;
    }
    const ai = hostMatches(host, AI_API_LEAK_DOMAINS);
    if (ai) {
      leaks.push({ url: parsed.href, category: "direct_ai_api_leak", host });
      continue;
    }
    const tracker = hostMatches(host, TRACKER_OR_FONT_LEAK_DOMAINS);
    if (tracker) {
      leaks.push({ url: parsed.href, category: "tracker_or_font_leak", host });
      continue;
    }

    const isNym =
      hostMatches(host, ["nymtech.net"]) !== null ||
      ((parsed.protocol === "ws:" || parsed.protocol === "wss:") &&
        (parsed.port === "9000" ||
          parsed.port === "9001" ||
          /(^|[.-])nym([.-]|$)/i.test(host)));

    if (isNym) {
      nymInfraCount += 1;
    } else {
      leaks.push({ url: parsed.href, category: "unknown_third_party", host });
    }
  }

  return {
    clean: leaks.length === 0,
    totalRequests: urls.length,
    sameOriginCount,
    nymInfraCount,
    leaks,
  };
}

async function runFlowCBrowserBenchmark(browserUrl, timeoutMs) {
  let playwrightModule = null;
  for (const pkg of ["playwright", "playwright-core"]) {
    try {
      playwrightModule = await import(pkg);
      break;
    } catch {
      // Try next package
    }
  }

  if (!playwrightModule?.chromium) {
    return {
      status: "playwright_not_installed",
      browserUrl,
      error:
        "Install playwright (`npm i -D playwright`) to run the live Chromium 3-flow Nym mixnet benchmark.",
    };
  }

  const browser = await playwrightModule.chromium.launch({ headless: true });
  const observedUrls = [];

  try {
    const context = await browser.newContext();
    const page = await context.newPage();

    page.on("request", (req) => {
      observedUrls.push(req.url());
    });
    page.on("websocket", (ws) => {
      observedUrls.push(ws.url());
    });

    await page.goto(`${browserUrl}/payouts`, {
      waitUntil: "domcontentloaded",
      timeout: timeoutMs,
    });

    // Expand Advanced AnomaPay Privacy & Verification accordion
    const advancedBtn = page.getByRole("button", {
      name: /Advanced AnomaPay Privacy/i,
    });
    await advancedBtn.waitFor({ state: "visible", timeout: timeoutMs });
    await advancedBtn.click();

    // Run 3-Flow Nym Latency & Leak Audit inside the real browser
    const runBtn = page.getByTestId("run-nym-benchmark-btn");
    await runBtn.waitFor({ state: "visible", timeout: timeoutMs });
    await runBtn.click();

    await page.waitForFunction(
      () =>
        Boolean(
          window.__egoshieldNymAuditResult &&
            window.__egoshieldNymAuditResult.completedAt
        ),
      { timeout: Math.max(30000, timeoutMs * 3) }
    );

    const inPageBenchmark = await page.evaluate(
      () => window.__egoshieldNymAuditResult
    );

    const playwrightNetworkAudit = auditCapturedUrls(observedUrls, browserUrl);

    return {
      status: "completed",
      browserUrl: `${browserUrl}/payouts`,
      inPageBenchmark,
      playwrightNetworkAudit,
    };
  } catch (err) {
    return {
      status: "failed",
      browserUrl: `${browserUrl}/payouts`,
      error: err instanceof Error ? err.message : String(err),
      playwrightNetworkAudit: auditCapturedUrls(observedUrls, browserUrl),
    };
  } finally {
    await browser.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      [
        "Usage: node scripts/nym-audit-benchmark.mjs [options]",
        "",
        "Options:",
        "  --base-url <url>     Optional EgoShield base URL (e.g. http://127.0.0.1:3000) for Flow A /api/tasks baseline",
        "  --browser-url <url>  Optional EgoShield base URL for headless Chromium live Nym 3-hop benchmark",
        "  --probes <n>         Number of Flow A baseline probes (default: 3)",
        "  --timeout-ms <ms>    Per-request timeout in milliseconds (default: 12000)",
        "  --json               Print machine-readable JSON only",
        "  --help               Show this help message",
      ].join("\n")
    );
    return;
  }

  const startedAt = new Date().toISOString();
  const staticZeroIpAudit = runStaticZeroIpAudit();
  const flowADirectBaseline = await runFlowADirectBaseline(
    opts.baseUrl,
    opts.probes,
    opts.timeoutMs
  );
  const flowBNymDirectory = await runFlowBNymGatewayDirectory(opts.timeoutMs);
  const flowCBrowserBenchmark = opts.browserUrl
    ? await runFlowCBrowserBenchmark(opts.browserUrl, opts.timeoutMs)
    : { status: "skipped", note: "Pass --browser-url http://127.0.0.1:3000 to execute live Chromium 3-hop Sphinx benchmark." };

  const report = {
    schema: "egoshield.nym-audit-benchmark.v1",
    startedAt,
    completedAt: new Date().toISOString(),
    staticZeroIpAudit,
    flowADirectBaseline,
    flowBNymDirectory,
    flowCBrowserBenchmark,
  };

  if (opts.jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log("=== EgoShield Nym Privacy & Latency Audit Benchmark ===");
    console.log(JSON.stringify(report, null, 2));
  }

  if (!staticZeroIpAudit.passed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
