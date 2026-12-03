"""Render fragility profiles as Markdown research notes (no raw API payloads)."""

from __future__ import annotations

ATTRIBUTION = ("Data by CoinGecko API (https://www.coingecko.com/en/api) · on-chain DEX data via GeckoTerminal · "
               "on-chain verification via Solana JSON-RPC. Not investment advice.")


def usd(x) -> str:
    if x is None:
        return "unavailable"
    a = abs(x)
    if a >= 1e9:
        return f"${x / 1e9:,.2f}B"
    if a >= 1e6:
        return f"${x / 1e6:,.2f}M"
    if a >= 1e3:
        return f"${x / 1e3:,.1f}k"
    if a >= 1:
        return f"${x:,.2f}"
    if 0 < a < 0.01:
        return "<$0.01"
    return f"${x:.6g}"


def pct(x, digits=1) -> str:
    return "unavailable" if x is None else f"{x * 100:.{digits}f}%"


def fmt_metric(m: dict) -> str:
    v = m["value"]
    if v is None:
        return "**unavailable**"
    k = m["key"]
    if k in ("liquidity_to_fdv", "largest_pool_share", "data_completeness"):
        return pct(v, 2 if k == "liquidity_to_fdv" else 1)
    if k == "volume_to_liquidity":
        return f"{v:.2f}x / day"
    if k == "top10_holder_share":
        return f"{v:.2f}%"
    if k == "volatility_daily_logret":
        return f"{v:.0%} ann. ({m['inputs'].get('sigma_daily', 0):.1%} daily)"
    if k == "data_freshness":
        return f"{v / 3600:.1f} h (oldest component)"
    return str(v)


def token_section(p: dict, meta: dict | None = None) -> str:
    t, la, st = p["token"], p["liquidity_accounting"], p["stress"]
    meta = meta or {}
    L = [f"### {t['name']} ({t['symbol']})", "",
         f"- Mint: `{t['mint']}`",
         f"- Selection: {meta.get('band', '')} {meta.get('band_label', '')}".rstrip(),
         f"- Snapshot: {p['as_of']} · methodology `{p['methodology_version']}` · fingerprint `{p['fingerprint']}`",
         f"- Price {usd(t['price_usd'])} · FDV {usd(t['fdv_usd'])} · Market cap {usd(t['market_cap_usd'])} · "
         f"24h volume (all pools) {usd(t['volume_24h_usd_all_pools'])} · Holders {int(t['holder_count']) if t['holder_count'] else 'unavailable'}",
         f"- Liquidity accounting: {la['covered_pools']} pools covered{' (page full: more may exist)' if la['pool_page_full'] else ''}, "
         f"core TVL {usd(la['covered_tvl_usd'])} in {la.get('core_pools')} hard-quote pools, exit liquidity {usd(la['exit_liquidity_usd'])}, "
         f"CoinGecko `total_reserve_in_usd` {usd(la['cg_total_reserve_in_usd'])}, concentrated-liquidity TVL share {pct(la['concentrated_liquidity_tvl_share'])}",
         f"- On-chain verification: {la.get('pools_verified_onchain', 0)} pool(s) reconciled against vault balances; "
         f"{len(la.get('reserve_conflicts') or [])} reserve conflict(s).",
         "", "| # | Metric | Result | Status / confidence | Source |", "|---|---|---|---|---|"]
    for i, m in enumerate(p["metrics"].values(), 1):
        src = ", ".join(s.split("?")[0] for s in m["sources"] if s) or "derived"
        L.append(f"| {i} | {m['name']} | {fmt_metric(m)} | {m['status']} / {m['confidence']} | `{src}` |")
    L.append("")
    if st.get("status") == "ok":
        b, w, h = st["baseline"], st["largest_pool_withdrawn"], st["liquidity_halved"]
        L += ["**Exit Door stress scenarios** (CPMM-equivalent; confidence: " + st["confidence"] + ")", "",
              "| Scenario | Sell to move price -10% | Impact of $10k sell | Impact of $100k sell |", "|---|---|---|---|",
              f"| Baseline | {usd(b['sell_usd_to_move_price']['-10%'])} | {pct(b['impact_of_sell_usd']['$10,000'])} | {pct(b['impact_of_sell_usd']['$100,000'])} |"]
        if "sell_usd_to_move_price" in w:
            L.append(f"| Largest pool withdrawn ({w['dex']}, depth retained {pct(w['depth_retained'])}) | "
                     f"{usd(w['sell_usd_to_move_price']['-10%'])} | {pct(w['impact_of_sell_usd']['$10,000'])} | {pct(w['impact_of_sell_usd']['$100,000'])} |")
        else:
            L.append(f"| Largest pool withdrawn | {w.get('note')} | – | – |")
        L.append(f"| All liquidity halved | {usd(h['sell_usd_to_move_price']['-10%'])} | {pct(h['impact_of_sell_usd']['$10,000'])} | {pct(h['impact_of_sell_usd']['$100,000'])} |")
        if st["holder_exit"]:
            L += ["", "| Holder-exit scenario | Mark value | Realised (model) | Exit efficiency | Price impact |", "|---|---|---|---|---|"]
            for e in st["holder_exit"]:
                L.append(f"| Top-{e['top_n_non_pool_holders']} non-pool holders sell | {usd(e['mark_value_usd'])} | {usd(e['realised_usd'])} | "
                         f"{pct(e['exit_efficiency'])} | {pct(e['price_impact'])} |")
    else:
        L.append(f"**Exit Door stress scenarios:** unavailable ({st.get('reason')}).")
    ver = p["metrics"]["top10_holder_share"]["inputs"].get("rpc_top_owner_shares")
    if ver:
        matched = sum(1 for v in ver if v["relative_diff"] is not None and v["relative_diff"] < 0.01)
        multi = [v for v in ver if v["token_accounts"] > 1]
        kinds: dict[str, int] = {}
        for v in ver:
            kinds[v["owner_kind"]] = kinds.get(v["owner_kind"], 0) + 1
        L += ["", f"On-chain holder verification: {matched}/{len(ver)} CoinGecko top-holder balances match on-chain within 1%; "
                  f"{len(multi)} owner(s) hold the token across multiple token accounts; owner types: "
                  + ", ".join(f"{k} x{n}" for k, n in sorted(kinds.items())) + "."]
    for c in la.get("implausible_pools") or []:
        L.append(f"**Implausible reserve:** pool `{c['pool']}` ({c['name']}, {c['dex']}) reports TVL {usd(c['reported_tvl_usd'])} "
                 f"(> 2× the token's FDV). Excluded from all liquidity metrics.")
    if la.get("soft_quote_tvl_usd"):
        L.append(f"Soft-quote pools (paired with other long-tail tokens) hold {usd(la['soft_quote_tvl_usd'])} TVL, reported separately, not counted as exit liquidity.")
    for c in la.get("reserve_conflicts") or []:
        L.append(f"**Data conflict:** pool `{c['pool']}` ({c['name']}) reports TVL {usd(c['reported_tvl_usd'])}, but "
                 + (f"its on-chain vaults hold {c['onchain_token_amount']:.6g} tokens and {c['onchain_counter_amount']:.6g} counter-asset "
                    f"(≈{usd(c['onchain_value_usd'])})" if c.get("onchain_value_usd") is not None else "the composition data implies a different value")
                 + f". Basis used: {c['basis_used']}. Treat the reported figure as stale.")
    vm = p["metrics"]["volatility_daily_logret"]
    if vm["inputs"].get("series"):
        L.append(f"Volatility series: {vm['inputs']['series']} ({vm['inputs'].get('resolution')}, {vm['inputs'].get('returns_used')} returns, "
                 f"{vm['inputs'].get('gaps_skipped')} gaps skipped).")
    tp = p["metrics"]["token_program"]
    if tp["inputs"].get("extensions"):
        L.append(f"Token program: `{tp['value']}`; extensions: {', '.join(tp['inputs']['extensions'])}.")
    if p["errors"]:
        L += ["", "Unavailable components: " + "; ".join(f"{k}: {v}" for k, v in p["errors"].items())]
    L.append("")
    return "\n".join(L)


def comparison_table(profiles: list[dict], benchmark_mint: str | None) -> str:
    bench = next((p for p in profiles if p["token"]["mint"] == benchmark_mint), None)

    def mv(p, k):
        return p["metrics"][k]["value"]

    def rel(p, k):
        if not bench or p is bench:
            return ""
        a, b = mv(p, k), mv(bench, k)
        return f" ({a / b:.1f}x bench)" if isinstance(a, (int, float)) and isinstance(b, (int, float)) and b else ""

    L = ["| Token | Exit liq / FDV | Turnover | Largest pool | Top-10 ex-pool | Volatility (ann.) | Mint auth | Freeze auth | Program | -10% depth | Completeness |",
         "|---|---|---|---|---|---|---|---|---|---|---|"]
    for p in profiles:
        st = p["stress"]
        depth = st["baseline"]["sell_usd_to_move_price"]["-10%"] if st.get("status") == "ok" else None
        name = p["token"]["symbol"] + (" (benchmark)" if p is bench else "")
        L.append("| " + " | ".join([
            name, fmt_metric(p["metrics"]["liquidity_to_fdv"]) + rel(p, "liquidity_to_fdv"),
            fmt_metric(p["metrics"]["volume_to_liquidity"]), fmt_metric(p["metrics"]["largest_pool_share"]),
            fmt_metric(p["metrics"]["top10_holder_share"]),
            (f"{mv(p, 'volatility_daily_logret'):.0%}" if mv(p, "volatility_daily_logret") is not None else "**unavailable**") + rel(p, "volatility_daily_logret"),
            str(mv(p, "mint_authority")), str(mv(p, "freeze_authority")), str(mv(p, "token_program")),
            usd(depth), fmt_metric(p["metrics"]["data_completeness"])]) + " |")
    return "\n".join(L)


def render_report(profiles: list[dict], selection: list[dict], benchmark_mint: str | None, budget_summary: dict,
                  supplementary: list[dict] | None = None) -> str:
    meta = {s["mint"]: s for s in selection if s.get("mint")}
    meta.setdefault(benchmark_mint, {"band": "Benchmark", "band_label": "established comparison token"})
    out = ["# NEXUS SOLSCAN: Phase C6 fragility results", "", f"> {ATTRIBUTION}", "",
           "Generated by `python -m nexus_solscan poc`. All values come from live API responses at the snapshot time shown; "
           "missing inputs are reported as unavailable, never imputed. These are descriptive structural indicators, "
           "not safety ratings, fraud findings or price predictions.", "", "## Cross-token comparison", "",
           comparison_table(profiles, benchmark_mint), "", "## Per-token profiles", ""]
    for p in profiles:
        out.append(token_section(p, meta.get(p["token"]["mint"])))
    if supplementary:
        out += ["## Supplementary: tokenized equities (excluded from the long-tail crypto sample)", "",
                "These were drawn by the same mechanical rule before tokenized securities were excluded. They are issuer-controlled, "
                "redeemable instruments, so active mint/freeze authorities and Token-2022 controls are expected by design and "
                "on-chain liquidity is not their only exit. Shown for methodological contrast only.", "",
                comparison_table(supplementary, None), ""]
        for p in supplementary:
            out.append(token_section(p, {"band": "Supplementary", "band_label": "tokenized equity"}))
    out += ["## CoinGecko request ledger (this run's cumulative phase total)", "",
            f"Attempts used: **{budget_summary['used']} / {budget_summary['limit']}** · by HTTP status: {budget_summary['by_status']}", "",
            f"> {ATTRIBUTION}", ""]
    return "\n".join(out)
