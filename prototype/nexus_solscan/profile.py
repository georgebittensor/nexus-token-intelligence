"""Fetch a raw evidence bundle for a token, then compute its fragility profile.

Two stages keep the analysis reproducible:
  1. ``fetch_bundle``  - network I/O only; stores raw responses + timestamps.
  2. ``compute_profile`` - a pure function of the bundle (no clock, no I/O).
Re-running ``compute_profile`` on the same bundle yields identical output.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict
from datetime import datetime, timezone

from . import METHODOLOGY_VERSION
from .budget import BudgetExceeded
from .coingecko import ApiError
from .metrics import (MIN_LIQUIDITY_USD, Metric, authority_status, consecutive_returns, data_completeness, data_freshness, liquidity_to_fdv,
                      num, pool_concentration, return_volatility, top10_concentration, volume_to_liquidity)
from .solana_rpc import AMM_PROGRAMS, RISK_EXTENSIONS, RpcError, classify_owner
from .stress import is_concentrated, run_scenarios
from .validation import validate_solana_address

# Counter-assets treated as "hard" exit liquidity (deep, widely accepted).
HARD_QUOTES = {
    "So11111111111111111111111111111111111111112": "SOL",
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v": "USDC",
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB": "USDT",
    "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB": "USD1",
    "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "PYUSD",
    "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So": "mSOL",
    "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn": "JitoSOL",
    "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v": "JupSOL",
}
# Owners of AMM vaults that are not pool addresses themselves (heuristic exclusion list).
KNOWN_POOL_OWNERS = {
    "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1": "Raydium AMM v4 authority",
    "GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL": "Raydium CPMM authority",
}
POOL_LABEL_HINTS = ("raydium", "orca", "meteora", "pump", "pool", "whirlpool", "lifinity", "amm")


def _id(rel: dict | None) -> str | None:
    i = ((rel or {}).get("data") or {}).get("id")
    return i.split("_", 1)[1] if i and "_" in i else i


def _ts(iso: str | None) -> float | None:
    if not iso or iso == "None":
        return None
    try:
        return datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def short(addr: str | None) -> str | None:
    return f"{addr[:4]}…{addr[-4:]}" if addr and len(addr) > 12 else addr


# ============================================================== stage 1: I/O
def fetch_bundle(session, mint: str, *, verify_holders: int = 10, verify_pools: int = 3) -> dict:
    mint = validate_solana_address(mint)
    b: dict = {"schema": 1, "mint": mint, "cg": {}, "rpc": {}}

    def grab(name, fn):
        try:
            r = fn()
            b["cg"][name] = {"endpoint": r.endpoint, "status": r.status, "fetched_at": r.fetched_at,
                             "from_cache": r.from_cache, "data": r.data}
        except ApiError as e:
            b["cg"][name] = {"endpoint": e.endpoint, "status": e.status, "error": str(e), "data": None}
        except BudgetExceeded as e:
            b["cg"][name] = {"status": "budget_exceeded", "error": str(e), "data": None}

    grab("token", lambda: session.cg.onchain_token(mint))
    grab("info", lambda: session.cg.onchain_token_info(mint))
    grab("pools", lambda: session.cg.onchain_token_pools(mint))
    grab("top_holders", lambda: session.cg.onchain_top_holders(mint, 40))
    grab("ohlcv_day", lambda: session.cg.onchain_token_ohlcv(mint, "day", limit=90))

    try:
        b["rpc"]["mint"] = asdict(session.rpc.get_mint(mint))
    except RpcError as e:
        b["rpc"]["mint_error"] = str(e)

    # On-chain verification of (a) pool program types and (b) top-holder balances.
    pool_addrs = [p.get("attributes", {}).get("address") for p in ((b["cg"]["pools"].get("data") or {}).get("data") or [])]
    holders = ((((b["cg"]["top_holders"].get("data") or {}).get("data") or {}).get("attributes") or {}).get("holders") or [])
    holder_addrs = [h.get("address") for h in sorted(holders, key=lambda h: num(h.get("rank")) or 1e9)[:verify_holders]]
    addrs = [a for a in dict.fromkeys(pool_addrs + holder_addrs) if a]
    try:
        b["rpc"]["account_programs"] = session.rpc.account_programs(addrs) if addrs else {}
    except RpcError as e:
        b["rpc"]["account_programs_error"] = str(e)
    balances, errors = {}, {}
    for owner in holder_addrs:
        try:
            balances[owner] = session.rpc.owner_token_balance(owner, mint)
        except RpcError as e:
            errors[owner] = str(e)
    b["rpc"]["holder_balances"] = balances
    if errors:
        b["rpc"]["holder_balances_error"] = f"{len(errors)} owner lookups failed: " + "; ".join(sorted(set(errors.values())))[:200]

    # On-chain pool reserve verification: balances of token + counter-asset held by the
    # pool account itself (works where vaults are owned by the pool account: PumpSwap,
    # Whirlpool, DLMM, CLMM; not for designs with a shared vault authority).
    pools_now = parse_pools(b)[0]
    hard = sorted([p for p in pools_now if p["hard_quote"] and p["tvl_usd"]], key=lambda p: -p["tvl_usd"])
    vaults = {}
    for p in hard[:verify_pools]:
        try:
            tok_bal = session.rpc.owner_token_balance(p["address"], mint)
            ctr_bal = session.rpc.owner_token_balance(p["address"], p["counter_asset"])
            vaults[p["address"]] = {"token": tok_bal, "counter": ctr_bal}
        except RpcError as e:
            vaults[p["address"]] = {"error": str(e)}
    b["rpc"]["pool_vaults"] = vaults

    # Volatility series fallback chain (only spends requests when the default series is too short).
    now = datetime.now(timezone.utc).timestamp()
    ohl = (((b["cg"]["ohlcv_day"].get("data") or {}).get("data") or {}).get("attributes") or {}).get("ohlcv_list") or []
    if len(consecutive_returns(ohl, now_ts=now)[2]) < 20 and hard:
        grab("pool_ohlcv_day", lambda: session.cg.onchain_pool_ohlcv(hard[0]["address"], "day", limit=90))
        pohl = (((b["cg"]["pool_ohlcv_day"].get("data") or {}).get("data") or {}).get("attributes") or {}).get("ohlcv_list") or []
        if max(len(consecutive_returns(ohl, now_ts=now)[2]), len(consecutive_returns(pohl, now_ts=now)[2])) < 7:
            grab("ohlcv_hour", lambda: session.cg.onchain_token_ohlcv(mint, "hour", limit=168))
    b["assembled_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    return b


# ===================================================== stage 2: pure compute
def _cg(b, name):
    e = b["cg"].get(name) or {}
    return e.get("data"), e.get("endpoint"), e.get("fetched_at")


def parse_pools(b: dict) -> tuple[list[dict], bool, dict]:
    mint = b["mint"]
    data, _, _ = _cg(b, "pools")
    tok, _, _ = _cg(b, "token")
    dex_names = {i.get("id"): (i.get("attributes") or {}).get("name") for i in (data or {}).get("included", []) if i.get("type") == "dex"}
    comp = {}
    for inc in (tok or {}).get("included", []) or []:
        a = inc.get("attributes") or {}
        base, quote = _id(inc.get("relationships", {}).get("base_token")), _id(inc.get("relationships", {}).get("quote_token"))
        if base == mint:
            comp[a.get("address")] = {"token_side_usd": num(a.get("base_token_liquidity_usd")), "counter_side_usd": num(a.get("quote_token_liquidity_usd")),
                                      "token_balance": num(a.get("base_token_balance"))}
        elif quote == mint:
            comp[a.get("address")] = {"token_side_usd": num(a.get("quote_token_liquidity_usd")), "counter_side_usd": num(a.get("base_token_liquidity_usd")),
                                      "token_balance": num(a.get("quote_token_balance"))}
    programs = b["rpc"].get("account_programs") or {}
    pools = []
    for p in (data or {}).get("data", []) or []:
        a, rel = p.get("attributes") or {}, p.get("relationships") or {}
        base, quote = _id(rel.get("base_token")), _id(rel.get("quote_token"))
        counter = quote if base == mint else base
        dex = _id(rel.get("dex"))
        prog = programs.get(a.get("address"))
        if prog in AMM_PROGRAMS:
            program_name, design = AMM_PROGRAMS[prog]
            design_source = "on-chain program id"
        else:
            program_name = None
            design = "concentrated" if is_concentrated(dex_names.get(dex, dex)) else "cpmm-or-unknown"
            design_source = "inferred from DEX name (program not in registry)" if prog else "inferred from DEX name (no RPC data)"
        pools.append({
            "address": a.get("address"), "name": a.get("name"), "dex": dex, "dex_name": dex_names.get(dex, dex),
            "tvl_usd": num(a.get("reserve_in_usd")), "volume_24h_usd": num((a.get("volume_usd") or {}).get("h24")),
            "counter_asset": counter, "counter_symbol": HARD_QUOTES.get(counter),
            "hard_quote": counter in HARD_QUOTES, "design": design, "design_source": design_source,
            "program": program_name, "concentrated": design == "concentrated",
            "composition": comp.get(a.get("address")),
            "token_price_usd": num(a.get("base_token_price_usd") if base == mint else a.get("quote_token_price_usd")),
            "counter_price_usd": num(a.get("quote_token_price_usd") if base == mint else a.get("base_token_price_usd")),
        })
    vaults = b["rpc"].get("pool_vaults") or {}
    for p in pools:
        v = vaults.get(p["address"]) or {}
        p["onchain"] = None
        if "token" in v and "counter" in v and (v["token"]["token_accounts"] or v["counter"]["token_accounts"]):
            tp, cp = p["token_price_usd"], p["counter_price_usd"]
            if tp is not None and cp is not None:
                tok_usd, ctr_usd = v["token"]["amount"] * tp, v["counter"]["amount"] * cp
                reported = p["tvl_usd"] or 0.0
                total = tok_usd + ctr_usd
                p["onchain"] = {"token_amount": v["token"]["amount"], "counter_amount": v["counter"]["amount"],
                                "token_side_usd": tok_usd, "counter_side_usd": ctr_usd, "value_usd": total,
                                "slot": v["token"].get("slot"), "fetched_at": v["token"].get("fetched_at"),
                                "reported_tvl_usd": reported,
                                "deviation": (total - reported) / reported if reported else None}
        elif v.get("error"):
            p["onchain"] = {"error": v["error"]}
        # Best available counter-side (exit) value, in order of authority:
        oc = p["onchain"] if p["onchain"] and "value_usd" in p["onchain"] else None
        p["effective_tvl_usd"] = oc["value_usd"] if oc else p["tvl_usd"]
        if oc:
            p["exit_usd"], p["exit_basis"] = oc["counter_side_usd"], "on-chain vault balance"
            p["reserve_conflict"] = oc["deviation"] is not None and abs(oc["deviation"]) > 0.5
        elif p["composition"] and p["composition"].get("counter_side_usd") is not None:
            p["exit_usd"], p["exit_basis"], p["reserve_conflict"] = p["composition"]["counter_side_usd"], "CoinGecko composition", False
            if p["tvl_usd"]:
                implied = (p["composition"].get("token_side_usd") or 0) + p["composition"]["counter_side_usd"]
                p["reserve_conflict"] = abs(implied - p["tvl_usd"]) / p["tvl_usd"] > 0.5
        elif p["tvl_usd"] is not None:
            p["exit_usd"], p["exit_basis"], p["reserve_conflict"] = p["tvl_usd"] / 2, "estimated TVL/2", False
        else:
            p["exit_usd"], p["exit_basis"], p["reserve_conflict"] = None, "unavailable", False
    page_full = len(pools) >= 20
    return pools, page_full, comp


def compute_profile(b: dict) -> dict:
    mint = b["mint"]
    as_of = _ts(b.get("assembled_at"))
    tok, tok_ep, tok_t = _cg(b, "token")
    info, info_ep, info_t = _cg(b, "info")
    _, pools_ep, pools_t = _cg(b, "pools")
    hold, hold_ep, hold_t = _cg(b, "top_holders")
    ohl, ohl_ep, ohl_t = _cg(b, "ohlcv_day")
    ta = ((tok or {}).get("data") or {}).get("attributes") or {}
    ia = ((info or {}).get("data") or {}).get("attributes") or {}
    rpc_mint = b["rpc"].get("mint") or {}

    price, fdv, mcap = num(ta.get("price_usd")), num(ta.get("fdv_usd")), num(ta.get("market_cap_usd"))
    cg_reserve, vol_token = num(ta.get("total_reserve_in_usd")), num((ta.get("volume_usd") or {}).get("h24"))
    pools, page_full, comp = parse_pools(b)
    # Core (exit-relevant) pool set: paired with a hard quote asset, plausible, and not empty.
    # Pools where this token is the quote for ANOTHER long-tail token count that token's side in
    # their TVL (double counting across tokens), so they are reported separately, not summed.
    for p in pools:
        p["implausible"] = bool(fdv and p["tvl_usd"] and p["tvl_usd"] > 2 * fdv)
        p["core"] = (p["hard_quote"] and not p["implausible"] and (p["effective_tvl_usd"] or 0) >= MIN_LIQUIDITY_USD)
    core = [p for p in pools if p["core"]]
    tvl_cov = sum(p["effective_tvl_usd"] for p in core) if pools else None
    tvl_reported = sum(p["tvl_usd"] for p in pools if p["tvl_usd"]) if pools else None
    tvl_soft = sum(p["effective_tvl_usd"] or 0 for p in pools if not p["hard_quote"] and not p["implausible"])
    vol_cov = sum(p["volume_24h_usd"] or 0 for p in core) if pools else None
    exit_liq, est_pools = None, 0
    if pools:
        exit_liq = 0.0
        for p in pools:
            if not p["hard_quote"] or p["exit_usd"] is None:
                continue
            exit_liq += p["exit_usd"]
            est_pools += p["exit_basis"] == "estimated TVL/2"
    conflicts = [p for p in pools if p.get("reserve_conflict")]
    verified = [p for p in pools if p.get("onchain") and "value_usd" in p["onchain"]]
    token_side_top = sum(c["token_side_usd"] for c in comp.values() if c.get("token_side_usd") is not None) if comp else None

    pool_addrs = {p["address"] for p in pools} | set(comp)
    metrics: list[Metric] = []
    metrics.append(liquidity_to_fdv(exit_liq, tvl_cov, fdv, sources=[tok_ep, pools_ep], retrieved_at=[tok_t, pools_t],
                                    coverage_note=" ".join(x for x in (
                                        f"Counter-side value estimated as TVL/2 for {est_pools} pool(s) without composition or on-chain data." if est_pools else "",
                                        f"{len(conflicts)} pool(s) have reported reserves inconsistent (>50%) with composition/on-chain balances; "
                                        "on-chain/composition values were used." if conflicts else "") if x)))
    if conflicts:
        metrics[-1].confidence = "low"
    metrics.append(volume_to_liquidity(vol_cov, tvl_cov, sources=[pools_ep], retrieved_at=[pools_t]))
    metrics.append(pool_concentration([{"address": p["address"], "dex": p["dex"], "tvl_usd": p["effective_tvl_usd"]} for p in core],
                                      page_full=page_full, sources=[pools_ep], retrieved_at=[pools_t]))

    # --- holders: CoinGecko + on-chain owner aggregation
    holders = (((hold or {}).get("data") or {}).get("attributes") or {}).get("holders")
    known = dict(KNOWN_POOL_OWNERS)
    for h in holders or []:
        lab = str(h.get("label") or "")
        if lab and lab != "None" and any(k in lab.lower() for k in POOL_LABEL_HINTS):
            known[h.get("address")] = f"labelled '{lab}'"
    programs = b["rpc"].get("account_programs") or {}
    for addr, prog in programs.items():           # holder that IS an AMM pool account (vault owner)
        if prog in AMM_PROGRAMS:
            known.setdefault(addr, f"AMM pool account ({AMM_PROGRAMS[prog][0]}, verified on-chain)")
    supply = None
    if rpc_mint.get("supply_raw") is not None and rpc_mint.get("decimals") is not None:
        supply = rpc_mint["supply_raw"] / 10 ** rpc_mint["decimals"]
    verification = None
    hb = b["rpc"].get("holder_balances") or {}
    if hb:
        verification = []
        for h in sorted(holders or [], key=lambda h: num(h.get("rank")) or 1e9):
            v = hb.get(h.get("address"))
            if not v:
                continue
            cg_amt, rpc_amt = num(h.get("amount")), v["amount"]
            is_pool = h.get("address") in pool_addrs or h.get("address") in known
            verification.append({
                "rank": int(num(h.get("rank")) or 0),
                "owner": h.get("address") if is_pool else short(h.get("address")),
                "owner_kind": classify_owner(programs.get(h.get("address"))) if h.get("address") in programs else "unknown",
                "token_accounts": v["token_accounts"], "cg_amount": cg_amt, "onchain_amount": rpc_amt,
                "onchain_pct_of_supply": (100 * rpc_amt / supply) if supply else None,
                "relative_diff": (abs(rpc_amt - cg_amt) / cg_amt) if cg_amt else None,
                "is_liquidity_pool": is_pool,
            })
    hb_times = [v.get("fetched_at") for v in hb.values() if v.get("fetched_at")]
    metrics.append(top10_concentration(cg_distribution_top10=((ia.get("holders") or {}).get("distribution_percentage") or {}).get("top_10"),
                                       cg_holders=holders, pool_addresses=pool_addrs, known_programs=known,
                                       rpc_owner_shares=verification,
                                       sources=[hold_ep, info_ep, "solana-rpc:getTokenAccountsByOwner(mint filter) per owner + getMultipleAccounts"],
                                       retrieved_at=[hold_t, info_t, max(hb_times) if hb_times else None]))

    # Volatility: choose the best available series (daily token > daily largest pool > hourly token).
    def _series(name):
        d, ep, t = _cg(b, name)
        return ((((d or {}).get("data") or {}).get("attributes") or {}).get("ohlcv_list") or []), ep, t
    ohlcv_list, _, _ = _series("ohlcv_day")
    candidates = [("token daily OHLCV (most liquid pool)", "ohlcv_day", 86400),
                  ("largest hard-quote pool daily OHLCV", "pool_ohlcv_day", 86400),
                  ("token hourly OHLCV (most liquid pool)", "ohlcv_hour", 3600)]
    best = None
    for label, name, step in candidates:
        rows, ep, t = _series(name)
        if not ep:
            continue
        n = len(consecutive_returns(rows, now_ts=as_of or 0, step=step)[2])
        if best is None or (step == 86400 and n > best[3]) or (best[3] < 7 and n >= 7):
            best = (label, rows, (ep, t, step), n)
        if step == 86400 and n >= 20:
            break
    if best:
        label, rows, (ep, t, step), _ = best
        metrics.append(return_volatility(rows, now_ts=as_of or 0, step=step, series_label=label, sources=[ep], retrieved_at=[t]))
    else:
        metrics.append(return_volatility([], now_ts=as_of or 0, sources=[ohl_ep], retrieved_at=[ohl_t]))

    rpc_src = ["solana-rpc:getAccountInfo(jsonParsed, finalized)", info_ep]
    rpc_t = [rpc_mint.get("fetched_at"), info_t]
    is_mint = bool(rpc_mint.get("exists") and rpc_mint.get("is_token_mint"))
    metrics.append(authority_status("mint", rpc_exists=is_mint, rpc_value=rpc_mint.get("mint_authority"), cg_value=ia.get("mint_authority"),
                                    rpc_slot=rpc_mint.get("slot"), sources=rpc_src, retrieved_at=rpc_t))
    metrics.append(authority_status("freeze", rpc_exists=is_mint, rpc_value=rpc_mint.get("freeze_authority"), cg_value=ia.get("freeze_authority"),
                                    rpc_slot=rpc_mint.get("slot"), sources=rpc_src, retrieved_at=rpc_t))

    exts = rpc_mint.get("extensions") or []
    risk_exts = [{"extension": e.get("extension"), "meaning": RISK_EXTENSIONS[e.get("extension")], "state": e.get("state")}
                 for e in exts if e.get("extension") in RISK_EXTENSIONS]
    metrics.append(Metric("token_program", "Token program & Token-2022 extensions",
                          "owner program of the mint account; jsonParsed extensions list", "categorical",
                          rpc_mint.get("program") if is_mint else None, "ok" if is_mint else "unavailable",
                          {"program_id": rpc_mint.get("program_id"), "extensions": [e.get("extension") for e in exts],
                           "risk_relevant_extensions": risk_exts},
                          rpc_src[:1], rpc_t[:1], "high" if is_mint else "none",
                          ("Token-2022 mint with risk-relevant extensions: " + ", ".join(e["extension"] for e in risk_exts)
                           if risk_exts else f"{rpc_mint.get('program')} mint with no risk-relevant extensions detected.") if is_mint
                          else "Mint account could not be verified on-chain.",
                          ["Extension authorities may be held by a multisig or regulated issuer; presence is a capability, not misuse."]))

    vol_metric = next(m for m in metrics if m.key == "volatility_daily_logret")
    completeness_fields = {
        "price_usd": price, "fdv_usd": fdv, "market_cap_usd": mcap, "cg_total_reserve_usd": cg_reserve,
        "volume_24h_usd": vol_token, "pool_list": pools or None, "top_pool_composition": comp or None,
        "top_holders": holders, "holder_distribution": (ia.get("holders") or {}).get("distribution_percentage"),
        "holder_count": num((ia.get("holders") or {}).get("count")), "daily_ohlcv_volatility": vol_metric.value,
        "rpc_mint_account": rpc_mint if is_mint else None, "rpc_holder_verification": verification or None,
        "cg_mint_authority_field": None if ia.get("mint_authority") in (None, "None") else ia.get("mint_authority"),
    }
    metrics.append(data_completeness(completeness_fields))
    last_candle = max((num(r[0]) for r in ohlcv_list if r and num(r[0]) is not None), default=None)
    metrics.append(data_freshness({
        "coingecko_token_retrieval": _ts(tok_t),
        "holders_observation (provider last_updated_at)": _ts((((hold or {}).get("data") or {}).get("attributes") or {}).get("last_updated_at")),
        "holder_distribution_observation (provider last_updated)": _ts((ia.get("holders") or {}).get("last_updated")),
        "latest_daily_candle_start": last_candle,
        "solana_rpc_mint_read": _ts(rpc_mint.get("fetched_at")),
    }, now_ts=as_of or 0))

    non_pool_holders = []
    for h in sorted(holders or [], key=lambda h: num(h.get("rank")) or 1e9):
        if h.get("address") in pool_addrs or h.get("address") in known:
            continue
        non_pool_holders.append({"address": short(h.get("address")), "amount": num(h.get("amount"))})
    stress = run_scenarios(pools, price, non_pool_holders, fdv)

    profile = {
        "methodology_version": METHODOLOGY_VERSION,
        "as_of": b.get("assembled_at"),
        "token": {"mint": mint, "name": ta.get("name") or ia.get("name"), "symbol": ta.get("symbol") or ia.get("symbol"),
                  "coingecko_coin_id": ta.get("coingecko_coin_id") if ta.get("coingecko_coin_id") not in (None, "None") else None,
                  "price_usd": price, "fdv_usd": fdv, "market_cap_usd": mcap,
                  "circulating_to_fdv": (mcap / fdv) if (mcap and fdv) else None,
                  "volume_24h_usd_all_pools": vol_token, "cg_total_reserve_in_usd": cg_reserve,
                  "holder_count": num((ia.get("holders") or {}).get("count")),
                  "gt_score": num(ia.get("gt_score")), "launchpad": (ta.get("launchpad_details") or {}).get("completed") is not None},
        "liquidity_accounting": {
            "covered_pools": len(pools), "pool_page_full": page_full, "covered_tvl_usd": tvl_cov,
            "covered_tvl_usd_as_reported": tvl_reported, "core_pools": len(core),
            "soft_quote_tvl_usd": tvl_soft,
            "implausible_pools": [{"pool": p["address"], "name": p["name"], "dex": p["dex_name"], "reported_tvl_usd": p["tvl_usd"]}
                                  for p in pools if p["implausible"]],
            "hard_quote_pools": sum(1 for p in pools if p["hard_quote"]),
            "exit_liquidity_usd": exit_liq, "exit_liquidity_estimated_pools": est_pools,
            "pools_verified_onchain": len(verified),
            "reserve_conflicts": [{"pool": p["address"], "name": p["name"], "reported_tvl_usd": p["tvl_usd"],
                                   "onchain_value_usd": (p["onchain"] or {}).get("value_usd"),
                                   "onchain_token_amount": (p["onchain"] or {}).get("token_amount"),
                                   "onchain_counter_amount": (p["onchain"] or {}).get("counter_amount"),
                                   "composition": p["composition"], "basis_used": p["exit_basis"]} for p in conflicts],
            "token_side_usd_top_pools": token_side_top, "cg_total_reserve_in_usd": cg_reserve,
            "concentrated_liquidity_tvl_share": (sum(p["effective_tvl_usd"] for p in core if p["concentrated"]) / tvl_cov) if tvl_cov else None,
            "pools": [{k: p[k] for k in ("address", "name", "dex_name", "program", "design", "design_source", "tvl_usd",
                                         "volume_24h_usd", "counter_symbol", "hard_quote", "core", "implausible", "exit_usd", "exit_basis", "reserve_conflict")}
                      for p in pools[:10]],
        },
        "metrics": {m.key: m.to_dict() for m in metrics},
        "stress": stress,
        "errors": {k: v.get("error") for k, v in b["cg"].items() if v.get("error")} | {k: v for k, v in b["rpc"].items() if k.endswith("_error")},
        "attribution": "Data by CoinGecko API (on-chain data via GeckoTerminal); on-chain verification via Solana JSON-RPC.",
    }
    profile["fingerprint"] = hashlib.sha256(json.dumps(profile, sort_keys=True, default=str).encode()).hexdigest()[:16]
    return profile
