"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Camera,
  CheckCircle2,
  Clock,
  Database,
  ExternalLink,
  FlaskConical,
  Play,
  ShieldCheck,
  Sparkles,
  UserCheck,
  VolumeX,
  Wallet,
} from "lucide-react";
import { getDemoMediaForTask, SHOWCASE_DEMOS } from "@/lib/demo-media";
import {
  EGOSHIELD_POOL_ADDRESS,
  EGOSHIELD_POOL_CHAIN_ID,
} from "@/lib/egoshield-contract";
import {
  fetchOnChainPoolStats,
  fetchSubmissionsFromBackend,
  fetchTasksFromBackend,
} from "@/lib/store";
import type {
  OnChainPoolStats,
  PovTask,
  SubmissionRecord,
} from "@/types/egoshield";

const HOW_IT_WORKS_STEPS = [
  {
    step: "01",
    title: "Film a Quick Chore",
    description:
      "Prop up your phone and record 2 minutes of folding laundry, washing dishes, or using tools. Faces are blurred and audio is muted automatically on-device.",
    badge: "On-Device Privacy Shield",
    icon: Camera,
    accent: "emerald",
  },
  {
    step: "02",
    title: "AI Verifies & Credits Shielded Balance",
    description:
      "Gemini Vision approves real chores, Nym Mixnet hides your home IP, and EgoShieldPool credits your private AnomaPay balance with zero public wallet link.",
    badge: "Gemini AI · AnomaPay + Nym",
    icon: ShieldCheck,
    accent: "emerald",
  },
  {
    step: "03",
    title: "Cash Out Real tBNB Anytime",
    description:
      "Keep your earnings private in your Shielded Balance or withdraw real tBNB to any fresh BSC Testnet wallet in 1 tap—no crypto app required to start.",
    badge: "1-Tap Real tBNB Cash-Out",
    icon: Wallet,
    accent: "amber",
  },
] as const;

function shortenAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function formatMinutes(minutes: number): string {
  if (minutes <= 0) return "0";
  const rounded = Number(minutes.toFixed(2));
  return Number.isInteger(rounded) ? rounded.toString() : rounded.toFixed(1);
}

export default function HomePage() {
  const [tasks, setTasks] = useState<PovTask[]>([]);
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [poolStats, setPoolStats] = useState<OnChainPoolStats | null>(null);
  const [isLoadingLive, setIsLoadingLive] = useState<boolean>(true);
  const [activeDemoIndex, setActiveDemoIndex] = useState<number>(0);
  const demoVideoRef = useRef<HTMLVideoElement | null>(null);

  const activeDemo = SHOWCASE_DEMOS[activeDemoIndex] ?? SHOWCASE_DEMOS[0];

  useEffect(() => {
    const videoEl = demoVideoRef.current;
    if (!videoEl) return;
    videoEl.currentTime = 0;
    void videoEl.play().catch(() => {
      // Autoplay fallback handled by muted + playsInline poster
    });
  }, [activeDemo.taskId]);

  useEffect(() => {
    let cancelled = false;

    const loadLiveState = async () => {
      try {
        const [tasksRes, subsRes, chainRes] = await Promise.allSettled([
          fetchTasksFromBackend(),
          fetchSubmissionsFromBackend(),
          fetchOnChainPoolStats(),
        ]);

        if (cancelled) return;

        if (tasksRes.status === "fulfilled") {
          setTasks(tasksRes.value.tasks);
        }
        if (subsRes.status === "fulfilled") {
          setSubmissions(subsRes.value.submissions);
        }
        if (chainRes.status === "fulfilled") {
          setPoolStats(chainRes.value);
        }
      } finally {
        if (!cancelled) {
          setIsLoadingLive(false);
        }
      }
    };

    void loadLiveState();

    return () => {
      cancelled = true;
    };
  }, []);

  const realMinutesByTask = useMemo(() => {
    const map = new Map<string, number>();
    for (const sub of submissions) {
      const current = map.get(sub.taskId) ?? 0;
      map.set(sub.taskId, current + Math.max(0, sub.durationSec) / 60);
    }
    return map;
  }, [submissions]);

  const totalBountyPoolUsd = useMemo(
    () => tasks.reduce((sum, t) => sum + t.ratePerMinUsd * t.targetMinutes, 0),
    [tasks]
  );

  const pendingPayoutUsd = useMemo(
    () =>
      submissions
        .filter((s) => s.status === "pending_payout")
        .reduce((sum, s) => sum + s.payoutUsd, 0),
    [submissions]
  );

  const liveContractAddress =
    poolStats?.contractAddress || EGOSHIELD_POOL_ADDRESS;
  const contractExplorerUrl = `https://testnet.bscscan.com/address/${liveContractAddress}`;
  const onChainBountiesCount = poolStats?.rpcHealthy
    ? poolStats.totalBounties
    : tasks.length;
  const onChainSettlementsCount = poolStats?.totalSettlements ?? 0;
  const onChainSettledClipsCount = poolStats?.totalSettledClips ?? 0;

  return (
    <div className="relative overflow-hidden">
      {/* Background grid + glow */}
      <div className="pointer-events-none absolute inset-0 bg-grid-pattern opacity-70" />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[560px] bg-radial-glow" />

      {/* Hero Split Showcase */}
      <section className="relative mx-auto max-w-7xl px-4 pt-8 pb-12 sm:px-6 sm:pt-14 sm:pb-16 lg:px-8 lg:pt-16">
        <div className="grid items-center gap-8 lg:grid-cols-12 lg:gap-10">
          {/* Left Column: Consumer Startup Pitch */}
          <div className="min-w-0 lg:col-span-6">
            <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1.5 font-mono text-[11px] font-medium text-emerald-300 sm:text-xs">
              <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
              <span className="truncate">
                BNB Smart Chain · AnomaPay + Nym
              </span>
            </div>

            <h1 className="mt-5 text-3xl font-bold leading-[1.12] tracking-tight text-zinc-50 sm:text-5xl lg:text-[3.25rem]">
              Get Paid Privately to{" "}
              <span className="bg-gradient-to-r from-emerald-400 via-emerald-300 to-amber-300 bg-clip-text text-transparent">
                Film Everyday Chores
              </span>{" "}
              for Robotics AI.
            </h1>

            <p className="mt-5 max-w-xl text-base leading-relaxed text-zinc-400 sm:text-lg">
              Prop up your phone, film quick hands-only tasks like folding
              laundry or washing dishes, and earn for every verified minute.
              Your face is blurred and audio is muted automatically on-device,
              while your earnings stay private until you cash out real tBNB.
            </p>

            {/* Primary & Secondary CTAs */}
            <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:items-center">
              <Link
                href="/tasks"
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-6 py-3 text-sm font-semibold text-zinc-950 shadow-lg shadow-emerald-500/25 transition hover:bg-emerald-400 sm:w-auto"
              >
                <span>Start Earning Now</span>
                <ArrowRight className="h-4 w-4 shrink-0" />
              </Link>

              <Link
                href="/labs"
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-5 py-3 text-sm font-semibold text-amber-200 transition hover:border-amber-400/60 hover:bg-amber-500/20 sm:w-auto"
              >
                <FlaskConical className="h-4 w-4 shrink-0 text-amber-400" />
                <span>For Robotics Labs</span>
              </Link>
            </div>

            {/* 3 Crisp Trust Checks */}
            <div className="mt-6 grid grid-cols-1 gap-2.5 sm:grid-cols-3 sm:gap-3">
              <div className="flex items-center gap-2 rounded-xl border border-zinc-800/80 bg-zinc-900/50 px-3 py-2 text-xs font-medium text-zinc-200">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>Faces blurred on-device</span>
              </div>
              <div className="flex items-center gap-2 rounded-xl border border-zinc-800/80 bg-zinc-900/50 px-3 py-2 text-xs font-medium text-zinc-200">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>No crypto app required</span>
              </div>
              <div className="flex items-center gap-2 rounded-xl border border-zinc-800/80 bg-zinc-900/50 px-3 py-2 text-xs font-medium text-zinc-200">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>Cash out real tBNB anytime</span>
              </div>
            </div>

            {pendingPayoutUsd > 0 && (
              <div className="mt-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs">
                <span className="text-zinc-200">
                  You have{" "}
                  <strong className="font-mono text-emerald-300">
                    ${pendingPayoutUsd.toFixed(2)}
                  </strong>{" "}
                  ready to claim privately
                </span>
                <Link
                  href="/payouts"
                  className="inline-flex items-center gap-1 font-mono font-semibold text-emerald-300 hover:underline"
                >
                  <span>Claim Now</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            )}
          </div>

          {/* Right Column: Live Interactive POV Demo Preview Card */}
          <div className="min-w-0 lg:col-span-6">
            <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/90 shadow-2xl shadow-emerald-950/30 backdrop-blur-sm">
              {/* Demo Switcher Tabs */}
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar border-b border-zinc-800 bg-zinc-950/90 p-2 sm:p-2.5">
                {SHOWCASE_DEMOS.map((demo, idx) => {
                  const isActive = idx === activeDemoIndex;
                  return (
                    <button
                      key={demo.taskId}
                      type="button"
                      onClick={() => setActiveDemoIndex(idx)}
                      className={`inline-flex min-h-[40px] flex-1 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-2 text-xs font-semibold transition ${
                        isActive
                          ? "bg-emerald-500 text-zinc-950 shadow-sm shadow-emerald-500/25"
                          : "border border-zinc-800/80 bg-zinc-900/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-100"
                      }`}
                    >
                      <Play
                        className={`h-3 w-3 shrink-0 ${
                          isActive ? "fill-zinc-950 text-zinc-950" : "text-emerald-400"
                        }`}
                      />
                      <span>{demo.shortLabel}</span>
                    </button>
                  );
                })}
              </div>

              {/* Dark Camera Viewport with Live Looping Photorealistic POV MP4 */}
              <div className="relative aspect-video w-full overflow-hidden bg-zinc-950">
                <video
                  ref={demoVideoRef}
                  key={activeDemo.taskId}
                  src={activeDemo.videoUrl}
                  poster={activeDemo.posterUrl}
                  autoPlay
                  loop
                  muted
                  playsInline
                  className="h-full w-full object-cover"
                />

                {/* Subtle top & bottom framing scrims for HUD legibility */}
                <div className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-zinc-950/80 via-zinc-950/30 to-transparent" />
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-zinc-950/90 via-zinc-950/35 to-transparent" />

                {/* Top HUD Row */}
                <div className="pointer-events-none absolute inset-x-3 top-3 flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/40 bg-zinc-950/75 px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wide text-emerald-300 backdrop-blur-md">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                      <span>PRIVACY SHIELD ON</span>
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700/80 bg-zinc-950/75 px-2.5 py-1 font-mono text-[10px] font-medium text-zinc-200 backdrop-blur-md">
                      <VolumeX className="h-3 w-3 text-zinc-300" />
                      <span>AUDIO MUTED</span>
                    </span>
                  </div>

                  <span className="inline-flex items-center rounded-full border border-emerald-400/45 bg-emerald-500/90 px-2.5 py-1 font-mono text-[11px] font-bold text-zinc-950 shadow-md">
                    ${activeDemo.ratePerMinUsd.toFixed(2)}/MIN
                  </span>
                </div>

                {/* Bottom HUD Row */}
                <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-end justify-between gap-2">
                  <div className="min-w-0">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/35 bg-zinc-950/75 px-2.5 py-1 font-mono text-[10px] font-semibold text-cyan-200 backdrop-blur-md">
                      <Sparkles className="h-3 w-3 text-cyan-300" />
                      <span>GEMINI AI VERIFIED</span>
                    </span>
                    <p className="mt-1.5 hidden truncate text-xs font-medium text-zinc-200 drop-shadow sm:block">
                      {activeDemo.caption}
                    </p>
                  </div>
                </div>
              </div>

              {/* Bottom Bar inside Demo Card */}
              <div className="flex flex-col gap-3 border-t border-zinc-800 bg-zinc-950/85 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-4">
                <div className="min-w-0">
                  <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                    Real POV Reference · {activeDemo.category}
                  </p>
                  <p className="truncate text-sm font-semibold text-zinc-100">
                    {activeDemo.title}
                  </p>
                </div>

                <Link
                  href={`/record/${activeDemo.taskId}`}
                  className="inline-flex min-h-[44px] w-full shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-300 ring-1 ring-emerald-500/35 transition hover:bg-emerald-500 hover:text-zinc-950 sm:w-auto"
                >
                  <Camera className="h-3.5 w-3.5 shrink-0" />
                  <span>Try Recording This Task →</span>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Live On-Chain Tasks Preview Strip */}
      <section className="relative mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div className="min-w-0">
            <p className="font-mono text-xs uppercase tracking-widest text-emerald-400">
              Live Verified Bounties
            </p>
            <h2 className="mt-1.5 text-2xl font-bold tracking-tight text-zinc-50 sm:text-3xl">
              Start With Any 2-Minute Chore
            </h2>
            <p className="mt-1.5 max-w-xl text-sm text-zinc-400">
              Pick a funded household task below, film your hands from a chest
              or tripod view, and earn privately per verified minute.
            </p>
          </div>

          <Link
            href="/tasks"
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/80 px-4 py-2 text-xs font-semibold text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300 sm:w-auto"
          >
            <span>Browse All Tasks</span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </Link>
        </div>

        {isLoadingLive && tasks.length === 0 ? (
          <div className="mt-6 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/60"
              >
                <div className="aspect-video w-full animate-pulse bg-zinc-800/70" />
                <div className="space-y-3 p-5">
                  <div className="h-5 w-2/3 animate-pulse rounded bg-zinc-800" />
                  <div className="h-4 w-full animate-pulse rounded bg-zinc-800/70" />
                  <div className="h-11 w-full animate-pulse rounded-xl bg-zinc-800" />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-6 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
            {tasks.slice(0, 6).map((task) => {
              const demoMedia = getDemoMediaForTask(task);
              const realMinutes = realMinutesByTask.get(task.id) ?? 0;

              return (
                <article
                  key={task.id}
                  className="group flex min-w-0 flex-col justify-between overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/75 transition hover:border-emerald-500/40"
                >
                  <div className="min-w-0">
                    {/* Photorealistic 16:9 POV Thumbnail */}
                    <div className="relative aspect-video w-full overflow-hidden bg-zinc-950">
                      <img
                        src={demoMedia.posterUrl}
                        alt={task.title}
                        loading="lazy"
                        className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]"
                      />
                      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-zinc-950/85 via-zinc-950/15 to-zinc-950/55" />

                      {/* Top Overlays: Category & Rate Pill */}
                      <div className="absolute inset-x-3 top-3 flex items-center justify-between gap-2">
                        <span className="rounded-full border border-zinc-700/80 bg-zinc-950/75 px-2.5 py-1 font-mono text-[11px] font-medium text-zinc-200 backdrop-blur-md">
                          {task.category}
                        </span>
                        <span className="rounded-full bg-emerald-500 px-2.5 py-1 font-mono text-xs font-bold text-zinc-950 shadow-md">
                          ${task.ratePerMinUsd.toFixed(2)}/min
                        </span>
                      </div>

                      {/* Bottom Overlays: BscScan Verified Escrow Shield + Duration */}
                      <div className="absolute inset-x-3 bottom-3 flex items-center justify-between gap-2">
                        {task.escrowTxHash ? (
                          <a
                            href={`https://testnet.bscscan.com/tx/${task.escrowTxHash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-amber-400/40 bg-zinc-950/80 px-2.5 py-1 font-mono text-[10px] font-semibold text-amber-300 backdrop-blur-md transition hover:border-amber-300 hover:bg-zinc-900"
                            title={`Verify on-chain bounty escrow tx ${task.escrowTxHash}`}
                          >
                            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                            <span>BscScan Escrow ↗</span>
                          </a>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-zinc-950/80 px-2.5 py-1 font-mono text-[10px] font-medium text-emerald-300 backdrop-blur-md">
                            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                            <span>Shielded Escrow</span>
                          </span>
                        )}

                        <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700/80 bg-zinc-950/75 px-2.5 py-1 font-mono text-[10px] text-zinc-200 backdrop-blur-md">
                          <Clock className="h-3 w-3 text-zinc-400" />
                          <span>
                            {task.minDurationSec}s–{task.maxDurationSec}s
                          </span>
                        </span>
                      </div>
                    </div>

                    {/* Card Details */}
                    <div className="p-4 sm:p-5">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="truncate text-base font-semibold text-zinc-100 sm:text-lg">
                          {task.title}
                        </h3>
                      </div>
                      <p className="mt-1.5 line-clamp-2 text-sm leading-relaxed text-zinc-400">
                        {task.description}
                      </p>
                      <div className="mt-3 flex items-center justify-between gap-2 font-mono text-[11px] text-zinc-500">
                        <span className="truncate">{task.labAlias}</span>
                        <span className="shrink-0 text-zinc-300">
                          {formatMinutes(realMinutes)} / {task.targetMinutes}{" "}
                          min
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* CTA */}
                  <div className="px-4 pb-4 sm:px-5 sm:pb-5">
                    <Link
                      href={`/record/${task.id}`}
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400"
                    >
                      <Camera className="h-4 w-4 shrink-0" />
                      <span>Record &amp; Earn →</span>
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Simple 3-Step "How Getting Paid Works" Section */}
      <section
        id="pipeline"
        className="relative scroll-mt-20 mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8"
      >
        <div className="mb-8 flex flex-col justify-between gap-3 sm:mb-10 sm:flex-row sm:items-end">
          <div className="min-w-0">
            <p className="font-mono text-xs uppercase tracking-widest text-emerald-400">
              Simple &amp; Private By Default
            </p>
            <h2 className="mt-1.5 text-2xl font-bold tracking-tight text-zinc-50 sm:text-3xl">
              How Getting Paid Works
            </h2>
          </div>
          <p className="max-w-md text-sm text-zinc-400">
            No complex wallets or manual blurring—privacy happens automatically
            in the background from recording to cash-out.
          </p>
        </div>

        <div className="grid gap-5 md:grid-cols-3">
          {HOW_IT_WORKS_STEPS.map((item) => {
            const Icon = item.icon;
            const isEmerald = item.accent === "emerald";
            return (
              <div
                key={item.step}
                className="flex min-w-0 flex-col justify-between rounded-2xl border border-zinc-800 bg-zinc-900/75 p-5 transition hover:border-zinc-700 sm:p-6"
              >
                <div>
                  <div className="mb-5 flex items-center justify-between">
                    <div
                      className={`flex h-11 w-11 items-center justify-center rounded-xl border ${
                        isEmerald
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                          : "border-amber-500/30 bg-amber-500/10 text-amber-400"
                      }`}
                    >
                      <Icon className="h-5 w-5" />
                    </div>
                    <span className="font-mono text-sm font-bold text-zinc-500">
                      STEP {item.step}
                    </span>
                  </div>

                  <h3 className="text-lg font-semibold text-zinc-100">
                    {item.title}
                  </h3>
                  <p className="mt-2.5 text-sm leading-relaxed text-zinc-400">
                    {item.description}
                  </p>
                </div>

                <div className="mt-5 border-t border-zinc-800/80 pt-4">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-[11px] font-medium ${
                      isEmerald
                        ? "bg-emerald-500/10 text-emerald-300 ring-1 ring-emerald-500/25"
                        : "bg-amber-500/10 text-amber-300 ring-1 ring-amber-500/25"
                    }`}
                  >
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                    <span>{item.badge}</span>
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Dedicated Separated Portals: For Contributors vs For Robotics & AI Labs */}
      <section
        id="portals"
        className="relative mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-12 lg:px-8"
      >
        <div className="mb-7 max-w-2xl">
          <p className="font-mono text-xs uppercase tracking-widest text-zinc-400">
            Two Dedicated Portals
          </p>
          <h2 className="mt-1.5 text-2xl font-bold tracking-tight text-zinc-50 sm:text-3xl">
            Built for Everyday Earners &amp; Frontier Robotics Teams
          </h2>
        </div>

        <div className="grid gap-5 sm:gap-6 lg:grid-cols-2">
          {/* Contributor Portal Card */}
          <div
            id="contributors"
            className="scroll-mt-24 flex min-w-0 flex-col justify-between rounded-2xl border border-emerald-500/30 bg-zinc-900/80 p-5 shadow-xl shadow-emerald-950/20 backdrop-blur-sm transition hover:border-emerald-400/50 sm:p-7"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                  <UserCheck className="h-3.5 w-3.5 shrink-0" />
                  For Contributors
                </span>
                <span className="font-mono text-xs text-emerald-400">
                  {isLoadingLive && tasks.length === 0
                    ? "Syncing bounties..."
                    : `${tasks.length} live ${
                        tasks.length === 1 ? "chore" : "chores"
                      }`}
                </span>
              </div>

              <h3 className="mt-5 text-xl font-bold tracking-tight text-zinc-50 sm:text-2xl">
                Turn Everyday Chores Into Private Income
              </h3>
              <p className="mt-2.5 text-sm leading-relaxed text-zinc-400">
                Record hands-only household tasks right from your phone browser.
                Your home stays private, and you withdraw real tBNB whenever you
                choose.
              </p>

              <ul className="mt-5 space-y-2.5 text-sm text-zinc-300">
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <span>
                    <strong className="text-zinc-100">
                      Automatic on-device redaction:
                    </strong>{" "}
                    faces blurred, audio stripped, and EXIF cleared locally.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <span>
                    <strong className="text-zinc-100">
                      Zero wallet setup needed:
                    </strong>{" "}
                    gasless claiming builds your private AnomaPay Shielded
                    Balance on any phone.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <span>
                    <strong className="text-zinc-100">
                      1-tap real tBNB cash-out:
                    </strong>{" "}
                    withdraw to any fresh BSC Testnet address with private tax
                    receipts.
                  </span>
                </li>
              </ul>
            </div>

            <div className="mt-7 border-t border-zinc-800 pt-5">
              <div className="flex flex-col gap-2.5 sm:flex-row">
                <Link
                  href="/tasks"
                  className="inline-flex min-h-[44px] w-full flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-3 text-sm font-semibold text-zinc-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400 sm:w-auto"
                >
                  <span>Start Earning Now</span>
                  <ArrowRight className="h-4 w-4 shrink-0" />
                </Link>
                <Link
                  href="/payouts"
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950/70 px-4 py-3 text-sm font-medium text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300 sm:w-auto"
                >
                  <Wallet className="h-4 w-4 shrink-0 text-emerald-400" />
                  <span>View Payouts</span>
                </Link>
              </div>
            </div>
          </div>

          {/* Robotics & AI Labs Portal Card */}
          <div
            id="labs"
            className="scroll-mt-24 flex min-w-0 flex-col justify-between rounded-2xl border border-amber-500/30 bg-zinc-900/80 p-5 shadow-xl shadow-amber-950/20 backdrop-blur-sm transition hover:border-amber-400/50 sm:p-7"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/15 px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                  <FlaskConical className="h-3.5 w-3.5 shrink-0" />
                  For Robotics &amp; AI Labs
                </span>
                <span className="font-mono text-xs text-amber-400">
                  Confidential Enterprise Console
                </span>
              </div>

              <h3 className="mt-5 text-xl font-bold tracking-tight text-zinc-50 sm:text-2xl">
                Source Verified POV Datasets Confidentially
              </h3>
              <p className="mt-2.5 text-sm leading-relaxed text-zinc-400">
                Fund egocentric household datasets for Vision-Language-Action
                (VLA) and humanoid manipulation—without leaking your task
                priorities or treasury flows to competitors.
              </p>

              <ul className="mt-5 space-y-2.5 text-sm text-zinc-300">
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <span>
                    <strong className="text-zinc-100">
                      Pseudonymous lab aliases:
                    </strong>{" "}
                    register shielded escrow commitments on BNB Chain without
                    exposing your R&amp;D roadmap.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <span>
                    <strong className="text-zinc-100">
                      Pre-sanitized compliance:
                    </strong>{" "}
                    every clip arrives face-redacted, audio-free, and Gemini
                    Vision verified.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <span>
                    <strong className="text-zinc-100">
                      End-to-end encrypted delivery:
                    </strong>{" "}
                    AES-256-GCM clips with SHA-256 commitments decryptable only
                    by your robotics team.
                  </span>
                </li>
              </ul>
            </div>

            <div className="mt-7 border-t border-zinc-800 pt-5">
              <Link
                href="/labs"
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/15 px-5 py-3 text-sm font-semibold text-amber-200 transition hover:border-amber-400 hover:bg-amber-500/25"
              >
                <Database className="h-4 w-4 shrink-0 text-amber-400" />
                <span>Open Robotics Lab Console</span>
                <ArrowRight className="h-4 w-4 shrink-0" />
              </Link>
              <p className="mt-3 text-center font-mono text-[11px] text-zinc-500">
                Isolated from the Contributor App · Built for embodied AI teams
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Live On-Chain Network Strip */}
      <section className="relative mx-auto max-w-7xl px-4 pt-4 pb-14 sm:px-6 sm:pb-20 lg:px-8">
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/65 p-5 backdrop-blur-sm sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 pb-3.5">
            <div className="flex items-center gap-2">
              <span
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                  poolStats?.rpcHealthy
                    ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]"
                    : isLoadingLive
                      ? "animate-pulse bg-amber-400"
                      : "bg-zinc-500"
                }`}
              />
              <span className="font-mono text-xs font-semibold uppercase tracking-wider text-zinc-200">
                Live EgoShieldPool Network · BNB Smart Chain Testnet
              </span>
            </div>
            <span className="font-mono text-[11px] text-zinc-500">
              Chain ID {EGOSHIELD_POOL_CHAIN_ID} · Verified On-Chain State
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="min-w-0 rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-4">
              <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                On-Chain Bounties
              </p>
              <p className="mt-1.5 font-mono text-2xl font-bold text-zinc-100">
                {isLoadingLive && !poolStats && tasks.length === 0
                  ? "—"
                  : onChainBountiesCount.toLocaleString()}
              </p>
              <p className="mt-1 text-xs text-emerald-400">
                {tasks.length > 0
                  ? `$${totalBountyPoolUsd.toLocaleString(undefined, {
                      maximumFractionDigits: 0,
                    })} funded pool · ${tasks.length} active dataset${
                      tasks.length === 1 ? "" : "s"
                    }`
                  : isLoadingLive
                    ? "Querying BSC Testnet..."
                    : "Live EgoShieldPool commitments"}
              </p>
            </div>

            <div className="min-w-0 rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-4">
              <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                Shielded Settlements
              </p>
              <p className="mt-1.5 font-mono text-2xl font-bold text-zinc-100">
                {isLoadingLive && !poolStats
                  ? "—"
                  : `${onChainSettlementsCount.toLocaleString()} ${
                      onChainSettlementsCount === 1 ? "batch" : "batches"
                    }`}
              </p>
              <p className="mt-1 text-xs text-zinc-400">
                {poolStats?.rpcHealthy
                  ? `${onChainSettledClipsCount.toLocaleString()} verified ${
                      onChainSettledClipsCount === 1 ? "clip" : "clips"
                    } settled privately`
                  : isLoadingLive
                    ? "Reading live BSC Testnet state..."
                    : `${onChainSettledClipsCount.toLocaleString()} verified clips indexed`}
              </p>
            </div>

            <div className="min-w-0 rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-4">
              <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                Verified Smart Contract
              </p>
              <a
                href={contractExplorerUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-1.5 inline-flex min-h-[32px] max-w-full items-center gap-1.5 font-mono text-xl font-bold text-amber-300 transition hover:text-amber-200 sm:text-2xl"
                title={liveContractAddress}
              >
                <span className="truncate">
                  {shortenAddress(liveContractAddress)}
                </span>
                <ExternalLink className="h-4 w-4 shrink-0" />
              </a>
              <p className="mt-1 truncate font-mono text-xs text-zinc-400">
                EgoShieldPool · View on BscScan
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
