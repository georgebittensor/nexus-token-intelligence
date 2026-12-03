"""Decode pool-state accounts to find the vaults a pool *itself* references.

For each supported AMM program we read (mint_a, mint_b, vault_a, vault_b) at
fixed byte offsets of the pool account. Decoding is SELF-VALIDATING: the
decoded vault accounts are fetched and must be SPL/Token-2022 token accounts
whose mints equal the decoded mints, and the decoded mints must include the
analysed token. If any check fails the pool is reported as "unverified" —
a wrong offset can therefore never produce a false verification.
"""

from __future__ import annotations

import base64

from .validation import B58_ALPHABET

# program id -> (name, design, offsets{mint_a, mint_b, vault_a, vault_b}, min_len)
LAYOUTS = {
    # PumpSwap Pool: disc(8) bump(1) index(2) creator(32) base_mint quote_mint lp_mint pool_base_ta pool_quote_ta
    "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA": ("PumpSwap AMM", "cpmm", {"mint_a": 43, "mint_b": 75, "vault_a": 139, "vault_b": 171}, 203),
    # Orca Whirlpool: token_mint_a @101, token_vault_a @133, token_mint_b @181, token_vault_b @213
    "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc": ("Orca Whirlpool", "concentrated", {"mint_a": 101, "vault_a": 133, "mint_b": 181, "vault_b": 213}, 245),
    # Raydium CLMM PoolState: disc(8) bump(1) amm_config(32) owner(32) mint0 mint1 vault0 vault1
    "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK": ("Raydium CLMM", "concentrated", {"mint_a": 73, "mint_b": 105, "vault_a": 137, "vault_b": 169}, 201),
    # Raydium CPMM PoolState: disc(8) amm_config creator vault0 vault1 lp_mint mint0 mint1
    "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C": ("Raydium CPMM", "cpmm", {"vault_a": 72, "vault_b": 104, "mint_a": 168, "mint_b": 200}, 232),
    # Raydium AMM v4 (no discriminator): coin vault @336, pc vault @368, coin mint @400, pc mint @432
    "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": ("Raydium AMM v4", "cpmm", {"vault_a": 336, "vault_b": 368, "mint_a": 400, "mint_b": 432}, 464),
    # Meteora DLMM LbPair: token_x_mint @88, token_y_mint @120, reserve_x @152, reserve_y @184
    "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo": ("Meteora DLMM", "concentrated", {"mint_a": 88, "mint_b": 120, "vault_a": 152, "vault_b": 184}, 216),
}


def b58encode(b: bytes) -> str:
    n = int.from_bytes(b, "big")
    s = ""
    while n:
        n, r = divmod(n, 58)
        s = B58_ALPHABET[r] + s
    return "1" * (len(b) - len(b.lstrip(b"\0"))) + s


def decode_pool(program_id: str | None, data_b64: str | None) -> dict | None:
    """Return decoded {program, design, mint_a, mint_b, vault_a, vault_b} or None if unsupported/short."""
    if program_id not in LAYOUTS or not data_b64:
        return None
    name, design, off, min_len = LAYOUTS[program_id]
    raw = base64.b64decode(data_b64)
    if len(raw) < min_len:
        return None
    out = {"program": name, "design": design}
    for k, o in off.items():
        out[k] = b58encode(raw[o:o + 32])
    return out


def validate_decoded(decoded: dict, mint: str, vault_accounts: dict[str, dict | None]) -> dict:
    """Check decoded vaults are token accounts of the decoded mints and the pool contains ``mint``.

    vault_accounts: address -> jsonParsed account value (or None).
    Returns {"status": "verified"|"unverified", "reason", "token_side": "a"|"b", ...}.
    """
    if mint not in (decoded["mint_a"], decoded["mint_b"]):
        return {"status": "unverified", "reason": "pool state does not reference the analysed mint (layout or identity mismatch)"}
    for side in ("a", "b"):
        acct = vault_accounts.get(decoded[f"vault_{side}"])
        info = (((acct or {}).get("data") or {}).get("parsed") or {}).get("info") if isinstance((acct or {}).get("data"), dict) else None
        if not info or info.get("mint") != decoded[f"mint_{side}"]:
            return {"status": "unverified", "reason": f"vault_{side} is not a token account of mint_{side}"}
    side = "a" if decoded["mint_a"] == mint else "b"
    other = "b" if side == "a" else "a"

    def amt(s):
        ta = vault_accounts[decoded[f"vault_{s}"]]["data"]["parsed"]["info"]["tokenAmount"]
        return {"raw": ta["amount"], "decimals": ta["decimals"], "ui": ta.get("uiAmountString")}

    return {"status": "verified", "reason": "pool state references both vaults; vault mints match",
            "token_side": side, "token_vault": decoded[f"vault_{side}"], "counter_vault": decoded[f"vault_{other}"],
            "counter_mint": decoded[f"mint_{other}"], "token_amount": amt(side), "counter_amount": amt(other)}
