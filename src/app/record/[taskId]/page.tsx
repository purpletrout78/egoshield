"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  DollarSign,
  Lock,
  Shield,
  ShieldAlert,
} from "lucide-react";
import PovRecorderStudio from "@/components/PovRecorderStudio";
import { fetchTaskByIdFromBackend, getTaskById } from "@/lib/store";
import type { PovTask } from "@/types/egoshield";

export default function RecordTaskPage() {
  const params = useParams();
  const rawTaskId = params?.taskId;
  const taskId = Array.isArray(rawTaskId) ? rawTaskId[0] : rawTaskId ?? "";

  const [task, setTask] = useState<PovTask | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);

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
      <div className="min-h-screen bg-zinc-950 px-4 py-10 text-zinc-100 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-6xl animate-pulse space-y-6">
          <div className="h-6 w-40 rounded bg-zinc-900" />
          <div className="h-32 rounded-2xl border border-zinc-800 bg-zinc-900/60" />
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
              Back to Task Marketplace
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

  return (
    <div className="min-h-screen bg-zinc-950 px-4 py-8 text-zinc-100 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl space-y-6">
        {/* Back Navigation */}
        <div className="flex items-center justify-between">
          <Link
            href="/tasks"
            className="inline-flex items-center gap-2 text-sm font-medium text-zinc-400 transition hover:text-zinc-100"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to POV Task Marketplace
          </Link>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 font-mono text-xs text-emerald-300">
            <Lock className="h-3.5 w-3.5" />
            {task.privacyProtocol}
          </span>
        </div>

        {/* Task Header & Guidelines Card */}
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/80 p-5 sm:p-6">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-0.5 text-xs font-medium text-zinc-300">
                  {task.category}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-300">
                  <Shield className="h-3.5 w-3.5" />
                  {task.labAlias}
                </span>
                <span className="font-mono text-xs text-zinc-500">
                  Escrow: {task.escrowCommitment.slice(0, 14)}…
                </span>
              </div>

              <h1 className="text-2xl font-bold tracking-tight text-zinc-100">
                {task.title}
              </h1>
              <p className="max-w-3xl text-sm text-zinc-400">
                {task.description}
              </p>
            </div>

            {/* Rate & Duration Summary */}
            <div className="flex shrink-0 flex-wrap gap-3">
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3">
                <div className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-amber-300/80">
                  <DollarSign className="h-3.5 w-3.5" />
                  Rate / Min
                </div>
                <div className="mt-0.5 font-mono text-xl font-bold text-amber-400">
                  ${task.ratePerMinUsd.toFixed(2)}
                </div>
              </div>

              <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-3">
                <div className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                  <Clock className="h-3.5 w-3.5" />
                  Clip Range
                </div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-zinc-200">
                  {task.minDurationSec}s – {task.maxDurationSec}s
                </div>
                <div className="mt-1 text-[11px] text-zinc-500">
                  {progressPct}% of {task.targetMinutes}m filled
                </div>
              </div>
            </div>
          </div>

          {/* Framing Guidelines */}
          {task.framingGuidelines.length > 0 && (
            <div className="mt-5 border-t border-zinc-800 pt-4">
              <h2 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                POV Framing &amp; Capture Guidelines
              </h2>
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {task.framingGuidelines.map((guide, idx) => (
                  <li
                    key={idx}
                    className="flex items-start gap-2 rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-3 py-2 text-xs text-zinc-300"
                  >
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    <span>{guide}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Interactive POV Recorder & Privacy Redaction Studio */}
        <PovRecorderStudio task={task} />
      </div>
    </div>
  );
}
