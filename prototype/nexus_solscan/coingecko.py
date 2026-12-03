"""CoinGecko Pro API client (REST + on-chain/GeckoTerminal endpoints).

Safety properties:
* The key is only ever attached as the ``x-cg-pro-api-key`` header, and only
  to URLs on the official ``pro-api.coingecko.com`` host (never a query param).
* Every network attempt (including retries/failures) is recorded in the
  :class:`RequestBudget` ledger *without* headers; the budget is enforced.
* Responses are cached (no credentials in keys or entries).
* 429/5xx/network errors are retried with bounded exponential backoff that
  honours ``Retry-After``; other 4xx raise :class:`ApiError` immediately.
"""

from __future__ import annotations

import time
import urllib.parse
from dataclasses import dataclass, field
from datetime import datetime, timezone

from .budget import RequestBudget
from .cache import FileCache, NullCache, cache_key
from .credentials import SecretStr, redact
from .httpclient import RawResponse, TransportError, urllib_transport
from .validation import validate_solana_address

BASE_URL = "https://pro-api.coingecko.com/api/v3"
ALLOWED_HOST = "pro-api.coingecko.com"
NETWORK = "solana"
RETRYABLE = {429, 500, 502, 503, 504, 408}


class ApiError(RuntimeError):
    def __init__(self, status: int | str, endpoint: str, message: str = "", error_code: int | None = None):
        self.status = status
        self.endpoint = endpoint
        self.error_code = error_code
        self.message = message
        super().__init__(f"HTTP {status} on {endpoint}" + (f" (code {error_code})" if error_code else "") + (f": {message}" if message else ""))


@dataclass
class ApiResult:
    endpoint: str          # path + query, no credentials
    status: int
    data: object
    fetched_at: str        # ISO-8601 UTC time the data was retrieved from the network
    from_cache: bool = False
    headers: dict = field(default_factory=dict)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _parse_error(body) -> tuple[str, int | None]:
    if isinstance(body, dict):
        st = body.get("status")
        if isinstance(st, dict):
            return str(st.get("error_message", ""))[:200], st.get("error_code")
        if "error" in body:
            err = body["error"]
            return (str(err.get("message", err)) if isinstance(err, dict) else str(err))[:200], None
        if "errors" in body:
            return str(body["errors"])[:200], None
    return "", None


class CoinGeckoClient:
    def __init__(
        self,
        api_key: SecretStr,
        budget: RequestBudget,
        cache: FileCache | NullCache | None = None,
        *,
        transport=urllib_transport,
        timeout: float = 20.0,
        max_retries: int = 2,
        backoff_base: float = 1.5,
        min_interval: float = 0.2,
        sleep=time.sleep,
        base_url: str = BASE_URL,
    ) -> None:
        if not isinstance(api_key, SecretStr):
            raise TypeError("api_key must be a SecretStr")
        if urllib.parse.urlparse(base_url).hostname != ALLOWED_HOST:
            raise ValueError(f"refusing to send the API key to non-CoinGecko host: {base_url}")
        self._key = api_key
        self.budget = budget
        self.cache = cache or NullCache()
        self.transport = transport
        self.timeout = timeout
        self.max_retries = max_retries
        self.backoff_base = backoff_base
        self.min_interval = min_interval
        self.sleep = sleep
        self.base_url = base_url.rstrip("/")
        self._last_call = 0.0

    # ------------------------------------------------------------------ core
    def get(self, path: str, params: dict | None = None, *, use_cache: bool = True) -> ApiResult:
        params = {k: v for k, v in (params or {}).items() if v is not None}
        query = urllib.parse.urlencode(sorted(params.items()))
        endpoint = path + (f"?{query}" if query else "")
        key = cache_key("coingecko", path, params)
        if use_cache:
            hit = self.cache.get(key)
            if hit is not None:
                return ApiResult(endpoint, hit["status"], hit["data"], hit["fetched_at"], True)

        url = f"{self.base_url}{endpoint}"
        assert urllib.parse.urlparse(url).hostname == ALLOWED_HOST
        headers = {"accept": "application/json", "x-cg-pro-api-key": self._key.reveal()}
        last_error: Exception | None = None
        for attempt in range(1, self.max_retries + 2):
            self.budget.check()
            wait = self.min_interval - (time.monotonic() - self._last_call)
            if wait > 0:
                self.sleep(wait)
            self._last_call = time.monotonic()
            try:
                resp: RawResponse = self.transport("GET", url, headers, None, self.timeout)
            except TransportError as exc:
                self.budget.record(endpoint, "network_error", attempt=attempt, note=redact(str(exc), self._key)[:120])
                last_error = exc
                if attempt <= self.max_retries:
                    self.sleep(self.backoff_base * 2 ** (attempt - 1))
                    continue
                raise ApiError("network_error", endpoint, redact(str(exc), self._key)) from None
            self.budget.record(endpoint, resp.status, attempt=attempt)
            body = resp.json()
            if resp.status == 200:
                fetched = _now_iso()
                if use_cache:
                    self.cache.put(key, {"status": 200, "data": body, "fetched_at": fetched, "endpoint": endpoint})
                kept = {k: v for k, v in resp.headers.items() if k.startswith("x-ratelimit") or k in ("retry-after", "cache-control", "age")}
                return ApiResult(endpoint, 200, body, fetched, False, kept)
            msg, code = _parse_error(body)
            msg = redact(msg, self._key)
            if resp.status in RETRYABLE and attempt <= self.max_retries:
                retry_after = resp.headers.get("retry-after")
                try:
                    delay = min(float(retry_after), 60.0) if retry_after else self.backoff_base * 2 ** (attempt - 1)
                except ValueError:
                    delay = self.backoff_base * 2 ** (attempt - 1)
                last_error = ApiError(resp.status, endpoint, msg, code)
                self.sleep(delay)
                continue
            raise ApiError(resp.status, endpoint, msg, code)
        raise last_error or ApiError("unknown", endpoint)  # pragma: no cover

    # ------------------------------------------------------------- endpoints
    def ping(self) -> ApiResult:
        return self.get("/ping", use_cache=False)

    def key_usage(self) -> ApiResult:
        return self.get("/key", use_cache=False)

    def onchain_token(self, address: str, *, top_pools: bool = True, composition: bool = True) -> ApiResult:
        a = validate_solana_address(address)
        params = {"include": "top_pools", "include_composition": "true"} if top_pools else {}
        if top_pools and not composition:
            params.pop("include_composition")
        return self.get(f"/onchain/networks/{NETWORK}/tokens/{a}", params)

    def onchain_token_info(self, address: str) -> ApiResult:
        return self.get(f"/onchain/networks/{NETWORK}/tokens/{validate_solana_address(address)}/info")

    def onchain_token_pools(self, address: str, page: int = 1) -> ApiResult:
        a = validate_solana_address(address)
        return self.get(f"/onchain/networks/{NETWORK}/tokens/{a}/pools", {"page": page, "include": "dex"})

    def onchain_pools_multi(self, pool_addresses: list[str], *, composition: bool = True) -> ApiResult:
        addrs = [validate_solana_address(p) for p in pool_addresses][:50]
        params = {"include_composition": "true"} if composition else {}
        return self.get(f"/onchain/networks/{NETWORK}/pools/multi/{','.join(addrs)}", params)

    def onchain_top_holders(self, address: str, holders: int | str = 40) -> ApiResult:
        a = validate_solana_address(address)
        return self.get(f"/onchain/networks/{NETWORK}/tokens/{a}/top_holders", {"holders": holders})

    def onchain_holders_chart(self, address: str, days: str = "30") -> ApiResult:
        a = validate_solana_address(address)
        return self.get(f"/onchain/networks/{NETWORK}/tokens/{a}/holders_chart", {"days": days})

    def onchain_token_ohlcv(self, address: str, timeframe: str = "day", *, limit: int = 90, aggregate: int = 1) -> ApiResult:
        a = validate_solana_address(address)
        return self.get(
            f"/onchain/networks/{NETWORK}/tokens/{a}/ohlcv/{timeframe}",
            {"aggregate": aggregate, "limit": limit, "currency": "usd"},
        )

    def onchain_pool_ohlcv(self, pool: str, timeframe: str = "day", *, limit: int = 90) -> ApiResult:
        p = validate_solana_address(pool)
        return self.get(f"/onchain/networks/{NETWORK}/pools/{p}/ohlcv/{timeframe}", {"limit": limit, "currency": "usd"})

    def onchain_simple_price(self, addresses: list[str]) -> ApiResult:
        addrs = ",".join(validate_solana_address(a) for a in addresses)
        return self.get(
            f"/onchain/simple/networks/{NETWORK}/token_price/{addrs}",
            {"include_market_cap": "true", "include_24hr_vol": "true", "include_total_reserve_in_usd": "true"},
        )

    def onchain_pool_trades(self, pool: str) -> ApiResult:
        return self.get(f"/onchain/networks/{NETWORK}/pools/{validate_solana_address(pool)}/trades")

    def megafilter(self, **filters) -> ApiResult:
        params = {"networks": NETWORK, **filters}
        return self.get("/onchain/pools/megafilter", params)

    def trending_pools(self, duration: str = "24h") -> ApiResult:
        return self.get(f"/onchain/networks/{NETWORK}/trending_pools", {"duration": duration})

    def new_pools(self) -> ApiResult:
        return self.get(f"/onchain/networks/{NETWORK}/new_pools")

    def top_traders(self, address: str, traders: int = 10) -> ApiResult:
        a = validate_solana_address(address)
        return self.get(f"/onchain/networks/{NETWORK}/tokens/{a}/top_traders", {"traders": traders})

    def token_trades(self, address: str) -> ApiResult:
        a = validate_solana_address(address)
        return self.get(f"/onchain/networks/{NETWORK}/tokens/{a}/trades")

    def coin_by_contract(self, address: str) -> ApiResult:
        return self.get(f"/coins/solana/contract/{validate_solana_address(address)}")

    def coin_market_chart(self, coin_id: str, days: int = 90) -> ApiResult:
        if not coin_id.replace("-", "").isalnum():
            raise ValueError("invalid coin id")
        return self.get(f"/coins/{coin_id}/market_chart", {"vs_currency": "usd", "days": days, "interval": "daily"})
