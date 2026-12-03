import type { PublicProfile as Profile } from "@/lib/core/publicView";
import { own, RISK_EXTENSIONS } from "@/lib/core/engine";
import { age, DASH, explorer, pct, shortAddr, usd, utc } from "@/lib/format";
import type { HolderRow } from "@/lib/server/profileService";
import { Badge, ExternalLink } from "./ui";

const DESIGN_COLOR: Record<string, string> = { cpmm: "#22d3ee", concentrated: "#a78bfa", unknown: "#6b7a96" };

export function LiquidityMap({ profile }: { profile: Profile }) {
  const core = profile.pools.filter((p) => p.core && (p.effective_tvl_usd ?? 0) > 0);
  const total = core.reduce((a, p) => a + (p.effective_tvl_usd ?? 0), 0);
  const soft = profile.pools.filter((p) => !p.hard_quote && !p.implausible);
  if (!total) return <p className="text-sm text-muted">No hard-quote pool liquidity available.</p>;
  return (
    <div>
      <div className="flex h-7 w-full overflow-hidden rounded-md border border-line" role="img" aria-label="Share of core-pool liquidity by pool">
        {core.sort((a, b) => (b.effective_tvl_usd ?? 0) - (a.effective_tvl_usd ?? 0)).map((p, i) => (
          <div key={p.address} title={`${p.name}: ${pct((p.effective_tvl_usd ?? 0) / total)}`}
            style={{ width: `${((p.effective_tvl_usd ?? 0) / total) * 100}%`, background: DESIGN_COLOR[p.design], opacity: 1 - Math.min(i, 6) * 0.11 }}
            className="border-r border-ink/60 last:border-r-0" />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-muted">
        <span><i className="mr-1 inline-block h-2 w-2 rounded-sm" style={{ background: DESIGN_COLOR.cpmm }} />constant-product</span>
        <span><i className="mr-1 inline-block h-2 w-2 rounded-sm" style={{ background: DESIGN_COLOR.concentrated }} />concentrated liquidity</span>
        <span><i className="mr-1 inline-block h-2 w-2 rounded-sm" style={{ background: DESIGN_COLOR.unknown }} />design not verified</span>
      </div>
      <div className="mt-4 overflow-x-auto" tabIndex={0} role="region" aria-label="Core liquidity pools table (scrollable)">
        <table className="w-full min-w-[640px] text-left text-sm">
          <caption className="sr-only">Core liquidity pools</caption>
          <thead className="text-[11px] uppercase tracking-wider text-faint"><tr><th className="py-1.5">Pool</th><th>Venue</th><th className="text-right">Liquidity</th><th className="text-right">Share</th><th className="text-right">24h volume</th><th className="text-right">Exit side</th><th>Basis</th></tr></thead>
          <tbody className="num">
            {core.slice(0, 10).map((p) => (
              <tr key={p.address} className="border-t border-line">
                <td className="py-1.5">{p.name}</td><td className="text-xs text-muted">{p.program ?? p.dex_name}</td>
                <td className="text-right">{usd(p.effective_tvl_usd)}</td><td className="text-right">{pct((p.effective_tvl_usd ?? 0) / total)}</td>
                <td className="text-right">{usd(p.volume_24h_usd)}</td><td className="text-right">{usd(p.exit_usd)}</td><td className="text-xs text-faint">{p.exit_basis}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-muted">
        Core pools pair this token with SOL, USDC, USDT or liquid-staked SOL. {soft.length ? `${soft.length} soft-quote pool(s) paired with other long-tail tokens are excluded to avoid cross-token double counting.` : ""} Only the first page of pools (≤20) is covered.
      </p>
    </div>
  );
}

export function HolderLadder({ holders, profile }: { holders: HolderRow[]; profile: Profile }) {
  const m = profile.metrics.top10_holder_share;
  if (!holders.length) return <p className="text-sm text-muted">Holder data unavailable. {profile.errors["cg:top_holders"]?.message ?? ""}</p>;
  const max = Math.max(...holders.map((h) => h.pct ?? 0), 1);
  const inputs = (m?.inputs ?? {}) as { onchain_verified?: number; onchain_checked?: number };
  return (
    <div>
      <ol className="space-y-1.5">
        {holders.map((h, i) => (
          <li key={i} className="grid grid-cols-[2rem_7rem_1fr_4.5rem] items-center gap-2 text-xs sm:grid-cols-[2rem_9rem_1fr_5rem_9rem]">
            <span className="num text-faint">#{h.rank ?? DASH}</span>
            <span className="truncate font-mono" title={h.isPool ? h.owner : "address shortened"}>{h.isPool ? shortAddr(h.owner) : h.owner}</span>
            <span className="h-2.5 overflow-hidden rounded-sm bg-panel-2"><span className={`block h-full ${h.isPool ? "bg-faint/60" : "bg-emerald/80"}`} style={{ width: `${((h.pct ?? 0) / max) * 100}%` }} /></span>
            <span className="num text-right">{h.pct === null ? DASH : `${h.pct.toFixed(2)}%`}</span>
            <span className="hidden truncate text-faint sm:block">{h.isPool ? <Badge tone="muted">{h.poolReason}</Badge> : `${h.ownerKind}${h.tokenAccounts && h.tokenAccounts > 1 ? ` · ${h.tokenAccounts} accounts` : ""}`}</span>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-xs text-muted">
        Owners are aggregated across all their token accounts. Pool and AMM-authority accounts (grey) are excluded from concentration.
        On-chain balance check: {inputs.onchain_checked ? `${inputs.onchain_verified}/${inputs.onchain_checked} of the top owners match within 1%` : "unavailable"}.
        Individual wallet addresses are shortened.
      </p>
    </div>
  );
}

export function TokenProgram({ profile }: { profile: Profile }) {
  const tf = profile.metrics.transfer_fee;
  const inp = (tf?.inputs ?? {}) as { program?: string; extensions?: string[]; fee?: { bps: number; max_fee_tokens: number; authority_set: boolean; pending_change: boolean } | null };
  const ma = profile.metrics.mint_authority, fa = profile.metrics.freeze_authority;
  const auth = (m: typeof ma) => {
    const a = (m?.inputs as { onchain_authority?: string | null })?.onchain_authority;
    return m?.value === null ? <Badge>unavailable</Badge> : a ? <span><Badge tone="amber">active</Badge> <ExternalLink href={explorer(a)}>{shortAddr(a)}</ExternalLink></span> : <Badge tone="emerald">revoked</Badge>;
  };
  return (
    <div>
    <dl className="grid gap-4 text-sm sm:grid-cols-2">
      <div><dt className="text-[11px] uppercase tracking-wider text-faint">Token program</dt><dd className="mt-1 font-mono">{inp.program ?? DASH}</dd></div>
      <div><dt className="text-[11px] uppercase tracking-wider text-faint">Transfer fee (current epoch)</dt><dd className="mt-1">{tf?.value === null ? "unavailable" : inp.fee ? <><Badge tone="amber">{(inp.fee.bps / 100).toFixed(2)}% per transfer</Badge>{inp.fee.authority_set && <span className="ml-2 text-xs text-muted">fee authority can change the rate</span>}</> : "none"}</dd></div>
      <div><dt className="text-[11px] uppercase tracking-wider text-faint">Mint authority</dt><dd className="mt-1">{auth(ma)}</dd></div>
      <div><dt className="text-[11px] uppercase tracking-wider text-faint">Freeze authority</dt><dd className="mt-1">{auth(fa)}</dd></div>
      <div className="sm:col-span-2">
        <dt className="text-[11px] uppercase tracking-wider text-faint">Extensions</dt>
        <dd className="mt-1">
          {inp.extensions?.length ? (
            <ul className="space-y-1">{inp.extensions.map((e) => (
              <li key={e} className="flex flex-wrap items-baseline gap-2"><span className="font-mono text-xs">{e}</span>{own(RISK_EXTENSIONS, e) ? <span className="text-xs text-amber">{own(RISK_EXTENSIONS, e)}</span> : <span className="text-xs text-faint">informational</span>}</li>
            ))}</ul>
          ) : <span className="text-muted">none</span>}
        </dd>
      </div>
    </dl>
    <p className="mt-4 text-xs text-muted">Read directly from the mint account on Solana. An active authority can be a multisig or a DAO; presence of a capability is not evidence of misuse.</p>
    </div>
  );
}

export function DataQuality({ profile, meta }: { profile: Profile; meta: { servedFromCache: boolean; stale: { ageS: number } | null; mode: string } }) {
  const c = profile.metrics.data_completeness, f = profile.metrics.data_freshness;
  const ages = ((f?.inputs as { ages_s?: Record<string, number | null> })?.ages_s) ?? {};
  const missing = ((c?.inputs as { missing?: string[] })?.missing) ?? [];
  return (
    <div className="grid gap-4 text-sm md:grid-cols-3">
      <div>
        <p className="text-[11px] uppercase tracking-wider text-faint">Completeness</p>
        <p className="num mt-1 text-xl font-semibold">{pct(c?.value as number, 0)}</p>
        <p className="mt-1 text-xs text-muted">{missing.length ? `Missing: ${missing.join(", ")}` : "All inputs available."}</p>
      </div>
      <div>
        <p className="text-[11px] uppercase tracking-wider text-faint">Freshness by component (at snapshot)</p>
        <ul className="mt-1 space-y-0.5 text-xs">{Object.entries(ages).map(([k, v]) => <li key={k} className="flex justify-between gap-2"><span className="text-muted">{k.replaceAll("_", " ")}</span><span className="num">{age(v)}</span></li>)}</ul>
      </div>
      <div>
        <p className="text-[11px] uppercase tracking-wider text-faint">Snapshot</p>
        <p className="mt-1 text-xs text-muted">Assembled {utc(profile.as_of)} · {meta.servedFromCache ? "served from cache (within TTL)" : "freshly fetched"} · methodology {profile.methodology_version}</p>
        {meta.stale && <p className="mt-1 text-xs text-amber">Upstream unavailable: showing an older snapshot ({age(meta.stale.ageS)} old).</p>}
        {Object.keys(profile.errors).length > 0 && (
          <ul className="mt-2 space-y-0.5 text-xs text-amber">{Object.entries(profile.errors).map(([k, v]) => <li key={k}><span className="font-mono">{k}</span>: {v?.message} <span className="font-mono">({v?.code})</span></li>)}</ul>
        )}
      </div>
    </div>
  );
}
