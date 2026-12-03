import Link from "next/link";
import { Attribution } from "@/components/Attribution";
import { SearchBox } from "@/components/SearchBox";
import { Badge } from "@/components/ui";
import { EXAMPLES } from "@/lib/examples";
import { shortAddr } from "@/lib/format";
import { FIXTURES } from "@/lib/server/fixtures";
import { dataMode } from "@/lib/server/profileService";

const FEATURES = [
  { k: "01", t: "Exit Door", d: "Model what a hypothetical sale would do: proceeds, average execution price and post-trade marginal price, under three liquidity scenarios." },
  { k: "02", t: "Reality Check", d: "Reported pool reserves compared with the vault balances that each pool's own on-chain state points to." },
  { k: "03", t: "Explainable indicators", d: "Nine indicators, each with formula, inputs, source, timestamp, confidence and limitations. No black-box score." },
  { k: "04", t: "Evidence you can download", d: "Every profile is reproducible from a versioned methodology and downloadable as JSON or Markdown." },
];

export default function Home() {
  const fixture = dataMode() === "fixture";
  const examples = fixture
    ? Object.entries(FIXTURES).map(([mint, c]) => ({ mint, symbol: c, name: "Synthetic fixture", role: "sample" as const, why: `Test case: ${c.replaceAll("_", " ")}` }))
    : EXAMPLES;
  return (
    <div className="pb-8">
      <section className="grid-bg relative -mx-4 mt-6 overflow-hidden rounded-2xl border border-line px-6 py-14 sm:-mx-0 sm:px-12 sm:py-20">
        <p className="font-mono text-[11px] uppercase tracking-[0.25em] text-emerald">Solana token fragility research</p>
        <h1 className="mt-4 max-w-3xl text-4xl font-semibold leading-tight tracking-tight text-text sm:text-5xl">
          See beyond market cap.
        </h1>
        <p className="mt-5 max-w-2xl text-base leading-relaxed text-muted">
          Market cap tells you what a token is <em>priced</em> at. NEXUS Token Intelligence shows what sits behind that price: how much
          on-chain exit liquidity exists, how concentrated it is, who could use it, and whether reported reserves match what is
          actually in the pool vaults.
        </p>
        <div className="mt-8 max-w-2xl"><SearchBox autoFocus /></div>
        <p className="mt-3 text-xs text-faint">Native Solana fungible tokens (SPL Token and Token-2022). Read-only: no wallet connection, no transactions.</p>
      </section>

      <section aria-labelledby="examples" className="mt-12">
        <div className="flex items-end justify-between">
          <h2 id="examples" className="text-lg font-semibold">{fixture ? "Synthetic test fixtures" : "Example tokens"}</h2>
          <p className="text-xs text-faint">{fixture ? "Offline test data" : "All figures are fetched live when you open a profile"}</p>
        </div>
        <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {examples.map((e) => (
            <li key={e.mint}>
              <Link href={`/token/${e.mint}`} className="group block h-full rounded-xl border border-line bg-panel/70 p-4 transition hover:border-cyan/50 hover:bg-panel-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-sm font-semibold text-text group-hover:text-cyan">{e.symbol}</span>
                  <Badge tone={e.role === "benchmark" ? "cyan" : "muted"}>{e.role}</Badge>
                </div>
                <p className="mt-1 text-xs text-faint">{e.name} · <span className="font-mono">{shortAddr(e.mint)}</span></p>
                <p className="mt-3 text-sm text-muted">{e.why}</p>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="what" className="mt-14">
        <h2 id="what" className="text-lg font-semibold">What a profile contains</h2>
        <div className="mt-4 grid gap-3 md:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map((f) => (
            <div key={f.k} className="rounded-xl border border-line bg-panel/60 p-5">
              <p className="font-mono text-xs text-cyan">{f.k}</p>
              <h3 className="mt-2 font-semibold">{f.t}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted">{f.d}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-14 grid gap-4 rounded-xl border border-line bg-panel/60 p-6 md:grid-cols-3">
        <div>
          <h2 className="font-semibold">Observed vs. modelled</h2>
          <p className="mt-2 text-sm text-muted">We label every number as either <strong className="text-text">observed</strong> (reported by CoinGecko or read on-chain) or <strong className="text-text">modelled</strong> (Exit Door scenarios).</p>
        </div>
        <div>
          <h2 className="font-semibold">Not a risk score</h2>
          <p className="mt-2 text-sm text-muted">There is no single rating. Indicators describe structure; they do not say a token is safe, unsafe or fraudulent.</p>
        </div>
        <div>
          <h2 className="font-semibold">Scope</h2>
          <p className="mt-2 text-sm text-muted">Analysis is designed for native Solana tokens. Bridged assets and tokenized securities have different exits and are outside the initial scope. <Link className="text-cyan underline" href="/methodology#scope">Why?</Link></p>
        </div>
      </section>
      <Attribution className="mt-6" />
    </div>
  );
}
