import type { Metadata } from "next";
import "./globals.css";
import { Navbar } from "@/components/Navbar";

export const metadata: Metadata = {
  title: "EgoShield — Privacy-First POV Robotics Data Marketplace on BNB Chain",
  description:
    "Record first-person household chores for robotics AI with on-device face/audio redaction, AES-256-GCM encryption, Nym Mixnet routing, and AnomaPay shielded payouts on BNB Chain.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-zinc-950 font-sans text-zinc-100 antialiased selection:bg-emerald-500/30 selection:text-emerald-200">
        <div className="relative flex min-h-screen flex-col">
          <Navbar />
          <main className="flex-1 min-w-0">{children}</main>
          <footer className="border-t border-zinc-800/80 bg-zinc-950/90 pt-8 pb-24 md:pb-8">
            <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 px-4 text-center text-xs text-zinc-500 sm:flex-row sm:px-6 sm:text-left lg:px-8">
              <div className="flex flex-wrap items-center justify-center gap-2">
                <span className="inline-block h-2 w-2 rounded-full bg-emerald-500" />
                <span className="font-mono text-zinc-400">EgoShield Protocol</span>
                <span>·</span>
                <span>BNB Chain</span>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 font-mono sm:justify-end sm:gap-4">
                <span>On-Device Redaction</span>
                <span>·</span>
                <span>AES-256-GCM</span>
                <span>·</span>
                <span>Nym Mixnet</span>
                <span>·</span>
                <span>AnomaPay Shielded</span>
              </div>
            </div>
          </footer>
        </div>
      </body>
    </html>
  );
}
