"""Solana JSON-RPC client for on-chain verification (no credentials needed).

Reads the mint account directly (``getAccountInfo`` + ``jsonParsed``) to
verify mint/freeze authority, supply, decimals, the owning token program
(SPL Token vs Token-2022) and Token-2022 extensions. Also reads the largest
*token accounts* and resolves each to its *owner* wallet/program, because a
token account is not a holder: one owner can control many token accounts,
and many large accounts are AMM vaults or exchange custody.
"""

from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone

from .cache import NullCache, cache_key
from .httpclient import TransportError, urllib_transport
from .validation import validate_solana_address

DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com"
SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
PROGRAM_NAMES = {SPL_TOKEN_PROGRAM: "spl-token", TOKEN_2022_PROGRAM: "spl-token-2022"}

# Token-2022 extensions that change holder risk (transfer restrictions,
# confiscation, fees, pausing). Names follow the jsonParsed "extension" field.
RISK_EXTENSIONS = {
    "permanentDelegate": "A permanent delegate can transfer or burn tokens from ANY account.",
    "transferHook": "Every transfer invokes an external program that can reject it.",
    "transferFeeConfig": "Transfers are taxed; the fee authority may be able to change the rate.",
    "defaultAccountState": "New token accounts may start frozen.",
    "nonTransferable": "Tokens cannot be transferred.",
    "pausableConfig": "An authority can pause all transfers.",
    "mintCloseAuthority": "The mint account can be closed by an authority.",
    "confidentialTransferMint": "Confidential transfers hide amounts from public analytics.",
}


SYSTEM_PROGRAM = "11111111111111111111111111111111"
# Pool-account owner programs -> liquidity design. Verified on-chain per pool
# (getMultipleAccounts owner field); unknown programs are reported as such.
AMM_PROGRAMS = {
    "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA": ("PumpSwap AMM", "cpmm"),
    "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": ("Raydium AMM v4", "cpmm"),
    "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C": ("Raydium CPMM", "cpmm"),
    "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK": ("Raydium CLMM", "concentrated"),
    "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc": ("Orca Whirlpool", "concentrated"),
    "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo": ("Meteora DLMM", "concentrated"),
    "Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB": ("Meteora DAMM v1", "cpmm"),
    "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG": ("Meteora DAMM v2", "cpmm"),
    "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": ("Pump.fun bonding curve", "bonding-curve"),
}

class RpcError(RuntimeError):
    pass


@dataclass
class MintInfo:
    address: str
    exists: bool
    program_id: str | None = None
    program: str | None = None
    is_token_mint: bool = False
    mint_authority: str | None = None
    freeze_authority: str | None = None
    supply_raw: int | None = None
    decimals: int | None = None
    extensions: list[dict] = field(default_factory=list)
    slot: int | None = None
    fetched_at: str | None = None

    @property
    def supply(self) -> float | None:
        if self.supply_raw is None or self.decimals is None:
            return None
        return self.supply_raw / 10 ** self.decimals

    @property
    def risk_extensions(self) -> list[dict]:
        out = []
        for ext in self.extensions:
            name = ext.get("extension")
            if name in RISK_EXTENSIONS:
                out.append({"extension": name, "meaning": RISK_EXTENSIONS[name], "state": ext.get("state")})
        return out


class SolanaRpcClient:
    def __init__(self, url: str = DEFAULT_RPC_URL, *, transport=urllib_transport, timeout: float = 20.0,
                 max_retries: int = 2, sleep=time.sleep, cache=None, min_interval: float = 0.35):
        self.url = url
        self.transport = transport
        self.timeout = timeout
        self.max_retries = max_retries
        self.sleep = sleep
        self.cache = cache or NullCache()
        self.min_interval = min_interval
        self.calls = 0
        self._last = 0.0

    def call(self, method: str, params: list, *, use_cache: bool = True):
        key = cache_key("solana-rpc", method, {"p": params})
        if use_cache:
            hit = self.cache.get(key)
            if hit is not None:
                return hit["data"], hit["fetched_at"]
        body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
        err: Exception | None = None
        for attempt in range(1, self.max_retries + 2):
            wait = self.min_interval - (time.monotonic() - self._last)
            if wait > 0:
                self.sleep(wait)
            self._last = time.monotonic()
            self.calls += 1
            try:
                resp = self.transport("POST", self.url, {"content-type": "application/json"}, body, self.timeout)
            except TransportError as exc:
                err = RpcError(f"{method}: {exc}")
                self.sleep(1.0 * 2 ** (attempt - 1))
                continue
            if resp.status in (429, 500, 502, 503, 504):
                err = RpcError(f"{method}: HTTP {resp.status}")
                self.sleep(float(resp.headers.get("retry-after", 2 ** attempt)))
                continue
            payload = resp.json()
            if resp.status != 200 or not isinstance(payload, dict):
                raise RpcError(f"{method}: HTTP {resp.status}")
            if "error" in payload:
                raise RpcError(f"{method}: {payload['error'].get('message', payload['error'])}")
            fetched = datetime.now(timezone.utc).isoformat(timespec="seconds")
            if use_cache:
                self.cache.put(key, {"data": payload["result"], "fetched_at": fetched})
            return payload["result"], fetched
        raise err or RpcError(method)

    # ---------------------------------------------------------------- mint
    def get_mint(self, address: str) -> MintInfo:
        a = validate_solana_address(address)
        result, fetched = self.call("getAccountInfo", [a, {"encoding": "jsonParsed", "commitment": "finalized"}])
        slot = (result or {}).get("context", {}).get("slot")
        value = (result or {}).get("value")
        if value is None:
            return MintInfo(address=a, exists=False, slot=slot, fetched_at=fetched)
        owner = value.get("owner")
        info = MintInfo(address=a, exists=True, program_id=owner, program=PROGRAM_NAMES.get(owner, "other"),
                        slot=slot, fetched_at=fetched)
        data = value.get("data")
        if isinstance(data, dict) and data.get("parsed", {}).get("type") == "mint":
            p = data["parsed"]["info"]
            info.is_token_mint = True
            info.mint_authority = p.get("mintAuthority")
            info.freeze_authority = p.get("freezeAuthority")
            info.supply_raw = int(p["supply"]) if p.get("supply") is not None else None
            info.decimals = p.get("decimals")
            info.extensions = p.get("extensions", []) or []
        return info

    # ------------------------------------------------------- holder layout
    def largest_token_accounts(self, mint: str) -> tuple[list[dict], str]:
        """Top-20 token accounts. NOTE: rate-limited (429) on the public endpoint; needs a provider RPC."""
        a = validate_solana_address(mint)
        result, fetched = self.call("getTokenLargestAccounts", [a, {"commitment": "finalized"}])
        return (result or {}).get("value", []), fetched

    def account_programs(self, addresses: list[str]) -> dict[str, str | None]:
        """Map address -> owning program id (None if the account does not exist)."""
        out: dict[str, str | None] = {}
        addrs = [validate_solana_address(a) for a in addresses]
        for i in range(0, len(addrs), 100):
            chunk = addrs[i:i + 100]
            result, _ = self.call("getMultipleAccounts", [chunk, {"encoding": "base64", "dataSlice": {"offset": 0, "length": 0}}])
            for a, val in zip(chunk, (result or {}).get("value", [])):
                out[a] = (val or {}).get("owner")
        return out

    def owner_token_balance(self, owner: str, mint: str) -> dict:
        """Sum an owner's balance of ``mint`` across ALL of its token accounts."""
        o, m = validate_solana_address(owner), validate_solana_address(mint)
        result, fetched = self.call("getTokenAccountsByOwner", [o, {"mint": m}, {"encoding": "jsonParsed", "commitment": "finalized"}])
        accts = (result or {}).get("value", []) or []
        total = 0.0
        for a in accts:
            ta = (((a.get("account") or {}).get("data") or {}).get("parsed") or {}).get("info", {}).get("tokenAmount", {})
            total += float(ta.get("uiAmountString") or ta.get("uiAmount") or 0)
        return {"owner": o, "token_accounts": len(accts), "amount": total, "fetched_at": fetched,
                "slot": (result or {}).get("context", {}).get("slot")}


def classify_owner(program_id: str | None) -> str:
    if program_id is None:
        return "no account (PDA or unfunded)"
    if program_id == SYSTEM_PROGRAM:
        return "wallet (system-owned)"
    if program_id in AMM_PROGRAMS:
        return f"AMM pool account ({AMM_PROGRAMS[program_id][0]})"
    return f"program-owned ({program_id[:8]}…)"
