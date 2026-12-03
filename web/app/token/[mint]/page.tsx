import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Attribution } from "@/components/Attribution";
import { BenchmarkLens } from "@/components/BenchmarkLens";
import { ExitDoor } from "@/components/ExitDoor";
import { MetricCard } from "@/components/MetricCard";
import { DataQuality, HolderLadder, LiquidityMap, TokenProgram } from "@/components/Panels";
import { PriceChart } from "@/components/PriceChart";
import { RealityCheck } from "@/components/RealityCheck";
import { SearchBox } from "@/components/SearchBox";
import { Badge, Panel, SectionHeading, Stat } from "@/components/ui";
import { isSolanaAddress } from "@/lib/core/base58";
import { EDITION_LABEL, EDITION_NOTE } from "@/lib/core/edition";
import { affectedCategories } from "@/lib/core/publicView";
import { compact, DASH, explorer, price, usd, utc } from "@/lib/format";
import { buildClientProps } from "@/lib/server/clientProps";
import { getProfileView, type PublicMeta } from "@/lib/server/profileService";
import { allow, clientIdFrom } from "@/lib/server/rateLimit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Props = { params: Promise<{ mint: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { mint } = await params;
  return { title: isSolanaAddress(mint) ? `Token ${mint.slice(0, 4)}…${mint.slice(-4)}` : "Invalid address" };
}

const NAV = [["indicators", "Indicators"], ["exit-door", "Exit Door"], ["reality-check", "Reality Check"], ["liquidity", "Liquidity"],
  ["holders", "Holders"], ["program", "Token program"], ["benchmarks", "Benchmarks"], ["quality", "Data quality"]] as const;

function Notice({ title, children, tone = "amber" }: { title: string; children: React.ReactNode; tone?: "amber" | "red" }) {
  return (
    <div className="mx-auto mt-16 max-w-2xl text-center">
      <p className={`font-mono text-xs uppercase tracking-[0.2em] ${tone === "red" ? "text-red" : "text-amber"}`}>{title}</p>
      <div className="mt-4 text-muted">{children}</div>
      <div className="mt-8"><SearchBox /></div>
    </div>
  );
}

/** M1.5 completeness notice (role="status"): a warning for incomplete data, a neutral note when it was not recorded. */
function CompletenessNotice({ meta }: { meta: PublicMeta }) {
  if (meta.completeness === "complete") return null;
  if (meta.completeness === "unknown")
    return <div role="status" aria-label="Data completeness" className="mt-6 rounded-lg border border-line bg-panel/60 p-4 text-sm text-muted">Completeness not recorded for this snapshot.</div>;
  const cats = affectedCategories(meta.components);
  return (
    <div role="status" aria-label="Data completeness" className="mt-6 rounded-lg border border-amber/40 bg-amber/5 p-4 text-sm text-muted">
      Some data could not be retrieved or validated{cats.length ? `: ${cats.join(", ")}` : ""}. Affected indicators are shown as unavailable or with lower confidence; see Data quality below.
    </div>
  );
}

export default async function TokenPage({ params }: Props) {
  const { mint } = await params;
  if (!isSolanaAddress(mint)) {
    return (
      <Notice title="Invalid address" tone="red">
        <p><span className="break-all font-mono text-text">{mint.slice(0, 64)}</span> is not a valid Solana address (base58, 32 bytes). No data was requested.</p>
      </Notice>
    );
  }
  if (!allow(clientIdFrom(await headers()))) {
    return <Notice title="Rate limit"><p>Too many profiles requested from your connection. Please wait a minute and try again. This protects the shared data quota.</p></Notice>;
  }

  const view = await getProfileView(mint);
  const { profile: p, meta } = view;
  const t = p.token;
  const cp = buildClientProps(view); // D3: the only props serialised to client components

  if (meta.upstreamDown && !meta.stale) {
    return (
      <Notice title="Data provider unavailable">
        <p>Market data for <span className="font-mono text-text">{mint}</span> could not be retrieved right now, and no recent snapshot exists. Nothing is shown rather than outdated or estimated values.</p>
        <p className="mt-2 text-xs">{Object.entries(p.errors).slice(0, 3).map(([k, v]) => `${k}: ${v?.message}`).join(" · ")}</p>
      </Notice>
    );
  }
  const notIndexed = !t.name && !p.pools.length && !p.errors["cg:token"];

  return (
    <div className="pb-6">
      <div className="mt-6 flex flex-wrap items-start justify-between gap-6">
        <div className="flex min-w-0 items-center gap-4">
          {t.image_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={t.image_url} alt="" width={48} height={48} className="h-12 w-12 rounded-full border border-line bg-panel" />
          ) : <div aria-hidden="true" className="flex h-12 w-12 items-center justify-center rounded-full border border-line bg-panel font-mono text-xs text-faint">{(t.symbol ?? "?").slice(0, 3)}</div>}
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-semibold">{t.name ?? "Unknown token"} <span className="font-mono text-base text-muted">{t.symbol ?? ""}</span></h1>
            <p className="mt-1 break-all font-mono text-xs text-faint"><a className="hover:text-cyan" href={explorer(mint)} target="_blank" rel="noopener noreferrer">{mint}</a></p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {meta.mode === "fixture" && <Badge tone="amber">synthetic fixture: {meta.fixtureCase}</Badge>}
          {meta.stale && <Badge tone="amber">stale snapshot</Badge>}
          {meta.edition && <Badge tone="amber">{EDITION_LABEL[meta.edition]}</Badge>}
          <Badge tone="muted">snapshot {utc(p.as_of)}</Badge>
          <a href={`/api/report/${mint}?format=md`} className="rounded-md border border-line-strong px-2.5 py-1 text-muted hover:border-cyan/60 hover:text-text">Report .md</a>
          <a href={`/api/report/${mint}?format=json`} className="rounded-md border border-line-strong px-2.5 py-1 text-muted hover:border-cyan/60 hover:text-text">Evidence .json</a>
        </div>
      </div>

      <CompletenessNotice meta={meta} />

      {meta.edition && EDITION_NOTE[meta.edition] && (
        <div role="note" className="mt-6 rounded-lg border border-amber/40 bg-amber/5 p-4 text-sm text-muted">{EDITION_NOTE[meta.edition]}</div>
      )}

      {notIndexed && (
        <div role="note" className="mt-6 rounded-lg border border-amber/40 bg-amber/5 p-4 text-sm text-muted">
          CoinGecko returned no market data for this address. It may not be a token mint, may be too new, or may not trade on tracked DEX pools. On-chain fields below are still shown where available.
        </div>
      )}

      <dl className="mt-6 grid grid-cols-2 gap-4 rounded-xl border border-line bg-panel/70 p-5 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Price" value={price(t.price_usd)} />
        <Stat label="FDV" value={usd(t.fdv_usd)} />
        <Stat label="Market cap" value={usd(t.market_cap_usd)} hint="null when CoinGecko has not verified circulating supply" />
        <Stat label="24h volume" value={usd(t.volume_24h_usd)} />
        <Stat label="Exit liquidity" value={usd((p.metrics.liquidity_to_fdv?.inputs as { exit_liquidity_usd?: number })?.exit_liquidity_usd)} hint="Counter-asset reserves in core pools" />
        <Stat label="Holders" value={t.holder_count === null ? DASH : compact(t.holder_count, 1)} />
      </dl>
      <Attribution className="mt-2" />

      <nav aria-label="Profile sections" className="sticky top-[57px] z-20 -mx-4 mt-6 overflow-x-auto border-y border-line bg-ink/90 px-4 backdrop-blur sm:mx-0 sm:rounded-lg sm:border">
        <ul className="flex gap-1 py-2 text-sm">{NAV.map(([id, l]) => <li key={id}><a href={`#${id}`} className="whitespace-nowrap rounded-md px-3 py-1.5 text-muted hover:bg-panel-2 hover:text-text">{l}</a></li>)}</ul>
      </nav>

      <div className="mt-6 space-y-6">
        <Panel id="indicators" labelledBy="h-ind">
          <SectionHeading id="h-ind" kicker="Observed & derived" title="Fragility indicators" />
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {["liquidity_to_fdv", "turnover", "largest_pool_share", "top10_holder_share", "volatility", "mint_authority", "freeze_authority", "transfer_fee", "data_freshness", "data_completeness"]
              .filter((k) => p.metrics[k]).map((k) => (
                <MetricCard key={k} m={p.metrics[k]} highlight={
                  (k === "mint_authority" || k === "freeze_authority") && p.metrics[k].value === "active" ? "warn"
                    : k === "transfer_fee" && typeof p.metrics[k].value === "number" && (p.metrics[k].value as number) > 0 ? "warn" : undefined} />
              ))}
          </div>
          <div className="mt-6 rounded-xl border border-line bg-panel-2/40 p-4">
            <h3 className="mb-2 text-sm font-semibold">Price history</h3>
            <PriceChart {...cp.priceChart} />
          </div>
        </Panel>

        <Panel id="exit-door" labelledBy="h-exit">
          <SectionHeading id="h-exit" kicker="Modelled scenario" title="Exit Door: what would a sale do?">
            <Link href="/methodology#exit-door" className="text-xs text-cyan underline">Model details</Link>
          </SectionHeading>
          <ExitDoor {...cp.exitDoor} />
        </Panel>

        <Panel id="reality-check" labelledBy="h-rc">
          <SectionHeading id="h-rc" kicker="Provider vs. chain" title="Reality Check: reported reserves vs. on-chain vaults" />
          <RealityCheck profile={p} />
        </Panel>

        <div className="grid gap-6 xl:grid-cols-2">
          <Panel id="liquidity" labelledBy="h-liq"><SectionHeading id="h-liq" kicker="Observed" title="Liquidity map" /><LiquidityMap profile={p} /></Panel>
          <Panel id="holders" labelledBy="h-hold"><SectionHeading id="h-hold" kicker="Observed" title="Holder ladder (owners, not token accounts)" /><HolderLadder holders={view.holders} profile={p} /></Panel>
        </div>

        <Panel id="program" labelledBy="h-prog"><SectionHeading id="h-prog" kicker="On-chain" title="Token program & authorities" /><TokenProgram profile={p} /></Panel>
        <Panel id="benchmarks" labelledBy="h-bench"><SectionHeading id="h-bench" kicker="Comparison" title="Benchmark lens" /><BenchmarkLens {...cp.benchmarkLens} /></Panel>
        <Panel id="quality" labelledBy="h-q"><SectionHeading id="h-q" kicker="Confidence" title="Data quality & sources" /><DataQuality profile={p} meta={meta} /><Attribution className="mt-4" /></Panel>
      </div>
    </div>
  );
}
