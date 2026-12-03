import copy
import json

import pytest

from nexus_solscan.profile import compute_profile
from nexus_solscan.solana_rpc import SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM, RpcError, SolanaRpcClient, classify_owner

from conftest import MINT, OTHER_MINT, POOL_A, POOL_B, SOFT_POOL, SOL, USDC, WALLET_1, FakeTransport, jresp


def rpc(script):
    t = FakeTransport(script)
    return SolanaRpcClient(transport=t, sleep=lambda s: None, min_interval=0), t


def mint_account(program, mint_auth=None, freeze_auth=None, extensions=None):
    info = {"mintAuthority": mint_auth, "freezeAuthority": freeze_auth, "supply": "1000000000", "decimals": 6, "isInitialized": True}
    if extensions is not None:
        info["extensions"] = extensions
    return {"jsonrpc": "2.0", "id": 1, "result": {"context": {"slot": 123}, "value": {
        "owner": program, "data": {"program": "x", "parsed": {"type": "mint", "info": info}}}}}


def test_get_mint_spl_revoked():
    c, t = rpc([jresp(200, mint_account(SPL_TOKEN_PROGRAM))])
    m = c.get_mint(MINT)
    assert m.exists and m.is_token_mint and m.program == "spl-token"
    assert m.mint_authority is None and m.freeze_authority is None and m.supply == 1000.0 and m.slot == 123
    body = json.loads(t.calls[0]["body"])
    assert body["method"] == "getAccountInfo" and body["params"][1]["encoding"] == "jsonParsed"


def test_get_mint_token2022_risk_extensions():
    exts = [{"extension": "permanentDelegate", "state": {"delegate": WALLET_1}}, {"extension": "tokenMetadata", "state": {}}]
    c, _ = rpc([jresp(200, mint_account(TOKEN_2022_PROGRAM, WALLET_1, WALLET_1, exts))])
    m = c.get_mint(MINT)
    assert m.program == "spl-token-2022" and m.mint_authority == WALLET_1
    assert [e["extension"] for e in m.risk_extensions] == ["permanentDelegate"]


def test_nonexistent_account_and_rpc_errors():
    c, _ = rpc([jresp(200, {"jsonrpc": "2.0", "id": 1, "result": {"context": {"slot": 1}, "value": None}})])
    assert c.get_mint(MINT).exists is False
    c, _ = rpc([jresp(200, {"jsonrpc": "2.0", "id": 1, "error": {"code": -32602, "message": "Invalid param"}})])
    with pytest.raises(RpcError):
        c.get_mint(MINT)
    c, t = rpc([jresp(429), jresp(429), jresp(429)])
    with pytest.raises(RpcError):
        c.get_mint(MINT)
    assert len(t.calls) == 3


def test_owner_balance_sums_multiple_token_accounts():
    accts = [{"pubkey": f"acct{i}", "account": {"data": {"parsed": {"info": {"tokenAmount": {"uiAmountString": str(v)}}}}}}
             for i, v in enumerate((10.5, 20.25, 0))]
    c, _ = rpc([jresp(200, {"jsonrpc": "2.0", "id": 1, "result": {"context": {"slot": 9}, "value": accts}})])
    r = c.owner_token_balance(WALLET_1, MINT)
    assert r["token_accounts"] == 3 and r["amount"] == pytest.approx(30.75)


def test_classify_owner():
    assert classify_owner("11111111111111111111111111111111").startswith("wallet")
    assert "PumpSwap" in classify_owner("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA")
    assert classify_owner(None).startswith("no account")


# ----------------------------------------------------------- synthetic bundle
def synthetic_bundle():
    """A small, obviously synthetic evidence bundle (round numbers)."""
    def pool(addr, counter, tvl, vol, dex):
        return {"id": f"solana_{addr}", "type": "pool", "attributes": {
            "address": addr, "name": f"TKN / {counter[:4]}", "reserve_in_usd": str(tvl), "volume_usd": {"h24": str(vol)},
            "base_token_price_usd": "0.5", "quote_token_price_usd": "100" if counter == SOL else "1"},
            "relationships": {"base_token": {"data": {"id": f"solana_{MINT}"}}, "quote_token": {"data": {"id": f"solana_{counter}"}},
                              "dex": {"data": {"id": dex}}}}
    holders = [{"rank": str(i), "address": (POOL_A if i == 2 else f"{WALLET_1[:-2]}{i:02d}"[:44]), "label": "None",
                "amount": str(a), "percentage": str(a / 1e7 * 100)}
               for i, a in enumerate([1_000_000, 800_000, 500_000, 400_000, 300_000, 200_000, 100_000, 90_000, 80_000, 70_000, 60_000], 1)]
    return {
        "schema": 1, "mint": MINT, "assembled_at": "2026-12-01T12:00:00+00:00",
        "cg": {
            "token": {"endpoint": f"/onchain/networks/solana/tokens/{MINT}", "fetched_at": "2026-12-01T11:59:00+00:00", "data": {
                "data": {"attributes": {"name": "Synthetic", "symbol": "TKN", "price_usd": "0.5", "fdv_usd": "5000000",
                                        "market_cap_usd": "None", "total_reserve_in_usd": "300000", "volume_usd": {"h24": "900000"}}},
                "included": [{"attributes": {"address": POOL_A, "base_token_liquidity_usd": "200000", "quote_token_liquidity_usd": "200000",
                                             "base_token_balance": "400000"},
                              "relationships": {"base_token": {"data": {"id": f"solana_{MINT}"}}, "quote_token": {"data": {"id": f"solana_{SOL}"}}}}]}},
            "info": {"endpoint": f"/onchain/networks/solana/tokens/{MINT}/info", "fetched_at": "2026-12-01T11:59:10+00:00", "data": {
                "data": {"attributes": {"mint_authority": "no", "freeze_authority": "no",
                                        "holders": {"count": "1000", "distribution_percentage": {"top_10": "35.4"}, "last_updated": "2026-12-01T11:00:00Z"}}}}},
            "pools": {"endpoint": f"/onchain/networks/solana/tokens/{MINT}/pools", "fetched_at": "2026-12-01T11:59:20+00:00", "data": {
                "data": [pool(POOL_A, SOL, 400_000, 800_000, "pumpswap"), pool(POOL_B, USDC, 100_000, 100_000, "meteora")],
                "included": [{"id": "pumpswap", "type": "dex", "attributes": {"name": "PumpSwap"}},
                             {"id": "meteora", "type": "dex", "attributes": {"name": "Meteora"}}]}},
            "top_holders": {"endpoint": "th", "fetched_at": "2026-12-01T11:59:30+00:00",
                            "data": {"data": {"attributes": {"last_updated_at": "2026-12-01T11:30:00Z", "holders": holders}}}},
            "ohlcv_day": {"endpoint": "ohlcv", "fetched_at": "2026-12-01T11:59:40+00:00", "data": {"data": {"attributes": {
                "ohlcv_list": [[1795996800 - i * 86400, 1, 1, 1, 0.5 * (1.02 if i % 2 else 0.98), 1] for i in range(30)]}}}},
        },
        "rpc": {
            "mint": {"address": MINT, "exists": True, "is_token_mint": True, "program": "spl-token", "program_id": SPL_TOKEN_PROGRAM,
                     "mint_authority": None, "freeze_authority": None, "supply_raw": 10_000_000_000_000, "decimals": 6,
                     "extensions": [], "slot": 1, "fetched_at": "2026-12-01T11:59:50+00:00"},
            "account_programs": {POOL_A: "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA", POOL_B: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo"},
            "holder_balances": {},
            "pool_vaults": {},
        },
    }


def test_profile_is_deterministic_and_complete():
    b = synthetic_bundle()
    p1, p2 = compute_profile(copy.deepcopy(b)), compute_profile(copy.deepcopy(b))
    assert p1["fingerprint"] == p2["fingerprint"]
    m = p1["metrics"]
    # exit liquidity: pool A composition (200k) + pool B TVL/2 (50k) = 250k; FDV 5M
    assert m["liquidity_to_fdv"]["value"] == pytest.approx(250_000 / 5_000_000)
    assert m["volume_to_liquidity"]["value"] == pytest.approx(900_000 / 500_000)
    assert m["largest_pool_share"]["value"] == pytest.approx(0.8)
    assert m["mint_authority"]["value"] == "revoked" and m["mint_authority"]["inputs"]["sources_agree"] is True
    assert m["top10_holder_share"]["inputs"]["excluded_pool_accounts"][0]["address"] == POOL_A
    pools = {x["address"]: x for x in p1["liquidity_accounting"]["pools"]}
    assert pools[POOL_B]["design"] == "concentrated" and pools[POOL_B]["design_source"] == "on-chain program id"
    assert p1["token"]["market_cap_usd"] is None                     # "None" string -> unavailable, not 0
    assert m["volatility_daily_logret"]["status"] == "ok"
    assert p1["stress"]["status"] == "ok"


def test_missing_endpoints_degrade_to_unavailable():
    b = synthetic_bundle()
    for k in ("top_holders", "ohlcv_day", "info"):
        b["cg"][k] = {"endpoint": k, "status": 500, "error": "HTTP 500", "data": None}
    b["rpc"] = {"mint_error": "getAccountInfo: HTTP 429"}
    p = compute_profile(b)
    m = p["metrics"]
    assert m["top10_holder_share"]["status"] == "unavailable" and m["top10_holder_share"]["value"] is None
    assert m["volatility_daily_logret"]["status"] == "unavailable"
    assert m["mint_authority"]["status"] == "unavailable"
    assert m["data_completeness"]["value"] < 0.7
    assert set(p["errors"]) >= {"top_holders", "ohlcv_day", "info", "mint_error"}


def test_onchain_reserve_conflict_overrides_stale_reported_tvl():
    b = synthetic_bundle()
    b["rpc"]["pool_vaults"] = {POOL_A: {"token": {"amount": 0.02, "token_accounts": 1, "slot": 5, "fetched_at": "t"},
                                        "counter": {"amount": 1e-9, "token_accounts": 1}}}
    p = compute_profile(b)
    la = p["liquidity_accounting"]
    assert la["pools_verified_onchain"] == 1 and len(la["reserve_conflicts"]) == 1
    assert la["reserve_conflicts"][0]["basis_used"] == "on-chain vault balance"
    assert p["metrics"]["liquidity_to_fdv"]["confidence"] == "low"
    # only pool B (TVL/2 = 50k) still contributes real exit liquidity
    assert p["metrics"]["liquidity_to_fdv"]["value"] == pytest.approx(50_000 / 5_000_000, rel=1e-6)


def test_soft_quote_and_implausible_pools_excluded_from_tvl_metrics():
    b = synthetic_bundle()
    other = OTHER_MINT
    # A pool where our token is the QUOTE of another long-tail token, with an absurd reported TVL (> 2x FDV).
    b["cg"]["pools"]["data"]["data"].append({
        "attributes": {"address": SOFT_POOL, "name": "OTHER / TKN", "reserve_in_usd": "345000000",
                       "volume_usd": {"h24": "8000"}, "base_token_price_usd": "0.35", "quote_token_price_usd": "0.5"},
        "relationships": {"base_token": {"data": {"id": f"solana_{other}"}}, "quote_token": {"data": {"id": f"solana_{MINT}"}},
                          "dex": {"data": {"id": "stonkfun"}}}})
    p = compute_profile(b)
    la, m = p["liquidity_accounting"], p["metrics"]
    assert la["core_pools"] == 2 and len(la["implausible_pools"]) == 1
    assert m["volume_to_liquidity"]["value"] == pytest.approx(900_000 / 500_000)   # unchanged by the bogus pool
    assert m["largest_pool_share"]["value"] == pytest.approx(0.8)
    assert m["liquidity_to_fdv"]["value"] == pytest.approx(250_000 / 5_000_000)
