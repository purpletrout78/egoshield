"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Shield,
  Camera,
  LayoutGrid,
  ListChecks,
  Wallet,
  FlaskConical,
  Menu,
  X,
} from "lucide-react";
import { loadSubmissions } from "@/lib/store";

const NAV_LINKS = [
  { href: "/", label: "Overview", icon: LayoutGrid },
  { href: "/tasks", label: "POV Tasks", icon: ListChecks },
  { href: "/payouts", label: "Private Payouts", icon: Wallet },
  { href: "/labs", label: "Lab Portal", icon: FlaskConical },
];

export function Navbar() {
  const pathname = usePathname();
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [mobileOpen, setMobileOpen] = useState<boolean>(false);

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
    <header className="sticky top-0 z-50 border-b border-zinc-800/80 bg-zinc-950/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        {/* Brand Logo */}
        <Link href="/" className="group flex items-center gap-2.5">
          <div className="relative flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 transition group-hover:border-emerald-400/50 group-hover:bg-emerald-500/15">
            <Shield className="h-5 w-5" />
            <Camera className="absolute h-2.5 w-2.5 translate-y-[0.5px] text-emerald-200" />
          </div>
          <div className="flex flex-col">
            <span className="text-sm font-semibold tracking-tight text-zinc-100">
              EgoShield
            </span>
            <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Private POV AI
            </span>
          </div>
        </Link>

        {/* Desktop Nav */}
        <nav className="hidden items-center gap-1 md:flex">
          {NAV_LINKS.map((item) => {
            const Icon = item.icon;
            const isActive =
              item.href === "/"
                ? pathname === "/"
                : pathname.startsWith(item.href);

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

        {/* Status Badge + Mobile Toggle */}
        <div className="flex items-center gap-3">
          <div className="hidden items-center gap-2 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1 font-mono text-xs text-emerald-300 sm:flex">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
            </span>
            <span>BNB Testnet · Privacy Shield</span>
          </div>

          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            className="inline-flex items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900/70 p-2 text-zinc-400 hover:text-zinc-100 md:hidden"
            aria-label="Toggle navigation menu"
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Nav */}
      {mobileOpen && (
        <div className="border-t border-zinc-800 bg-zinc-950 px-4 py-3 md:hidden">
          <div className="flex flex-col gap-1">
            {NAV_LINKS.map((item) => {
              const Icon = item.icon;
              const isActive =
                item.href === "/"
                  ? pathname === "/"
                  : pathname.startsWith(item.href);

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
            <div className="mt-2 flex items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 font-mono text-xs text-emerald-300">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              BNB Testnet · Privacy Shield
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
