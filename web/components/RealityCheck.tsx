import type { PublicProfile as Profile } from "@/lib/core/publicView";
import { age, DASH, explorer, geckoterminalPool, pct, usd, utc } from "@/lib/format";
import { Badge, ExternalLink, type Tone } from "./ui";

const STATUS: Record<string, { tone: Tone; label: string; help: string }> = {
  consistent: { tone: "emerald", label: "consistent", help: "Within 5% of the reported value." },
  "minor-difference": { tone: "cyan", label: "minor difference", help: "Differs by more than 5% but is not a large, material gap." },
  conflict: { tone: "red", label: "inconsistent", help: "Differs by more than 50% and more than $1,000 at comparable times." },
  "not-comparable": { tone: "muted", label: "not comparable", help: "Observations are more than 15 minutes apart." },
};

function identityBadge(identity: string) {
  if (identity === "verified") return <Badge tone="emerald" title="The pool's own on-chain state references these vaults, and their mints match">vaults verified</Badge>;
  if (identity === "unverified") return <Badge tone="amber" title="Decoded state failed validation">unverified</Badge>;
  if (identity === "unsupported-program") return <Badge tone="muted" title="No validated layout for this AMM program">unsupported program</Badge>;
  return <Badge tone="muted">not checked</Badge>;
}

export function RealityCheck({ profile }: { profile: Profile }) {
  const pools = profile.pools;
  const verified = pools.filter((p) => p.identity === "verified");
  const comparable = verified.filter((p) => p.reconciliation?.comparable);
  const coreTvl = pools.filter((p) => p.core).reduce((a, p) => a + (p.tvl_usd ?? 0), 0);
  const verifiedTvl = verified.filter((p) => p.core).reduce((a, p) => a + (p.tvl_usd ?? 0), 0);
  const conflicts = pools.filter((p) => p.reconciliation?.status === "conflict");
  const implausible = pools.filter((p) => p.implausible);
  const unsupported = pools.filter((p) => p.identity === "unsupported-program");
  const gap = comparable[0]?.reconciliation?.time_gap_s ?? verified[0]?.reconciliation?.time_gap_s ?? null;
  const observed = verified[0]?.onchain?.observed_at ?? null;

  if (!pools.length) return <p className="text-sm text-muted">No pool data available, so there is nothing to compare. {profile.errors["cg:pools"] ? `(${profile.errors["cg:pools"].message})` : ""}</p>;

  return (
    <div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-lg border border-line bg-panel-2/50 p-3"><dt className="text-[11px] text-faint">Pools with verified vaults</dt><dd className="num mt-1 text-lg font-semibold">{verified.length} / {pools.length}</dd></div>
        <div className="rounded-lg border border-line bg-panel-2/50 p-3"><dt className="text-[11px] text-faint">Core reported TVL covered</dt><dd className="num mt-1 text-lg font-semibold">{coreTvl ? pct(verifiedTvl / coreTvl, 0) : DASH}</dd></div>
        <div className="rounded-lg border border-line bg-panel-2/50 p-3"><dt className="text-[11px] text-faint">Observation gap (CoinGecko vs RPC)</dt><dd className="num mt-1 text-lg font-semibold">{age(gap)}</dd></div>
        <div className="rounded-lg border border-line bg-panel-2/50 p-3"><dt className="text-[11px] text-faint">Material inconsistencies</dt><dd className={`num mt-1 text-lg font-semibold ${conflicts.length ? "text-red" : "text-emerald"}`}>{conflicts.length}</dd></div>
      </dl>

      {(conflicts.length > 0 || implausible.length > 0) && (
        <div role="note" className="mt-4 space-y-2 rounded-lg border border-red/30 bg-red/5 p-4 text-sm">
          {conflicts.map((p) => (
            <p key={p.address}>
              <strong className="text-red">Reported reserve inconsistent with on-chain vaults:</strong> {p.name} reports {usd(p.reconciliation?.reported_usd)} but the vaults its
              pool state references held ≈{usd(p.reconciliation?.onchain_usd)} at {utc(p.onchain?.observed_at)} (slot {p.onchain?.slot ?? DASH}). The on-chain value is used
              for all calculations. A discrepancy alone does not establish its cause.
            </p>
          ))}
          {implausible.map((p) => (
            <p key={p.address}>
              <strong className="text-amber">Implausible reported value excluded:</strong> {p.name} ({p.dex_name}) reports {usd(p.tvl_usd)} TVL, more than twice this token&apos;s FDV.
              Such values typically reflect another token&apos;s side of the pool, not liquidity for this token.
            </p>
          ))}
        </div>
      )}

      <div className="mt-5 overflow-x-auto" tabIndex={0} role="region" aria-label="Pool reconciliation table (scrollable)">
        <table className="w-full min-w-[860px] text-left text-sm">
          <caption className="sr-only">Pool-by-pool comparison of reported reserves and on-chain vault balances</caption>
          <thead className="text-[11px] uppercase tracking-wider text-faint">
            <tr><th className="py-2 pr-2">Pool</th><th className="pr-2">Design (on-chain)</th><th className="pr-2">Identity</th><th className="pr-2 text-right">Reported TVL</th><th className="pr-2 text-right">On-chain value</th><th className="pr-2 text-right">Difference</th><th className="pr-2">Status</th><th>Sources</th></tr>
          </thead>
          <tbody>
            {pools.map((p) => {
              const r = p.reconciliation;
              const st = r?.status ? STATUS[r.status] : null;
              return (
                <tr key={p.address} className={`border-t border-line align-top ${p.core ? "" : "opacity-70"}`}>
                  <td className="py-2 pr-2">
                    <span className="font-medium text-text">{p.name ?? p.address}</span>
                    <span className="block text-[11px] text-faint">{p.dex_name}{!p.hard_quote ? " · soft quote" : ""}{p.implausible ? " · implausible" : ""}</span>
                  </td>
                  <td className="pr-2 text-xs">{p.program ?? DASH}<span className="block text-faint">{p.design}</span></td>
                  <td className="pr-2">{identityBadge(p.identity)}</td>
                  <td className="num pr-2 text-right">{usd(p.tvl_usd)}</td>
                  <td className="num pr-2 text-right">{usd(p.onchain?.value_usd)}</td>
                  <td className="num pr-2 text-right">{r?.diff_usd !== undefined ? <>{usd(r.diff_usd)}<span className="block text-[11px] text-faint">{pct(r.rel_diff)}</span></> : DASH}</td>
                  <td className="pr-2">{st ? <Badge tone={st.tone} title={st.help}>{st.label}</Badge> : <span className="text-xs text-faint">{p.identity === "verified" ? "no price" : "not verifiable"}</span>}</td>
                  <td className="text-xs">
                    <ExternalLink href={geckoterminalPool(p.address)}>GeckoTerminal</ExternalLink>
                    <span className="text-faint"> · </span><ExternalLink href={explorer(p.address)}>pool account</ExternalLink>
                    {p.onchain?.token_vault && <><span className="text-faint"> · </span><ExternalLink href={explorer(p.onchain.token_vault)}>vault</ExternalLink></>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="mt-4 grid gap-3 text-xs text-muted md:grid-cols-2">
        <p><strong className="text-text">How verification works.</strong> We decode each pool account (owner program and byte layout), read the two vaults its state points to, and accept them only if both are token accounts of the decoded mints and one mint is this token. Values use CoinGecko&apos;s per-pool prices; balances come from RPC reads at &quot;confirmed&quot; commitment ({observed ? utc(observed) : DASH}).</p>
        <p><strong className="text-text">Limits.</strong> Supported programs: PumpSwap, Raydium AMM v4/CPMM/CLMM, Orca Whirlpool, Meteora DLMM. {unsupported.length ? `${unsupported.length} pool(s) use other programs and are not verifiable here.` : ""} Vault balances can include uncollected fees; concentrated pools hold reserves outside the active price range.</p>
      </div>
    </div>
  );
}
