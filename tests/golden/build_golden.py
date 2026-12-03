"""Build SYNTHETIC golden vectors for Python <-> TypeScript engine parity.

Every bundle here is synthetic (round numbers, synthetic addresses derived from
sha256("nexus-solscan-synthetic-<name>")). Real public constants are used only for
program ids and the SOL/USDC mints, which the classification logic depends on.

    python tests/golden/build_golden.py            # writes web/tests/golden/*.json
"""

from __future__ import annotations

import copy
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "prototype"))
from nexus_solscan.engine_v2 import compute_profile  # noqa: E402
from nexus_solscan.pool_state import b58encode  # noqa: E402

OUT = ROOT / "web" / "tests" / "golden"
SOL = "So11111111111111111111111111111111111111112"
USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
PUMPSWAP = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA"
DLMM = "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo"
UNKNOWN_PROG = None


def addr(name: str) -> str:
    return b58encode(hashlib.sha256(f"nexus-solscan-synthetic-{name}".encode()).digest())


MINT, OTHER = addr("mint"), addr("other-mint")
PA, PB, PC, PD = addr("pool-a"), addr("pool-b"), addr("pool-c"), addr("pool-d")
DAY = 86400
T0 = 1796083200  # 2026-12-01T00:00:00Z


def pool(a, base, quote, tvl, vol, dex, bp, qp):
    return {"attributes": {"address": a, "name": f"P-{a[:4]}", "reserve_in_usd": str(tvl), "volume_usd": {"h24": str(vol)},
                           "base_token_price_usd": str(bp), "quote_token_price_usd": str(qp)},
            "relationships": {"base_token": {"data": {"id": f"solana_{base}"}}, "quote_token": {"data": {"id": f"solana_{quote}"}},
                              "dex": {"data": {"id": dex}}}}


def multi(a, base_bal, quote_bal):
    return {"attributes": {"address": a, "base_token_balance": str(base_bal), "quote_token_balance": str(quote_bal)}}


def validation(token_amt, ctr_amt, counter_mint, dec=6):
    return {"status": "verified", "reason": "pool state references both vaults; vault mints match", "token_side": "a",
            "token_vault": addr("vault-t"), "counter_vault": addr("vault-c"), "counter_mint": counter_mint,
            "token_amount": {"raw": str(int(token_amt * 10 ** dec)), "decimals": dec, "ui": str(token_amt)},
            "counter_amount": {"raw": "0", "decimals": 9, "ui": str(ctr_amt)}}


def holders(n=12, pool_rank=2):
    out = []
    for i in range(1, n + 1):
        amount = 1_000_000 / i
        out.append({"rank": str(i), "address": PA if i == pool_rank else addr(f"wallet-{i}"), "label": "None",
                    "amount": str(amount), "percentage": str(amount / 10_000_000 * 100)})
    return out


def base_bundle():
    ohlcv = [[T0 - i * DAY, 1, 1, 1, 0.5 * (1.03 if i % 3 == 0 else 0.98 if i % 2 else 1.01), 1000] for i in range(1, 41)]
    return {
        "schema": 2, "mint": MINT, "assembled_at": "2026-12-01T12:00:00+00:00",
        "cg": {
            "token": {"endpoint": f"/onchain/networks/solana/tokens/{MINT}", "fetched_at": "2026-12-01T11:58:00+00:00",
                      "data": {"data": {"attributes": {"name": "Synthetic", "symbol": "SYN", "price_usd": "0.5", "fdv_usd": "5000000",
                                                       "market_cap_usd": "4000000", "volume_usd": {"h24": "900000"}, "decimals": "6"}}}},
            "info": {"endpoint": "info", "fetched_at": "2026-12-01T11:58:05+00:00",
                     "data": {"data": {"attributes": {"mint_authority": "no", "freeze_authority": "no", "holders": {"count": "1234"}}}}},
            "pools": {"endpoint": f"/onchain/networks/solana/tokens/{MINT}/pools", "fetched_at": "2026-12-01T11:58:10+00:00", "data": {
                "data": [pool(PA, MINT, SOL, 400_000, 800_000, "pumpswap", 0.5, 100), pool(PB, MINT, USDC, 100_000, 100_000, "meteora", 0.5, 1)],
                "included": [{"id": "pumpswap", "type": "dex", "attributes": {"name": "PumpSwap"}},
                             {"id": "meteora", "type": "dex", "attributes": {"name": "Meteora"}}]}},
            "pools_multi": {"endpoint": "multi", "fetched_at": "2026-12-01T11:58:12+00:00",
                            "data": {"data": [multi(PA, 400_000, 2_000), multi(PB, 120_000, 40_000)]}},
            "top_holders": {"endpoint": "th", "fetched_at": "2026-12-01T11:58:20+00:00",
                            "data": {"data": {"attributes": {"last_updated_at": "2026-12-01T11:30:00Z", "holders": holders()}}}},
            "ohlcv_day": {"endpoint": "ohlcv", "fetched_at": "2026-12-01T11:58:30+00:00", "data": {"data": {"attributes": {"ohlcv_list": ohlcv}}}},
        },
        "rpc": {
            "mint": {"address": MINT, "exists": True, "is_token_mint": True, "program": "spl-token", "mint_authority": None,
                     "freeze_authority": None, "supply_raw": "10000000000000", "decimals": 6, "extensions": [], "slot": 100,
                     "fetched_at": "2026-12-01T11:59:00+00:00"},
            "epoch": 1000,
            "pools": {PA: {"owner_program": PUMPSWAP, "validation": validation(400_000, 2_000, SOL)},
                      PB: {"owner_program": DLMM, "validation": None}},
            "pools_read": {"fetched_at": "2026-12-01T11:59:10+00:00", "slot": 101},
            "holders": {addr(f"wallet-{i}"): {"token_accounts": 2 if i == 1 else 1, "amount_ui": str(1_000_000 / i)} for i in (1, 3, 4)},
            "holder_owner_programs": {},
        },
    }


def cases():
    c = {"cpmm_verified": base_bundle()}

    b = base_bundle()  # XTEN-like: verified vaults hold ~nothing vs reported 400k
    b["rpc"]["pools"][PA]["validation"] = validation(0.02355, 1e-9, SOL)
    c["reserve_conflict"] = b

    b = base_bundle()  # STONK-like: soft-quote pool with implausible reported TVL
    b["cg"]["pools"]["data"]["data"].append(pool(PC, OTHER, MINT, 345_000_000, 8_000, "stonkfun", 0.35, 0.5))
    c["soft_and_implausible"] = b

    b = base_bundle()  # Token-2022 transfer fee + active freeze + pending change
    b["rpc"]["mint"].update(program="spl-token-2022", freeze_authority=addr("freeze-auth"), extensions=[
        {"extension": "transferFeeConfig", "state": {"newerTransferFee": {"epoch": 1002, "maximumFee": 5000000000, "transferFeeBasisPoints": 250},
                                                    "olderTransferFee": {"epoch": 900, "maximumFee": 1000000000000000, "transferFeeBasisPoints": 100},
                                                    "transferFeeConfigAuthority": addr("fee-auth")}},
        {"extension": "permanentDelegate", "state": {"delegate": addr("delegate")}}])
    c["token2022_fee"] = b

    b = base_bundle()  # missing data everywhere
    for k in ("top_holders", "ohlcv_day", "info", "pools_multi"):
        b["cg"][k] = {"endpoint": k, "status": 500, "error": "HTTP 500", "data": None}
    b["rpc"] = {"mint_error": "getAccountInfo: HTTP 429", "pools_error": "getMultipleAccounts: HTTP 429"}
    c["missing_data"] = b

    b = base_bundle()  # on-chain read 2h after CoinGecko -> not comparable
    b["rpc"]["pools_read"]["fetched_at"] = "2026-12-01T14:00:00+00:00"
    b["assembled_at"] = "2026-12-01T14:00:30+00:00"
    c["not_comparable"] = b

    b = base_bundle()  # daily series too short -> hourly fallback
    b["cg"]["ohlcv_day"]["data"]["data"]["attributes"]["ohlcv_list"] = [[T0 - DAY, 1, 1, 1, 0.5, 1]]
    b["cg"]["ohlcv_hour"] = {"endpoint": "ohlcv_hour", "fetched_at": "2026-12-01T11:58:40+00:00", "data": {"data": {"attributes": {
        "ohlcv_list": [[T0 + 3600 * i, 1, 1, 1, 0.5 * (1.01 if i % 2 else 0.995), 10] for i in range(0, 11)]}}}}
    c["hourly_fallback"] = b
    b = base_bundle()  # malformed upstream shapes: the engine must degrade, never crash (C8 M1 hardening)
    pools = b["cg"]["pools"]["data"]
    pools["data"] += [5, "x", None, {"attributes": [1, 2]}, {"attributes": {"address": PD, "reserve_in_usd": "10"}, "relationships": "bad"}]
    pools["included"] += [None, "x", {"type": "dex", "id": 7, "attributes": {"name": "NumericId"}}]
    b["cg"]["pools_multi"]["data"] = {"oops": 1}                      # object where a list is expected
    b["cg"]["info"]["data"] = ["not", "an", "object"]
    b["cg"]["top_holders"]["data"]["data"]["attributes"]["holders"] += [None, "x", 5]
    b["cg"]["ohlcv_day"]["data"]["data"]["attributes"]["ohlcv_list"] += ["row", [1, 2], {"t": 1}, None]
    b["rpc"]["epoch"] = "not-a-number"
    b["rpc"]["holder_owner_programs"] = "bad"
    b["rpc"]["holders"] = {addr("wallet-1"): "bad", addr("wallet-3"): {"token_accounts": 1}}
    b["rpc"]["pools"] = {PA: "garbage", PB: {"owner_program": DLMM, "validation": {
        "status": "verified", "counter_mint": USDC, "token_amount": {"ui": "x"}, "counter_amount": {"ui": "1"}}}}
    b["rpc"]["mint"].update(program="spl-token-2022", extensions=[None, "x", {"extension": "transferFeeConfig", "state": {
        "newerTransferFee": {"epoch": "abc", "maximumFee": "1", "transferFeeBasisPoints": 50}, "olderTransferFee": {}}}])
    c["malformed_shapes"] = b

    # D1 (C8 M1 review): non-string keys/ids and JavaScript prototype names ("constructor", "hasOwnProperty",
    # "toString") where addresses, program ids or extension names are expected. Before the fix, Python raised
    # "unhashable type" and TypeScript raised "function is not iterable" / misclassified pools and holders.
    b = base_bundle()
    hs = b["cg"]["top_holders"]["data"]["data"]["attributes"]["holders"]
    hs[4]["address"] = [addr("wallet-5")]          # list address (rank 5): treated as missing, still a holder
    hs[5]["address"] = {"a": addr("wallet-6")}     # object address (rank 6)
    hs[6]["address"] = "constructor"               # prototype name (rank 7): matched via OWN keys only (owner map below)
    b["rpc"]["holder_owner_programs"] = {addr("wallet-8"): [PUMPSWAP], "constructor": PUMPSWAP, addr("wallet-9"): "toString"}
    b["rpc"]["holders"].update({"constructor": {"token_accounts": 1, "amount_ui": "142857.14"}, "toString": "bad"})
    pools = b["cg"]["pools"]["data"]
    pools["data"] += [pool(PC, MINT, SOL, 50_000, 10, "constructor", 0.5, 100),       # dex id "constructor"
                      pool(PD, MINT, SOL, 60_000, 10, "meteora", 0.5, 100),
                      pool(addr("pool-f"), MINT, "constructor", 80_000, 10, "meteora", 0.5, 1)]  # quote id "constructor"
    pools["data"][-2]["attributes"]["address"] = [PD]                                   # list pool address
    pools["data"].append(pool(addr("pool-e"), MINT, USDC, 70_000, 10, "meteora", 0.5, 1))
    b["cg"]["pools_multi"]["data"]["data"].append({"attributes": {"address": [PB], "base_token_balance": "1", "quote_token_balance": "1"}})
    b["rpc"]["pools"][PB]["owner_program"] = "hasOwnProperty"
    b["rpc"]["pools"][PC] = {"owner_program": [DLMM], "validation": None}
    b["rpc"]["pools"][addr("pool-e")] = {"owner_program": "constructor", "validation": None}
    b["rpc"]["mint"].update(program="spl-token-2022", extensions=[
        {"extension": "constructor"}, {"extension": ["permanentDelegate"]}, {"extension": "permanentDelegate", "state": {}}])
    c["malformed_keys"] = b

    # D2 (C8 M1 review) + T3: out-of-range Token-2022 fee fields. Negative decimals made TypeScript throw
    # (RangeError on 10n ** dec); huge decimals made Python compute 10 ** dec without bound. Every pool is a
    # verified CPMM, so baseline confidence would be HIGH: the unparseable fee must cap it at LOW.
    b = base_bundle()
    b["cg"]["pools"]["data"]["data"] = b["cg"]["pools"]["data"]["data"][:1]
    b["rpc"]["mint"].update(program="spl-token-2022", decimals=-3, extensions=[{"extension": "transferFeeConfig", "state": {
        "newerTransferFee": {"epoch": 990, "maximumFee": 5000, "transferFeeBasisPoints": 100},
        "olderTransferFee": {"epoch": 900, "maximumFee": 5000, "transferFeeBasisPoints": 100}}}])
    c["malformed_fee_bounds"] = b

    # M1.5 WS3 (B1): numbers outside the safe-integer range and integers given as text. Full-width u64 values are
    # accepted only as exact decimal text; a JSON number above 2^53 - 1 is rejected in both engines (Python reads it
    # exactly, JavaScript rounds it), never rounded. Display integers (slot, token_decimals, token_accounts, rank) are
    # safe integers or null. Before WS3 the engines disagreed here: Python read the older entry's JSON-number u64::MAX
    # exactly (no pending change), TypeScript rounded it to 2^64 (pending change).
    b = base_bundle()
    b["rpc"]["mint"].update(program="spl-token-2022", slot=2**53 + 1, extensions=[{"extension": "transferFeeConfig", "state": {
        "newerTransferFee": {"epoch": 990, "maximumFee": "18446744073709551615", "transferFeeBasisPoints": "250"},
        "olderTransferFee": {"epoch": 990, "maximumFee": 2**64 - 1, "transferFeeBasisPoints": 250}}}])
    b["rpc"]["epoch"] = 2**64 - 1                                      # current epoch outside the safe range: unknown
    b["rpc"]["pools_read"]["slot"] = "476414805"                       # digit text: a safe integer
    b["rpc"]["pools"][PA]["validation"]["token_amount"]["decimals"] = "6"
    b["rpc"]["holders"][addr("wallet-1")]["token_accounts"] = 2.5      # not a whole number
    b["rpc"]["holders"][addr("wallet-3")]["token_accounts"] = 2**53    # outside the safe range
    b["rpc"]["holders"][addr("wallet-4")]["token_accounts"] = "3"      # digit text
    b["cg"]["top_holders"]["data"]["data"]["attributes"]["holders"][2]["rank"] = "3.5"  # still sorts third; shown as missing
    c["malformed_numbers"] = b
    return c


def build(write=True):
    out = {}
    for name, bundle in cases().items():
        out[name] = {"description": "SYNTHETIC golden vector (not market data)", "bundle": bundle,
                     "expected": compute_profile(copy.deepcopy(bundle))}
    if write:
        OUT.mkdir(parents=True, exist_ok=True)
        for name, v in out.items():
            (OUT / f"{name}.json").write_text(json.dumps(v, indent=1, sort_keys=True))
    return out


if __name__ == "__main__":
    build()
    print(f"wrote {len(cases())} golden vectors to {OUT}")
