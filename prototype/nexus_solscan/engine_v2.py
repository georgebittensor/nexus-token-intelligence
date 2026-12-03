"""Methodology v0.2 reference engine (Phase C7). PURE: bundle in -> profile out.

This module is the reference implementation that the TypeScript engine
(web/lib/core) must match on shared golden vectors. C6 modules (profile.py,
stress.py) are preserved unchanged for traceability.

Corrections vs v0.1 (see DATA_METHODOLOGY.md):
  * on-chain reserves count only when the pool account's own state references
    the vaults (decoded + validated), and timestamps are comparable;
  * reserve comparisons use absolute AND relative thresholds (no ratios of dust);
  * per-pool composition from pools/multi for every pool;
  * Exit Door separates marginal post-trade price, average execution price,
    proceeds and execution shortfall; deducts Token-2022 transfer fees;
    separates CPMM-exact depth from the concentrated-liquidity approximation;
    per-scenario confidence; LP fees are NOT modelled (stated);
  * neutral wording: "inconsistent with on-chain observation", never "stale"/"fraud".
"""

from __future__ import annotations

import math
import re
from datetime import datetime
from fractions import Fraction

METHODOLOGY_VERSION = "fragility-methodology/0.2"
MIN_LIQUIDITY_USD = 1.0
COMPARABLE_WINDOW_S = 900          # CoinGecko vs RPC observation must be within 15 minutes
CONFLICT_REL, CONFLICT_ABS_USD = 0.5, 1000.0
CONSISTENT_REL = 0.05
DROPS = (0.02, 0.10, 0.25, 0.50)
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
KNOWN_POOL_OWNERS = {
    "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1": "Raydium AMM v4 authority",
    "GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL": "Raydium CPMM authority",
}
AMM_PROGRAMS = {
    "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA": ("PumpSwap AMM", "cpmm"),
    "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": ("Raydium AMM v4", "cpmm"),
    "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C": ("Raydium CPMM", "cpmm"),
    "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK": ("Raydium CLMM", "concentrated"),
    "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc": ("Orca Whirlpool", "concentrated"),
    "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo": ("Meteora DLMM", "concentrated"),
    "Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB": ("Meteora DAMM v1", "cpmm"),
    "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG": ("Meteora DAMM v2", "cpmm"),
}
RISK_EXTENSIONS = {
    "permanentDelegate": "A permanent delegate can transfer or burn tokens from any account.",
    "transferHook": "Every transfer invokes an external program that can reject it.",
    "transferFeeConfig": "Transfers are taxed; the fee authority may be able to change the rate.",
    "defaultAccountState": "New token accounts may start frozen.",
    "nonTransferable": "Tokens cannot be transferred.",
    "pausableConfig": "An authority can pause all transfers.",
    "mintCloseAuthority": "The mint account can be closed by an authority.",
    "confidentialTransferMint": "Confidential transfers hide amounts from public analytics.",
}


# ------------------------------------------------------------------ helpers
# All three validators use re.fullmatch on the ORIGINAL string: in Python, "$" also matches before a trailing
# newline, and float()/int() then ignore that whitespace, so "5\n" would parse here but not in engine.ts (C8 M1 A1).
_NUM_RE = re.compile(r"[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?")


def num(x):
    """Finite number from a JSON number or a plain decimal string, else None. Mirrors num() in engine.ts.

    Strings must be plain decimal notation (no whitespace, hex, underscores or words); lists, objects and
    booleans are rejected; integers too large for a float give None instead of raising."""
    if isinstance(x, bool) or not isinstance(x, (int, float, str)):
        return None
    if isinstance(x, str) and not _NUM_RE.fullmatch(x):
        return None
    try:
        v = float(x)
    except (ValueError, OverflowError):
        return None
    return v if math.isfinite(v) else None


def text(x):
    """Upstream string value (id, address, name, timestamp, message), or None for any other type."""
    return x if isinstance(x, str) else None


def obj(x):
    """Upstream value as a dict, or {} when it has any other shape (malformed responses never crash the engine)."""
    return x if isinstance(x, dict) else {}


def arr(x):
    """Upstream value as a list, or [] when it has any other shape."""
    return x if isinstance(x, list) else []


_INT_RE = re.compile(r"-?[0-9]{1,20}")  # at most 20 digits: covers u64; larger values are not valid fields


def to_int(x):
    """Strict integer from a JSON number or a decimal-digit string, else None. Mirrors toInt() in engine.ts.

    Integral floats (2.0) are accepted because JSON parsers in JavaScript cannot tell them from 2; booleans,
    lists, objects, fractions, whitespace and values longer than 20 digits are rejected."""
    if isinstance(x, bool) or not isinstance(x, (int, float, str)):
        return None
    if isinstance(x, float):
        if not (math.isfinite(x) and x.is_integer()):
            return None
        x = int(x)
    try:
        s = str(x)
    except ValueError:  # integer beyond Python's int->str digit limit
        return None
    return int(s) if _INT_RE.fullmatch(s) else None


# M1.5 B1 numeric limits and parsers. Mirrors U64_MAX, SAFE_INT_MAX, parseU64Str, parseSafeInt and intField in engine.ts;
# the limit cases are shared by both test suites (tests/fixtures/b1_cases.json).
U64_MAX = 18_446_744_073_709_551_615        # largest unsigned 64-bit value (raw Solana token amounts)
SAFE_INT_MAX = 9_007_199_254_740_991        # 2^53 - 1: the largest integer JavaScript represents exactly (same negative bound)
U8_MAX, MAX_FEE_BPS = 255, 10_000
_U64_TEXT_RE = re.compile(r"[0-9]{1,20}")
_SAFE_TEXT_RE = re.compile(r"-?[0-9]{1,16}")


def parse_u64_str(x):
    """Full-width unsigned 64-bit value. Accepted ONLY as decimal TEXT of 1-20 ASCII digits (no sign, whitespace or
    exponent), compared exactly against U64_MAX. JSON numbers are never accepted: JavaScript may already have rounded them."""
    if not isinstance(x, str) or not _U64_TEXT_RE.fullmatch(x):
        return None
    v = int(x)
    return v if v <= U64_MAX else None


def parse_safe_int(x, lo=-SAFE_INT_MAX, hi=SAFE_INT_MAX):
    """Safe integer from a whole JSON number within +/-SAFE_INT_MAX, or from digit text in that range, limited to [lo, hi].
    JSON numbers outside the safe range are rejected even though Python reads them exactly, so neither engine rounds."""
    if isinstance(x, bool):
        return None
    if isinstance(x, int):
        v = x
    elif isinstance(x, float):
        if not (math.isfinite(x) and x.is_integer()):
            return None
        v = int(x)
    elif isinstance(x, str) and _SAFE_TEXT_RE.fullmatch(x):
        v = int(x)
    else:
        return None
    if not -SAFE_INT_MAX <= v <= SAFE_INT_MAX:
        return None
    return v if lo <= v <= hi else None


def int_field(x):
    """Integer passed through for display (slot, token_decimals, token_accounts, rank): a safe integer, else None."""
    return parse_safe_int(x)


def _fee_amount(x):
    """maximumFee (B1): exact u64 decimal text, or a JSON number within the safe range."""
    return parse_u64_str(x) if isinstance(x, str) else parse_safe_int(x, 0, SAFE_INT_MAX)


class UnparseableFeeConfig(ValueError):
    """transferFeeConfig exists but its numbers cannot be parsed."""


def exact_sum(xs):
    """Correctly rounded sum of floats (D-5, M1.5): Shewchuk's exact partials with a final round-half-even correction,
    the algorithm behind CPython's math.fsum, written out so that exactSum() in engine.ts performs the same IEEE-754
    double operations in the same order. The result is the exact sum rounded once, so it does not depend on the order
    of the terms or on the language. Mirrors exactSum() in engine.ts.

    Rules shared with engine.ts: integer-only input (including an empty list) keeps Python's exact integer sum, so
    0 stays 0; a zero result is +0; any NaN, or both +inf and -inf, gives NaN, otherwise an infinity gives that
    infinity; if a finite intermediate overflows, the exact sum is computed with integers instead (_exact_rational_sum),
    so the result is still the exact sum rounded once (+/-inf when it is beyond the double range)."""
    xs = list(xs)
    if not any(isinstance(x, float) for x in xs):
        return sum(xs)
    xs = [float(x) for x in xs]
    if not all(math.isfinite(x) for x in xs):
        if any(math.isnan(x) for x in xs) or (math.inf in xs and -math.inf in xs):
            return math.nan
        return math.inf if math.inf in xs else -math.inf
    partials = []
    for x in xs:
        i = 0
        for y in partials:
            if abs(x) < abs(y):
                x, y = y, x
            hi = x + y
            if not math.isfinite(hi):
                return _exact_rational_sum(xs)
            lo = y - (hi - x)
            if lo:
                partials[i] = lo
                i += 1
            x = hi
        partials[i:] = [x]
    n = len(partials)
    n -= 1
    hi, lo = partials[n], 0.0
    while n > 0:
        x = hi
        n -= 1
        y = partials[n]
        hi = x + y
        lo = y - (hi - x)
        if lo:
            break
    if n > 0 and ((lo < 0 and partials[n - 1] < 0) or (lo > 0 and partials[n - 1] > 0)):
        y = lo * 2
        x = hi + y
        if y == x - hi:
            hi = x
    if not math.isfinite(hi):
        return _exact_rational_sum(xs)
    return hi if hi else 0.0  # -0.0 -> 0.0, as sum() starting from 0 gave


def _exact_rational_sum(xs):
    """Exact sum of finite floats with integer arithmetic (each float is an exact Fraction), rounded once to the nearest
    float, ties to even (int / int true division is correctly rounded); +/-inf beyond the double range, 0 as +0.
    Mirrors exactRationalSum() in engine.ts."""
    t = sum(Fraction(x) for x in xs)
    try:
        r = t.numerator / t.denominator
    except OverflowError:
        return math.inf if t > 0 else -math.inf
    return r if r else 0.0


def dig(x, *keys):
    for k in keys:
        x = obj(x).get(k)
    return x


# ISO-8601 with seconds and an explicit timezone; hour 00-23. Mirrors ISO_RE in engine.ts. ASCII digits only (N7): Python's
# \d also matches other Unicode digits, JavaScript's does not.
_ISO_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,6})?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])")


def ts(iso):
    """Epoch seconds from an ISO-8601 timestamp with a timezone (...Z or ...+00:00), else None. Mirrors ts() in engine.ts.
    Naive timestamps (which would depend on the local timezone) and impossible dates (30 February, year 0) are rejected."""
    if not isinstance(iso, str) or not _ISO_RE.fullmatch(iso):
        return None
    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def by_rank(h):
    """Holder sort key: numeric rank, missing ranks last (rank 0 is a rank, not missing). Mirrors byRank() in engine.ts."""
    r = num(h.get("rank"))
    return 1e9 if r is None else r


def rel_id(rel):
    i = dig(rel, "data", "id")
    if not isinstance(i, str):
        return None
    return i.split("_", 1)[1] if "_" in i else i


def short(a):
    return f"{a[:4]}…{a[-4:]}" if a and len(a) > 12 else a


def metric(key, name, formula, unit, value, status, *, inputs=None, sources=None, retrieved_at=None,
           confidence="none", interpretation="", limitations=None, assumptions=None):
    return {"key": key, "name": name, "formula": formula, "unit": unit, "value": value, "status": status,
            "inputs": inputs or {}, "sources": [s for s in (sources or []) if text(s)], "retrieved_at": [t for t in (retrieved_at or []) if text(t)],
            "confidence": confidence if value is not None else "none", "interpretation": interpretation,
            "limitations": limitations or [], "assumptions": assumptions or []}


def unavailable(key, name, formula, unit, reason, **kw):
    return metric(key, name, formula, unit, None, "unavailable", interpretation=f"Unavailable: {reason}", **kw)


def cg(b, name):
    e = obj(obj(b.get("cg")).get(name))
    return e.get("data"), text(e.get("endpoint")), text(e.get("fetched_at"))


# --------------------------------------------------------- Token-2022 fees
def transfer_fee(rpc_mint: dict | None, epoch: int | None) -> dict | None:
    """Effective transfer fee for the current epoch, or None when the mint has no fee extension."""
    if not isinstance(rpc_mint, dict) or not rpc_mint:
        return None
    ext = next((obj(e) for e in arr(rpc_mint.get("extensions")) if obj(e).get("extension") == "transferFeeConfig"), None)
    if not ext:
        return None
    st = obj(ext.get("state"))
    newer, older = obj(st.get("newerTransferFee")), obj(st.get("olderTransferFee"))
    newer_epoch = parse_safe_int(newer.get("epoch", 0), 0, SAFE_INT_MAX)
    if newer_epoch is None:
        raise UnparseableFeeConfig("newerTransferFee.epoch")
    active = newer if (epoch is None or newer_epoch <= epoch) else older
    dec_raw = rpc_mint.get("decimals")
    dec = 0 if dec_raw is None else parse_safe_int(dec_raw, 0, U8_MAX)
    max_raw = _fee_amount(active.get("maximumFee", 0))
    bps = parse_safe_int(active.get("transferFeeBasisPoints", 0), 0, MAX_FEE_BPS)
    # B1 / Token-2022 bounds: decimals u8, maximumFee u64 (exact text, or a safe JSON number), basis points 0..10,000.
    # Anything else is malformed (and an unbounded exponent would make 10 ** dec arbitrarily expensive).
    if dec is None or max_raw is None or bps is None:
        raise UnparseableFeeConfig("maximumFee/transferFeeBasisPoints/decimals")
    return {"bps": bps, "max_fee_tokens": max_raw / 10 ** dec,
            "epoch_known": epoch is not None, "pending_change": _fee_fields(newer) != _fee_fields(older),
            "authority_set": bool(text(st.get("transferFeeConfigAuthority")))}


def _fee_fields(cfg: dict) -> tuple:
    """The fee-relevant fields of one transferFee entry, parsed (key order and extra keys do not matter)."""
    return (parse_safe_int(cfg.get("epoch"), 0, SAFE_INT_MAX), _fee_amount(cfg.get("maximumFee")),
            parse_safe_int(cfg.get("transferFeeBasisPoints"), 0, MAX_FEE_BPS))


def fee_tokens(dx: float, fee: dict | None) -> float:
    if not fee or dx <= 0:
        return 0.0
    return min(dx * fee["bps"] / 10_000, fee["max_fee_tokens"])


# ------------------------------------------------------------- pools
def parse_pools(b: dict, fdv: float | None) -> list[dict]:
    mint = text(b.get("mint"))
    data, _, pools_t = cg(b, "pools")
    multi, _, multi_t = cg(b, "pools_multi")
    dex_names = {obj(i).get("id"): text(obj(obj(i).get("attributes")).get("name")) for i in arr(dig(data, "included"))
                 if obj(i).get("type") == "dex" and isinstance(obj(i).get("id"), str)}
    comp = {k: obj(obj(p).get("attributes")) for p in arr(dig(multi, "data"))
            if (k := text(obj(obj(p).get("attributes")).get("address")))}
    rpc = obj(b.get("rpc"))
    onchain = obj(rpc.get("pools"))
    read_t = ts(dig(rpc, "pools_read", "fetched_at"))
    # Reported TVL comes from `pools`, balances from `pools_multi`: the comparison is only as
    # contemporaneous as the OLDER of the two, so use the larger time gap.
    cg_times = [t for t in (ts(pools_t), ts(multi_t)) if t is not None]
    seen, out = set(), []
    for p in arr(dig(data, "data")):
        a, rel = obj(obj(p).get("attributes")), obj(obj(p).get("relationships"))
        addr = text(a.get("address"))
        if not addr or addr in seen:
            continue
        seen.add(addr)
        base, quote = rel_id(rel.get("base_token")), rel_id(rel.get("quote_token"))
        if not mint or mint not in (base, quote):
            continue
        token_is_base = base == mint
        counter = quote if token_is_base else base
        dex = rel_id(rel.get("dex"))
        tvl = num(a.get("reserve_in_usd"))
        tp = num(a.get("base_token_price_usd") if token_is_base else a.get("quote_token_price_usd"))
        cp = num(a.get("quote_token_price_usd") if token_is_base else a.get("base_token_price_usd"))
        c = comp.get(addr) or {}
        comp_tok = num(c.get("base_token_balance" if token_is_base else "quote_token_balance"))
        comp_ctr = num(c.get("quote_token_balance" if token_is_base else "base_token_balance"))
        oc = obj(onchain.get(addr))
        prog = text(oc.get("owner_program"))
        design, program_name = ("unknown", None)
        if prog in AMM_PROGRAMS:
            program_name, design = AMM_PROGRAMS[prog]
        val = obj(oc.get("validation"))
        verified = (val.get("status") == "verified" and val.get("counter_mint") == counter
                    and num(dig(val, "token_amount", "ui")) is not None and num(dig(val, "counter_amount", "ui")) is not None)
        # Identity reflects what the ENGINE accepted, not merely the status string in the input.
        status = val.get("status") if isinstance(val.get("status"), str) and val.get("status") else None
        if verified:
            identity, identity_reason = "verified", text(val.get("reason"))
        elif status == "verified":
            identity, identity_reason = "unverified", "validation record incomplete or counter asset mismatch"
        else:
            identity = status or ("unsupported-program" if prog and prog not in AMM_PROGRAMS else "not-checked")
            identity_reason = text(val.get("reason"))
        pool = {"address": addr, "name": text(a.get("name")), "dex": dex, "dex_name": dex_names.get(dex, dex), "program": program_name,
                "design": design, "tvl_usd": tvl, "volume_24h_usd": num(dig(a, "volume_usd", "h24")),
                "counter_asset": counter, "counter_symbol": HARD_QUOTES.get(counter), "hard_quote": counter in HARD_QUOTES,
                "token_is_base": token_is_base, "token_price_usd": tp, "counter_price_usd": cp,
                "composition": {"token": comp_tok, "counter": comp_ctr} if (comp_tok is not None or comp_ctr is not None) else None,
                "identity": identity, "identity_reason": identity_reason, "onchain": None, "reconciliation": None}
        if verified:
            tok_amt, ctr_amt = num(dig(val, "token_amount", "ui")), num(dig(val, "counter_amount", "ui"))
            pool["onchain"] = {"token_vault": text(val.get("token_vault")), "counter_vault": text(val.get("counter_vault")),
                               "token_amount": tok_amt, "counter_amount": ctr_amt,
                               "token_decimals": int_field(dig(val, "token_amount", "decimals")), "slot": int_field(dig(rpc, "pools_read", "slot")),
                               "observed_at": text(dig(rpc, "pools_read", "fetched_at"))}
            gap = max(abs(read_t - t) for t in cg_times) if (read_t is not None and cg_times) else None
            rec = {"time_gap_s": gap, "comparable": gap is not None and gap <= COMPARABLE_WINDOW_S}
            if tp is not None and cp is not None:
                v_tok, v_ctr = tok_amt * tp, ctr_amt * cp
                pool["onchain"].update(token_side_usd=v_tok, counter_side_usd=v_ctr, value_usd=v_tok + v_ctr)
                if tvl is not None:
                    d = v_tok + v_ctr - tvl
                    rel = abs(d) / max(abs(tvl), abs(v_tok + v_ctr)) if (tvl or v_tok + v_ctr) else 0.0
                    status = ("consistent" if rel <= CONSISTENT_REL else
                              "conflict" if (rel > CONFLICT_REL and abs(d) > CONFLICT_ABS_USD) else "minor-difference")
                    rec.update(reported_usd=tvl, onchain_usd=v_tok + v_ctr, diff_usd=d, rel_diff=rel,
                               status=status if rec["comparable"] else "not-comparable")
            if comp_tok is not None:
                rec["token_balance_diff"] = {"coingecko": comp_tok, "onchain": tok_amt, "abs_diff": tok_amt - comp_tok}
            if comp_ctr is not None:
                rec["counter_balance_diff"] = {"coingecko": comp_ctr, "onchain": ctr_amt, "abs_diff": ctr_amt - comp_ctr}
            pool["reconciliation"] = rec
        # exit (counter-side) value: on-chain verified & comparable > composition > TVL/2 estimate
        rec = pool["reconciliation"] or {}
        if pool["onchain"] and rec.get("comparable") and pool["onchain"].get("counter_side_usd") is not None:
            pool["exit_usd"], pool["exit_basis"] = pool["onchain"]["counter_side_usd"], "on-chain (verified vaults)"
            pool["effective_tvl_usd"] = pool["onchain"]["value_usd"]
        elif comp_ctr is not None and cp is not None:
            pool["exit_usd"], pool["exit_basis"] = comp_ctr * cp, "CoinGecko composition"
            pool["effective_tvl_usd"] = (comp_tok * tp + comp_ctr * cp) if (comp_tok is not None and tp is not None) else tvl
        elif tvl is not None:
            pool["exit_usd"], pool["exit_basis"], pool["effective_tvl_usd"] = tvl / 2, "estimate (TVL/2)", tvl
        else:
            pool["exit_usd"], pool["exit_basis"], pool["effective_tvl_usd"] = None, "unavailable", None
        pool["implausible"] = bool(fdv and tvl and tvl > 2 * fdv)
        pool["core"] = bool(pool["hard_quote"] and not pool["implausible"] and (pool["effective_tvl_usd"] or 0) >= MIN_LIQUIDITY_USD)
        out.append(pool)
    return out


# ------------------------------------------------------------- Exit Door
def cpmm_sale(dx: float, X: float, Y: float, fee: dict | None) -> dict:
    """Sell dx tokens (gross) into a merged CPMM (X tokens, Y USD); transfer fee deducted before the pool."""
    f = fee_tokens(dx, fee)
    net = max(dx - f, 0.0)
    proceeds = Y * net / (X + net) if X + net > 0 else 0.0
    post = (X / (X + net)) ** 2 if X + net > 0 else 0.0
    return {"tokens_sold": dx, "transfer_fee_tokens": f, "tokens_into_pool": net, "proceeds_usd": proceeds,
            "avg_execution_price_ratio": (proceeds / (dx * (Y / X))) if (dx > 0 and X > 0) else None,
            "marginal_price_change": post - 1.0}


def sale_for_marginal_drop(d: float, X: float, Y: float, fee: dict | None, price: float) -> float | None:
    """USD (gross, at pre-trade mark) needed to push the post-trade marginal price down by d."""
    net = X * (1 / math.sqrt(1 - d) - 1)
    if not fee or fee["bps"] == 0:
        return net * price
    keep = 1 - fee["bps"] / 10_000
    # D-4 (M1.5 WS3): a 100% fee (10,000 bps, valid under B1) gives keep == 0. Division follows JavaScript as in
    # engine.ts (x / 0 is +/-Infinity, 0 / 0 is NaN), so the cap binds below instead of raising ZeroDivisionError.
    gross = net / keep if keep else (math.copysign(math.inf, net) if net and not math.isnan(net) else math.nan)
    if gross - net > fee["max_fee_tokens"]:       # cap binds
        gross = net + fee["max_fee_tokens"]
    return gross * price


def exit_door_model(pools: list[dict], price: float | None, fee: dict | None, fee_unknown: bool = False) -> dict:
    """Server-side model inputs; the interactive UI evaluates cpmm_sale with these exact inputs."""
    assumptions = [
        "Hypothetical instantaneous sale into on-chain pools paired with hard quote assets; not a live quote.",
        "Pools are merged and treated as constant-product (x*y=k); for fee-less CPMM pools at one price this equals optimal routing.",
        "Concentrated-liquidity pools (CLMM/DLMM/Whirlpool) are approximated by a CPMM with the same counter-asset value; "
        "real depth can be higher near the current price and lower once liquidity ranges are exhausted.",
        "LP/protocol swap fees are NOT deducted; Token-2022 transfer fees ARE deducted when present.",
        "No arbitrage, aggregator routing to other venues, or CEX liquidity is assumed.",
    ]
    if fee_unknown:
        assumptions = assumptions + ["Token-2022 transfer-fee configuration could not be parsed: transfer fees are NOT deducted, "
                                     "so modelled proceeds may be overstated (confidence capped at low)."]
    if not price or price <= 0:
        return {"status": "unavailable", "reason": "token price unavailable", "assumptions": assumptions}
    usable = [p for p in pools if p.get("core") and (p.get("exit_usd") or 0) >= MIN_LIQUIDITY_USD]
    if not usable:
        return {"status": "unavailable", "reason": "no hard-quote pools with counter-asset reserves >= $1", "assumptions": assumptions}
    Y = exact_sum(p["exit_usd"] for p in usable)
    cp_y = exact_sum(p["exit_usd"] for p in usable if p["design"] == "cpmm")
    ver_y = exact_sum(p["exit_usd"] for p in usable if p["exit_basis"] != "estimate (TVL/2)")
    largest = max(usable, key=lambda p: p["exit_usd"])

    def conf(y_cpmm, y_tot, y_basis):
        if y_tot < MIN_LIQUIDITY_USD:
            return "unavailable"
        s, q = y_cpmm / y_tot, y_basis / y_tot
        return "high" if (s >= 0.8 and q >= 0.8) else "medium" if (s >= 0.5 and q >= 0.5) else "low"

    scen = {}
    for key, label, y_tot, y_cpmm, y_basis in (
        ("baseline", "Current modelled liquidity", Y, cp_y, ver_y),
        ("halved", "Proportional 50% liquidity withdrawal", Y / 2, cp_y / 2, ver_y / 2),
        ("largest_removed", f"Largest eligible pool removed ({largest['name'] or largest['address']})", Y - largest["exit_usd"],
         cp_y - (largest["exit_usd"] if largest["design"] == "cpmm" else 0.0),
         ver_y - (largest["exit_usd"] if largest["exit_basis"] != "estimate (TVL/2)" else 0.0)),
    ):
        c = conf(y_cpmm, y_tot, y_basis)
        if fee_unknown and c in ("high", "medium"):
            c = "low"
        X = y_tot / price
        scen[key] = {"label": label, "Y_usd": y_tot, "X_tokens": X, "cpmm_share": (y_cpmm / y_tot) if y_tot > 0 else None,
                     "measured_share": (y_basis / y_tot) if y_tot > 0 else None, "confidence": c,
                     "depth_usd": {f"-{int(d * 100)}%": (sale_for_marginal_drop(d, X, y_tot, fee, price) if c != "unavailable" else None) for d in DROPS}}
    return {"status": "ok", "price_usd": price, "transfer_fee": fee, "scenarios": scen, "assumptions": assumptions,
            "pools_used": [{"address": p["address"], "name": p["name"], "design": p["design"], "exit_usd": p["exit_usd"],
                            "basis": p["exit_basis"]} for p in sorted(usable, key=lambda p: -p["exit_usd"])],
            "largest_pool": largest["address"]}


# ------------------------------------------------------------ metrics
def vol_returns(rows, now_ts, step):
    pts = sorted((int(num(r[0])), num(r[4])) for r in arr(rows) if isinstance(r, list) and len(r) > 4 and num(r[0]) is not None and (num(r[4]) or 0) > 0)
    complete = [(t, c) for t, c in pts if t + step <= now_ts]
    rets, gaps = [], 0
    for (t0, c0), (t1, c1) in zip(complete, complete[1:]):
        if t1 - t0 == step:
            rets.append(math.log(c1 / c0))
        else:
            gaps += 1
    return pts, complete, rets, gaps


def volatility(b, now_ts):
    series = [("token daily OHLCV", "ohlcv_day", 86400), ("largest-pool daily OHLCV", "pool_ohlcv_day", 86400),
              ("token hourly OHLCV", "ohlcv_hour", 3600)]
    best = None
    for label, name, step in series:
        d, ep, t = cg(b, name)
        if not ep:
            continue
        rows = arr(dig(d, "data", "attributes", "ohlcv_list"))
        n = len(vol_returns(rows, now_ts, step)[2])
        if best is None or (step == 86400 and n > best[3]) or (best[3] < 7 and n >= 7):
            best = (label, rows, (ep, t, step), n)
        if step == 86400 and n >= 20:
            break
    key, name = "volatility", "Historical return volatility"
    if not best:
        return unavailable(key, name, "stdev of log returns", "annualised", "no OHLCV series")
    label, rows, (ep, t, step), _ = best
    ppy = round(365 * 86400 / step)
    res = "day" if step == 86400 else "hour"
    formula = f"r = ln(C_t/C_(t-1)) over consecutive complete {res} candles; sigma = stdev(r, ddof=1); annualised sigma*sqrt({ppy})"
    pts, complete, rets, gaps = vol_returns(rows, now_ts, step)
    inputs = {"series": label, "resolution": res, "candles": len(pts), "returns_used": len(rets), "gaps_skipped": gaps}
    lim = ["Backward-looking; not a forecast.", "Periods without trades are absent; returns only between consecutive candles."]
    if len(rets) < 7:
        return unavailable(key, name, formula, "annualised", f"fewer than 7 returns ({len(rets)})", inputs=inputs, sources=[ep], retrieved_at=[t], limitations=lim)
    n = len(rets)
    m = exact_sum(rets) / n
    sd = math.sqrt(exact_sum((x - m) ** 2 for x in rets) / (n - 1))
    peak, mdd = complete[0][1], 0.0
    for _, c in complete:
        peak = max(peak, c)
        mdd = min(mdd, c / peak - 1)
    inputs.update(sigma_per_period=sd, max_drawdown=mdd)
    conf = "high" if (n >= 20 and step == 86400) else "low"
    return metric(key, name, formula, "annualised stdev (1.0 = 100%)", sd * math.sqrt(ppy), "ok" if n >= 20 else "partial",
                  inputs=inputs, sources=[ep], retrieved_at=[t], confidence=conf,
                  interpretation=f"{res}-level log-return stdev {sd:.2%}; annualised {sd * math.sqrt(ppy):.0%} over {n} returns.",
                  limitations=lim + (["Hourly series: not comparable with daily-based figures."] if step != 86400 else []))


def authority(kind, rpc_mint, cg_value):
    key, name = f"{kind}_authority", f"{kind.capitalize()} authority"
    formula = f"{kind}Authority of the mint account (getAccountInfo jsonParsed); cross-checked with CoinGecko token info"
    cg_value = text(cg_value)
    cgn = None if cg_value in (None, "None", "") else ("revoked" if cg_value.lower() in ("no", "false", "none") else "active")
    ok = bool(rpc_mint and rpc_mint.get("exists") is True and rpc_mint.get("is_token_mint") is True)
    if not ok:
        if cgn is None:
            return unavailable(key, name, formula, "categorical", "on-chain mint account not read")
        return metric(key, name, formula, "categorical", cgn, "partial", inputs={"coingecko": cg_value}, confidence="low",
                      interpretation="On-chain read unavailable; CoinGecko value shown.")
    v = text(rpc_mint.get(f"{kind}_authority"))
    st = "active" if v else "revoked"
    agree = None if cgn is None else cgn == st
    return metric(key, name, formula, "categorical", st, "ok",
                  inputs={"onchain_authority": v, "coingecko": cg_value, "sources_agree": agree, "slot": int_field(rpc_mint.get("slot"))},
                  sources=["solana-rpc:getAccountInfo"], retrieved_at=[rpc_mint.get("fetched_at")],
                  confidence="high" if agree is not False else "medium",
                  interpretation=("An authority can still " + ("mint new supply." if kind == "mint" else "freeze token accounts."))
                  if v else ("Revoked (null) on-chain."),
                  limitations=["An active authority may be a multisig/DAO; Token-2022 extensions can grant similar powers."])


def compute_profile(b: dict) -> dict:
    mint = text(b.get("mint"))
    as_of = ts(b.get("assembled_at")) or 0.0
    tok, tok_ep, tok_t = cg(b, "token")
    info, info_ep, info_t = cg(b, "info")
    _, pools_ep, pools_t = cg(b, "pools")
    hold, hold_ep, hold_t = cg(b, "top_holders")
    rpc = obj(b.get("rpc"))
    rpc_mint = rpc.get("mint") if isinstance(rpc.get("mint"), dict) else None
    ta = obj(dig(tok, "data", "attributes"))
    ia = obj(dig(info, "data", "attributes"))
    price, fdv, mcap = num(ta.get("price_usd")), num(ta.get("fdv_usd")), num(ta.get("market_cap_usd"))
    pools = parse_pools(b, fdv)
    core = [p for p in pools if p["core"]]
    try:
        fee, fee_unparseable = transfer_fee(rpc_mint, parse_safe_int(rpc.get("epoch"), 0, SAFE_INT_MAX)), False
    except UnparseableFeeConfig:
        fee, fee_unparseable = None, True
    M = {}

    # 1. exit liquidity / FDV
    f1 = "L_exit / FDV; L_exit = sum of counter-asset USD in core pools (on-chain verified > CoinGecko composition > TVL/2 estimate)"
    exit_liq = exact_sum(p["exit_usd"] for p in core if p["exit_usd"] is not None) if pools else None
    est = sum(1 for p in core if p["exit_basis"] == "estimate (TVL/2)")
    if exit_liq is None or not fdv:
        M["liquidity_to_fdv"] = unavailable("liquidity_to_fdv", "Exit liquidity / FDV", f1, "ratio", "pools or FDV unavailable")
    else:
        M["liquidity_to_fdv"] = metric("liquidity_to_fdv", "Exit liquidity / FDV", f1, "ratio", exit_liq / fdv, "ok",
                                       inputs={"exit_liquidity_usd": exit_liq, "fdv_usd": fdv, "core_pools": len(core), "estimated_pools": est},
                                       sources=[tok_ep, pools_ep, "solana-rpc:pool state + vaults"], retrieved_at=[tok_t, pools_t],
                                       confidence="high" if est == 0 else "medium",
                                       interpretation="Share of fully diluted value backed by counter-assets in on-chain pools. Reserves are not executable proceeds (see Exit Door).",
                                       limitations=["First page of pools only (<=20).", "CEX liquidity excluded.", "FDV includes locked supply."])
    # 2. turnover
    tvl = exact_sum(p["effective_tvl_usd"] for p in core)
    vol = exact_sum(p["volume_24h_usd"] or 0 for p in core)
    f2 = "V_24h / TVL over core pools"
    if not core or tvl < MIN_LIQUIDITY_USD:
        M["turnover"] = unavailable("turnover", "24h turnover", f2, "1/day", "no core pool liquidity")
    else:
        M["turnover"] = metric("turnover", "24h turnover", f2, "1/day", vol / tvl, "ok", inputs={"volume_24h_usd": vol, "tvl_usd": tvl},
                               sources=[pools_ep], retrieved_at=[pools_t], confidence="medium",
                               interpretation="Times core-pool liquidity traded in 24h; >10x is typical of launch-phase or automated trading.",
                               limitations=["Volume includes bot/arbitrage and possible wash trading."])
    # 3. largest-pool share
    f3 = "max(TVL_i)/sum(TVL_i) over core pools; HHI = sum s_i^2"
    if not core or tvl < MIN_LIQUIDITY_USD:
        M["largest_pool_share"] = unavailable("largest_pool_share", "Largest-pool concentration", f3, "share", "no core pool liquidity")
    else:
        shares = sorted((p["effective_tvl_usd"] / tvl for p in core), reverse=True)
        hhi = exact_sum(s * s for s in shares)
        top = max(core, key=lambda p: p["effective_tvl_usd"])
        M["largest_pool_share"] = metric("largest_pool_share", "Largest-pool concentration", f3, "share", shares[0],
                                         "partial" if len(pools) >= 20 else "ok",
                                         inputs={"largest_pool": top["address"], "largest_pool_name": top["name"], "hhi": hhi, "effective_pools": 1 / hhi},
                                         sources=[pools_ep], retrieved_at=[pools_t], confidence="medium" if len(pools) >= 20 else "high",
                                         interpretation="Dependence of on-chain depth on a single pool.",
                                         limitations=["First page of pools only."])
    # 4. holders
    holders = [h for h in arr(dig(hold, "data", "attributes", "holders")) if isinstance(h, dict)]
    pool_addrs = {p["address"] for p in pools}
    progs = obj(rpc.get("holder_owner_programs"))
    excluded, non_pool = [], []
    for h in sorted(holders, key=by_rank):
        a = text(h.get("address"))  # non-string addresses are treated as missing
        prog = text(progs.get(a)) if a else None
        why = ("liquidity pool account" if a in pool_addrs else KNOWN_POOL_OWNERS.get(a)
               or (f"AMM pool account ({AMM_PROGRAMS[prog][0]})" if prog in AMM_PROGRAMS else None))
        (excluded if why else non_pool).append({**h, "_why": why})
    hb = obj(rpc.get("holders"))
    verification = [{"rank": int_field(h.get("rank")), "owner": short(h["address"]) if not h["_why"] else h["address"],
                     "token_accounts": int_field(obj(hb[h["address"]]).get("token_accounts")),
                     "rel_diff": (abs(num(obj(hb[h["address"]]).get("amount_ui")) - num(h.get("amount"))) / num(h.get("amount")))
                                 if (num(h.get("amount")) and num(obj(hb[h["address"]]).get("amount_ui")) is not None) else None,
                     "is_pool": bool(h["_why"])}
                    for h in sorted(excluded + non_pool, key=by_rank)
                    if text(h.get("address")) and isinstance(hb.get(h["address"]), dict)]  # only well-formed balance records count as checked
    f4 = "sum of the 10 largest non-pool owner balances / total supply"
    if len(non_pool) >= 10:
        v4 = exact_sum(num(h.get("percentage")) or 0 for h in non_pool[:10])
        matched = sum(1 for v in verification if v["rel_diff"] is not None and v["rel_diff"] < 0.01)
        M["top10_holder_share"] = metric("top10_holder_share", "Top-10 holder concentration (ex-pools)", f4, "% of supply", v4, "ok",
                                         inputs={"raw_top10_pct": exact_sum(num(h.get("percentage")) or 0 for h in sorted(holders, key=by_rank)[:10]),
                                                 "excluded": [{"address": h["address"], "reason": h["_why"], "pct": num(h.get("percentage"))} for h in excluded],
                                                 "onchain_verified": matched, "onchain_checked": len(verification), "verification": verification},
                                         sources=[hold_ep, "solana-rpc:getTokenAccountsByOwner"], retrieved_at=[hold_t],
                                         confidence="high" if (verification and matched >= 8) else "medium",
                                         interpretation="Supply held by the ten largest non-pool owners (aggregated across their token accounts).",
                                         limitations=["CoinGecko holder data is Beta.", "Exchanges/custodians appear as single owners.",
                                                      "One entity may control several owners."])
    else:
        M["top10_holder_share"] = unavailable("top10_holder_share", "Top-10 holder concentration (ex-pools)", f4, "% of supply",
                                              "fewer than 10 non-pool holders returned")
    # 5. volatility
    M["volatility"] = volatility(b, as_of)
    # 6/7 authorities
    M["mint_authority"] = authority("mint", rpc_mint, ia.get("mint_authority"))
    M["freeze_authority"] = authority("freeze", rpc_mint, ia.get("freeze_authority"))
    # 8. Token-2022 transfer fee & extensions
    ok_mint = bool(rpc_mint and rpc_mint.get("is_token_mint") is True)
    exts = [text(obj(e).get("extension")) for e in arr(obj(rpc_mint).get("extensions"))]
    if ok_mint and fee_unparseable:
        M["transfer_fee"] = unavailable("transfer_fee", "Token-2022 transfer fee", "transferFeeConfig (current epoch)", "bps",
                                        "transferFeeConfig present but unparseable")
    elif not ok_mint:
        M["transfer_fee"] = unavailable("transfer_fee", "Token-2022 transfer fee", "transferFeeConfig (current epoch)", "bps", "mint not read on-chain")
    else:
        M["transfer_fee"] = metric("transfer_fee", "Token-2022 transfer fee", "transferFeeBasisPoints of the fee config active in the current epoch",
                                   "basis points", fee["bps"] if fee else 0, "ok",
                                   inputs={"program": text(rpc_mint.get("program")), "extensions": exts, "fee": fee,
                                           "risk_extensions": [e for e in exts if e in RISK_EXTENSIONS]},
                                   sources=["solana-rpc:getAccountInfo", "solana-rpc:getEpochInfo"], retrieved_at=[text(rpc_mint.get("fetched_at"))],
                                   confidence="high" if (not fee or fee["epoch_known"]) else "medium",
                                   interpretation=(f"Every transfer pays {fee['bps'] / 100:.2f}% (max {fee['max_fee_tokens']:g} tokens); deducted in Exit Door."
                                                   if fee else "No transfer-fee extension: transfers are not taxed by the token program."),
                                   limitations=["A fee authority can schedule a new rate (effective two epochs later)."] if fee else [])
    # 9. completeness / 10. freshness
    fields = {"price_usd": price, "fdv_usd": fdv, "market_cap_usd": mcap, "pools": pools or None,
              "pool_composition": any(p["composition"] for p in pools) or None, "onchain_pool_verification": any(p["onchain"] for p in pools) or None,
              "top_holders": holders or None, "holder_verification": verification or None,
              "volatility": M["volatility"]["value"], "onchain_mint": rpc_mint if ok_mint else None}
    k = sum(v is not None for v in fields.values())
    M["data_completeness"] = metric("data_completeness", "Data completeness", "available inputs / required inputs", "share", k / len(fields), "ok",
                                    inputs={"missing": [n for n, v in fields.items() if v is None]}, confidence="high",
                                    interpretation=f"{k} of {len(fields)} inputs available.")
    stamps = {"coingecko_token": ts(tok_t), "coingecko_pools": ts(pools_t),
              "holders_provider_update": ts(dig(hold, "data", "attributes", "last_updated_at")),
              "onchain_pool_read": ts(dig(rpc, "pools_read", "fetched_at")),
              "onchain_mint_read": ts(obj(rpc_mint).get("fetched_at"))}
    ages = {n: (as_of - t if t is not None else None) for n, t in stamps.items()}
    known = {n: a for n, a in ages.items() if a is not None}
    if known:
        worst = max(known, key=known.get)
        M["data_freshness"] = metric("data_freshness", "Data freshness", "max over components of (t_report - t_i)", "seconds", known[worst],
                                     "ok" if len(known) == len(ages) else "partial", inputs={"ages_s": ages, "oldest": worst},
                                     confidence="high", interpretation=f"Oldest component: {worst}.")
    else:
        M["data_freshness"] = unavailable("data_freshness", "Data freshness", "max age", "seconds", "no timestamps")

    model = exit_door_model(pools, price, fee, fee_unknown=fee_unparseable)
    holders_exit = []
    if model["status"] == "ok" and len(non_pool) >= 1:
        base = model["scenarios"]["baseline"]
        cum = 0.0
        for i, h in enumerate(non_pool[:10], 1):
            cum += num(h.get("amount")) or 0.0
            if i in (1, 3, 10):
                r = cpmm_sale(cum, base["X_tokens"], base["Y_usd"], fee)
                r.update(top_n=i, mark_value_usd=cum * price)
                holders_exit.append(r)
    model["holder_exit"] = holders_exit

    profile = {
        "methodology_version": METHODOLOGY_VERSION, "as_of": text(b.get("assembled_at")),
        "token": {"mint": mint, "name": text(ta.get("name")) or text(ia.get("name")) or None,
                  "symbol": text(ta.get("symbol")) or text(ia.get("symbol")) or None,
                  "price_usd": price, "fdv_usd": fdv, "market_cap_usd": mcap, "volume_24h_usd": num(dig(ta, "volume_usd", "h24")),
                  "holder_count": num(dig(ia, "holders", "count")), "decimals": num(ta.get("decimals")),
                  "image_url": text(ia.get("image_url")) if text(ia.get("image_url")) not in (None, "", "None", "missing.png") else None},
        "pools": [{k: p[k] for k in ("address", "name", "dex_name", "program", "design", "tvl_usd", "effective_tvl_usd", "volume_24h_usd",
                                     "counter_symbol", "hard_quote", "core", "implausible", "identity", "exit_usd", "exit_basis",
                                     "onchain", "reconciliation", "token_price_usd", "counter_price_usd")} for p in pools],
        "metrics": M, "exit_door": model,
        "errors": {n: text(obj(e).get("error")) for n, e in obj(b.get("cg")).items() if text(obj(e).get("error"))}
                  | {n: text(v) for n, v in rpc.items() if n.endswith("_error") and text(v)},
        "attribution": "Data by CoinGecko API (on-chain DEX data via GeckoTerminal); on-chain verification via Solana JSON-RPC.",
    }
    return profile
