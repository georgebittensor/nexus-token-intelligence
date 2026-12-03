"""Deterministic, documented long-tail token selection via the on-chain megafilter.

"Long tail" (working definition for this PoC): FDV between $100k and $100M,
excluding stablecoins, SOL/wSOL, liquid-staking tokens and other majors.
Tokens are drawn from liquidity bands so the sample spans deep to thin
liquidity. Within a band, pools are ranked by 24h volume (megafilter sort)
and the first eligible, not-yet-selected token wins. The rule is mechanical
so the sample can be re-drawn by anyone; it is NOT a recommendation.
"""

from __future__ import annotations

from dataclasses import dataclass

# Quote / major assets that are never "long-tail" candidates.
EXCLUDED_MINTS = {
    "So11111111111111111111111111111111111111112": "wSOL",
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v": "USDC",
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB": "USDT",
    "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "PYUSD",
    "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So": "mSOL",
    "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn": "JitoSOL",
    "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1": "bSOL",
    "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v": "JupSOL",
    "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm": "INF",
    "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN": "JUP",
    "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263": "BONK",
    # Bridged representations of majors native to other chains: their Solana
    # liquidity/FDV describe a bridge wrapper, not a long-tail Solana asset.
    "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS": "ZEC (bridged Zcash)",
}
EXCLUDED_SYMBOL_HINTS = ("USD", "SOL", "BTC", "ETH", "EUR")  # stable / wrapped / LST look-alikes
# Tokenized securities (issuer-controlled, redeemable: different fragility semantics) and
# bridged/wrapped assets are outside the long-tail *crypto* sample. They are reported
# separately as a supplementary category rather than silently dropped.
EXCLUDED_NAME_HINTS = {"xstock": "tokenized equity", "securities": "tokenized equity",
                       "wormhole": "bridged asset", "bridged": "bridged asset", "wrapped": "wrapped asset",
                       "tokenized": "tokenized asset"}


@dataclass(frozen=True)
class Band:
    key: str
    label: str
    filters: dict


BANDS = [
    Band("L1", "deep: pool reserve $1M-$5M, >=30d", {"reserve_in_usd_min": 1_000_000, "reserve_in_usd_max": 5_000_000, "pool_created_hour_min": 720, "h24_volume_usd_min": 10_000}),
    Band("L2", "moderate: $250k-$1M, >=30d", {"reserve_in_usd_min": 250_000, "reserve_in_usd_max": 1_000_000, "pool_created_hour_min": 720, "h24_volume_usd_min": 5_000}),
    Band("L3", "shallow: $50k-$250k, >=30d", {"reserve_in_usd_min": 50_000, "reserve_in_usd_max": 250_000, "pool_created_hour_min": 720, "h24_volume_usd_min": 2_000}),
    Band("L4", "thin: $10k-$50k, >=14d", {"reserve_in_usd_min": 10_000, "reserve_in_usd_max": 50_000, "pool_created_hour_min": 336, "h24_volume_usd_min": 1_000}),
    Band("L5", "young: <14d old, reserve >=$50k", {"reserve_in_usd_min": 50_000, "pool_created_hour_max": 336, "h24_volume_usd_min": 5_000}),
]
COMMON = {"fdv_usd_min": 100_000, "fdv_usd_max": 100_000_000, "sort": "h24_volume_usd_desc", "include": "base_token,quote_token,dex"}


def _strip(token_id: str | None) -> str | None:
    return token_id.split("_", 1)[1] if token_id and "_" in token_id else token_id


def _symbols(included: list[dict]) -> dict[str, str]:
    return {_strip(i.get("id")): (i.get("attributes") or {}).get("symbol", "") for i in included or [] if i.get("type") == "token"}


def _names(included: list[dict]) -> dict[str, str]:
    """Token name plus CoinGecko coin id (the id reveals bridged assets, e.g. 'wormhole-bridged-hype')."""
    out = {}
    for i in included or []:
        if i.get("type") == "token":
            a = i.get("attributes") or {}
            out[_strip(i.get("id"))] = f"{a.get('name', '')} [{a.get('coingecko_coin_id') or ''}]"
    return out


def exclusion_reason(mint: str, symbol: str, name: str) -> str | None:
    if mint in EXCLUDED_MINTS:
        return f"excluded major/quote/bridged asset ({EXCLUDED_MINTS[mint]})"
    for hint, why in EXCLUDED_NAME_HINTS.items():
        if hint in (name or "").lower():
            return why
    sym = (symbol or "").upper()
    if any(h in sym for h in EXCLUDED_SYMBOL_HINTS) and len(sym) <= 8:
        return "stablecoin/LST/wrapped look-alike symbol"
    return None


def candidate_from_pool(pool: dict, symbols: dict[str, str], names: dict[str, str] | None = None) -> dict | None:
    rel = pool.get("relationships", {})
    base = _strip(rel.get("base_token", {}).get("data", {}).get("id"))
    quote = _strip(rel.get("quote_token", {}).get("data", {}).get("id"))
    # the candidate is the side that is not a quote/major asset
    names = names or {}
    for mint, other in ((base, quote), (quote, base)):
        if not mint or exclusion_reason(mint, symbols.get(mint, ""), names.get(mint, "")):
            continue
        a = pool.get("attributes", {})
        return {
            "mint": mint, "symbol": symbols.get(mint) or "?", "name": names.get(mint), "seed_pool": a.get("address"),
            "seed_pool_name": a.get("name"), "seed_dex": rel.get("dex", {}).get("data", {}).get("id"),
            "seed_reserve_usd": a.get("reserve_in_usd"), "seed_fdv_usd": a.get("fdv_usd"),
            "seed_h24_volume_usd": (a.get("volume_usd") or {}).get("h24"), "pool_created_at": a.get("pool_created_at"),
        }
    return None


def select_from_band(response: dict, already: set[str]) -> tuple[dict | None, int]:
    """Return (first eligible candidate, number of pools inspected)."""
    syms, names = _symbols(response.get("included", [])), _names(response.get("included", []))
    for i, pool in enumerate(response.get("data", []) or [], 1):
        c = candidate_from_pool(pool, syms, names)
        if c and c["mint"] not in already:
            return c, i
    return None, len(response.get("data", []) or [])


def discover(cg, bands=BANDS) -> list[dict]:
    chosen: list[dict] = []
    seen: set[str] = set()
    for band in bands:
        res = cg.megafilter(**COMMON, **band.filters)
        cand, inspected = select_from_band(res.data or {}, seen)
        if cand:
            seen.add(cand["mint"])
            chosen.append({**cand, "band": band.key, "band_label": band.label, "pools_inspected": inspected,
                           "selected_via": res.endpoint, "retrieved_at": res.fetched_at})
        else:
            chosen.append({"band": band.key, "band_label": band.label, "mint": None, "note": "no eligible pool in band"})
    return chosen
