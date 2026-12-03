import pytest

from nexus_solscan.budget import BudgetExceeded, RequestBudget
from nexus_solscan.cache import FileCache
from nexus_solscan.coingecko import ApiError, CoinGeckoClient
from nexus_solscan.credentials import SecretStr
from nexus_solscan.httpclient import TransportError
from nexus_solscan.validation import InvalidAddress

from conftest import FAKE_KEY, MINT, FakeTransport, jresp


def make(script, key, tmp_path, limit=100, cache=None):
    sleeps = []
    t = FakeTransport(script)
    c = CoinGeckoClient(key, RequestBudget(limit, tmp_path / "ledger.jsonl"), cache, transport=t,
                        sleep=sleeps.append, min_interval=0)
    return c, t, sleeps


def test_auth_header_only_on_official_host(key, tmp_path):
    c, t, _ = make([jresp(200, {"gecko_says": "(V3) To the Moon!"})], key, tmp_path)
    r = c.ping()
    assert r.status == 200 and r.data["gecko_says"].endswith("To the Moon!")
    call = t.calls[0]
    assert call["url"].startswith("https://pro-api.coingecko.com/api/v3/ping")
    assert call["headers"]["x-cg-pro-api-key"] == FAKE_KEY
    assert FAKE_KEY not in call["url"]                       # never a query parameter
    assert FAKE_KEY not in r.endpoint


def test_refuses_non_coingecko_host(key, tmp_path):
    with pytest.raises(ValueError):
        CoinGeckoClient(key, RequestBudget(5), base_url="https://evil.example.com/api/v3")
    with pytest.raises(TypeError):
        CoinGeckoClient(FAKE_KEY, RequestBudget(5))             # raw strings rejected


def test_429_retry_honours_retry_after_and_counts_every_attempt(key, tmp_path):
    c, t, sleeps = make([jresp(429, {"status": {"error_code": 429}}, {"retry-after": "3"}),
                         jresp(200, {"ok": 1})], key, tmp_path)
    assert c.get("/ping", use_cache=False).data == {"ok": 1}
    assert len(t.calls) == 2 and c.budget.used == 2
    assert 3.0 in sleeps
    assert [e["status"] for e in c.budget.entries()] == [429, 200]


def test_persistent_5xx_gives_up_after_max_retries(key, tmp_path):
    c, t, _ = make([jresp(503), jresp(503), jresp(503)], key, tmp_path)
    with pytest.raises(ApiError) as e:
        c.get("/ping", use_cache=False)
    assert e.value.status == 503 and len(t.calls) == 3 and c.budget.used == 3


def test_network_error_is_retried_then_reported(key, tmp_path):
    c, t, _ = make([TransportError("URLError: timed out"), TransportError("URLError: reset"), jresp(200, {"ok": 2})], key, tmp_path)
    assert c.get("/ping", use_cache=False).data == {"ok": 2}
    assert [e["status"] for e in c.budget.entries()] == ["network_error", "network_error", 200]
    c2, _, _ = make([TransportError("x")] * 3, key, tmp_path / "b")
    with pytest.raises(ApiError) as e:
        c2.get("/ping", use_cache=False)
    assert e.value.status == "network_error"


def test_client_errors_not_retried_and_parsed(key, tmp_path):
    c, t, _ = make([jresp(401, {"status": {"error_code": 10002, "error_message": "API Key Missing"}})], key, tmp_path)
    with pytest.raises(ApiError) as e:
        c.get("/ping", use_cache=False)
    assert e.value.status == 401 and e.value.error_code == 10002 and len(t.calls) == 1
    c, t, _ = make([jresp(404, {"errors": [{"status": "404", "title": "Not Found"}]})], key, tmp_path / "b")
    with pytest.raises(ApiError) as e:
        c.onchain_token(MINT)
    assert e.value.status == 404


def test_server_echoing_key_is_redacted(key, tmp_path):
    c, _, _ = make([jresp(400, {"status": {"error_code": 10014, "error_message": f"bad key {FAKE_KEY}"}})], key, tmp_path)
    with pytest.raises(ApiError) as e:
        c.get("/ping", use_cache=False)
    assert FAKE_KEY not in str(e.value)


def test_budget_blocks_before_network(key, tmp_path):
    c, t, _ = make([jresp(200, {})], key, tmp_path, limit=0)
    with pytest.raises(BudgetExceeded):
        c.ping()
    assert t.calls == []


def test_cache_hit_costs_nothing_and_stores_no_key(key, tmp_path):
    cache = FileCache(tmp_path / "cache", ttl_seconds=3600)
    c, t, _ = make([jresp(200, {"data": {"id": "x"}})], key, tmp_path, cache=cache)
    r1 = c.onchain_token_info(MINT)
    r2 = c.onchain_token_info(MINT)
    assert not r1.from_cache and r2.from_cache and r1.data == r2.data
    assert len(t.calls) == 1 and c.budget.used == 1
    for f in (tmp_path / "cache").rglob("*.json"):
        assert FAKE_KEY not in f.read_text()


def test_invalid_address_rejected_without_request(key, tmp_path):
    c, t, _ = make([], key, tmp_path)
    for bad in ("", "not-an-address", "0OIl" * 10, MINT + "x", "1" * 31):
        with pytest.raises(InvalidAddress):
            c.onchain_token(bad)
    assert t.calls == [] and c.budget.used == 0
