"""Input validation for Solana addresses (base58-encoded 32-byte public keys)."""

from __future__ import annotations

B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
_B58_INDEX = {c: i for i, c in enumerate(B58_ALPHABET)}


class InvalidAddress(ValueError):
    pass


def b58decode(s: str) -> bytes:
    n = 0
    for ch in s:
        if ch not in _B58_INDEX:
            raise InvalidAddress(f"invalid base58 character {ch!r}")
        n = n * 58 + _B58_INDEX[ch]
    raw = n.to_bytes((n.bit_length() + 7) // 8, "big") if n else b""
    pad = len(s) - len(s.lstrip("1"))
    return b"\x00" * pad + raw


def validate_solana_address(address: str) -> str:
    """Return the stripped address or raise :class:`InvalidAddress`.

    Validates syntax only (base58, 32 bytes). It does not prove the account
    exists or is a token mint; that is checked via RPC.
    """
    if not isinstance(address, str):
        raise InvalidAddress("address must be a string")
    a = address.strip()
    if not 32 <= len(a) <= 44:
        raise InvalidAddress(f"address length {len(a)} outside 32..44")
    if len(b58decode(a)) != 32:
        raise InvalidAddress("address does not decode to 32 bytes")
    return a


def is_valid_solana_address(address: str) -> bool:
    try:
        validate_solana_address(address)
        return True
    except InvalidAddress:
        return False
