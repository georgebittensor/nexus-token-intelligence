import math
import statistics

import pytest

from nexus_solscan import metrics as M
from nexus_solscan.validation import is_valid_solana_address

DAY = 86400
NOW = 100 * DAY + 3600   # 1h into day 100


def series(closes, start_day=50, step=DAY):
    return [[(start_day * DAY) + i * step, c, c, c, c, 1.0] for i, c in enumerate(closes)]


def test_num_never_invents_values():
    for missing in (None, "None", "", "abc", float("nan"), float("inf"), True):
        assert M.num(missing) is None
    assert M.num("0") == 0.0 and M.num("1.5") == 1.5


def test_liquidity_to_fdv():
    m = M.liquidity_to_fdv(250_000, 600_000, 10_000_000)
    assert m.value == pytest.approx(0.025) and m.status == "ok"
    assert m.inputs["tvl_to_fdv_conventional"] == pytest.approx(0.06)
    for args in ((None, 1, 10), (1, 1, None), (1, 1, 0)):
        u = M.liquidity_to_fdv(*args)
        assert u.value is None and u.status == "unavailable"


def test_volume_to_liquidity():
    assert M.volume_to_liquidity(3_000_000, 1_500_000).value == pytest.approx(2.0)
    assert M.volume_to_liquidity(None, 1).status == "unavailable"
    assert M.volume_to_liquidity(1, 0).status == "unavailable"


def test_pool_concentration_hhi():
    pools = [{"address": "a", "dex": "x", "tvl_usd": 600}, {"address": "b", "dex": "y", "tvl_usd": 300},
             {"address": "c", "dex": "z", "tvl_usd": 100}, {"address": "d", "dex": "z", "tvl_usd": None}]
    m = M.pool_concentration(pools, page_full=False)
    assert m.value == pytest.approx(0.6)
    assert m.inputs["hhi"] == pytest.approx(0.36 + 0.09 + 0.01)
    assert m.inputs["effective_pool_count"] == pytest.approx(1 / 0.46)
    assert M.pool_concentration(pools, page_full=True).status == "partial"
    assert M.pool_concentration([], page_full=False).status == "unavailable"


def test_top10_excludes_pool_accounts():
    holders = [{"rank": i, "address": f"addr{i}", "percentage": p} for i, p in enumerate([30, 10, 5, 5, 4, 4, 3, 3, 2, 2, 1, 1], 1)]
    m = M.top10_concentration(cg_distribution_top10=68.0, cg_holders=holders, pool_addresses={"addr1"})
    assert m.inputs["recomputed_top10_pct"] == pytest.approx(68.0)
    assert m.inputs["top10_ex_pool_pct"] == pytest.approx(68 - 30 + 1)   # pool removed, 11th holder enters
    assert m.value == pytest.approx(39.0)
    assert m.inputs["excluded_pool_accounts"][0]["address"] == "addr1"
    assert M.top10_concentration().status == "unavailable"


def test_volatility_matches_reference_implementation():
    closes = [1.0, 1.1, 0.99, 1.2, 1.15, 1.3, 1.25, 1.4, 1.38, 1.5, 1.45, 1.6, 1.62, 1.55, 1.7, 1.66, 1.8, 1.75, 1.9, 1.85, 2.0, 1.95]
    m = M.return_volatility(series(closes), now_ts=NOW)
    rets = [math.log(b / a) for a, b in zip(closes, closes[1:])]
    assert m.inputs["sigma_daily"] == pytest.approx(statistics.stdev(rets))
    assert m.value == pytest.approx(statistics.stdev(rets) * math.sqrt(365))
    assert m.status == "ok" and m.inputs["returns_used"] == 21


def test_volatility_drops_inprogress_candle_and_skips_gaps():
    rows = series([1, 2, 4, 8, 16, 32, 64, 128, 256, 512])
    for r in rows[5:]:
        r[0] += DAY                       # create a single one-day gap between rows 4 and 5
    rows.append([int(NOW // DAY) * DAY, 1, 1, 1, 9999, 1])   # today's incomplete candle must be ignored
    m = M.return_volatility(rows, now_ts=NOW)
    assert m.inputs["gaps_skipped"] == 1
    assert m.inputs["returns_used"] == 8
    assert m.inputs["sigma_daily"] == pytest.approx(0.0, abs=1e-12)     # constant log2 growth
    assert m.status == "partial" and m.confidence == "low"


def test_volatility_insufficient_history_is_unavailable():
    m = M.return_volatility(series([1, 1.1, 1.2]), now_ts=NOW)
    assert m.value is None and m.status == "unavailable"


def test_hourly_resolution_annualisation_flagged():
    closes = [1 + 0.01 * ((-1) ** i) for i in range(30)]
    m = M.return_volatility(series(closes, start_day=99 * 24, step=3600), now_ts=10**9, step=3600)
    rets = [math.log(b / a) for a, b in zip(closes, closes[1:])]
    assert m.value == pytest.approx(statistics.stdev(rets) * math.sqrt(8760))
    assert m.confidence == "low" and any("not directly comparable" in x for x in m.limitations)


def test_authority_status():
    a = M.authority_status("mint", rpc_exists=True, rpc_value=None, cg_value="no")
    assert a.value == "revoked" and a.inputs["sources_agree"] is True and a.confidence == "high"
    b = M.authority_status("freeze", rpc_exists=True, rpc_value="Abc", cg_value="no")
    assert b.value == "active" and b.inputs["sources_agree"] is False and "authoritative" in b.interpretation
    c = M.authority_status("mint", rpc_exists=False, rpc_value=None, cg_value=None)
    assert c.value is None and c.status == "unavailable"
    d = M.authority_status("mint", rpc_exists=False, rpc_value=None, cg_value="yes")
    assert d.value == "active" and d.status == "partial" and d.confidence == "low"


def test_completeness_and_freshness():
    c = M.data_completeness({"a": 1, "b": None, "c": 0, "d": "x"})
    assert c.value == pytest.approx(0.75)
    f = M.data_freshness({"x": 1000.0, "y": 4000.0, "z": None}, now_ts=5000.0)
    assert f.value == 4000.0 and f.inputs["oldest_component"] == "x" and f.status == "partial"
    assert M.data_freshness({"x": None}, now_ts=1).status == "unavailable"


def test_address_validation():
    assert is_valid_solana_address("So11111111111111111111111111111111111111112")
    assert is_valid_solana_address("11111111111111111111111111111111")
    for bad in ("", "0x1234", "So1111111111111111111111111111111111111111O", "abc", "1" * 45):
        assert not is_valid_solana_address(bad)
