"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Camera,
  CheckCircle2,
  Database,
  EyeOff,
  FileLock2,
  FlaskConical,
  Lock,
  Network,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserCheck,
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

  return (
    <div className="relative overflow-hidden">
      {/* Background grid + glow */}
      <div className="pointer-events-none absolute inset-0 bg-grid-pattern opacity-70" />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[520px] bg-radial-glow" />

      {/* Hero Section */}
      <section className="relative mx-auto max-w-7xl px-4 pt-10 pb-10 sm:px-6 sm:pt-20 sm:pb-12 lg:px-8">
        <div className="mx-auto max-w-4xl text-center">
          <div className="mb-5 inline-flex max-w-full items-center justify-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1.5 font-mono text-[11px] text-emerald-300 sm:mb-6 sm:text-xs">
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            <span>BNB Chain · AnomaPay &amp; Nym Mixnet</span>
          </div>

          <h1 className="text-3xl font-bold leading-tight tracking-tight text-zinc-50 sm:text-5xl lg:text-6xl">
            Record POV Chores for Robotics AI.{" "}
            <span className="bg-gradient-to-r from-emerald-400 via-emerald-300 to-amber-300 bg-clip-text text-transparent">
              Keep Your Home &amp; Income Private.
            </span>
          </h1>

          <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-zinc-400 sm:mt-6 sm:text-lg">
            EgoShield connects everyday POV contributors and embodied AI labs
            through two dedicated portals—keeping contributor homes and wallets
            private while keeping robotics R&amp;D roadmaps confidential.
          </p>
        </div>

        {/* Dedicated Separated Portals: Users (Contributors) vs. Robotics Labs */}
        <div id="portals" className="mt-9 grid gap-5 sm:mt-12 sm:gap-6 lg:grid-cols-2">
          {/* Contributor (Users) Section */}
          <div
            id="contributors"
            className="scroll-mt-24 flex min-w-0 flex-col justify-between rounded-2xl border border-emerald-500/30 bg-zinc-900/80 p-5 shadow-xl shadow-emerald-950/20 backdrop-blur-sm transition hover:border-emerald-400/50 sm:p-7"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                  <UserCheck className="h-3.5 w-3.5 shrink-0" />
                  For Contributors (Users)
                </span>
                <span className="font-mono text-xs text-emerald-400">
                  {tasks.length} active bounties
                </span>
              </div>

              <h2 className="mt-5 text-xl font-bold tracking-tight text-zinc-50 sm:text-2xl">
                Film Everyday Chores &amp; Get Paid Privately
              </h2>
              <p className="mt-2.5 text-sm leading-relaxed text-zinc-400">
                Mount your phone, record mundane tasks like folding laundry or
                washing dishes, and earn per verified minute—without ever
                exposing your face, voice, home IP, or wallet balance.
              </p>

              <ul className="mt-5 space-y-2.5 text-sm text-zinc-300">
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <span>
                    <strong className="text-zinc-100">On-device privacy shield:</strong>{" "}
                    faces blurred, audio stripped, and EXIF removed locally.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <span>
                    <strong className="text-zinc-100">Hidden home network:</strong>{" "}
                    submissions routed through the Nym Mixnet.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <span>
                    <strong className="text-zinc-100">Shielded AnomaPay payouts:</strong>{" "}
                    unlinkable earnings on BNB Chain with private tax receipts.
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
                  <span>Enter Contributor App</span>
                  <ArrowRight className="h-4 w-4 shrink-0" />
                </Link>
                <Link
                  href="/record/task_laundry_01"
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950/70 px-4 py-3 text-sm font-medium text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300 sm:w-auto"
                >
                  <Camera className="h-4 w-4 shrink-0 text-emerald-400" />
                  <span>Demo Recorder</span>
                </Link>
              </div>
              {pendingPayoutUsd > 0 && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-xs">
                  <span className="text-zinc-400">
                    You have{" "}
                    <strong className="font-mono text-emerald-300">
                      ${pendingPayoutUsd.toFixed(2)}
                    </strong>{" "}
                    ready to settle privately
                  </span>
                  <Link
                    href="/payouts"
                    className="font-mono font-semibold text-emerald-400 hover:underline"
                  >
                    Claim →
                  </Link>
                </div>
              )}
            </div>
          </div>

          {/* Robotics & AI Labs Section (Completely Separated Portal) */}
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
                  Separate Enterprise Console
                </span>
              </div>

              <h2 className="mt-5 text-xl font-bold tracking-tight text-zinc-50 sm:text-2xl">
                Source Verified POV Datasets Confidentially
              </h2>
              <p className="mt-2.5 text-sm leading-relaxed text-zinc-400">
                Publish private egocentric data bounties for Vision-Language-Action
                (VLA) and humanoid training—without revealing your task priorities,
                labeling budgets, or treasury flows to competitors.
              </p>

              <ul className="mt-5 space-y-2.5 text-sm text-zinc-300">
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <span>
                    <strong className="text-zinc-100">Pseudonymous lab aliases:</strong>{" "}
                    fund shielded escrow commitments without doxxing your R&amp;D roadmap.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <span>
                    <strong className="text-zinc-100">Pre-sanitized compliance:</strong>{" "}
                    every incoming clip is face-redacted, audio-free, and motion-scored.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <span>
                    <strong className="text-zinc-100">End-to-end encrypted delivery:</strong>{" "}
                    AES-256-GCM clips with SHA-256 commitments decryptable only by your lab.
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
                Isolated from the Contributor App · For data buyers &amp; robotics teams
              </p>
            </div>
          </div>
        </div>

        {/* Network Snapshot */}
        <div className="mt-8 grid grid-cols-1 gap-4 sm:mt-10 sm:grid-cols-3">
          <div className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 backdrop-blur-sm">
            <p className="font-mono text-xs uppercase tracking-wider text-zinc-500">
              Shielded Bounty Pool
            </p>
            <p className="mt-1.5 font-mono text-2xl font-bold text-zinc-100">
              ${totalBountyPoolUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}
            </p>
            <p className="mt-1 text-xs text-emerald-400">
              Across {tasks.length} active chore datasets
            </p>
          </div>

          <div className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 backdrop-blur-sm">
            <p className="font-mono text-xs uppercase tracking-wider text-zinc-500">
              Verified POV Footage
            </p>
            <p className="mt-1.5 font-mono text-2xl font-bold text-zinc-100">
              {totalMinutesCollected.toLocaleString()} min
            </p>
            <p className="mt-1 text-xs text-zinc-400">
              100% face &amp; audio scrubbed on-device
            </p>
          </div>

          <div className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 backdrop-blur-sm">
            <p className="font-mono text-xs uppercase tracking-wider text-zinc-500">
              Privacy Stack
            </p>
            <p className="mt-1.5 font-mono text-2xl font-bold text-amber-300">
              AnomaPay + Nym
            </p>
            <p className="mt-1 text-xs text-zinc-400">
              Shielded BNB Chain settlement &amp; mixnet routing
            </p>
          </div>
        </div>
      </section>

      {/* 4-Step Privacy Pipeline */}
      <section
        id="pipeline"
        className="relative scroll-mt-20 mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8"
      >
        <div className="mb-8 flex flex-col justify-between gap-4 sm:mb-10 sm:flex-row sm:items-end">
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
                className="group relative flex min-w-0 flex-col justify-between rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 transition hover:border-zinc-700 sm:p-7"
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

                <div className="mt-5 border-t border-zinc-800/80 pt-4">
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
      <section className="relative mx-auto max-w-7xl px-4 pb-14 pt-6 sm:px-6 sm:pb-20 sm:pt-8 lg:px-8">
        <div className="grid gap-5 sm:gap-6 lg:grid-cols-2">
          {/* Why Public Chains Fail */}
          <div className="min-w-0 rounded-2xl border border-red-500/20 bg-zinc-900/70 p-5 sm:p-7">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-red-500/30 bg-red-500/10 text-red-400">
                <ShieldAlert className="h-5 w-5" />
              </div>
              <div className="min-w-0">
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
          <div className="min-w-0 rounded-2xl border border-emerald-500/25 bg-zinc-900/70 p-5 sm:p-7">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div className="min-w-0">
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
