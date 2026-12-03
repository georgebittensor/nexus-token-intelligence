import type { Metadata } from "next";
import { Attribution } from "@/components/Attribution";
import { Badge, Panel } from "@/components/ui";
import { EXIT_DOOR_ASSUMPTIONS, METHODOLOGY_VERSION } from "@/lib/core/engine";
import { LAYOUTS } from "@/lib/core/poolState";

export const metadata: Metadata = { title: "Methodology" };

const METRICS = [
  ["Exit liquidity / FDV", "L_exit / FDV", "L_exit = Σ counter-asset USD in core pools. Per pool, in order of preference: on-chain verified vault balance → CoinGecko composition → TVL/2 (labelled estimate).", "Share of fully diluted value backed by on-chain counter-assets. Reserves are not executable proceeds."],
  ["24h turnover", "V₂₄ / TVL (core pools)", "Both summed over the same pools.", "How often liquidity changes hands; > 10×/day is typical of launch-phase or automated trading. Includes bot and wash volume."],
  ["Largest-pool concentration", "max TVLᵢ / Σ TVLᵢ; HHI = Σ sᵢ²", "Core pools only; first API page (≤20 pools).", "How dependent on-chain depth is on one pool's liquidity providers."],
  ["Top-10 holder concentration", "Σ top-10 non-pool owner balances / supply", "Owners aggregated across token accounts; pool accounts and AMM vault authorities excluded; balances re-verified on-chain.", "Supply a few owners control. Exchanges/custodians appear as single owners."],
  ["Return volatility", "σ(ln Cₜ/Cₜ₋₁)·√365", "Consecutive complete daily candles (fallback: largest-pool daily, then hourly with √8760, flagged). < 7 returns → unavailable.", "Historical dispersion only; not a forecast."],
  ["Mint / freeze authority", "mintAuthority, freezeAuthority", "Read from the mint account (getAccountInfo, jsonParsed); cross-checked with CoinGecko.", "Active = supply can be inflated / accounts can be frozen. May be a multisig or DAO."],
  ["Token-2022 transfer fee", "transferFeeBasisPoints (current epoch)", "Newer vs older fee config selected by epoch (getEpochInfo); max-fee cap applied.", "Every transfer is taxed; deducted in Exit Door."],
  ["Data freshness / completeness", "max(t_report − tᵢ); available / required", "Provider observation times used where exposed.", "How current and complete the evidence is."],
];

export default function Methodology() {
  return (
    <div className="mx-auto max-w-4xl pb-8">
      <header className="mt-8">
        <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-cyan">Methodology · {METHODOLOGY_VERSION}</p>
        <h1 className="mt-2 text-3xl font-semibold">How NEXUS Token Intelligence computes what it shows</h1>
        <p className="mt-3 text-muted">Every number is either <Badge tone="emerald">observed</Badge> (reported by CoinGecko or read from Solana) or <Badge tone="amber">modelled</Badge> (Exit Door). Missing inputs are shown as unavailable and are never replaced by zero or an estimate without a label. There is no composite risk score.</p>
      </header>

      <Panel className="mt-8"><h2 className="text-lg font-semibold">Indicators</h2>
        <div className="mt-4 overflow-x-auto" tabIndex={0} role="region" aria-label="Indicator definitions table (scrollable)"><table className="w-full min-w-[720px] text-left text-sm">
          <thead className="text-[11px] uppercase tracking-wider text-faint"><tr><th className="py-2 pr-3">Indicator</th><th className="pr-3">Formula</th><th className="pr-3">Inputs & rules</th><th>Meaning & caveats</th></tr></thead>
          <tbody>{METRICS.map(([n, fm, i, m]) => <tr key={n} className="border-t border-line align-top"><td className="py-2 pr-3 font-medium">{n}</td><td className="pr-3 font-mono text-xs">{fm}</td><td className="pr-3 text-muted">{i}</td><td className="text-muted">{m}</td></tr>)}</tbody>
        </table></div>
        <p className="mt-3 text-xs text-muted">Confidence (high/medium/low) reflects how directly the evidence supports a value: on-chain verified &gt; provider composition &gt; estimate; daily &gt; hourly series; complete &gt; partial coverage.</p>
      </Panel>

      <Panel id="exit-door" className="mt-6"><h2 className="text-lg font-semibold">Exit Door model</h2>
        <p className="mt-2 text-sm text-muted">Core pools are merged into one constant-product pool with Y = Σ counter-asset USD and X = Y / P. For fee-less CPMM pools at a common price this is exactly equivalent to optimal routing across them. Selling d tokens (after any Token-2022 transfer fee f):</p>
        <ul className="mt-3 space-y-1 font-mono text-xs text-text/90">
          <li>net = d − min(d·bps/10⁴, maxFee)</li>
          <li>proceeds = Y · net / (X + net)</li>
          <li>average execution price = proceeds / d   (shortfall vs. mark = 1 − proceeds/(d·P))</li>
          <li>post-trade marginal price = P · (X / (X + net))²</li>
          <li>sale for a marginal drop δ: net = X(1/√(1−δ) − 1)</li>
        </ul>
        <p className="mt-3 text-sm text-muted">The <strong className="text-text">marginal</strong> post-trade price (where the next trade would start) moves more than the <strong className="text-text">average execution</strong> price of the sale itself. Neither is a live quote.</p>
        <p className="mt-3 text-sm text-muted">Scenarios: current liquidity; a proportional 50% withdrawal (Y/2); removal of the largest eligible pool. Confidence: high when ≥ 80% of modelled reserves are CPMM pools with measured reserves; medium ≥ 50%; otherwise low; unavailable when no reserves remain.</p>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-muted">{EXIT_DOOR_ASSUMPTIONS.map((a) => <li key={a}>{a}</li>)}</ul>
      </Panel>

      <Panel id="reality-check" className="mt-6"><h2 className="text-lg font-semibold">Reality Check: verifying reported reserves</h2>
        <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-sm text-muted">
          <li>Read each pool account and its owner program (getMultipleAccounts).</li>
          <li>Decode the mints and vault addresses at the program&apos;s known byte offsets.</li>
          <li>Accept only if both vaults are token accounts of the decoded mints and one mint is the analysed token (self-validating: a wrong layout cannot pass).</li>
          <li>Value vault balances with CoinGecko&apos;s per-pool prices; compare with reported TVL only if both observations are within 15 minutes.</li>
          <li>Status: consistent (≤ 5%), minor difference, inconsistent (&gt; 50% and &gt; $1,000), or not comparable.</li>
        </ol>
        <p className="mt-3 text-sm text-muted">A discrepancy is reported as a data observation. It does not, by itself, establish its cause, and NEXUS Token Intelligence does not label tokens as fraudulent.</p>
        <div className="mt-4 overflow-x-auto" tabIndex={0} role="region" aria-label="Supported pool programs table (scrollable)"><table className="w-full min-w-[520px] text-left text-sm">
          <caption className="pb-2 text-left text-xs text-faint">Supported pool programs (layouts validated against live pools in Phase C7)</caption>
          <thead className="text-[11px] uppercase tracking-wider text-faint"><tr><th className="py-1.5">Program</th><th>Design</th><th>Program id</th></tr></thead>
          <tbody>{Object.entries(LAYOUTS).map(([id, [n, d]]) => <tr key={id} className="border-t border-line"><td className="py-1.5">{n}</td><td>{d}</td><td className="break-all font-mono text-[11px] text-muted">{id}</td></tr>)}</tbody>
        </table></div>
      </Panel>

      <Panel id="scope" className="mt-6"><h2 className="text-lg font-semibold">Scope and data sources</h2>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-muted">
          <li><strong className="text-text">In scope:</strong> native Solana fungible tokens (SPL Token and Token-2022) that trade in on-chain DEX pools.</li>
          <li><strong className="text-text">Out of initial scope:</strong> bridged/wrapped assets (their liquidity describes a bridge wrapper) and tokenized securities (issuer-controlled, redeemable; active authorities are expected by design and on-chain pools are not their only exit). Profiles still render but should be read with that in mind.</li>
          <li><strong className="text-text">CoinGecko API (Pro, server-side):</strong> on-chain token data, token info, pools, pool composition (pools/multi), top holders (Beta), OHLCV.</li>
          <li><strong className="text-text">Solana JSON-RPC (read-only):</strong> mint accounts, epoch, pool states and vaults, owner balances across token accounts.</li>
          <li><strong className="text-text">Coverage limits:</strong> first page of pools (≤20); CEX liquidity not included; holder data limited to the top 40 owners.</li>
          <li><strong className="text-text">Caching:</strong> responses are cached for 10–60 minutes (never more than 24 hours, per CoinGecko&apos;s terms). Expired data is never shown as current; if upstream fails, an older snapshot is shown only with an explicit stale label.</li>
        </ul>
      </Panel>

      <Panel className="mt-6 border-amber/30"><h2 className="text-lg font-semibold text-amber">Disclaimer</h2>
        <p className="mt-2 text-sm text-muted">NEXUS Token Intelligence is an independent, open-source research tool. It is not affiliated with CoinGecko, GeckoTerminal or the Solana Foundation. Content is provided for general information only and is not financial, investment, legal or tax advice. Indicators describe observable structure and do not predict prices; Exit Door results are hypothetical and are not trading quotes or guarantees of execution. Data may be incomplete, delayed or inaccurate. Do your own research.</p>
      </Panel>
      <Attribution className="mt-6" />
    </div>
  );
}
