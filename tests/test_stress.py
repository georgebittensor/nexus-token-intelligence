import math

import pytest

from nexus_solscan import stress as S


def cpmm_out(dx, x, y):
    return y * dx / (x + dx)


def test_size_for_drop_inverts_impact():
    Y = 500_000.0
    for d in S.DROPS:
        s = S.size_for_drop(d, Y)
        assert S.impact_of_sale(s, Y) == pytest.approx(d)


def test_merged_pool_equals_optimal_split_across_cpmm_pools():
    # Two fee-less CPMM pools at the same price P=2: optimal routing splits proportionally to reserves,
    # which is equivalent to trading against one pool with summed reserves.
    P = 2.0
    pools = [(100_000.0, 200_000.0), (50_000.0, 100_000.0)]   # (tokens x, quote y)
    X, Y = sum(p[0] for p in pools), sum(p[1] for p in pools)
    dx = 30_000.0
    merged = cpmm_out(dx, X, Y)
    split = sum(cpmm_out(dx * x / X, x, y) for x, y in pools)
    assert merged == pytest.approx(split)
    r = S.sell_tokens(dx, X, Y)
    assert r["realised_usd"] == pytest.approx(merged)
    assert r["exit_efficiency"] == pytest.approx(X / (X + dx))
    assert r["price_impact"] == pytest.approx(1 - (X / (X + dx)) ** 2)


def test_run_scenarios_uses_exit_values_and_withdrawal():
    pools = [
        {"address": "A", "dex": "d", "tvl_usd": 800_000, "exit_usd": 400_000, "hard_quote": True, "concentrated": False},
        {"address": "B", "dex": "d", "tvl_usd": 200_000, "exit_usd": 100_000, "hard_quote": True, "concentrated": True},
        {"address": "C", "dex": "d", "tvl_usd": 900_000, "exit_usd": 450_000, "hard_quote": False, "concentrated": False},
    ]
    out = S.run_scenarios(pools, price_usd=0.5, holders=[{"address": "h", "amount": 100_000}], fdv_usd=10_000_000)
    assert out["status"] == "ok"
    assert out["inputs"]["Y_quote_usd"] == pytest.approx(500_000)              # non-hard-quote pool excluded
    assert out["inputs"]["concentrated_liquidity_share"] == pytest.approx(0.2)
    assert out["baseline"]["sell_usd_to_move_price"]["-10%"] == pytest.approx(500_000 * (1 / math.sqrt(0.9) - 1))
    w = out["largest_pool_withdrawn"]
    assert w["pool"] == "A" and w["depth_retained"] == pytest.approx(0.2)
    h = out["holder_exit"][0]
    assert h["exit_efficiency"] == pytest.approx(1_000_000 / 1_100_000)


def test_empty_or_missing_inputs_are_unavailable():
    assert S.run_scenarios([], 1.0)["status"] == "unavailable"
    assert S.run_scenarios([{"tvl_usd": 100, "hard_quote": True}], None)["status"] == "unavailable"
    dust = [{"address": "A", "tvl_usd": 200_000, "exit_usd": 1e-7, "hard_quote": True}]   # stale TVL, empty vault
    assert S.run_scenarios(dust, 1.0)["status"] == "unavailable"


def test_single_pool_withdrawal_reports_vanishing_exit():
    out = S.run_scenarios([{"address": "A", "tvl_usd": 100, "exit_usd": 50, "hard_quote": True}], 1.0)
    assert "note" in out["largest_pool_withdrawn"]


def test_dex_name_classification():
    assert S.is_concentrated("Raydium (CLMM)") and S.is_concentrated("Orca") and S.is_concentrated("Meteora DLMM")
    assert not S.is_concentrated("PumpSwap") and not S.is_concentrated("Meteora DAMM v2") and not S.is_concentrated(None)
