"use client";

import { useId, useMemo, useState } from "react";
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { cpmmSale } from "@/lib/core/engine";
import type { ExitDoorModel } from "@/lib/core/types";
import { DASH, price as fmtPrice, pct, signedPct, usd } from "@/lib/format";
import { Badge, confidenceTone } from "./ui";

type OkModel = Extract<ExitDoorModel, { status: "ok" }>;
const ORDER = ["baseline", "halved", "largest_removed"] as const;
const COLORS: Record<string, string> = { baseline: "#22d3ee", halved: "#fbbf24", largest_removed: "#f87171" };
const SHORT: Record<string, string> = { baseline: "Current", halved: "50% withdrawn", largest_removed: "Largest pool removed" };

function evaluate(m: OkModel, key: string, saleUsd: number) {
  const s = m.scenarios[key];
  if (!s || s.confidence === "unavailable" || s.Y_usd < 1) return null;
  return cpmmSale(saleUsd / m.price_usd, s.X_tokens, s.Y_usd, m.transfer_fee);
}

export function ExitDoor({ model, symbol, venues = {} }: { model: ExitDoorModel; symbol: string; venues?: Record<string, string | null> }) {
  const sliderId = useId();
  const inputId = useId();
  const m = model.status === "ok" ? model : null;
  const yBase = m?.scenarios.baseline.Y_usd ?? 0;
  const maxUsd = Math.max(1_000, Math.min(yBase * 20, 1e9));
  const minUsd = 10;
  const [sale, setSale] = useState<number>(() => Math.min(10_000, Math.max(minUsd, yBase * 0.05)));
  const [draft, setDraft] = useState<string>(String(Math.round(sale)));

  const curve = useMemo(() => {
    if (!m) return [];
    const pts = [];
    for (let i = 0; i <= 60; i++) {
      const s = 10 ** (Math.log10(minUsd) + (i / 60) * (Math.log10(maxUsd) - Math.log10(minUsd)));
      const row: Record<string, number | null> = { sale: s };
      for (const k of ORDER) { const r = evaluate(m, k, s); row[k] = r ? r.marginal_price_change * 100 : null; }
      pts.push(row);
    }
    return pts;
  }, [m, maxUsd]);

  if (!m) {
    return (
      <div className="rounded-lg border border-line bg-panel-2/50 p-5">
        <p className="font-semibold text-text">Exit Door is unavailable for this token</p>
        <p className="mt-1 text-sm text-muted">Reason: {model.status === "unavailable" ? model.reason : DASH}. We do not substitute estimates when pool reserves cannot be established.</p>
      </div>
    );
  }

  const setFromSlider = (v: number) => { const s = 10 ** v; setSale(s); setDraft(String(Math.round(s))); };
  const commitDraft = () => {
    const v = Number(draft.replace(/[,$\s]/g, ""));
    if (Number.isFinite(v) && v > 0) setSale(Math.min(Math.max(v, minUsd), 1e12)); else setDraft(String(Math.round(sale)));
  };
  const fee = m.transfer_fee;
  const holders = (m.holder_exit ?? []).filter((h) => h.mark_value_usd >= minUsd && h.mark_value_usd <= maxUsd);

  return (
    <div>
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-[240px] flex-1">
          <label htmlFor={sliderId} className="text-xs uppercase tracking-wider text-faint">Hypothetical sale size (USD at current mark price)</label>
          <input id={sliderId} type="range" min={Math.log10(minUsd)} max={Math.log10(maxUsd)} step={0.01} value={Math.log10(Math.min(Math.max(sale, minUsd), maxUsd))}
            onChange={(e) => setFromSlider(Number(e.target.value))} className="mt-3 w-full" aria-valuetext={usd(sale, { precise: true })} />
          <div className="mt-1 flex justify-between font-mono text-[11px] text-faint"><span>{usd(minUsd)}</span><span>{usd(maxUsd)}</span></div>
        </div>
        <div>
          <label htmlFor={inputId} className="text-xs uppercase tracking-wider text-faint">Exact amount</label>
          <div className="mt-1 flex items-center rounded-lg border border-line-strong bg-panel px-3">
            <span className="text-faint">$</span>
            <input id={inputId} inputMode="decimal" value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commitDraft}
              onKeyDown={(e) => e.key === "Enter" && commitDraft()} className="num w-36 bg-transparent px-2 py-2 text-sm text-text focus:outline-none" />
          </div>
        </div>
        <p className="num text-xs text-muted">≈ {(sale / m.price_usd).toLocaleString("en-US", { maximumFractionDigits: 0 })} {symbol} at {fmtPrice(m.price_usd)}</p>
      </div>

      <div className="mt-5 grid gap-3 lg:grid-cols-3" aria-live="polite">
        {ORDER.map((k) => {
          const s = m.scenarios[k];
          const r = evaluate(m, k, sale);
          return (
            <article key={k} className="rounded-xl border border-line bg-panel-2/60 p-4" style={{ borderTopColor: COLORS[k], borderTopWidth: 3 }}>
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-sm font-semibold text-text">{s.label}</h3>
                <Badge tone={confidenceTone(s.confidence === "unavailable" ? "none" : s.confidence)}>{s.confidence === "unavailable" ? "unavailable" : `${s.confidence} confidence`}</Badge>
              </div>
              <p className="mt-1 text-xs text-faint">Modelled counter-asset reserves {usd(s.Y_usd)} · CPMM share {pct(s.cpmm_share, 0)} · measured share {pct(s.measured_share, 0)}</p>
              {r ? (
                <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
                  <div><dt className="text-[11px] text-faint">Modelled proceeds</dt><dd className="num font-semibold">{usd(r.proceeds_usd, { precise: true })}</dd></div>
                  <div><dt className="text-[11px] text-faint">Avg. execution price</dt><dd className="num font-semibold">{fmtPrice((r.avg_execution_price_ratio ?? 0) * m.price_usd)}</dd></div>
                  <div><dt className="text-[11px] text-faint">Shortfall vs. mark</dt><dd className="num font-semibold text-amber">{pct(1 - (r.avg_execution_price_ratio ?? 0))}</dd></div>
                  <div><dt className="text-[11px] text-faint">Post-trade marginal price</dt><dd className="num font-semibold text-red">{signedPct(r.marginal_price_change)}</dd></div>
                  {fee && <div className="col-span-2"><dt className="text-[11px] text-faint">Token-2022 transfer fee deducted</dt><dd className="num">{r.transfer_fee_tokens.toLocaleString("en-US", { maximumFractionDigits: 2 })} {symbol}</dd></div>}
                </dl>
              ) : <p className="mt-3 text-sm text-muted">Unavailable: no eligible liquidity remains in this scenario.</p>}
              <p className="mt-3 text-[11px] text-faint">Sale moving marginal price −10%: <span className="num text-muted">{usd(s.depth_usd["-10%"])}</span></p>
            </article>
          );
        })}
      </div>

      <figure className="mt-6 rounded-xl border border-line bg-panel-2/40 p-3">
        <figcaption className="px-2 pb-2 text-xs text-muted">Post-trade marginal price change (%) versus hypothetical sale size (USD, log scale). Vertical cyan line: selected size{holders.length ? "; dashed lines: positions of the largest non-pool holders" : ""}.</figcaption>
        <div className="h-72 w-full" role="img" aria-label="Exit Door price impact curves for three liquidity scenarios">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={curve} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
              <CartesianGrid stroke="#1d2a42" strokeDasharray="3 3" />
              <XAxis dataKey="sale" type="number" scale="log" domain={[minUsd, maxUsd]} tickFormatter={(v) => usd(v)}
                ticks={Array.from({ length: 12 }, (_, i) => 10 ** (i + 1)).filter((t) => t >= minUsd && t <= maxUsd)} stroke="#8594b0" fontSize={11} allowDataOverflow />
              <YAxis domain={[-100, 0]} tickFormatter={(v) => `${v}%`} stroke="#8594b0" fontSize={11} width={48} />
              <Tooltip contentStyle={{ background: "#0c1322", border: "1px solid #2a3a58", borderRadius: 8, fontSize: 12 }}
                labelFormatter={(v) => `Sale ${usd(Number(v))}`} formatter={(v, n) => [v === null ? DASH : `${Number(v).toFixed(2)}%`, SHORT[String(n)] ?? String(n)]} />
              <Legend formatter={(v) => <span className="text-xs text-muted">{SHORT[String(v)] ?? String(v)}</span>} />
              {ORDER.map((k) => <Line key={k} type="monotone" dataKey={k} stroke={COLORS[k]} dot={false} strokeWidth={2} connectNulls={false} isAnimationActive={false} />)}
              <ReferenceLine x={Math.min(Math.max(sale, minUsd), maxUsd)} stroke="#22d3ee" strokeWidth={1} />
              {holders.map((h) => <ReferenceLine key={h.top_n} x={h.mark_value_usd} stroke="#93a3bf" strokeDasharray="4 4" label={{ value: `top-${h.top_n}`, fill: "#93a3bf", fontSize: 10, position: "insideTopRight" }} />)}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </figure>

      {m.holder_exit && m.holder_exit.length > 0 && (
        <div className="mt-4 overflow-x-auto" tabIndex={0} role="region" aria-label="Holder exit scenarios table (scrollable)">
          <table className="w-full min-w-[560px] text-left text-sm">
            <caption className="pb-2 text-left text-xs text-muted">If the largest non-pool holders sold at once (baseline liquidity, hypothetical; holders may be exchanges or custodians)</caption>
            <thead className="text-[11px] uppercase tracking-wider text-faint"><tr><th className="py-1.5">Holders</th><th>Mark value</th><th>Modelled proceeds</th><th>Avg. execution vs. mark</th><th>Post-trade marginal price</th></tr></thead>
            <tbody className="num">{m.holder_exit.map((h) => (
              <tr key={h.top_n} className="border-t border-line"><td className="py-1.5">Top {h.top_n}</td><td>{usd(h.mark_value_usd)}</td><td>{usd(h.proceeds_usd)}</td><td>{pct(h.avg_execution_price_ratio)}</td><td className="text-red">{signedPct(h.marginal_price_change)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}

      <div className="mt-5 grid gap-4 md:grid-cols-2">
        <div className="rounded-lg border border-amber/30 bg-amber/5 p-4 text-xs leading-relaxed text-muted">
          <p className="font-semibold text-amber">Model, not a quote</p>
          <ul className="mt-2 list-disc space-y-1 pl-4">{m.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
        </div>
        <div className="rounded-lg border border-line bg-panel-2/50 p-4 text-xs text-muted">
          <p className="font-semibold text-text">Pool coverage ({m.pools_used.length} pools)</p>
          <ul className="mt-2 space-y-1">{m.pools_used.slice(0, 8).map((p) => (
            <li key={p.address} className="flex justify-between gap-2"><span className="truncate">{p.name ?? p.address} <span className="text-faint">· {venues[p.address] ?? "venue n/a"} · {p.design}</span></span><span className="num shrink-0">{usd(p.exit_usd)} <span className="text-faint">({p.basis})</span></span></li>
          ))}</ul>
          {fee && <p className="mt-2 text-amber">Token-2022 transfer fee {(fee.bps / 100).toFixed(2)}% applied before the pool{fee.pending_change ? " (a different scheduled rate exists)" : ""}.</p>}
        </div>
      </div>
    </div>
  );
}
