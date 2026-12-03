"""Live API capability probe: records status, availability and fields per endpoint.

Stores only structural facts (HTTP status, which documented fields were present,
counts), never raw payloads or headers. Each probe is one request attempt
(counted in the shared ledger).
"""

from __future__ import annotations

from .budget import BudgetExceeded
from .coingecko import ApiError, CoinGeckoClient
from .credentials import SecretStr


def _fields(obj, path):
    cur = obj
    for p in path:
        if isinstance(cur, list):
            cur = cur[0] if cur else None
        if not isinstance(cur, dict):
            return None
        cur = cur.get(p)
    return cur


def run_probes(session, sample_mint: str, mints: list[str], pool_addrs: list[str]) -> list[dict]:
    cg = session.cg
    probes = [
        ("Token holders chart", "holder-count history", lambda: cg.onchain_holders_chart(sample_mint, "30"),
         [("data", "attributes", "token_holders_list")]),
        ("Top traders", "PnL-ranked traders for a token", lambda: cg.top_traders(sample_mint, 10),
         [("data", "attributes", "traders")]),
        ("Token trades", "recent swaps (last 24h)", lambda: cg.token_trades(sample_mint),
         [("data",)]),
        ("Simple token price (multi)", "batched price/mcap/volume/reserve", lambda: cg.onchain_simple_price(mints),
         [("data", "attributes", "token_prices"), ("data", "attributes", "total_reserve_in_usd")]),
        ("Pools multi + composition", "batched pool reserves incl. per-side balances",
         lambda: cg.onchain_pools_multi(pool_addrs), [("data", "attributes", "base_token_balance"), ("data", "attributes", "quote_token_liquidity_usd")]),
        ("Trending pools (Solana)", "discovery", lambda: cg.trending_pools("24h"), [("data",)]),
        ("New pools (Solana)", "discovery (<48h)", lambda: cg.new_pools(), [("data",)]),
        ("Coin by contract (BONK)", "CEX+DEX aggregated coin data via Solana contract", lambda: cg.coin_by_contract(mints[-1]),
         [("id",), ("market_data", "current_price", "usd"), ("market_data", "fully_diluted_valuation", "usd")]),
        ("Coin market chart 90d (bonk)", "aggregated historical price/volume/mcap", lambda: cg.coin_market_chart("bonk", 90),
         [("prices",), ("total_volumes",), ("market_caps",)]),
        ("Token info: non-token address", "invalid-token handling (valid base58, not a mint)",
         lambda: cg.onchain_token_info("11111111111111111111111111111111"), [("data",)]),
    ]
    out = []
    for name, purpose, fn, paths in probes:
        rec = {"endpoint_name": name, "purpose": purpose, "auth": "x-cg-pro-api-key header"}
        try:
            r = fn()
            rec.update(endpoint=r.endpoint.split("?")[0], http_status=r.status, from_cache=r.from_cache, retrieved_at=r.fetched_at)
            present = {"/".join(p): _fields(r.data, p) is not None for p in paths}
            rec["fields_present"] = present
            d = r.data.get("data") if isinstance(r.data, dict) else None
            rec["records"] = len(d) if isinstance(d, list) else len(_fields(r.data, paths[0]) or []) if isinstance(_fields(r.data, paths[0]), list) else None
            rec["available"] = all(present.values())
        except ApiError as e:
            rec.update(endpoint=e.endpoint.split("?")[0], http_status=e.status, error_code=e.error_code, error=e.message[:120], available=False)
        except BudgetExceeded as e:
            rec.update(http_status="not attempted", error=str(e), available=None)
        out.append(rec)

    # Authentication failure handling: a deliberately invalid key (not the real key).
    bad = CoinGeckoClient(SecretStr("invalid-probe-key-000000000000000"), session.budget, transport=cg.transport, max_retries=0)
    rec = {"endpoint_name": "Ping with invalid key", "purpose": "authentication failure handling", "auth": "invalid key"}
    try:
        r = bad.get("/onchain/networks/solana/tokens/" + sample_mint + "/info", use_cache=False)
        rec.update(endpoint="/onchain/.../info", http_status=r.status, available=True)
    except ApiError as e:
        rec.update(endpoint="/onchain/.../info", http_status=e.status, error_code=e.error_code, error=e.message[:120], available=False)
    except BudgetExceeded as e:
        rec.update(http_status="not attempted", error=str(e))
    out.append(rec)

    # Usage counter after the run (to cross-check provider credit accounting against the local ledger).
    try:
        r = cg.key_usage()
        rec = {"endpoint_name": "API usage (/key)", "purpose": "plan, rate limit, credits", "endpoint": "/key",
               "http_status": r.status, "available": True,
               "plan_reported": r.data.get("plan"), "rate_limit_request_per_minute": r.data.get("rate_limit_request_per_minute"),
               "monthly_call_credit": r.data.get("monthly_call_credit"),
               "current_total_monthly_calls": r.data.get("current_total_monthly_calls")}
    except (ApiError, BudgetExceeded) as e:
        rec = {"endpoint_name": "API usage (/key)", "error": str(e)}
    out.append(rec)
    return out
