"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Camera,
  CheckCircle2,
  EyeOff,
  FileLock2,
  Lock,
  Network,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wallet,
  XCircle,
} from "lucide-react";
import { DEFAULT_TASKS, loadSubmissions, loadTasks } from "@/lib/store";
import type { PovTask, SubmissionRecord } from "@/types/egoshield";

const PIPELINE_STEPS = [
  {
    step: "01",
    title: "On-Device Redaction",
    description:
      "Local browser canvas strips EXIF metadata, mutes home audio, and applies real-time blur masks over faces, screens, and reflective surfaces before a single byte leaves your device.",
    badge: "Zero Raw Leakage",
    icon: EyeOff,
    accent: "emerald",
  },
  {
    step: "02",
    title: "AES-256-GCM Encryption",
    description:
      "Redacted POV footage is sealed in-browser with WebCrypto AES-256-GCM and committed via SHA-256 content hash so only the paying robotics lab can decrypt verified clips.",
    badge: "Client-Side Cipher",
    icon: FileLock2,
    accent: "emerald",
  },
  {
    step: "03",
    title: "Nym Mixnet Routing",
    description:
      "Upload packets and payout claims traverse the Nym Mixnet to sever IP addresses, home upload timing, and contributor device fingerprints from on-chain state.",
    badge: "Network Unlinkability",
    icon: Network,
    accent: "amber",
  },
  {
    step: "04",
    title: "AnomaPay Shielded Payout",
    description:
      "Robotics labs fund shielded escrow commitments on BNB Chain. Contributors settle privately to their 4-key AnomaPay PayAddress with selective disclosure proofs for tax/audit compliance.",
    badge: "AnomaPay · BNB Chain",
    icon: Wallet,
    accent: "amber",
  },
] as const;

export default function HomePage() {
  const [tasks, setTasks] = useState<PovTask[]>(DEFAULT_TASKS);
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);

  useEffect(() => {
    setTasks(loadTasks());
    setSubmissions(loadSubmissions());
  }, []);

  const totalBountyPoolUsd = tasks.reduce(
    (sum, t) => sum + t.ratePerMinUsd * t.targetMinutes,
    0
  );
  const totalMinutesCollected = tasks.reduce(
    (sum, t) => sum + t.completedMinutes,
    0
  );
  const pendingPayoutUsd = submissions
    .filter((s) => s.status === "pending_payout")
    .reduce((sum, s) => sum + s.payoutUsd, 0);
  const settledClipsCount = submissions.filter(
    (s) => s.status === "settled_privately"
  ).length;

  return (
    <div className="relative overflow-hidden">
      {/* Background grid + glow */}
      <div className="pointer-events-none absolute inset-0 bg-grid-pattern opacity-70" />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[520px] bg-radial-glow" />

      {/* Hero Section */}
      <section className="relative mx-auto max-w-7xl px-4 pb-16 pt-16 sm:px-6 sm:pt-24 lg:px-8">
        <div className="mx-auto max-w-4xl text-center">
          <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1.5 font-mono text-xs text-emerald-300">
            <Sparkles className="h-3.5 w-3.5" />
            <span>BNB Chain · Powered by AnomaPay &amp; Nym Mixnet</span>
          </div>

          <h1 className="text-4xl font-bold tracking-tight text-zinc-50 sm:text-5xl lg:text-6xl">
            Record POV Chores for Robotics AI.{" "}
            <span className="bg-gradient-to-r from-emerald-400 via-emerald-300 to-amber-300 bg-clip-text text-transparent">
              Keep Your Home &amp; Income Private.
            </span>
          </h1>

          <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-zinc-400 sm:text-lg">
            Humanoid robotics labs need millions of hours of real-world kitchen,
            laundry, and workshop manipulation footage. EgoShield lets
            contributors record egocentric chores with automatic on-device
            redaction, client-side encryption, and shielded BNB Chain payouts.
          </p>

          <div className="mt-9 flex flex-col items-center justify-center gap-3.5 sm:flex-row">
            <Link
              href="/tasks"
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-6 py-3.5 text-sm font-semibold text-zinc-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400 sm:w-auto"
            >
              <span>Start Recording &amp; Earning</span>
              <ArrowRight className="h-4 w-4" />
            </Link>

            <Link
              href="/record/task-laundry-01"
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900/80 px-6 py-3.5 text-sm font-semibold text-zinc-100 transition hover:border-emerald-500/50 hover:bg-zinc-900 sm:w-auto"
            >
              <Camera className="h-4 w-4 text-emerald-400" />
              <span>Launch Demo Recorder</span>
            </Link>
          </div>
        </div>

        {/* Live Platform Stats */}
        <div className="mt-14 grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 backdrop-blur-sm">
            <p className="font-mono text-xs uppercase tracking-wider text-zinc-500">
              Active POV Bounties
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-zinc-100 sm:text-3xl">
              {tasks.length}
            </p>
            <p className="mt-1 text-xs text-emerald-400">
              ${totalBountyPoolUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })} shielded escrow pool
            </p>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 backdrop-blur-sm">
            <p className="font-mono text-xs uppercase tracking-wider text-zinc-500">
              Verified POV Footage
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-zinc-100 sm:text-3xl">
              {totalMinutesCollected.toLocaleString()} min
            </p>
            <p className="mt-1 text-xs text-zinc-400">
              100% face &amp; audio redacted locally
            </p>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 backdrop-blur-sm">
            <p className="font-mono text-xs uppercase tracking-wider text-zinc-500">
              Your Clips Submitted
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-zinc-100 sm:text-3xl">
              {submissions.length}
            </p>
            <p className="mt-1 text-xs text-amber-400">
              {settledClipsCount} settled · {submissions.length - settledClipsCount} pending
            </p>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 backdrop-blur-sm">
            <p className="font-mono text-xs uppercase tracking-wider text-zinc-500">
              Pending Shielded Payout
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-emerald-400 sm:text-3xl">
              ${pendingPayoutUsd.toFixed(2)}
            </p>
            <p className="mt-1 text-xs text-zinc-400">
              Ready for private BNB settlement
            </p>
          </div>
        </div>
      </section>

      {/* 4-Step Privacy Pipeline */}
      <section className="relative mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8">
        <div className="mb-10 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <p className="font-mono text-xs uppercase tracking-widest text-emerald-400">
              End-to-End Privacy Architecture
            </p>
            <h2 className="mt-2 text-2xl font-bold tracking-tight text-zinc-100 sm:text-3xl">
              4-Stage Zero-Leakage Data &amp; Payout Pipeline
            </h2>
          </div>
          <p className="max-w-md text-sm text-zinc-400">
            Every frame is sanitized before upload, every upload is cryptographically
            committed, and every payout is unlinkable on public block explorers.
          </p>
        </div>

        <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-4">
          {PIPELINE_STEPS.map((item) => {
            const Icon = item.icon;
            const isEmerald = item.accent === "emerald";
            return (
              <div
                key={item.step}
                className="group relative flex flex-col justify-between rounded-2xl border border-zinc-800 bg-zinc-900/70 p-6 transition hover:border-zinc-700"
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
                    <span className="font-mono text-xs font-semibold text-zinc-500">
                      STAGE {item.step}
                    </span>
                  </div>

                  <h3 className="text-base font-semibold text-zinc-100">
                    {item.title}
                  </h3>
                  <p className="mt-2.5 text-sm leading-relaxed text-zinc-400">
                    {item.description}
                  </p>
                </div>

                <div className="mt-5 pt-4 border-t border-zinc-800/80">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-[11px] font-medium ${
                      isEmerald
                        ? "bg-emerald-500/10 text-emerald-300 ring-1 ring-emerald-500/25"
                        : "bg-amber-500/10 text-amber-300 ring-1 ring-amber-500/25"
                    }`}
                  >
                    <Lock className="h-3 w-3" />
                    {item.badge}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Side-by-Side Comparison */}
      <section className="relative mx-auto max-w-7xl px-4 pb-20 pt-8 sm:px-6 lg:px-8">
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Why Public Chains Fail */}
          <div className="rounded-2xl border border-red-500/20 bg-zinc-900/70 p-7">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-red-500/30 bg-red-500/10 text-red-400">
                <ShieldAlert className="h-5 w-5" />
              </div>
              <div>
                <p className="font-mono text-xs uppercase tracking-wider text-red-400">
                  Status Quo Risk
                </p>
                <h3 className="text-lg font-semibold text-zinc-100">
                  Why Public Chains Fail POV Contributors
                </h3>
              </div>
            </div>

            <ul className="mt-6 space-y-4 text-sm text-zinc-300">
              <li className="flex items-start gap-3">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <span>
                  <strong className="text-zinc-100">Exposed Home Interiors &amp; Identity:</strong>{" "}
                  Raw chore uploads leak family faces, mail, screens, and background voice recordings to cloud annotators.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <span>
                  <strong className="text-zinc-100">Doxxed Contributor Income:</strong>{" "}
                  Direct ERC-20/BNB payouts publish exact earnings, home upload schedules, and linked personal wallets on BscScan forever.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <span>
                  <strong className="text-zinc-100">Leaked Robotics R&amp;D Roadmaps:</strong>{" "}
                  Public lab bounties reveal which manipulation primitives and hardware domains competing AI labs are training next.
                </span>
              </li>
            </ul>
          </div>

          {/* How EgoShield Protects Both Sides */}
          <div className="rounded-2xl border border-emerald-500/25 bg-zinc-900/70 p-7">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <p className="font-mono text-xs uppercase tracking-wider text-emerald-400">
                  EgoShield Guarantee
                </p>
                <h3 className="text-lg font-semibold text-zinc-100">
                  How EgoShield Protects Both Sides
                </h3>
              </div>
            </div>

            <ul className="mt-6 space-y-4 text-sm text-zinc-300">
              <li className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                <span>
                  <strong className="text-zinc-100">Local Privacy Scrubbing:</strong>{" "}
                  Faces, audio tracks, and device EXIF are stripped on-device before AES-256-GCM encryption—never stored in plaintext.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                <span>
                  <strong className="text-zinc-100">Shielded BNB Payouts + Audit Proofs:</strong>{" "}
                  BscScan only sees a pool commitment and nullifier hash; contributors retain a private JSON selective-disclosure receipt.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                <span>
                  <strong className="text-zinc-100">Confidential Lab Aliases &amp; Escrow:</strong>{" "}
                  Robotics teams fund shielded escrow commitments under pseudonymous aliases while receiving verified, high-motion POV clips.
                </span>
              </li>
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
