"""Phase C7 methodology audit: reconcile CoinGecko pool data with decoded on-chain pool state.

For each pool of a token (first API page):
  * identity: decode the pool account (owner program + layout), confirm it references the
    analysed mint, and that its referenced vaults are token accounts of the decoded mints;
  * orientation: map CoinGecko base/quote to the on-chain vault of the same mint;
  * units: compare balances token-for-token (no prices involved) and decimals;
  * value: on-chain balances x CoinGecko per-pool prices vs CoinGecko reserve_in_usd;
  * timing: CoinGecko retrieval time vs RPC read time (and RPC slot).
No conclusion about intent is drawn; discrepancies are reported with their comparability.
"""

from __future__ import annotations

import time
from datetime import datetime, timezone

from .metrics import num
from .pool_state import decode_pool, validate_decoded


def _id(rel):
    i = ((rel or {}).get("data") or {}).get("id")
    return i.split("_", 1)[1] if i and "_" in i else i


def _rel_diff(a, b):
    if a is None or b is None:
        return None
    if a == 0 and b == 0:
        return 0.0
    return abs(a - b) / max(abs(a), abs(b))


def audit_token(session, mint: str, *, with_trades: bool = False) -> dict:
    cg, rpc = session.cg, session.rpc
    tok = cg.onchain_token(mint)
    pools_r = cg.onchain_token_pools(mint)
    pools = (pools_r.data or {}).get("data", []) or []
    addrs = [p["attributes"]["address"] for p in pools]
    dupes = len(addrs) - len(set(addrs))
    multi = cg.onchain_pools_multi(list(dict.fromkeys(addrs))) if addrs else None
    comp = {p["attributes"]["address"]: p for p in ((multi.data or {}).get("data", []) if multi else [])}

    t0 = time.time()
    res, _ = rpc.call("getMultipleAccounts", [addrs, {"encoding": "base64", "commitment": "confirmed"}], use_cache=False)
    slot = res.get("context", {}).get("slot")
    decoded = {a: (decode_pool(v["owner"], v["data"][0]) if v else None) for a, v in zip(addrs, res.get("value", []))}
    owners = {a: (v or {}).get("owner") for a, v in zip(addrs, res.get("value", []))}
    vaults = sorted({d[k] for d in decoded.values() if d for k in ("vault_a", "vault_b")})
    vacc = {}
    for i in range(0, len(vaults), 100):
        r, _ = rpc.call("getMultipleAccounts", [vaults[i:i + 100], {"encoding": "jsonParsed", "commitment": "confirmed"}], use_cache=False)
        vacc.update(dict(zip(vaults[i:i + 100], r.get("value", []))))
    rpc_time = datetime.fromtimestamp((t0 + time.time()) / 2, timezone.utc).isoformat(timespec="seconds")

    ta = ((tok.data or {}).get("data") or {}).get("attributes") or {}
    token_price = num(ta.get("price_usd"))
    rows = []
    for p in pools:
        a, rel = p["attributes"], p["relationships"]
        addr = a["address"]
        base, quote = _id(rel.get("base_token")), _id(rel.get("quote_token"))
        c = (comp.get(addr) or {}).get("attributes") or {}
        row = {"pool": addr, "name": a.get("name"), "dex": _id(rel.get("dex")), "owner_program": owners.get(addr),
               "cg_reserve_usd": num(a.get("reserve_in_usd")), "token_is_base": base == mint,
               "cg_token_price_in_pool": num(a.get("base_token_price_usd") if base == mint else a.get("quote_token_price_usd")),
               "cg_counter_price": num(a.get("quote_token_price_usd") if base == mint else a.get("base_token_price_usd")),
               "counter_mint": quote if base == mint else base}
        d = decoded.get(addr)
        if not d:
            row["identity"] = "unsupported program (no verified layout)"
            rows.append(row)
            continue
        v = validate_decoded(d, mint, vacc)
        row.update(identity=v["status"], identity_reason=v["reason"], program=d["program"], design=d["design"])
        if v["status"] != "verified":
            rows.append(row)
            continue
        # orientation: on-chain vault for CoinGecko's base mint and quote mint
        onchain = {mint: num(v["token_amount"]["ui"]), v["counter_mint"]: num(v["counter_amount"]["ui"])}
        row["orientation_consistent"] = {base, quote} == {mint, v["counter_mint"]}
        row["decimals_token_onchain"] = v["token_amount"]["decimals"]
        cg_base_bal, cg_quote_bal = num(c.get("base_token_balance")), num(c.get("quote_token_balance"))
        row["base_balance"] = {"coingecko": cg_base_bal, "onchain": onchain.get(base), "rel_diff": _rel_diff(cg_base_bal, onchain.get(base))}
        row["quote_balance"] = {"coingecko": cg_quote_bal, "onchain": onchain.get(quote), "rel_diff": _rel_diff(cg_quote_bal, onchain.get(quote))}
        tp, cp = row["cg_token_price_in_pool"], row["cg_counter_price"]
        if tp is not None and cp is not None:
            val = onchain[mint] * tp + onchain[v["counter_mint"]] * cp
            row["onchain_value_usd"] = val
            row["reserve_vs_onchain_rel_diff"] = _rel_diff(row["cg_reserve_usd"], val)
        if token_price and tp:
            row["pool_price_vs_token_price"] = (tp - token_price) / token_price
        row["vaults"] = {"token": v["token_vault"], "counter": v["counter_vault"]}
        rows.append(row)

    out = {"mint": mint, "symbol": ta.get("symbol"), "token_decimals_cg": ta.get("decimals"),
           "token_price_usd": token_price, "fdv_usd": num(ta.get("fdv_usd")),
           "cg_retrieved": {"token": tok.fetched_at, "pools": pools_r.fetched_at, "pools_multi": multi.fetched_at if multi else None},
           "rpc_read": {"time": rpc_time, "slot": slot}, "duplicate_pool_entries": dupes, "pools": rows}
    if with_trades and rows:
        p0 = rows[0]
        tr = cg.onchain_pool_trades(p0["pool"])
        ts = [x["attributes"].get("block_timestamp") for x in (tr.data or {}).get("data", []) if x.get("attributes")]
        out["latest_trade_cg"] = max(ts) if ts else None
        out["trades_returned"] = len(ts)
        if p0.get("vaults"):
            sig, _ = rpc.call("getSignaturesForAddress", [p0["vaults"]["token"], {"limit": 5}], use_cache=False)
            bt = [s.get("blockTime") for s in sig or [] if s.get("blockTime")]
            out["latest_vault_activity_onchain"] = datetime.fromtimestamp(max(bt), timezone.utc).isoformat() if bt else None
    return out
