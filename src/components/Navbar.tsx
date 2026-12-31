"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Camera,
  ListChecks,
  Wallet,
  FlaskConical,
  Menu,
  X,
  ArrowLeft,
  UserCheck,
} from "lucide-react";
import { loadSubmissions } from "@/lib/store";

const CONTRIBUTOR_LINKS = [
  { href: "/tasks", label: "POV Tasks", icon: ListChecks },
  { href: "/payouts", label: "Private Payouts", icon: Wallet },
];

export function Navbar() {
  const pathname = usePathname();
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [mobileOpen, setMobileOpen] = useState<boolean>(false);

  const isHome = pathname === "/";
  const isLabPortal = pathname.startsWith("/labs");
  const isContributorApp =
    pathname.startsWith("/tasks") ||
    pathname.startsWith("/record") ||
    pathname.startsWith("/payouts");

  useEffect(() => {
    const syncPending = () => {
      try {
        const subs = loadSubmissions();
        const pending = subs.filter((s) => s.status === "pending_payout").length;
        setPendingCount(pending);
      } catch {
        setPendingCount(0);
      }
    };

    syncPending();
    window.addEventListener("storage", syncPending);
    window.addEventListener("focus", syncPending);
    return () => {
      window.removeEventListener("storage", syncPending);
      window.removeEventListener("focus", syncPending);
    };
  }, [pathname]);

  return (
    <>
      <header className="sticky top-0 z-50 border-b border-zinc-800/80 bg-zinc-950/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        {/* Brand Logo */}
        <Link href="/" className="group flex items-center gap-2.5">
          <div
            className={`relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-zinc-950 transition ${
              isLabPortal
                ? "border-amber-500/45 shadow-sm shadow-amber-500/10 group-hover:border-amber-400/70"
                : "border-emerald-500/35 shadow-sm shadow-emerald-500/10 group-hover:border-emerald-400/60"
            }`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo.png"
              alt="EgoShield logo"
              width={36}
              height={36}
              className="h-full w-full object-cover"
            />
          </div>
          <div className="flex flex-col">
            <span className="text-sm font-semibold tracking-tight text-zinc-100">
              EgoShield
            </span>
            <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              {isLabPortal
                ? "Robotics Lab Console"
                : isContributorApp
                ? "Contributor App"
                : "Private POV AI"}
            </span>
          </div>
        </Link>

        {/* Desktop Nav — Strictly separated by portal */}
        {isHome && (
          <nav className="hidden items-center gap-1 md:flex">
            <a
              href="#contributors"
              className="rounded-lg px-3 py-2 text-sm font-medium text-zinc-400 transition hover:bg-zinc-900/60 hover:text-emerald-300"
            >
              For Contributors
            </a>
            <a
              href="#labs"
              className="rounded-lg px-3 py-2 text-sm font-medium text-zinc-400 transition hover:bg-zinc-900/60 hover:text-amber-300"
            >
              For AI Labs
            </a>
            <a
              href="#pipeline"
              className="rounded-lg px-3 py-2 text-sm font-medium text-zinc-400 transition hover:bg-zinc-900/60 hover:text-zinc-100"
            >
              Privacy Pipeline
            </a>
          </nav>
        )}

        {isContributorApp && (
          <nav className="hidden items-center gap-1 md:flex">
            {CONTRIBUTOR_LINKS.map((item) => {
              const Icon = item.icon;
              const isActive =
                pathname.startsWith(item.href) ||
                (item.href === "/tasks" && pathname.startsWith("/record"));

              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${
                    isActive
                      ? "bg-zinc-900 text-emerald-400 ring-1 ring-zinc-800"
                      : "text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-100"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                  {item.href === "/payouts" && pendingCount > 0 && (
                    <span className="ml-0.5 inline-flex min-w-5 items-center justify-center rounded-full bg-amber-500/20 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-amber-300 ring-1 ring-amber-500/30">
                      {pendingCount}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>
        )}

        {isLabPortal && (
          <nav className="hidden items-center gap-2 md:flex">
            <span className="inline-flex items-center gap-2 rounded-lg bg-amber-500/10 px-3 py-1.5 text-sm font-medium text-amber-300 ring-1 ring-amber-500/25">
              <FlaskConical className="h-4 w-4" />
              <span>Confidential Bounty &amp; Dataset Console</span>
            </span>
          </nav>
        )}

        {/* Right Actions — Portal-aware */}
        <div className="flex items-center gap-2.5">
          {isHome && (
            <div className="hidden items-center gap-2 md:flex">
              <Link
                href="/tasks"
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
              >
                <UserCheck className="h-3.5 w-3.5" />
                <span>Contributor App</span>
              </Link>
              <Link
                href="/labs"
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-1.5 text-xs font-semibold text-amber-300 transition hover:border-amber-400/60 hover:bg-amber-500/15"
              >
                <FlaskConical className="h-3.5 w-3.5" />
                <span>Labs Console</span>
              </Link>
            </div>
          )}

          {isContributorApp && (
            <div className="hidden items-center gap-2 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1 font-mono text-xs text-emerald-300 sm:flex">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
              <span>Contributor · Privacy Shield</span>
            </div>
          )}

          {isLabPortal && (
            <Link
              href="/"
              className="hidden items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/80 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100 sm:inline-flex"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Exit Lab Console</span>
            </Link>
          )}

          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900/70 p-2 text-zinc-400 hover:text-zinc-100 md:hidden"
            aria-label="Toggle navigation menu"
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Nav — Portal-aware */}
      {mobileOpen && (
        <div className="border-t border-zinc-800 bg-zinc-950 px-4 py-3 md:hidden">
          <div className="flex flex-col gap-1.5">
            {isHome && (
              <>
                <Link
                  href="/tasks"
                  onClick={() => setMobileOpen(false)}
                  className="flex items-center gap-2.5 rounded-lg bg-emerald-500 px-3 py-2.5 text-sm font-semibold text-zinc-950"
                >
                  <UserCheck className="h-4 w-4" />
                  <span>Open Contributor App</span>
                </Link>
                <Link
                  href="/labs"
                  onClick={() => setMobileOpen(false)}
                  className="flex items-center gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-sm font-semibold text-amber-300"
                >
                  <FlaskConical className="h-4 w-4" />
                  <span>Open Robotics Lab Console</span>
                </Link>
                <a
                  href="#pipeline"
                  onClick={() => setMobileOpen(false)}
                  className="rounded-lg px-3 py-2 text-sm text-zinc-400 hover:bg-zinc-900"
                >
                  Privacy Pipeline
                </a>
              </>
            )}

            {isContributorApp && (
              <>
                {CONTRIBUTOR_LINKS.map((item) => {
                  const Icon = item.icon;
                  const isActive =
                    pathname.startsWith(item.href) ||
                    (item.href === "/tasks" && pathname.startsWith("/record"));

                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setMobileOpen(false)}
                      className={`flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                        isActive
                          ? "bg-zinc-900 text-emerald-400"
                          : "text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-100"
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className="h-4 w-4" />
                        {item.label}
                      </span>
                      {item.href === "/payouts" && pendingCount > 0 && (
                        <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-amber-500/20 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-amber-300 ring-1 ring-amber-500/30">
                          {pendingCount}
                        </span>
                      )}
                    </Link>
                  );
                })}
                <Link
                  href="/"
                  onClick={() => setMobileOpen(false)}
                  className="mt-1 flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-zinc-500 hover:text-zinc-300"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Back to EgoShield Home</span>
                </Link>
              </>
            )}

            {isLabPortal && (
              <>
                <div className="flex items-center gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-300">
                  <FlaskConical className="h-4 w-4" />
                  <span>Robotics Lab Console</span>
                </div>
                <Link
                  href="/"
                  onClick={() => setMobileOpen(false)}
                  className="flex items-center gap-2 rounded-lg border border-zinc-800 px-3 py-2.5 text-sm text-zinc-300"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>Exit Lab Console</span>
                </Link>
              </>
            )}
          </div>
        </div>
      )}
    </header>

      {/* Mobile-only fixed bottom tab bar inside Contributor App */}
      {isContributorApp && (
        <nav
          aria-label="Contributor navigation"
          className="fixed inset-x-0 bottom-0 z-50 border-t border-zinc-800 bg-zinc-950/95 backdrop-blur-md pb-safe md:hidden"
        >
          <div className="mx-auto grid max-w-md grid-cols-3 px-2 pt-1.5">
            <Link
              href="/tasks"
              onClick={() => setMobileOpen(false)}
              className={`flex min-h-[52px] flex-col items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-[11px] font-medium transition ${
                pathname.startsWith("/tasks")
                  ? "bg-emerald-500/10 text-emerald-400"
                  : "text-zinc-400 active:bg-zinc-900"
              }`}
            >
              <ListChecks className="h-5 w-5" />
              <span>Tasks</span>
            </Link>

            <Link
              href="/record/task_laundry_01"
              onClick={() => setMobileOpen(false)}
              className={`flex min-h-[52px] flex-col items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-[11px] font-medium transition ${
                pathname.startsWith("/record")
                  ? "bg-emerald-500/10 text-emerald-400"
                  : "text-zinc-400 active:bg-zinc-900"
              }`}
            >
              <Camera className="h-5 w-5" />
              <span>Record</span>
            </Link>

            <Link
              href="/payouts"
              onClick={() => setMobileOpen(false)}
              className={`relative flex min-h-[52px] flex-col items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-[11px] font-medium transition ${
                pathname.startsWith("/payouts")
                  ? "bg-emerald-500/10 text-emerald-400"
                  : "text-zinc-400 active:bg-zinc-900"
              }`}
            >
              <span className="relative inline-flex items-center justify-center">
                <Wallet className="h-5 w-5" />
                {pendingCount > 0 && (
                  <span className="absolute -right-3 -top-1.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-amber-500/20 px-1 py-0.5 font-mono text-[10px] font-semibold leading-none text-amber-300 ring-1 ring-amber-500/40">
                    {pendingCount}
                  </span>
                )}
              </span>
              <span>Payouts</span>
            </Link>
          </div>
        </nav>
      )}
    </>
  );
}
