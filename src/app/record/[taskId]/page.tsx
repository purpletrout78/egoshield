"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Lightbulb,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import PovRecorderStudio from "@/components/PovRecorderStudio";
import { EGOSHIELD_POOL_ADDRESS } from "@/lib/egoshield-contract";
import { fetchTaskByIdFromBackend, getTaskById } from "@/lib/store";
import type { PovTask } from "@/types/egoshield";

export default function RecordTaskPage() {
  const params = useParams();
  const rawTaskId = params?.taskId;
  const taskId = Array.isArray(rawTaskId) ? rawTaskId[0] : rawTaskId ?? "";

  const [task, setTask] = useState<PovTask | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [tipsOpen, setTipsOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;

    if (!taskId) {
      setTask(undefined);
      setLoaded(true);
      return;
    }

    const cached = getTaskById(taskId);
    if (cached) {
      setTask(cached);
      setLoaded(true);
    }

    void (async () => {
      try {
        const remote = await fetchTaskByIdFromBackend(taskId);
        if (!cancelled) {
          setTask(remote ?? cached);
          setLoaded(true);
        }
      } catch {
        if (!cancelled) {
          setTask(cached);
          setLoaded(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [taskId]);

  if (!loaded) {
    return (
      <div className="min-h-screen bg-zinc-950 px-3 py-4 text-zinc-100 sm:px-6 sm:py-5 lg:px-8">
        <div className="mx-auto max-w-6xl animate-pulse space-y-4">
          <div className="h-6 w-32 rounded bg-zinc-900" />
          <div className="h-20 rounded-2xl border border-zinc-800 bg-zinc-900/60" />
          <div className="h-96 rounded-2xl border border-zinc-800 bg-zinc-900/60" />
        </div>
      </div>
    );
  }

  if (!task) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950 px-4 text-zinc-100">
        <div className="max-w-md space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/80 p-8 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-amber-500/30 bg-amber-500/10 text-amber-400">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-semibold text-zinc-100">
            POV Task Not Found
          </h1>
          <p className="text-sm text-zinc-400">
            The requested robotics data collection bounty (
            <code className="text-zinc-300">{taskId || "unknown"}</code>) does
            not exist or is no longer active.
          </p>
          <div className="pt-2">
            <Link
              href="/tasks"
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to Tasks
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const progressPct = Math.min(
    100,
    Math.round((task.completedMinutes / Math.max(1, task.targetMinutes)) * 100)
  );
  const escrowExplorerUrl = task.escrowTxHash
    ? `https://testnet.bscscan.com/tx/${task.escrowTxHash}`
    : `https://testnet.bscscan.com/address/${EGOSHIELD_POOL_ADDRESS}`;

  return (
    <div className="min-h-screen bg-zinc-950 px-3 py-3.5 text-zinc-100 sm:px-6 sm:py-5 lg:px-8">
      <div className="mx-auto max-w-6xl space-y-3.5 sm:space-y-4">
        {/* Compact Top Bar: Clean Back Link + Verified On-Chain Escrow Badge */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            href="/tasks"
            className="inline-flex min-h-[34px] items-center gap-1.5 text-sm font-medium text-zinc-400 transition hover:text-zinc-100"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" />
            <span>Tasks</span>
          </Link>

          <a
            href={escrowExplorerUrl}
            target="_blank"
            rel="noreferrer"
            title={
              task.escrowTxHash
                ? `Verify on-chain escrow tx ${task.escrowTxHash}`
                : `Verify on-chain escrow contract ${EGOSHIELD_POOL_ADDRESS}`
            }
            className="inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300 transition hover:border-emerald-400/50 hover:bg-emerald-500/20"
          >
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            <span>On-Chain Escrow Verified</span>
            <ExternalLink className="h-3 w-3 shrink-0 opacity-75" />
          </a>
        </div>

        {/* Streamlined Minute-Style Task Header (Keeps Live Viewfinder Above the Fold) */}
        <div className="min-w-0 rounded-2xl border border-zinc-800/90 bg-zinc-900/75 px-3.5 py-3 sm:px-5 sm:py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-lg font-bold tracking-tight text-zinc-100 sm:text-xl">
                  {task.title}
                </h1>
                <span className="inline-flex shrink-0 items-center rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-xs font-bold text-emerald-300 sm:text-sm">
                  ${task.ratePerMinUsd.toFixed(2)}/min
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-zinc-400">
                <span>{task.category}</span>
                <span className="text-zinc-600">·</span>
                <span>{task.labAlias}</span>
                <span className="text-zinc-600">·</span>
                <span className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-300">
                  <Clock className="h-3 w-3 text-zinc-500" />
                  {task.minDurationSec}s–{task.maxDurationSec}s
                </span>
              </div>
            </div>

            {/* Collapsible Capture Tips Trigger (Collapsed by default on phone & desktop) */}
            <button
              type="button"
              onClick={() => setTipsOpen((prev) => !prev)}
              aria-expanded={tipsOpen}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-xl border border-zinc-700/80 bg-zinc-950/80 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-emerald-500/40 hover:text-emerald-300"
            >
              <Lightbulb className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>Capture Tips</span>
              {tipsOpen ? (
                <ChevronUp className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              )}
            </button>
          </div>

          {tipsOpen && (
            <div className="mt-3 space-y-3 border-t border-zinc-800/80 pt-3">
              <p className="text-xs leading-relaxed text-zinc-300 sm:text-sm">
                {task.description}
              </p>

              {task.framingGuidelines.length > 0 && (
                <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {task.framingGuidelines.map((guide, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2 rounded-xl border border-zinc-800/80 bg-zinc-950/70 px-3 py-2 text-xs text-zinc-300"
                    >
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      <span>{guide}</span>
                    </li>
                  ))}
                </ul>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
                <span>
                  Dataset progress: {progressPct}% of {task.targetMinutes} min
                  target
                </span>
                <span className="font-mono">
                  Commitment: {task.escrowCommitment.slice(0, 14)}…
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Interactive Photorealistic POV Recorder & Privacy Studio */}
        <PovRecorderStudio task={task} />
      </div>
    </div>
  );
}
