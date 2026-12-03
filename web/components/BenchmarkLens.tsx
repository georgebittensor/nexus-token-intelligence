"use client";

import { useEffect, useState } from "react";
import type { PublicProfile as Profile } from "@/lib/core/publicView";
import { DASH } from "@/lib/format";
import { formatMetric } from "./MetricCard";

const ROWS = ["liquidity_to_fdv", "turnover", "largest_pool_share", "top10_holder_share", "volatility"] as const;
type Bench = { symbol: string; mint: string };
type State = { status: "loading" } | { status: "ok"; profile: Profile } | { status: "error"; message: string };

export function BenchmarkLens({ profile, benchmarks }: { profile: Profile; benchmarks: Bench[] }) {
  const others = benchmarks.filter((b) => b.mint !== profile.token.mint);
  const [state, setState] = useState<Record<string, State>>(() => Object.fromEntries(others.map((b) => [b.mint, { status: "loading" }])));

  useEffect(() => {
    let alive = true;
    for (const b of others) {
      fetch(`/api/profile/${b.mint}`)
        .then(async (r) => {
          const body = await r.json().catch(() => null);
          if (!r.ok || !body?.profile) throw new Error(body?.error ?? `HTTP ${r.status}`);
          if (alive) setState((s) => ({ ...s, [b.mint]: { status: "ok", profile: body.profile } }));
        })
        .catch((e: Error) => alive && setState((s) => ({ ...s, [b.mint]: { status: "error", message: e.message } })));
    }
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.token.mint]);

  const ratio = (a: unknown, b: unknown) => (typeof a === "number" && typeof b === "number" && b !== 0 ? `${(a / b).toFixed(1)}×` : DASH);

  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Benchmark comparison table (scrollable)">
      <table className="w-full min-w-[560px] text-left text-sm">
        <caption className="pb-2 text-left text-xs text-muted">The same indicators for established Solana tokens, computed with the same methodology (loaded after the page, cached server-side).</caption>
        <thead className="text-[11px] uppercase tracking-wider text-faint">
          <tr><th className="py-1.5">Indicator</th><th>{profile.token.symbol}</th>{others.map((b) => <th key={b.mint}>{b.symbol}</th>)}{others.map((b) => <th key={b.mint + "r"}>vs {b.symbol}</th>)}</tr>
        </thead>
        <tbody className="num">
          {ROWS.map((k) => (
            <tr key={k} className="border-t border-line">
              <td className="py-1.5 text-muted">{profile.metrics[k]?.name}</td>
              <td>{profile.metrics[k] ? formatMetric(profile.metrics[k]) : DASH}</td>
              {others.map((b) => {
                const s = state[b.mint];
                return <td key={b.mint}>{s.status === "ok" ? formatMetric(s.profile.metrics[k]) : s.status === "loading" ? <span className="text-faint">loading…</span> : <span className="text-amber" title={s.message}>unavailable</span>}</td>;
              })}
              {others.map((b) => {
                const s = state[b.mint];
                return <td key={b.mint + "r"} className="text-muted">{s.status === "ok" ? ratio(profile.metrics[k]?.value, s.profile.metrics[k]?.value) : DASH}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
