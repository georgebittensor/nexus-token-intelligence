"""Pure, explainable fragility metrics.

Every function is deterministic and side-effect free: identical inputs give
identical outputs. Each returns a :class:`Metric` carrying formula, units,
inputs, sources, timestamps, status, confidence, interpretation and
limitations. Missing inputs yield ``status="unavailable"`` and ``value=None``,
never a substituted number.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field

OK, PARTIAL, UNAVAILABLE = "ok", "partial", "unavailable"
MIN_LIQUIDITY_USD = 1.0   # below this, ratios with liquidity in the denominator are not meaningful


@dataclass
class Metric:
    key: str
    name: str
    formula: str
    unit: str
    value: float | str | None
    status: str
    inputs: dict = field(default_factory=dict)
    sources: list[str] = field(default_factory=list)
    retrieved_at: list[str] = field(default_factory=list)
    confidence: str = "none"          # high | medium | low | none
    interpretation: str = ""
    limitations: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)


def num(x) -> float | None:
    """Parse a numeric API field; None/'None'/''/NaN/inf -> None (never 0)."""
    if x is None or isinstance(x, bool):
        return None
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def _unavailable(key, name, formula, unit, missing: list[str], **kw) -> Metric:
    return Metric(key, name, formula, unit, None, UNAVAILABLE, confidence="none",
                  interpretation="Not computed: required input(s) unavailable: " + ", ".join(missing), **kw)


# --------------------------------------------------------------------- 1
def liquidity_to_fdv(exit_liquidity_usd, tvl_usd, fdv_usd, *, sources=(), retrieved_at=(), coverage_note="") -> Metric:
    key, name = "liquidity_to_fdv", "Exit-liquidity-to-FDV ratio"
    formula = "L_exit / FDV, where L_exit = sum of counter-asset (quote-side) USD reserves in covered pools paired with hard quote assets"
    L, T, F = num(exit_liquidity_usd), num(tvl_usd), num(fdv_usd)
    inputs = {"L_exit_usd": L, "pool_tvl_usd": T, "fdv_usd": F}
    lim = [
        "Pool reserves are not executable liquidity: selling into an AMM realises far less than L_exit (see stress scenarios).",
        "Concentrated-liquidity pools (CLMM/DLMM/Whirlpool) hold reserves within price ranges; reserves outside the active range are not available at the current price.",
        "FDV = price x total supply; it includes locked/unissued supply and is a mark-to-market figure, not realisable value.",
        "Only pools returned by the API (first page, up to 20) are covered; CEX order books are excluded.",
    ]
    if coverage_note:
        lim.append(coverage_note)
    missing = [k for k, v in (("L_exit_usd", L), ("fdv_usd", F)) if v is None]
    if missing or not F:
        return _unavailable(key, name, formula, "ratio (dimensionless, shown as %)", missing or ["fdv_usd>0"], inputs=inputs,
                            sources=list(sources), retrieved_at=list(retrieved_at), limitations=lim)
    v = L / F
    inputs["tvl_to_fdv_conventional"] = (T / F) if T is not None else None
    return Metric(key, name, formula, "ratio (dimensionless, shown as %)", v, OK, inputs, list(sources), list(retrieved_at), "medium",
                  f"On-chain pools hold counter-assets worth {v:.2%} of fully diluted value. "
                  "Lower values mean the valuation rests on a thinner on-chain exit; it is a structural indicator, not a verdict.", lim)


# --------------------------------------------------------------------- 2
def volume_to_liquidity(volume_24h_usd, tvl_usd, *, sources=(), retrieved_at=()) -> Metric:
    key, name = "volume_to_liquidity", "24h volume-to-liquidity (turnover)"
    formula = "V_24h / TVL, both summed over the same core pools (hard-quote, plausible, non-empty)"
    V, T = num(volume_24h_usd), num(tvl_usd)
    inputs = {"volume_24h_usd": V, "pool_tvl_usd": T}
    lim = [
        "Volume includes bot, arbitrage and possible wash trading; GeckoTerminal does not label wash volume in this field.",
        "A single 24h window is noisy; launch days and news events dominate.",
        "TVL counts both sides of each pool (token side + quote side).",
    ]
    missing = [k for k, v in inputs.items() if v is None]
    if missing or T is None or T < MIN_LIQUIDITY_USD:
        return _unavailable(key, name, formula, "1/day", missing or [f"pool liquidity >= ${MIN_LIQUIDITY_USD:.0f} (effectively empty pools)"],
                            inputs=inputs, sources=list(sources),
                            retrieved_at=list(retrieved_at), limitations=lim)
    v = V / T
    note = ("Very high turnover (>10x/day) is typical of launch-phase speculation or automated/wash trading, "
            "and means pool composition can change quickly." if v > 10 else
            "Turnover within a range commonly seen for actively traded pools." if v >= 0.1 else
            "Low turnover: reserves exist but are rarely traded; quoted prices may be stale between trades.")
    return Metric(key, name, formula, "1/day (times liquidity traded per day)", v, OK, inputs, list(sources), list(retrieved_at),
                  "medium", f"Pools traded {v:.2f}x their liquidity in 24h. {note}", lim)


# --------------------------------------------------------------------- 3
def pool_concentration(pools: list[dict], *, page_full: bool, sources=(), retrieved_at=()) -> Metric:
    """pools: [{'address','dex','tvl_usd'}]."""
    key, name = "largest_pool_share", "Largest-pool liquidity concentration"
    formula = "max_i(TVL_i) / sum_i(TVL_i) over core pools (hard-quote, plausible, non-empty); also HHI = sum_i s_i^2 and N_eff = 1/HHI"
    tvls = [(p.get("address"), p.get("dex"), num(p.get("tvl_usd"))) for p in pools]
    tvls = [t for t in tvls if t[2] is not None and t[2] >= MIN_LIQUIDITY_USD]
    lim = ["Shares use pool TVL (both sides) of core pools; pools quoted in other long-tail tokens are excluded to avoid cross-token double counting.",
           "Pool list is the API's first page (<=20 pools, ranked by liquidity and volume)." + (
               " The page was full, so additional small pools may exist (shares of the top pool are then slight overestimates)." if page_full else "")]
    if not tvls:
        return _unavailable(key, name, formula, "share (0-1)", ["pool TVLs"], sources=list(sources),
                            retrieved_at=list(retrieved_at), limitations=lim)
    total = sum(t[2] for t in tvls)
    shares = sorted(((a, d, t / total) for a, d, t in tvls), key=lambda x: -x[2])
    hhi = sum(s * s for _, _, s in shares)
    top = shares[0]
    inputs = {"n_pools_with_tvl": len(shares), "total_tvl_usd": total, "largest_pool": top[0], "largest_pool_dex": top[1],
              "largest_pool_tvl_usd": top[2] * total, "hhi": hhi, "effective_pool_count": 1 / hhi,
              "top_shares": [{"pool": a, "dex": d, "share": s} for a, d, s in shares[:5]]}
    return Metric(key, name, formula, "share (0-1)", top[2], OK if not page_full else PARTIAL, inputs, list(sources),
                  list(retrieved_at), "high" if not page_full else "medium",
                  f"The largest pool ({top[1]}) holds {top[2]:.1%} of covered liquidity; effective pool count {1 / hhi:.2f}. "
                  "If that pool's liquidity providers withdraw, most on-chain depth disappears with it.", lim)


# --------------------------------------------------------------------- 4
def top10_concentration(*, cg_distribution_top10=None, cg_holders: list[dict] | None = None,
                        pool_addresses: set[str] = frozenset(), known_programs: dict | None = None,
                        rpc_owner_shares: list[dict] | None = None, sources=(), retrieved_at=()) -> Metric:
    key, name = "top10_holder_share", "Top-10 holder concentration"
    formula = ("share_top10 = sum of the 10 largest holders' balances / total supply; reported (a) as provided by CoinGecko, "
               "(b) recomputed from top_holders, and (c) excluding holders identified as liquidity-pool accounts")
    known_programs = known_programs or {}
    lim = [
        "CoinGecko holder data is labelled Beta by the provider.",
        "A holder address may be an exchange, custodian, vesting or bridge contract representing many people; it may also be one of several wallets controlled by the same entity.",
        "Pool-account identification is heuristic (address matches a pool returned by the API or a known AMM authority).",
        "Burned or locked tokens may still count in total supply.",
    ]
    d10 = num(cg_distribution_top10)
    raw10 = ex_pool10 = None
    excluded = []
    if cg_holders:
        hs = sorted(cg_holders, key=lambda h: num(h.get("rank")) or 1e9)
        raw10 = sum(num(h.get("percentage")) or 0 for h in hs[:10])
        non_pool = []
        for h in hs:
            addr = h.get("address")
            label = h.get("label") if h.get("label") not in (None, "None") else None
            if addr in pool_addresses or addr in known_programs:
                excluded.append({"address": addr, "reason": known_programs.get(addr, "liquidity pool"), "percentage": num(h.get("percentage"))})
            else:
                non_pool.append(h)
        ex_pool10 = sum(num(h.get("percentage")) or 0 for h in non_pool[:10]) if len(non_pool) >= 10 else None
    inputs = {"cg_distribution_top10_pct": d10, "recomputed_top10_pct": raw10, "top10_ex_pool_pct": ex_pool10,
              "excluded_pool_accounts": excluded, "rpc_top_owner_shares": rpc_owner_shares}
    value = ex_pool10 if ex_pool10 is not None else (raw10 if raw10 is not None else d10)
    if value is None:
        return _unavailable(key, name, formula, "% of total supply", ["holder data"], inputs=inputs, sources=list(sources),
                            retrieved_at=list(retrieved_at), limitations=lim)
    conf = "medium" if (raw10 is not None and d10 is not None and abs(raw10 - d10) < 2.0) else "low"
    basis = "excluding identified pool accounts" if ex_pool10 is not None else "raw"
    return Metric(key, name, formula, "% of total supply", value, OK, inputs, list(sources), list(retrieved_at), conf,
                  f"The ten largest non-pool holders control {value:.2f}% of supply ({basis}). "
                  "Concentration indicates how much supply a few addresses could sell; it does not show intent.", lim)


# --------------------------------------------------------------------- 5
def consecutive_returns(ohlcv: list[list], *, now_ts: float, step: int = 86400):
    """Log returns between consecutive *complete* candles exactly ``step`` seconds apart."""
    rows = []
    for r in ohlcv or []:
        ts, c = num(r[0]), (num(r[4]) if len(r) > 4 else None)
        if ts is not None and c is not None and c > 0:
            rows.append((int(ts), c))
    rows.sort()
    complete = [(t, c) for t, c in rows if t + step <= now_ts]   # drop the in-progress candle
    rets, gaps = [], 0
    for (t0, c0), (t1, c1) in zip(complete, complete[1:]):
        if t1 - t0 == step:
            rets.append(math.log(c1 / c0))
        else:
            gaps += 1
    return rows, complete, rets, gaps


def return_volatility(ohlcv: list[list], *, now_ts: float, step: int = 86400, min_ok: int = 20, min_partial: int = 7,
                      series_label: str = "token daily OHLCV", sources=(), retrieved_at=()) -> Metric:
    """ohlcv rows: [ts, o, h, l, c, v] (any order). ``step``: candle length in seconds."""
    key, name = "volatility_daily_logret", "Historical return volatility"
    periods_per_year = int(round(365 * 86400 / step))
    res = "day" if step == 86400 else f"{step // 3600}h" if step % 3600 == 0 else f"{step}s"
    formula = (f"r_t = ln(C_t / C_(t-1)) for consecutive complete {res} candles; sigma = stdev(r, ddof=1); "
               f"sigma_ann = sigma * sqrt({periods_per_year})")
    lim = [f"Series: {series_label}; thin pools produce noisy closes.",
           "Periods without trades are absent; returns are only computed between consecutive candles.",
           "Volatility is backward-looking and says nothing about future price direction.",
           f"Crypto trades continuously; annualisation uses sqrt({periods_per_year})."]
    if step != 86400:
        lim.append("Intraday resolution: annualised figures are not directly comparable with daily-based figures "
                   "(microstructure noise and short windows inflate them).")
    rows, complete, rets, gaps = consecutive_returns(ohlcv, now_ts=now_ts, step=step)
    n = len(rets)
    inputs = {"series": series_label, "resolution": res, "candles": len(rows), "complete_candles": len(complete),
              "returns_used": n, "gaps_skipped": gaps,
              "first_candle": complete[0][0] if complete else None, "last_candle": complete[-1][0] if complete else None}
    if n < min_partial:
        return _unavailable(key, name, formula, "annualised stdev of log returns", [f">= {min_partial} daily returns (have {n})"],
                            inputs=inputs, sources=list(sources), retrieved_at=list(retrieved_at), limitations=lim)
    mean = sum(rets) / n
    sd = math.sqrt(sum((x - mean) ** 2 for x in rets) / (n - 1))
    peak, mdd = complete[0][1], 0.0
    for _, c in complete:
        peak = max(peak, c)
        mdd = min(mdd, c / peak - 1)
    inputs.update({"sigma_per_period": sd, "sigma_daily": sd if step == 86400 else sd * math.sqrt(86400 / step), "mean_logret_per_period": mean, "max_drawdown_in_window": mdd,
                   "max_abs_daily_logret": max(abs(x) for x in rets)})
    ann = sd * math.sqrt(periods_per_year)
    status, conf = (OK, "high") if n >= min_ok else (PARTIAL, "low")
    if step != 86400:
        conf = "low"
    return Metric(key, name, formula, f"annualised stdev of {res} log returns (1.0 = 100%)", ann, status, inputs, list(sources),
                  list(retrieved_at), conf,
                  f"{res} log-return stdev {sd:.2%} (annualised {ann:.0%}) over {n} returns from {series_label}; "
                  f"max drawdown in window {mdd:.0%}.", lim)


# ----------------------------------------------------------------- 6 / 7
def authority_status(kind: str, *, rpc_exists: bool | None, rpc_value, cg_value, rpc_slot=None, sources=(), retrieved_at=()) -> Metric:
    key, name = f"{kind}_authority", f"{kind.capitalize()} authority status"
    formula = f"{kind}Authority field of the on-chain mint account (getAccountInfo, jsonParsed, finalized commitment); cross-checked with CoinGecko token info"
    lim = ["A revoked authority cannot be restored, but an active authority may be a multisig or DAO-controlled program.",
           "Token-2022 extensions (e.g. permanent delegate, transfer hook, pausable) can create equivalent powers; see token_program_extensions."]
    cg_norm = None
    if cg_value not in (None, "None", ""):
        cg_norm = "revoked" if str(cg_value).lower() in ("no", "false", "none") else "active"
    if not rpc_exists:
        inputs = {"rpc_value": None, "coingecko_value": cg_value}
        if cg_norm is None:
            return _unavailable(key, name, formula, "categorical", ["on-chain mint account"], inputs=inputs, sources=list(sources),
                                retrieved_at=list(retrieved_at), limitations=lim)
        return Metric(key, name, formula, "categorical", cg_norm, PARTIAL, inputs, list(sources), list(retrieved_at), "low",
                      f"On-chain verification unavailable; CoinGecko reports {kind} authority as '{cg_value}'.", lim)
    rpc_norm = "active" if rpc_value else "revoked"
    agree = None if cg_norm is None else (cg_norm == rpc_norm)
    inputs = {"rpc_value": rpc_value, "rpc_slot": rpc_slot, "coingecko_value": cg_value, "sources_agree": agree}
    active_txt = {"mint": "new supply can be minted, diluting holders",
                  "freeze": "token accounts can be frozen, blocking transfers or sales"}[kind]
    revoked_txt = {"mint": "no further supply can be minted through a mint authority",
                   "freeze": "no token account can be frozen through a freeze authority"}[kind]
    interp = (f"Active: authority {rpc_value} can still act ({active_txt})." if rpc_norm == "active"
              else f"Revoked on-chain (null): {revoked_txt}.")
    if agree is False:
        interp += " CoinGecko's field disagrees with the on-chain value; the on-chain value is authoritative."
    return Metric(key, name, formula, "categorical", rpc_norm, OK, inputs, list(sources), list(retrieved_at),
                  "high" if agree is not False else "medium", interp, lim)


# --------------------------------------------------------------------- 8
def data_completeness(fields: dict[str, object]) -> Metric:
    present = {k: v is not None for k, v in fields.items()}
    n, k = len(present), sum(present.values())
    return Metric("data_completeness", "Data completeness", "C = available required fields / required fields", "share (0-1)",
                  k / n if n else None, OK if n else UNAVAILABLE, {"fields": present, "available": k, "required": n},
                  confidence="high",
                  interpretation=f"{k} of {n} required inputs were available.",
                  limitations=["Completeness measures presence, not correctness; values may still be stale or estimated."])


# --------------------------------------------------------------------- 9
def data_freshness(timestamps: dict[str, float | None], *, now_ts: float) -> Metric:
    ages = {k: (now_ts - v if v is not None else None) for k, v in timestamps.items()}
    known = {k: a for k, a in ages.items() if a is not None}
    if not known:
        return _unavailable("data_freshness", "Data freshness", "age_i = t_report - t_i", "seconds", ["timestamps"])
    worst_key = max(known, key=known.get)
    worst = known[worst_key]
    grade = "fresh (<1h)" if worst < 3600 else "acceptable (<24h)" if worst < 86400 else "stale (>=24h)"
    return Metric("data_freshness", "Data freshness", "age_i = t_report - t_i; reported max_i age_i", "seconds", worst,
                  OK if len(known) == len(ages) else PARTIAL, {"ages_seconds": ages, "oldest_component": worst_key, "grade": grade},
                  confidence="high",
                  interpretation=f"Oldest component '{worst_key}' is {worst / 3600:.1f}h old: {grade}.",
                  limitations=["Provider-side caching means a recent retrieval time does not guarantee a recent observation; "
                               "provider observation times are used where the API exposes them."])
