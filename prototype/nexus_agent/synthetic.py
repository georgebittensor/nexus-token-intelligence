"""SYNTHETIC offline data for demos without a key and for tests. NOT market data.

Addresses are derived from SHA-256 of fixed labels, so they are valid base58 public keys that are almost surely not
real accounts. Every value below is invented for testing the agent's logic. Outputs built from this data are labelled
SYNTHETIC by the agent and must never be presented as live data.
"""

from __future__ import annotations

import hashlib
import json
import time
import urllib.parse

from nexus_solscan.httpclient import RawResponse
from nexus_solscan.solana_rpc import AMM_PROGRAMS, SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM

_B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def b58encode(raw: bytes) -> str:
    n = int.from_bytes(raw, "big")
    out = ""
    while n:
        n, r = divmod(n, 58)
        out = _B58[r] + out
    return "1" * (len(raw) - len(raw.lstrip(b"\0"))) + out


def syn(label: str) -> str:
    return b58encode(hashlib.sha256(f"nexus-agent-synthetic-{label}".encode()).digest())


SYN_MINT = syn("mint")
SYN_POOLS = [syn("pool-1"), syn("pool-2"), syn("pool-3")]
SOL = "So11111111111111111111111111111111111111112"
PROG = {name: pid for pid, (name, _) in AMM_PROGRAMS.items()}
SYN_POOL_PROGRAMS = [PROG["PumpSwap AMM"], PROG["Raydium CPMM"], PROG["Meteora DLMM"]]
SYN_DEX = ["pump-swap", "raydium-cp", "meteora"]

DECIMALS = 6
SUPPLY = 1_000_000_000  # tokens
PRICE = 0.0125


def _json(status: int, body) -> RawResponse:
    return RawResponse(status, {"content-type": "application/json"}, json.dumps(body).encode())


def cg_bodies(now: float | None = None) -> dict:
    now = now or time.time()
    day = 86400
    t0 = int(now // day * day)
    closes = [PRICE * (1 + 0.04 * ((i % 5) - 2) / 2) for i in range(31)]
    closes[-1] = PRICE * 1.01
    ohlcv = [[t0 - (30 - i) * day, c, c * 1.03, c * 0.97, c, 50_000 + 1000 * i] for i, c in enumerate(closes)]
    pools = []
    reserves = [420_000.0, 95_000.0, 35_000.0]
    vols = [180_000.0, 40_000.0, 9_000.0]
    for i, addr in enumerate(SYN_POOLS):
        pools.append({"id": f"solana_{addr}", "type": "pool", "attributes": {
            "address": addr, "name": f"SYN / SOL #{i + 1}", "reserve_in_usd": str(reserves[i]),
            "volume_usd": {"h24": str(vols[i])}, "pool_created_at": "2026-10-01T00:00:00Z"},
            "relationships": {"base_token": {"data": {"id": f"solana_{SYN_MINT}"}}, "quote_token": {"data": {"id": f"solana_{SOL}"}},
                              "dex": {"data": {"id": SYN_DEX[i]}}}})
    holders = [{"rank": i + 1, "address": (SYN_POOLS[0] if i == 0 else syn(f"holder-{i}")), "label": None,
                "amount": str(SUPPLY * p / 100), "percentage": str(p), "value": None}
               for i, p in enumerate([9.5, 6.0, 4.2, 3.1, 2.8, 2.2, 1.9, 1.5, 1.2, 1.0] + [0.5] * 10)]
    return {
        "token": {"data": {"id": f"solana_{SYN_MINT}", "type": "token", "attributes": {
            "address": SYN_MINT, "name": "Synthetic Demo Token", "symbol": "SYN", "decimals": DECIMALS,
            "total_supply": str(SUPPLY * 10 ** DECIMALS), "normalized_total_supply": str(SUPPLY),
            "price_usd": str(PRICE), "fdv_usd": str(PRICE * SUPPLY), "market_cap_usd": None,
            "total_reserve_in_usd": str(sum(reserves)), "volume_usd": {"h24": str(sum(vols) + 1000)}}}},
        "info": {"data": {"id": f"solana_{SYN_MINT}", "type": "token", "attributes": {
            "address": SYN_MINT, "name": "Synthetic Demo Token", "symbol": "SYN", "gt_score": 61.5,
            "mint_authority": "no", "freeze_authority": "no", "is_honeypot": "no",
            "holders": {"count": 4210, "distribution_percentage": {"top_10": "33.5", "11_20": "5.0", "21_40": "6.0", "rest": "55.5"},
                        "last_updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 3600))}}}},
        "pools": {"data": pools},
        "ohlcv": {"data": {"id": "x", "type": "ohlcv_request_response", "attributes": {"ohlcv_list": list(reversed(ohlcv))}}},
        "top_holders": {"data": {"id": "x", "type": "top_holder", "attributes": {"last_updated_at": "2026-12-03T00:00:00Z", "holders": holders}}},
        "coin": {"id": "synthetic-demo-token", "symbol": "syn", "name": "Synthetic Demo Token", "categories": ["Solana Ecosystem", "Meme"],
                 "market_cap_rank": None,
                 "market_data": {"current_price": {"usd": PRICE * 1.008}, "market_cap": {"usd": 0}, "total_volume": {"usd": 260_000},
                                 "last_updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - 120))}},
    }


def synthetic_cg_transport(overrides: dict | None = None, *, seen: list | None = None, now: float | None = None):
    """overrides: {path-substring: (status, body)} checked first, in insertion order. A key ending in "$" matches the exact path."""
    bodies = cg_bodies(now)

    def t(method, url, headers, body, timeout):
        path = urllib.parse.urlparse(url).path.removeprefix("/api/v3")
        if seen is not None:
            seen.append(path + ("?" + urllib.parse.urlparse(url).query if urllib.parse.urlparse(url).query else ""))
        for k, (st, b) in (overrides or {}).items():
            if (path == k[:-1]) if k.endswith("$") else (k in path):
                return _json(st, b)
        if path.endswith("/top_holders"):
            return _json(200, bodies["top_holders"])
        if path.endswith("/info"):
            return _json(200, bodies["info"])
        if path.endswith("/pools"):
            return _json(200, bodies["pools"])
        if "/ohlcv/" in path:
            return _json(200, bodies["ohlcv"])
        if path.startswith("/coins/solana/contract/"):
            return _json(200, bodies["coin"])
        if path.startswith("/onchain/networks/solana/tokens/"):
            return _json(200, bodies["token"])
        if path == "/key":
            return _json(200, {"plan": "Synthetic", "rate_limit_request_per_minute": 0, "monthly_call_credit": 0})
        return _json(404, {"error": "synthetic: not found"})
    return t


def mint_account(*, mint_authority=None, freeze_authority=None, program=SPL_TOKEN_PROGRAM, extensions=None, supply=SUPPLY):
    info = {"decimals": DECIMALS, "isInitialized": True, "mintAuthority": mint_authority, "freezeAuthority": freeze_authority,
            "supply": str(supply * 10 ** DECIMALS)}
    if extensions is not None:
        info["extensions"] = extensions
    return {"owner": program, "lamports": 1461600, "executable": False,
            "data": {"program": "spl-token-2022" if program == TOKEN_2022_PROGRAM else "spl-token", "parsed": {"type": "mint", "info": info}, "space": 82}}


def synthetic_rpc_transport(overrides: dict | None = None, *, slot: int = 400_000_000):
    """overrides: {method: result-or-('error', message)-or-('http', status)}."""
    def t(method_, url, headers, body, timeout):
        req = json.loads(body)
        m, params = req["method"], req.get("params", [])
        if overrides and m in overrides:
            o = overrides[m]
            if isinstance(o, tuple) and o[0] == "http":
                return RawResponse(o[1], {}, b"")
            if isinstance(o, tuple) and o[0] == "error":
                return _json(200, {"jsonrpc": "2.0", "id": 1, "error": {"code": -32000, "message": o[1]}})
            return _json(200, {"jsonrpc": "2.0", "id": 1, "result": {"context": {"slot": slot}, "value": o}})
        if m == "getAccountInfo":
            return _json(200, {"jsonrpc": "2.0", "id": 1, "result": {"context": {"slot": slot}, "value": mint_account() if params[0] == SYN_MINT else None}})
        if m == "getMultipleAccounts":
            vals = []
            for a in params[0]:
                vals.append({"owner": SYN_POOL_PROGRAMS[SYN_POOLS.index(a)], "lamports": 1, "data": ["", "base64"], "executable": False} if a in SYN_POOLS else None)
            return _json(200, {"jsonrpc": "2.0", "id": 1, "result": {"context": {"slot": slot}, "value": vals}})
        return _json(200, {"jsonrpc": "2.0", "id": 1, "error": {"code": -32601, "message": "synthetic: method not supported"}})
    return t
