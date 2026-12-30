"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Eye,
  FileLock2,
  FlaskConical,
  Lock,
  PlusCircle,
  ShieldCheck,
  X,
} from "lucide-react";
import { loadSubmissions, saveCustomTask } from "@/lib/store";
import type {
  PovTask,
  PrivacyProtocol,
  SubmissionRecord,
  TaskCategory,
} from "@/types/egoshield";

const CATEGORIES: TaskCategory[] = [
  "Kitchen",
  "Laundry",
  "Workshop",
  "Organizing",
  "Cleaning",
];

const PROTOCOLS: PrivacyProtocol[] = [
  "AnomaPay Shielded",
  "Nym + AnomaPay",
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function LabsPage() {
  const [title, setTitle] = useState<string>("");
  const [category, setCategory] = useState<TaskCategory>("Kitchen");
  const [labAlias, setLabAlias] = useState<string>("Confidential Lab #09");
  const [ratePerMinUsd, setRatePerMinUsd] = useState<string>("3.50");
  const [targetMinutes, setTargetMinutes] = useState<string>("120");
  const [privacyProtocol, setPrivacyProtocol] =
    useState<PrivacyProtocol>("AnomaPay Shielded");
  const [description, setDescription] = useState<string>("");
  const [framingGuidelinesText, setFramingGuidelinesText] = useState<string>(
    "Keep both hands visible in frame\nAvoid reflective surfaces and screens\nMaintain natural chore cadence"
  );

  const [createdTask, setCreatedTask] = useState<PovTask | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [inspectedSub, setInspectedSub] = useState<SubmissionRecord | null>(null);

  useEffect(() => {
    setSubmissions(loadSubmissions());
  }, []);

  const handleCreateBounty = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);
    setCreatedTask(null);

    const parsedRate = Number.parseFloat(ratePerMinUsd);
    const parsedTarget = Number.parseInt(targetMinutes, 10);

    if (!title.trim() || !labAlias.trim() || !description.trim()) {
      setFormError("Please fill in the task title, lab alias, and description.");
      return;
    }
    if (Number.isNaN(parsedRate) || parsedRate <= 0) {
      setFormError("Enter a valid positive payout rate per minute.");
      return;
    }
    if (Number.isNaN(parsedTarget) || parsedTarget < 5) {
      setFormError("Target minutes must be at least 5.");
      return;
    }

    const guidelines = framingGuidelinesText
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    const saved = saveCustomTask({
      title: title.trim(),
      category,
      labAlias: labAlias.trim(),
      ratePerMinUsd: parsedRate,
      minDurationSec: 10,
      maxDurationSec: 120,
      targetMinutes: parsedTarget,
      description: description.trim(),
      framingGuidelines:
        guidelines.length > 0
          ? guidelines
          : ["Keep hands centered in POV frame"],
      privacyProtocol,
    });

    setCreatedTask(saved);
    setTitle("");
    setDescription("");
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
      {/* Header */}
      <div className="border-b border-zinc-800 pb-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-2 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1 font-mono text-xs text-amber-300">
            <FlaskConical className="h-3.5 w-3.5" />
            <span>Isolated Robotics Lab Console · Confidential Procurement</span>
          </div>
          <Link
            href="/"
            className="font-mono text-xs text-zinc-400 transition hover:text-zinc-200"
          >
            ← Return to EgoShield Home
          </Link>
        </div>
        <h1 className="mt-3 text-3xl font-bold tracking-tight text-zinc-100">
          Robotics Lab Bounty Portal
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-zinc-400">
          Post pseudonymous POV data bounties without leaking your robotics R&amp;D
          roadmap to competitors. Inspect incoming SHA-256 commitments and
          AES-256-GCM encrypted clip metadata before payout release.
        </p>
      </div>

      {/* Create Confidential Bounty Form */}
      <section className="mt-8 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-6">
        <div className="flex items-center gap-3 border-b border-zinc-800 pb-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
            <PlusCircle className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-zinc-100">
              Post a Confidential POV Bounty
            </h2>
            <p className="text-xs text-zinc-400">
              New bounties publish immediately to the contributor marketplace
              with a shielded escrow commitment.
            </p>
          </div>
        </div>

        <form onSubmit={handleCreateBounty} className="mt-6 space-y-5">
          <div className="grid gap-5 md:grid-cols-2">
            <div>
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Task Title
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Unloading Dishwasher & Stacking Ceramic Plates"
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/50 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Confidential Lab Alias
              </label>
              <input
                type="text"
                value={labAlias}
                onChange={(e) => setLabAlias(e.target.value)}
                placeholder="e.g., Confidential Lab #09"
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/50 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Category
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as TaskCategory)}
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-sm text-zinc-100 focus:border-emerald-500/50 focus:outline-none"
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Rate ($ USD / min)
              </label>
              <input
                type="number"
                step="0.25"
                min="0.50"
                value={ratePerMinUsd}
                onChange={(e) => setRatePerMinUsd(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 font-mono text-sm text-zinc-100 focus:border-emerald-500/50 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Target Minutes
              </label>
              <input
                type="number"
                min="5"
                step="5"
                value={targetMinutes}
                onChange={(e) => setTargetMinutes(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 font-mono text-sm text-zinc-100 focus:border-emerald-500/50 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Privacy Protocol
              </label>
              <select
                value={privacyProtocol}
                onChange={(e) =>
                  setPrivacyProtocol(e.target.value as PrivacyProtocol)
                }
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-sm text-zinc-100 focus:border-emerald-500/50 focus:outline-none"
              >
                {PROTOCOLS.map((proto) => (
                  <option key={proto} value={proto}>
                    {proto}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-5 md:grid-cols-2">
            <div>
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Manipulation Description
              </label>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe target objects, hand interactions, and edge cases needed for imitation learning..."
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/50 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-mono text-xs uppercase tracking-wider text-zinc-400">
                Framing Guidelines (one per line)
              </label>
              <textarea
                rows={3}
                value={framingGuidelinesText}
                onChange={(e) => setFramingGuidelinesText(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 font-mono text-xs text-zinc-200 focus:border-emerald-500/50 focus:outline-none"
              />
            </div>
          </div>

          {formError && (
            <p className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
              {formError}
            </p>
          )}

          {createdTask && (
            <div className="flex flex-col justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-300 sm:flex-row sm:items-center">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  Published <strong>{createdTask.title}</strong> with escrow
                  commitment{" "}
                  <code className="font-mono">
                    {createdTask.escrowCommitment.slice(0, 14)}...
                  </code>
                </span>
              </div>
              <Link
                href="/tasks"
                className="shrink-0 font-semibold underline hover:text-emerald-200"
              >
                View in Marketplace →
              </Link>
            </div>
          )}

          <div className="flex items-center justify-end">
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-6 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400"
            >
              <Lock className="h-4 w-4" />
              <span>Fund Escrow &amp; Publish Confidential Bounty</span>
            </button>
          </div>
        </form>
      </section>

      {/* Incoming Encrypted Clips Table */}
      <section className="mt-8 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-6">
        <div className="flex flex-col justify-between gap-3 border-b border-zinc-800 pb-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-400">
              <FileLock2 className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-zinc-100">
                Incoming Encrypted Clips
              </h2>
              <p className="text-xs text-zinc-400">
                All contributor payloads arrive redacted and AES-256-GCM sealed.
              </p>
            </div>
          </div>
          <span className="font-mono text-xs text-zinc-500">
            {submissions.length} encrypted clip{submissions.length === 1 ? "" : "s"}
          </span>
        </div>

        {submissions.length === 0 ? (
          <div className="py-12 text-center">
            <p className="text-sm text-zinc-400">
              No encrypted clips submitted yet. Record a demo clip from the
              marketplace to see it appear here.
            </p>
            <Link
              href="/record/task-laundry-01"
              className="mt-4 inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-2 text-xs font-semibold text-zinc-200 hover:border-emerald-500/50"
            >
              <span>Launch Demo Recorder</span>
            </Link>
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[780px] text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-800 font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                  <th className="py-3 pr-4">Task / Lab</th>
                  <th className="py-3 pr-4">SHA-256 Commitment</th>
                  <th className="py-3 pr-4">AES-256-GCM Key</th>
                  <th className="py-3 pr-4">QA Motion</th>
                  <th className="py-3 pr-4">Redaction</th>
                  <th className="py-3 text-right">Payload</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/80">
                {submissions.map((sub) => (
                  <tr key={sub.id} className="hover:bg-zinc-950/50">
                    <td className="py-3.5 pr-4">
                      <p className="font-medium text-zinc-100">{sub.taskTitle}</p>
                      <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
                        {sub.labAlias} · {sub.durationSec}s
                      </p>
                    </td>
                    <td className="py-3.5 pr-4 font-mono text-zinc-300">
                      {sub.contentCommitmentSha256.slice(0, 14)}...
                    </td>
                    <td className="py-3.5 pr-4 font-mono text-amber-300/90">
                      {sub.encryptionKeyFingerprint}
                    </td>
                    <td className="py-3.5 pr-4">
                      <span
                        className={`inline-flex items-center rounded-full px-2.5 py-0.5 font-mono text-[11px] font-medium ${
                          sub.qa.passed
                            ? "bg-emerald-500/10 text-emerald-300 ring-1 ring-emerald-500/25"
                            : "bg-amber-500/10 text-amber-300 ring-1 ring-amber-500/25"
                        }`}
                      >
                        {sub.qa.motionScore}/100
                      </span>
                    </td>
                    <td className="py-3.5 pr-4">
                      <div className="flex flex-wrap gap-1.5">
                        {sub.privacyChecklist.faceRedactionEnabled && (
                          <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                            Face Blur
                          </span>
                        )}
                        {sub.privacyChecklist.audioStripped && (
                          <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                            Muted
                          </span>
                        )}
                        {sub.privacyChecklist.nymMixnetRouted && (
                          <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                            Nym
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3.5 text-right">
                      <button
                        type="button"
                        onClick={() => setInspectedSub(sub)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-[11px] text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>Inspect</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Encrypted Payload Metadata Modal */}
      {inspectedSub && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-2xl rounded-2xl border border-zinc-800 bg-zinc-950 p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-zinc-800 pb-4">
              <div>
                <div className="inline-flex items-center gap-1.5 font-mono text-xs text-emerald-400">
                  <ShieldCheck className="h-4 w-4" />
                  <span>Encrypted Payload Metadata</span>
                </div>
                <h3 className="mt-1 text-lg font-semibold text-zinc-100">
                  {inspectedSub.taskTitle}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setInspectedSub(null)}
                className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:text-zinc-100"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <dl className="mt-4 space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 font-mono text-xs">
              <div className="flex justify-between gap-4">
                <dt className="text-zinc-500">Submission ID</dt>
                <dd className="text-zinc-200">{inspectedSub.id}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-zinc-500">Status</dt>
                <dd className="text-emerald-400">{inspectedSub.status}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-zinc-500">Ciphertext Size / Raw Size</dt>
                <dd className="text-zinc-200">
                  {formatBytes(inspectedSub.encryptedSizeBytes)} /{" "}
                  {formatBytes(inspectedSub.videoSizeBytes)}
                </dd>
              </div>
              <div>
                <dt className="text-zinc-500">SHA-256 Content Commitment</dt>
                <dd className="mt-1 break-all text-emerald-300">
                  {inspectedSub.contentCommitmentSha256}
                </dd>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <dt className="text-zinc-500">AES-256-GCM IV (Hex)</dt>
                  <dd className="mt-1 break-all text-zinc-300">
                    {inspectedSub.encryptionIvHex}
                  </dd>
                </div>
                <div>
                  <dt className="text-zinc-500">Key Fingerprint</dt>
                  <dd className="mt-1 break-all text-amber-300">
                    {inspectedSub.encryptionKeyFingerprint}
                  </dd>
                </div>
              </div>
              <div className="border-t border-zinc-800 pt-3">
                <dt className="text-zinc-500">QA Assessment</dt>
                <dd className="mt-1 text-zinc-300">
                  Motion Score {inspectedSub.qa.motionScore}/100 ·{" "}
                  {inspectedSub.qa.redactedRegionsCount} redacted regions ·{" "}
                  {inspectedSub.qa.notes}
                </dd>
              </div>
            </dl>

            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setInspectedSub(null)}
                className="rounded-xl bg-zinc-800 px-4 py-2 text-xs font-semibold text-zinc-100 hover:bg-zinc-700"
              >
                Close Inspector
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
