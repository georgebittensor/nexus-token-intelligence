import Link from "next/link";
import { Attribution } from "./Attribution";

export function SiteHeader({ fixture }: { fixture: boolean }) {
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-ink/85 backdrop-blur">
      {fixture && (
        <div role="status" className="bg-amber/15 px-4 py-1.5 text-center font-mono text-[11px] text-amber">
          FIXTURE MODE: all values on this page are SYNTHETIC test data, not market data.
        </div>
      )}
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Link href="/" className="group flex items-center gap-2.5" aria-label="NEXUS Token Intelligence home">
          <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
            <rect x="1" y="1" width="30" height="30" rx="7" fill="#0c1322" stroke="#2a3a58" />
            <path d="M8 22 L8 10 L16 18 L16 10 M16 22 L24 10" stroke="#22d3ee" strokeWidth="2.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="24" cy="22" r="2.4" fill="#34d399" />
          </svg>
          <span className="font-mono text-sm font-semibold tracking-[0.22em] text-text">NEXUS<span className="text-cyan"> TOKEN INTELLIGENCE</span></span>
        </Link>
        <nav aria-label="Primary" className="flex items-center gap-1 text-sm">
          <Link href="/" className="rounded-md px-3 py-1.5 text-muted hover:bg-panel-2 hover:text-text">Analyze</Link>
          <Link href="/methodology" className="rounded-md px-3 py-1.5 text-muted hover:bg-panel-2 hover:text-text">Methodology</Link>
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="mt-16 border-t border-line">
      <div className="mx-auto grid max-w-7xl gap-6 px-4 py-8 text-xs text-muted sm:px-6 md:grid-cols-2">
        <div className="space-y-2">
          <p className="font-mono tracking-[0.2em] text-text">NEXUS TOKEN INTELLIGENCE</p>
          <p>
            An independent, open-source research project. Not affiliated with, endorsed by, or an official product of
            CoinGecko, GeckoTerminal, or the Solana Foundation.
          </p>
          <Attribution />
        </div>
        <div className="space-y-2 md:text-right">
          <p>
            Informational research only, not financial, investment, legal or tax advice. Indicators describe observable structure;
            Exit Door results are hypothetical models, not quotes or guarantees of execution.
          </p>
          <p>Code: MIT licence. Third-party data remains subject to its providers&apos; terms.</p>
        </div>
      </div>
    </footer>
  );
}
