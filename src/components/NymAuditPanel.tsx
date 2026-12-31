"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Globe,
  Loader2,
  Lock,
  Play,
  Radio,
  Server,
  ShieldAlert,
  ShieldCheck,
  Waypoints,
} from "lucide-react";
import { getNymClientInfo } from "@/lib/nym-client";
import {
  OUTBOUND_NETWORK_FLOWS,
  SIMULATED_LEAK_PROBE_URLS,
  auditBrowserNetworkEntries,
  runNymThreeFlowBenchmark,
  type BrowserNetworkAuditResult,
  type FlowOriginSide,
  type NetworkEntryInput,
  type NymThreeFlowBenchmarkResult,
} from "@/lib/nym-audit";

type FlowFilter = "all" | FlowOriginSide;

function truncateMiddle(value: string, start = 10, end = 8): string {
  if (value.length <= start + end + 3) return value;
  return `${value.slice(0, start)}...${value.slice(-end)}`;
}

function collectCurrentResourceEntries(): NetworkEntryInput[] {
  if (
    typeof performance === "undefined" ||
    typeof performance.getEntriesByType !== "function"
  ) {
    return [];
  }
  return performance.getEntriesByType("resource").map((entry) => ({
    name: entry.name,
    initiatorType:
      "initiatorType" in entry && typeof entry.initiatorType === "string"
        ? entry.initiatorType
        : undefined,
    duration: entry.duration,
  }));
}

function originSideBadge(originSide: FlowOriginSide): {
  label: string;
  className: string;
} {
  switch (originSide) {
    case "browser_client":
      return {
        label: "Browser -> 1st-Party",
        className:
          "border-zinc-700 bg-zinc-900 text-zinc-200",
      };
    case "browser_nym_wasm":
      return {
        label: "Browser -> Nym WASM",
        className:
          "border-cyan-500/35 bg-cyan-500/15 text-cyan-200",
      };
    case "server_relayer":
      return {
        label: "Server-Side Isolated",
        className:
          "border-emerald-500/35 bg-emerald-500/15 text-emerald-200",
      };
  }
}

export default function NymAuditPanel() {
  const [runningBenchmark, setRunningBenchmark] = useState<boolean>(false);
  const [benchmark, setBenchmark] =
    useState<NymThreeFlowBenchmarkResult | null>(null);
  const [simulateLeak, setSimulateLeak] = useState<boolean>(false);
  const [baseEntries, setBaseEntries] = useState<NetworkEntryInput[]>([]);
  const [pageOrigin, setPageOrigin] = useState<string>("http://localhost:3000");
  const [initialGatewayId, setInitialGatewayId] = useState<string | null>(null);
  const [initialNymLive, setInitialNymLive] = useState<boolean>(false);

  const [flowsExpanded, setFlowsExpanded] = useState<boolean>(false);
  const [flowFilter, setFlowFilter] = useState<FlowFilter>("all");

  const refreshBrowserResourceSnapshot = useCallback(() => {
    if (typeof window === "undefined") return;
    setPageOrigin(window.location.origin);
    setBaseEntries(collectCurrentResourceEntries());
    const info = getNymClientInfo();
    setInitialGatewayId(info.gatewayId);
    setInitialNymLive(info.isLiveMixnet);
  }, []);

  useEffect(() => {
    refreshBrowserResourceSnapshot();
  }, [refreshBrowserResourceSnapshot]);

  const effectiveLeakAudit: BrowserNetworkAuditResult = useMemo(() => {
    const entries: NetworkEntryInput[] = simulateLeak
      ? [...baseEntries, ...SIMULATED_LEAK_PROBE_URLS]
      : baseEntries;
    return auditBrowserNetworkEntries(entries, pageOrigin);
  }, [baseEntries, pageOrigin, simulateLeak]);

  const handleRunThreeFlowBenchmark = async () => {
    setRunningBenchmark(true);
    try {
      const result = await runNymThreeFlowBenchmark({
        directEndpoint: "/api/tasks",
        directProbeCount: 3,
        sphinxProbeCount: 3,
        connectTimeoutMs: 9000,
      });
      setBenchmark(result);
      refreshBrowserResourceSnapshot();

      if (typeof window !== "undefined") {
        (
          window as unknown as {
            __egoshieldNymAuditResult?: NymThreeFlowBenchmarkResult;
          }
        ).__egoshieldNymAuditResult = result;
      }
    } finally {
      setRunningBenchmark(false);
    }
  };

  const handleToggleSimulatedLeak = () => {
    refreshBrowserResourceSnapshot();
    setSimulateLeak((prev) => !prev);
  };

  const filteredFlows = useMemo(() => {
    if (flowFilter === "all") return OUTBOUND_NETWORK_FLOWS;
    return OUTBOUND_NETWORK_FLOWS.filter((f) => f.originSide === flowFilter);
  }, [flowFilter]);

  const flowCounts = useMemo(() => {
    let firstParty = 0;
    let nym = 0;
    let server = 0;
    for (const f of OUTBOUND_NETWORK_FLOWS) {
      if (f.originSide === "browser_client") firstParty += 1;
      else if (f.originSide === "browser_nym_wasm") nym += 1;
      else server += 1;
    }
    return { firstParty, nym, server };
  }, []);

  const directMedian = benchmark?.flow1DirectBaseline.medianMs ?? null;
  const sphinxMedian = benchmark?.flow3NymSphinxRoundTrip.medianMs ?? null;
  const barMaxMs = Math.max(directMedian ?? 0, sphinxMedian ?? 0, 1);

  const activeGatewayId =
    benchmark?.flow2NymHandshake.gatewayId ??
    (initialNymLive ? initialGatewayId : null);

  return (
    <section
      data-testid="nym-audit-panel"
      data-nym-benchmark-status={
        benchmark ? benchmark.flow3NymSphinxRoundTrip.status : "idle"
      }
      data-nym-leak-clean={effectiveLeakAudit.clean ? "true" : "false"}
      className="mt-6 min-w-0 overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/70"
    >
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-zinc-800 bg-zinc-950/60 px-4 py-4 sm:flex-row sm:items-center sm:px-6 sm:py-5">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-500/35 bg-cyan-500/10 text-cyan-300">
            <Radio className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-zinc-100 sm:text-lg">
                Nym Mixnet Privacy &amp; Outbound Leak Diagnostics
              </h2>
              <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 font-mono text-[10px] font-medium text-cyan-300">
                3-Hop Sphinx + Zero-IP Audit
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">
              Benchmark live 3-hop Nym Sphinx commitment round-trips against
              direct same-origin HTTPS, inspect real gateway connectivity, and
              verify zero direct BSC RPC, external AI API, or tracker leaks from
              your browser.
            </p>
          </div>
        </div>
      </div>

      {/* Controls Bar */}
      <div className="flex flex-col gap-2.5 border-b border-zinc-800 bg-zinc-950/40 px-4 py-3.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-6">
        <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-2.5">
          <button
            type="button"
            data-testid="run-nym-benchmark-btn"
            onClick={() => void handleRunThreeFlowBenchmark()}
            disabled={runningBenchmark}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 shadow-lg shadow-emerald-500/15 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto"
          >
            {runningBenchmark ? (
              <>
                <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                <span>Measuring 3 Live Flows...</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 shrink-0" />
                <span>Run 3-Flow Nym Latency &amp; Leak Audit</span>
              </>
            )}
          </button>

          <button
            type="button"
            data-testid="simulate-leak-btn"
            onClick={handleToggleSimulatedLeak}
            className={`inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition sm:w-auto ${
              simulateLeak
                ? "border-red-400/60 bg-red-500/20 text-red-200 hover:bg-red-500/30"
                : "border-amber-500/35 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
            }`}
          >
            {simulateLeak ? (
              <>
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <span>Clear Simulated Leak</span>
              </>
            ) : (
              <>
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>Simulate Bypass Leak Test</span>
              </>
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-400">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-950 px-2.5 py-1">
            <span
              className={`h-2 w-2 rounded-full ${
                benchmark?.flow2NymHandshake.isLiveMixnet || initialNymLive
                  ? "bg-emerald-400"
                  : benchmark?.flow2NymHandshake.status === "gateway_unreachable"
                    ? "bg-amber-400"
                    : "bg-zinc-500"
              }`}
            />
            <span>
              {activeGatewayId
                ? `GW ${truncateMiddle(activeGatewayId, 6, 6)}`
                : benchmark?.flow2NymHandshake.status === "gateway_unreachable"
                  ? "gateway_unreachable"
                  : "Nym Ready"}
            </span>
          </span>
        </div>
      </div>

      {/* Main Content */}
      <div className="min-w-0 space-y-5 p-4 sm:p-6">
        {/* 3-Flow Latency Comparison Grid */}
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-wider text-zinc-300">
              <Activity className="h-4 w-4 shrink-0 text-cyan-400" />
              <span>3-Flow Measured Latency Comparison</span>
            </h3>
            {benchmark && (
              <span className="font-mono text-[11px] text-zinc-500">
                Measured {new Date(benchmark.completedAt).toLocaleTimeString()}
              </span>
            )}
          </div>

          <div className="grid min-w-0 gap-3.5 md:grid-cols-3">
            {/* Flow 1: Direct Same-Origin Baseline */}
            <div className="flex min-w-0 flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-950/80 p-4">
              <div className="min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                    Flow 1 · Direct Baseline
                  </span>
                  <span className="rounded-full border border-zinc-700 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-300">
                    0 mix hops
                  </span>
                </div>
                <p className="mt-1 truncate font-mono text-xs text-zinc-400">
                  GET /api/tasks (3 probes)
                </p>

                <div className="mt-3 flex items-baseline gap-2">
                  <p className="font-mono text-2xl font-bold text-zinc-100">
                    {directMedian !== null ? `${directMedian} ms` : "—"}
                  </p>
                  <span className="font-mono text-[11px] text-zinc-500">
                    median
                  </span>
                </div>
              </div>

              <div className="mt-3 border-t border-zinc-800/80 pt-2.5 font-mono text-[11px] text-zinc-400">
                {benchmark ? (
                  benchmark.flow1DirectBaseline.status === "measured" ? (
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span>
                        min {benchmark.flow1DirectBaseline.minMs}ms · max{" "}
                        {benchmark.flow1DirectBaseline.maxMs}ms
                      </span>
                      <span className="text-emerald-400">
                        {
                          benchmark.flow1DirectBaseline.probes.filter(
                            (p) => p.ok
                          ).length
                        }
                        /{benchmark.flow1DirectBaseline.probes.length} OK
                      </span>
                    </div>
                  ) : (
                    <span className="break-words text-red-300">
                      {benchmark.flow1DirectBaseline.error ?? "Baseline failed"}
                    </span>
                  )
                ) : (
                  <span className="text-zinc-500">
                    Click Run Audit to measure direct baseline
                  </span>
                )}
              </div>
            </div>

            {/* Flow 2: Nym Validator & Gateway Handshake */}
            <div className="flex min-w-0 flex-col justify-between rounded-xl border border-cyan-500/25 bg-zinc-950/80 p-4">
              <div className="min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-cyan-300">
                    Flow 2 · Nym Handshake
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      benchmark?.flow2NymHandshake.status === "live"
                        ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                        : benchmark?.flow2NymHandshake.status ===
                            "gateway_unreachable"
                          ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                          : "border-zinc-700 bg-zinc-900 text-zinc-400"
                    }`}
                  >
                    {benchmark
                      ? benchmark.flow2NymHandshake.status === "live"
                        ? "LIVE"
                        : "gateway_unreachable"
                      : "WSS"}
                  </span>
                </div>
                <p className="mt-1 truncate font-mono text-xs text-zinc-400">
                  validator.nymtech.net -&gt; GW
                </p>

                <div className="mt-3 flex items-baseline gap-2">
                  <p className="font-mono text-2xl font-bold text-cyan-200">
                    {benchmark?.flow2NymHandshake.handshakeMs !== null &&
                    benchmark?.flow2NymHandshake.handshakeMs !== undefined
                      ? `${benchmark.flow2NymHandshake.handshakeMs} ms`
                      : "—"}
                  </p>
                  <span className="font-mono text-[11px] text-zinc-500">
                    {benchmark?.flow2NymHandshake.reusedExistingSession
                      ? "warm session"
                      : "handshake"}
                  </span>
                </div>
              </div>

              <div className="mt-3 border-t border-zinc-800/80 pt-2.5 font-mono text-[11px] text-zinc-400">
                {benchmark ? (
                  benchmark.flow2NymHandshake.status === "live" &&
                  benchmark.flow2NymHandshake.gatewayId ? (
                    <div className="min-w-0">
                      <span className="text-zinc-500">Gateway ID: </span>
                      <code
                        className="break-all text-cyan-300"
                        title={benchmark.flow2NymHandshake.gatewayId}
                      >
                        {truncateMiddle(
                          benchmark.flow2NymHandshake.gatewayId,
                          10,
                          8
                        )}
                      </code>
                    </div>
                  ) : (
                    <span className="break-words text-amber-300">
                      {benchmark.flow2NymHandshake.error ??
                        "gateway_unreachable"}
                    </span>
                  )
                ) : activeGatewayId ? (
                  <div className="min-w-0">
                    <span className="text-zinc-500">Active GW: </span>
                    <code className="break-all text-cyan-300">
                      {truncateMiddle(activeGatewayId, 10, 8)}
                    </code>
                  </div>
                ) : (
                  <span className="text-zinc-500">
                    Live topology + WSS gateway discovery
                  </span>
                )}
              </div>
            </div>

            {/* Flow 3: Nym 3-Hop Sphinx Round-Trip */}
            <div className="flex min-w-0 flex-col justify-between rounded-xl border border-emerald-500/25 bg-zinc-950/80 p-4">
              <div className="min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                    Flow 3 · 3-Hop Sphinx
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      benchmark?.flow3NymSphinxRoundTrip.status === "verified"
                        ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                        : benchmark?.flow3NymSphinxRoundTrip.status ===
                            "partial"
                          ? "border-cyan-500/35 bg-cyan-500/15 text-cyan-200"
                          : benchmark?.flow3NymSphinxRoundTrip.status ===
                              "gateway_unreachable"
                            ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                            : "border-zinc-700 bg-zinc-900 text-zinc-400"
                    }`}
                  >
                    {benchmark
                      ? benchmark.flow3NymSphinxRoundTrip.sphinxEchoVerified
                        ? `${benchmark.flow3NymSphinxRoundTrip.verifiedCount}/${benchmark.flow3NymSphinxRoundTrip.totalProbes} Echo OK`
                        : "gateway_unreachable"
                      : "3 mix hops"}
                  </span>
                </div>
                <p className="mt-1 truncate font-mono text-xs text-zinc-400">
                  3 SHA-256 commitments (Sphinx)
                </p>

                <div className="mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <p className="font-mono text-2xl font-bold text-emerald-300">
                    {sphinxMedian !== null ? `${sphinxMedian} ms` : "—"}
                  </p>
                  {benchmark?.flow3NymSphinxRoundTrip.overheadVsDirectMs !==
                    null &&
                    benchmark?.flow3NymSphinxRoundTrip.overheadVsDirectMs !==
                      undefined && (
                      <span className="font-mono text-[11px] font-semibold text-amber-300">
                        {benchmark.flow3NymSphinxRoundTrip.overheadVsDirectMs >=
                        0
                          ? `+${benchmark.flow3NymSphinxRoundTrip.overheadVsDirectMs}ms`
                          : `${benchmark.flow3NymSphinxRoundTrip.overheadVsDirectMs}ms`}
                        {benchmark.flow3NymSphinxRoundTrip
                          .overheadMultiplier !== null
                          ? ` (${benchmark.flow3NymSphinxRoundTrip.overheadMultiplier}x)`
                          : ""}
                      </span>
                    )}
                </div>
              </div>

              <div className="mt-3 border-t border-zinc-800/80 pt-2.5 font-mono text-[11px] text-zinc-400">
                {benchmark ? (
                  benchmark.flow3NymSphinxRoundTrip.sphinxEchoVerified ? (
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span>
                        min {benchmark.flow3NymSphinxRoundTrip.minMs}ms · max{" "}
                        {benchmark.flow3NymSphinxRoundTrip.maxMs}ms
                      </span>
                      <span className="text-emerald-300">3 hops verified</span>
                    </div>
                  ) : (
                    <span className="break-words text-amber-300">
                      {benchmark.flow3NymSphinxRoundTrip.error ??
                        "gateway_unreachable (no synthetic latency shown)"}
                    </span>
                  )
                ) : (
                  <span className="text-zinc-500">
                    Measures onion routing overhead vs direct
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Relative Overhead Bar + Individual Sphinx Probe Breakdown when measured */}
          {benchmark && (directMedian !== null || sphinxMedian !== null) && (
            <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/75 p-3.5 font-mono text-xs sm:p-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-zinc-400">
                    Flow 1: Direct Same-Origin HTTPS (0 hops)
                  </span>
                  <span className="font-semibold text-zinc-200">
                    {directMedian !== null ? `${directMedian} ms` : "failed"}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-900">
                  <div
                    className="h-full rounded-full bg-zinc-400 transition-all"
                    style={{
                      width: `${
                        directMedian !== null
                          ? Math.max(
                              4,
                              Math.round((directMedian / barMaxMs) * 100)
                            )
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-emerald-300">
                    Flow 3: Nym 3-Hop Sphinx Onion Echo (3 hops)
                  </span>
                  <span className="font-semibold text-emerald-300">
                    {sphinxMedian !== null
                      ? `${sphinxMedian} ms`
                      : "gateway_unreachable"}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-900">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all"
                    style={{
                      width: `${
                        sphinxMedian !== null
                          ? Math.max(
                              4,
                              Math.round((sphinxMedian / barMaxMs) * 100)
                            )
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>

              {/* Per-probe Sphinx commitments */}
              <div className="grid gap-2 border-t border-zinc-800/80 pt-3 sm:grid-cols-3">
                {benchmark.flow3NymSphinxRoundTrip.probes.map((probe) => (
                  <div
                    key={probe.probeIndex}
                    className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-zinc-400">
                        Probe #{probe.probeIndex}
                      </span>
                      <span
                        className={
                          probe.sphinxEchoVerified
                            ? "font-semibold text-emerald-300"
                            : "text-amber-300"
                        }
                      >
                        {probe.sphinxEchoVerified && probe.latencyMs !== null
                          ? `${probe.latencyMs}ms OK`
                          : "unreachable"}
                      </span>
                    </div>
                    <p
                      className="mt-1 truncate text-[10px] text-zinc-500"
                      title={probe.commitment}
                    >
                      sha256: {truncateMiddle(probe.commitment, 8, 6)}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Live Bypass & Third-Party Leak Detector Status Card */}
        <div
          data-testid="nym-leak-detector-card"
          className={`min-w-0 rounded-xl border p-4 sm:p-5 ${
            effectiveLeakAudit.clean
              ? "border-emerald-500/35 bg-emerald-500/10"
              : "border-red-500/45 bg-red-500/10"
          }`}
        >
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
            <div className="flex min-w-0 items-start gap-2.5">
              {effectiveLeakAudit.clean ? (
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
              ) : (
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-400" />
              )}
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p
                    className={`font-mono text-xs font-bold tracking-wide ${
                      effectiveLeakAudit.clean
                        ? "text-emerald-300"
                        : "text-red-300"
                    }`}
                  >
                    {effectiveLeakAudit.clean
                      ? "LIVE BYPASS & LEAK DETECTOR: CLEAN (0 LEAKS)"
                      : `PRIVACY LEAK / BYPASS DETECTED (${effectiveLeakAudit.leaks.length} BLOCKED)`}
                  </p>
                  {simulateLeak && (
                    <span className="rounded-full border border-red-400/45 bg-red-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-red-200">
                      SIMULATED BYPASS TEST ACTIVE
                    </span>
                  )}
                </div>
                <p
                  className={`mt-1 text-xs leading-relaxed ${
                    effectiveLeakAudit.clean
                      ? "text-emerald-100/85"
                      : "text-red-100/90"
                  }`}
                >
                  {effectiveLeakAudit.clean
                    ? "Every audited browser network request stayed strictly within first-party EgoShield APIs and Nym Mixnet infrastructure. Zero direct BSC RPC calls, external AI API calls, or third-party font/analytics trackers detected."
                    : "The leak detector flagged unauthorized browser calls that would expose contributor IP metadata directly to blockchain RPC endpoints or external third-party hosts."}
                </p>
              </div>
            </div>

            <span className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/30 bg-zinc-950/75 px-2.5 py-1 font-mono text-[10px] text-emerald-300">
              <EyeOff className="h-3 w-3 shrink-0" />
              <span>Server Zero-IP Invariant</span>
            </span>
          </div>

          {/* Telemetry Counters Grid */}
          <div className="mt-4 grid grid-cols-2 gap-2.5 font-mono text-xs sm:grid-cols-5">
            <div className="min-w-0 rounded-lg border border-zinc-800/90 bg-zinc-950/80 px-3 py-2.5">
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">
                Audited Reqs
              </p>
              <p className="mt-0.5 text-sm font-bold text-zinc-100">
                {effectiveLeakAudit.totalEntries}
              </p>
            </div>

            <div className="min-w-0 rounded-lg border border-zinc-800/90 bg-zinc-950/80 px-3 py-2.5">
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">
                Same-Origin
              </p>
              <p className="mt-0.5 text-sm font-bold text-emerald-300">
                {effectiveLeakAudit.sameOriginCount}
              </p>
            </div>

            <div className="min-w-0 rounded-lg border border-zinc-800/90 bg-zinc-950/80 px-3 py-2.5">
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">
                Nym Infra
              </p>
              <p className="mt-0.5 text-sm font-bold text-cyan-300">
                {effectiveLeakAudit.nymInfraCount}
              </p>
            </div>

            <div
              className={`min-w-0 rounded-lg border px-3 py-2.5 ${
                effectiveLeakAudit.directRpcBypassDetected
                  ? "border-red-500/50 bg-red-950/60"
                  : "border-zinc-800/90 bg-zinc-950/80"
              }`}
            >
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">
                RPC Bypass
              </p>
              <p
                className={`mt-0.5 text-sm font-bold ${
                  effectiveLeakAudit.directRpcBypassDetected
                    ? "text-red-300"
                    : "text-emerald-300"
                }`}
              >
                {effectiveLeakAudit.directRpcBypassDetected ? "DETECTED" : "0"}
              </p>
            </div>

            <div
              className={`col-span-2 min-w-0 rounded-lg border px-3 py-2.5 sm:col-span-1 ${
                effectiveLeakAudit.trackerLeakDetected ||
                effectiveLeakAudit.directAiApiLeakDetected
                  ? "border-red-500/50 bg-red-950/60"
                  : "border-zinc-800/90 bg-zinc-950/80"
              }`}
            >
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">
                AI / Trackers
              </p>
              <p
                className={`mt-0.5 text-sm font-bold ${
                  effectiveLeakAudit.trackerLeakDetected ||
                  effectiveLeakAudit.directAiApiLeakDetected
                    ? "text-red-300"
                    : "text-emerald-300"
                }`}
              >
                {effectiveLeakAudit.trackerLeakDetected ||
                effectiveLeakAudit.directAiApiLeakDetected
                  ? "DETECTED"
                  : "0"}
              </p>
            </div>
          </div>

          {/* Detailed Leak List (shown immediately when any leak/bypass is detected) */}
          {effectiveLeakAudit.leaks.length > 0 && (
            <div className="mt-3.5 space-y-2">
              {effectiveLeakAudit.leaks.map((leak, idx) => (
                <div
                  key={`${leak.url}-${idx}`}
                  className="min-w-0 rounded-lg border border-red-500/40 bg-zinc-950/90 p-3 font-mono text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="rounded bg-red-500/20 px-2 py-0.5 text-[10px] font-bold uppercase text-red-300">
                      {leak.category.replace(/_/g, " ")}
                    </span>
                    <span className="text-[11px] text-red-200">{leak.host}</span>
                  </div>
                  <p className="mt-1.5 break-all text-[11px] text-zinc-200">
                    {leak.url}
                  </p>
                  <p className="mt-1 break-words font-sans text-xs text-red-200/85">
                    {leak.reason}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Expandable Complete Outbound Network Flow & Source-IP Visibility Table */}
        <div className="min-w-0 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/75">
          <button
            type="button"
            onClick={() => setFlowsExpanded((prev) => !prev)}
            aria-expanded={flowsExpanded}
            className="flex min-h-[54px] w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition hover:bg-zinc-900/70"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <Waypoints className="h-4 w-4 shrink-0 text-emerald-400" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-zinc-100 sm:text-sm">
                  Complete Outbound Network Flow &amp; Source-IP Visibility Table
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-zinc-400">
                  {OUTBOUND_NETWORK_FLOWS.length} audited flows ·{" "}
                  {flowCounts.firstParty} 1st-Party APIs · {flowCounts.nym} Nym
                  Mixnet · {flowCounts.server} Server-Isolated
                </p>
              </div>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-300">
              <span>{flowsExpanded ? "Hide" : "Inspect"}</span>
              {flowsExpanded ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </span>
          </button>

          {flowsExpanded && (
            <div className="border-t border-zinc-800 p-3.5 sm:p-4">
              {/* Filter Pills */}
              <div className="mb-3.5 flex flex-wrap gap-2">
                {(
                  [
                    {
                      id: "all",
                      label: `All (${OUTBOUND_NETWORK_FLOWS.length})`,
                    },
                    {
                      id: "browser_client",
                      label: `1st-Party APIs (${flowCounts.firstParty})`,
                    },
                    {
                      id: "browser_nym_wasm",
                      label: `Nym Mixnet (${flowCounts.nym})`,
                    },
                    {
                      id: "server_relayer",
                      label: `Server-Isolated (${flowCounts.server})`,
                    },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFlowFilter(tab.id)}
                    className={`min-h-[36px] rounded-lg border px-2.5 py-1 font-mono text-[11px] font-medium transition ${
                      flowFilter === tab.id
                        ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-200"
                        : "border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Mobile Stacked Cards (< md) — Zero Horizontal Overflow on 390px */}
              <div className="space-y-2.5 md:hidden">
                {filteredFlows.map((flow) => {
                  const badge = originSideBadge(flow.originSide);
                  return (
                    <div
                      key={flow.id}
                      className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/70 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <code className="break-all font-mono text-xs font-semibold text-emerald-300">
                          {flow.endpoint}
                        </code>
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                        <span className="rounded bg-zinc-950 px-1.5 py-0.5 text-zinc-300">
                          {flow.methods.join(" / ")} · {flow.transport}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 ${
                            flow.contributorIpVisibleToDestination
                              ? "bg-cyan-500/15 text-cyan-200"
                              : "bg-emerald-500/15 text-emerald-300"
                          }`}
                        >
                          {flow.contributorIpVisibleToDestination
                            ? "Nym Entry Only"
                            : "Contributor IP Hidden"}
                        </span>
                      </div>

                      <p className="mt-2 text-xs text-zinc-300">
                        {flow.payloadSummary}
                      </p>
                      <p className="mt-1 text-[11px] text-zinc-400">
                        {flow.privacyInvariant}
                      </p>
                    </div>
                  );
                })}
              </div>

              {/* Desktop Table (md+) */}
              <div className="hidden overflow-x-auto rounded-xl border border-zinc-800 md:block">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800 bg-zinc-900/90 font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                      <th className="px-3.5 py-2.5">Endpoint / Flow</th>
                      <th className="px-3.5 py-2.5">Origin Side</th>
                      <th className="px-3.5 py-2.5">Transport</th>
                      <th className="px-3.5 py-2.5">Contributor IP</th>
                      <th className="px-3.5 py-2.5">
                        Payload &amp; Privacy Invariant
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/80">
                    {filteredFlows.map((flow) => {
                      const badge = originSideBadge(flow.originSide);
                      return (
                        <tr
                          key={flow.id}
                          className="bg-zinc-950/60 align-top hover:bg-zinc-900/50"
                        >
                          <td className="px-3.5 py-3">
                            <code className="break-all font-mono text-xs font-semibold text-emerald-300">
                              {flow.endpoint}
                            </code>
                            <p className="mt-1 font-mono text-[10px] text-zinc-500">
                              {flow.methods.join(", ")} · {flow.destination}
                            </p>
                          </td>
                          <td className="px-3.5 py-3 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] ${badge.className}`}
                            >
                              {flow.originSide === "server_relayer" ? (
                                <Server className="h-3 w-3 shrink-0" />
                              ) : flow.originSide === "browser_nym_wasm" ? (
                                <Lock className="h-3 w-3 shrink-0" />
                              ) : (
                                <Globe className="h-3 w-3 shrink-0" />
                              )}
                              <span>{badge.label}</span>
                            </span>
                          </td>
                          <td className="px-3.5 py-3 whitespace-nowrap font-mono text-[11px] text-zinc-300">
                            {flow.transport}
                          </td>
                          <td className="px-3.5 py-3 whitespace-nowrap font-mono text-[10px]">
                            {flow.originSide === "server_relayer" ? (
                              <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
                                Server Egress Only
                              </span>
                            ) : flow.ipExposure ===
                              "unlinkable_3_hop_mixnet" ? (
                              <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
                                Unlinkable (3 Hops)
                              </span>
                            ) : flow.contributorIpVisibleToDestination ? (
                              <span className="rounded-full border border-cyan-500/35 bg-cyan-500/15 px-2 py-0.5 text-cyan-200">
                                Entry Gateway Only
                              </span>
                            ) : (
                              <span className="rounded-full border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-zinc-300">
                                Zero-IP Logged
                              </span>
                            )}
                          </td>
                          <td className="px-3.5 py-3">
                            <p className="text-xs text-zinc-200">
                              {flow.payloadSummary}
                            </p>
                            <p className="mt-1 text-[11px] text-zinc-400">
                              {flow.privacyInvariant}
                            </p>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
