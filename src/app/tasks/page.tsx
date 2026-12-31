"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Camera,
  Clock,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { getDemoMediaForTask } from "@/lib/demo-media";
import {
  fetchSubmissionsFromBackend,
  fetchTasksFromBackend,
  loadSubmissions,
  loadTasks,
} from "@/lib/store";
import type {
  BackendStorageMode,
  PovTask,
  SubmissionRecord,
  TaskCategory,
} from "@/types/egoshield";

const CATEGORIES: Array<"All" | TaskCategory> = [
  "All",
  "Kitchen",
  "Laundry",
  "Workshop",
  "Organizing",
  "Cleaning",
];

function formatMinutes(minutes: number): string {
  if (minutes <= 0) return "0";
  const rounded = Number(minutes.toFixed(2));
  return Number.isInteger(rounded) ? rounded.toString() : rounded.toFixed(1);
}

export default function TasksPage() {
  const [tasks, setTasks] = useState<PovTask[]>([]);
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [storageMode, setStorageMode] = useState<BackendStorageMode | null>(
    null
  );
  const [isSyncing, setIsSyncing] = useState<boolean>(true);
  const [selectedCategory, setSelectedCategory] = useState<
    "All" | TaskCategory
  >("All");
  const [searchQuery, setSearchQuery] = useState<string>("");

  const syncTasks = useCallback(async () => {
    setIsSyncing(true);
    try {
      const [tasksRes, subsRes] = await Promise.all([
        fetchTasksFromBackend(),
        fetchSubmissionsFromBackend(),
      ]);
      setTasks(tasksRes.tasks);
      setSubmissions(subsRes.submissions);
      setStorageMode(tasksRes.storageMode);
    } catch {
      setTasks(loadTasks());
      setSubmissions(loadSubmissions());
    } finally {
      setIsSyncing(false);
    }
  }, []);

  useEffect(() => {
    void syncTasks();
  }, [syncTasks]);

  // Compute exact real dataset progress strictly from actual stored submissions
  const realMinutesByTask = useMemo(() => {
    const map = new Map<string, number>();
    for (const sub of submissions) {
      const current = map.get(sub.taskId) ?? 0;
      map.set(sub.taskId, current + Math.max(0, sub.durationSec) / 60);
    }
    return map;
  }, [submissions]);

  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tasks.filter((task) => {
      const matchesCategory =
        selectedCategory === "All" || task.category === selectedCategory;
      const matchesQuery =
        q.length === 0 ||
        task.title.toLowerCase().includes(q) ||
        task.description.toLowerCase().includes(q) ||
        task.labAlias.toLowerCase().includes(q) ||
        task.category.toLowerCase().includes(q);
      return matchesCategory && matchesQuery;
    });
  }, [tasks, selectedCategory, searchQuery]);

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 pb-10 sm:px-6 sm:py-10 lg:px-8">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-zinc-800 pb-6 sm:pb-8 md:flex-row md:items-end">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1 font-mono text-xs text-emerald-300">
            <Shield className="h-3.5 w-3.5 shrink-0" />
            <span>Funded Household Bounties</span>
          </div>
          <h1 className="mt-3 text-2xl font-bold tracking-tight text-zinc-100 sm:text-3xl">
            Pick a Chore &amp; Start Earning
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-zinc-400">
            Record hands-only POV clips on your phone. Faces are blurred and
            audio is muted automatically before your clip is verified and paid
            privately.
          </p>
        </div>

        <div className="flex w-full flex-col gap-2.5 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
          <div className="flex w-full items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-900/80 px-3 py-2 font-mono text-[11px] text-zinc-400 sm:w-auto sm:justify-start">
            <span className="inline-flex items-center gap-2">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  storageMode === "vercel_blob"
                    ? "bg-emerald-400"
                    : isSyncing
                      ? "animate-pulse bg-amber-400"
                      : "bg-zinc-500"
                }`}
              />
              <span>
                {storageMode === "vercel_blob"
                  ? "Shared Blob Sync"
                  : isSyncing
                    ? "Syncing Bounties..."
                    : "Local Sync"}
              </span>
            </span>
            <button
              type="button"
              onClick={() => void syncTasks()}
              disabled={isSyncing}
              className="ml-1 inline-flex min-h-[32px] items-center gap-1 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-[10px] font-semibold text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-50"
              title="Refresh bounties from shared backend"
            >
              <RefreshCw
                className={`h-3 w-3 ${isSyncing ? "animate-spin" : ""}`}
              />
              <span>Refresh</span>
            </button>
          </div>

          <Link
            href="/payouts"
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20 sm:w-auto"
          >
            <span>My Shielded Balance</span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </Link>
        </div>
      </div>

      {/* Filters + Search */}
      <div className="mt-5 flex flex-col gap-3.5 sm:mt-6 sm:gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 sm:flex-wrap sm:overflow-visible">
          <span className="mr-1 inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-mono text-xs text-zinc-500">
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Category:
          </span>
          {CATEGORIES.map((category) => {
            const active = selectedCategory === category;
            return (
              <button
                key={category}
                type="button"
                onClick={() => setSelectedCategory(category)}
                className={`min-h-[36px] shrink-0 whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                  active
                    ? "bg-emerald-500 text-zinc-950 shadow-sm shadow-emerald-500/20"
                    : "border border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-100"
                }`}
              >
                {category}
              </button>
            );
          })}
        </div>

        <div className="relative w-full lg:w-80">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search tasks, labs, chores..."
            className="min-h-[44px] w-full rounded-xl border border-zinc-800 bg-zinc-900/80 py-2.5 pl-10 pr-4 text-base text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500/50 focus:outline-none focus:ring-1 focus:ring-emerald-500/40 sm:text-sm"
          />
        </div>
      </div>

      {/* Results Count */}
      <div className="mt-5 flex flex-col gap-1 text-xs text-zinc-500 sm:flex-row sm:items-center sm:justify-between">
        <span className="font-mono">
          {isSyncing && tasks.length === 0
            ? "Loading live bounties from backend..."
            : `Showing ${filteredTasks.length} of ${tasks.length} active POV bounties`}
        </span>
        <span className="inline-flex items-center gap-1.5 font-mono text-emerald-400/90">
          <Lock className="h-3 w-3 shrink-0" />
          <span>On-device face blur + AES-256-GCM encryption</span>
        </span>
      </div>

      {/* Minute-Style Visual Bounty Cards Grid */}
      {isSyncing && tasks.length === 0 ? (
        <div className="mt-8 flex items-center justify-center gap-2.5 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-10 text-sm text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
          <span>Syncing live bounties &amp; dataset progress...</span>
        </div>
      ) : filteredTasks.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-8 text-center sm:p-12">
          <p className="text-sm font-medium text-zinc-300">
            No POV tasks match your current filters.
          </p>
          <button
            type="button"
            onClick={() => {
              setSelectedCategory("All");
              setSearchQuery("");
            }}
            className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-semibold text-zinc-200 hover:border-emerald-500/50"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="mt-6 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {filteredTasks.map((task) => {
            const demoMedia = getDemoMediaForTask(task);
            const realMinutes = realMinutesByTask.get(task.id) ?? 0;
            const pct = Math.min(
              100,
              Math.round((realMinutes / Math.max(1, task.targetMinutes)) * 100)
            );

            return (
              <article
                key={task.id}
                className="group flex min-w-0 flex-col justify-between overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/75 transition hover:border-emerald-500/40"
              >
                <div className="min-w-0">
                  {/* Top 16:9 Photorealistic POV Preview Thumbnail */}
                  <div className="relative aspect-video w-full overflow-hidden bg-zinc-950">
                    <img
                      src={demoMedia.posterUrl}
                      alt={task.title}
                      loading="lazy"
                      className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]"
                    />

                    {/* Legibility Scrim */}
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-zinc-950/90 via-zinc-950/15 to-zinc-950/60" />

                    {/* Top Overlaid Badges: Category + Emerald Payout Rate */}
                    <div className="absolute inset-x-3 top-3 flex items-center justify-between gap-2">
                      <span className="rounded-full border border-zinc-700/80 bg-zinc-950/75 px-2.5 py-1 font-mono text-[11px] font-medium text-zinc-100 backdrop-blur-md">
                        {task.category}
                      </span>

                      <span className="rounded-full bg-emerald-500 px-3 py-1 font-mono text-xs font-bold text-zinc-950 shadow-md shadow-emerald-950/40">
                        ${task.ratePerMinUsd.toFixed(2)}/min
                      </span>
                    </div>

                    {/* Bottom Overlaid Badges: Verified BscScan Escrow + Clip Window */}
                    <div className="absolute inset-x-3 bottom-3 flex flex-wrap items-center justify-between gap-2">
                      {task.escrowTxHash ? (
                        <a
                          href={`https://testnet.bscscan.com/tx/${task.escrowTxHash}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-amber-400/45 bg-zinc-950/80 px-2.5 py-1 font-mono text-[10px] font-semibold text-amber-300 backdrop-blur-md transition hover:border-amber-300 hover:bg-zinc-900"
                          title={`Verify on-chain bounty escrow tx ${task.escrowTxHash}`}
                        >
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                          <span>Verified Escrow ↗</span>
                        </a>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full border border-cyan-400/35 bg-zinc-950/80 px-2.5 py-1 font-mono text-[10px] font-medium text-cyan-200 backdrop-blur-md">
                          <Lock className="h-3 w-3 shrink-0" />
                          <span>{task.privacyProtocol}</span>
                        </span>
                      )}

                      <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700/80 bg-zinc-950/80 px-2.5 py-1 font-mono text-[10px] text-zinc-200 backdrop-blur-md">
                        <Clock className="h-3 w-3 text-zinc-400" />
                        <span>
                          {task.minDurationSec}s–{task.maxDurationSec}s
                        </span>
                      </span>
                    </div>
                  </div>

                  {/* Card Body */}
                  <div className="p-4 sm:p-5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="text-lg font-semibold leading-snug text-zinc-100">
                          {task.title}
                        </h2>
                        <p className="mt-1 font-mono text-[11px] text-zinc-500">
                          {task.labAlias} · {task.privacyProtocol}
                        </p>
                      </div>
                    </div>

                    <p className="mt-2.5 line-clamp-3 text-sm leading-relaxed text-zinc-400">
                      {task.description}
                    </p>

                    {/* Real Dataset Progress (computed strictly from actual submissions) */}
                    <div className="mt-4">
                      <div className="flex items-center justify-between gap-2 font-mono text-xs">
                        <span className="text-zinc-400">Dataset Progress</span>
                        <span className="text-zinc-200">
                          {formatMinutes(realMinutes)} / {task.targetMinutes}{" "}
                          min ({pct}%)
                        </span>
                      </div>
                      <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-zinc-800">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-emerald-400 transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Full-Width Record & Earn Button */}
                <div className="px-4 pb-4 sm:px-5 sm:pb-5">
                  <Link
                    href={`/record/${task.id}`}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 shadow-md shadow-emerald-500/15 transition hover:bg-emerald-400"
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
    </div>
  );
}
