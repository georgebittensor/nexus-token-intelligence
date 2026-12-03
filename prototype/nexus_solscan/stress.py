"""Liquidity stress scenarios ("Exit Door" model).

Model: each covered pool paired with a hard quote asset is represented as a
constant-product (x*y=k) pool with *symmetric virtual reserves*
y_i = TVL_i / 2 (USD of quote) and x_i = y_i / P (tokens). For CPMM pools at a
common price, fee-free optimal routing across pools is mathematically
equivalent to trading against one merged pool with X = sum x_i, Y = sum y_i.

Selling s USD worth of tokens (dx = s / P) into the merged pool:
    realised USD   = Y * dx / (X + dx)
    exit efficiency = X / (X + dx)                 (realised / mark value)
    price after    = P * (X / (X + dx))^2         => impact = 1 - (1 + s/Y)^-2
Sell size for a price drop d:
    s(d) = Y * (1/sqrt(1 - d) - 1)

Caveats (always surfaced in output): fees ignored; no arbitrage refill;
no CEX/order-book venues; concentrated-liquidity pools are approximated by
their CPMM equivalent (they can be deeper near the price and shallower once
ranges are exhausted); this is a scenario, not a forecast.
"""

from __future__ import annotations

import math

DROPS = (0.02, 0.10, 0.25, 0.50)
MIN_RESERVE_USD = 1.0  # pools with less counter-asset than this are treated as empty
SELL_SIZES_USD = (1_000, 10_000, 100_000)
# Classification uses the DEX display name returned by the API (include=dex).
CONCENTRATED_HINTS = ("clmm", "dlmm", "whirlpool", "orca", "v3", "concentrated", "invariant", "lifinity")
CPMM_HINTS = ("pumpswap", "pump.fun", "cpmm", "amm v4", "damm", "fluxbeam", "raydium (legacy)")

ASSUMPTIONS = [
    "Pools are modelled as constant-product AMMs; y_i = counter-asset reserve (on-chain vault balance or CoinGecko composition where available, else TVL/2).",
    "Fee-free, optimally routed across covered pools at a common price; no arbitrage refill during the sale.",
    "Only pools paired with hard quote assets (SOL, USDC, USDT, LSTs) count; CEX liquidity excluded.",
    "Concentrated-liquidity pools are approximated by their CPMM equivalent.",
    "Instantaneous scenario, not a forecast; it does not predict that anyone will sell.",
]


def is_concentrated(dex_name: str | None) -> bool:
    """True for concentrated-liquidity designs (CLMM, DLMM, Whirlpool, v3); unknown names default to False."""
    d = (dex_name or "").lower()
    if any(h in d for h in CPMM_HINTS):
        return False
    return any(h in d for h in CONCENTRATED_HINTS)


def impact_of_sale(sale_usd: float, Y: float) -> float:
    return 1 - (1 + sale_usd / Y) ** -2


def size_for_drop(drop: float, Y: float) -> float:
    return Y * (1 / math.sqrt(1 - drop) - 1)


def sell_tokens(dx: float, X: float, Y: float) -> dict:
    realised = Y * dx / (X + dx)
    eff = X / (X + dx)
    return {"tokens_sold": dx, "realised_usd": realised, "exit_efficiency": eff, "price_impact": 1 - eff * eff}


def depth_table(Y: float) -> dict:
    return {
        "sell_usd_to_move_price": {f"-{int(d * 100)}%": size_for_drop(d, Y) for d in DROPS},
        "impact_of_sell_usd": {f"${s:,}": impact_of_sale(s, Y) for s in SELL_SIZES_USD},
    }


def run_scenarios(pools: list[dict], price_usd: float | None, holders: list[dict] | None = None,
                  fdv_usd: float | None = None) -> dict:
    """pools: [{'address','dex','tvl_usd','hard_quote':bool}], holders: [{'address','amount'(tokens)}] non-pool, ranked."""
    if not price_usd or price_usd <= 0:
        return {"status": "unavailable", "reason": "token price unavailable", "assumptions": ASSUMPTIONS}
    def y_of(p):  # counter-side (exit) USD: on-chain/composition when known, else symmetric TVL/2
        return p["exit_usd"] if p.get("exit_usd") is not None else ((p.get("tvl_usd") or 0) / 2)
    hp = [p for p in pools if p.get("hard_quote") and y_of(p) >= MIN_RESERVE_USD]
    if not hp:
        return {"status": "unavailable", "reason": "no pools paired with hard quote assets hold counter-asset reserves",
                "assumptions": ASSUMPTIONS}
    ys = sorted(((y_of(p), p) for p in hp), key=lambda t: -t[0])
    Y = sum(y for y, _ in ys)
    X = Y / price_usd
    conc_share = sum(y for y, p in ys if (p["concentrated"] if "concentrated" in p else is_concentrated(p.get("dex_name") or p.get("dex")))) / Y
    largest_y, largest = ys[0]
    out = {
        "status": "ok",
        "model": "merged CPMM-equivalent",
        "assumptions": ASSUMPTIONS,
        "inputs": {"Y_quote_usd": Y, "X_tokens": X, "price_usd": price_usd, "pools_used": len(ys),
                   "concentrated_liquidity_share": conc_share},
        "baseline": depth_table(Y),
        "largest_pool_withdrawn": None,
        "liquidity_halved": depth_table(Y / 2),
        "holder_exit": [],
        "confidence": "medium" if conc_share < 0.5 else "low",
    }
    if fdv_usd:
        out["baseline"]["sell_to_drop_10pct_as_share_of_fdv"] = size_for_drop(0.10, Y) / fdv_usd
    Y2 = Y - largest_y
    out["largest_pool_withdrawn"] = {
        "pool": largest.get("address"), "dex": largest.get("dex"), "removed_quote_usd": largest_y,
        "remaining_quote_usd": Y2, "depth_retained": Y2 / Y,
        **(depth_table(Y2) if Y2 > 0 else {"note": "no other hard-quote pools: on-chain exit would vanish"}),
    }
    if holders:
        cum = 0.0
        for i, h in enumerate(holders[:10], 1):
            amt = h.get("amount")
            if amt is None or amt <= 0:
                continue
            cum += amt
            if i in (1, 3, 10) or i == len(holders[:10]):
                r = sell_tokens(cum, X, Y)
                r.update({"top_n_non_pool_holders": i, "mark_value_usd": cum * price_usd})
                out["holder_exit"].append(r)
    return out
