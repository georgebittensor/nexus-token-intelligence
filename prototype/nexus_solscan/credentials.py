"""Credential loading with leak-resistant handling.

The CoinGecko key is loaded at runtime from (in order):
  1. the ``COINGECKO_PRO_API_KEY`` environment variable (for server hosting), or
  2. a key file (``NEXUS_CG_KEY_FILE`` or ``~/.config/nexus-solscan/coingecko.key``).

The value is wrapped in :class:`SecretStr`, whose ``repr``/``str``/``format``
never reveal it, and which refuses to be pickled. Only the CoinGecko client
calls :meth:`SecretStr.reveal`, and only when building a request header for
the official CoinGecko Pro API host.
"""

from __future__ import annotations

import os
import stat
from pathlib import Path

DEFAULT_KEY_FILE = Path("~/.config/nexus-solscan/coingecko.key").expanduser()
ENV_KEY = "COINGECKO_PRO_API_KEY"
ENV_KEY_FILE = "NEXUS_CG_KEY_FILE"
MASK = "***REDACTED***"


class CredentialError(RuntimeError):
    """Raised when a credential cannot be loaded. Never contains the secret."""


class SecretStr:
    """A string wrapper that never prints its value."""

    __slots__ = ("_value",)

    def __init__(self, value: str) -> None:
        if not isinstance(value, str) or not value:
            raise CredentialError("secret must be a non-empty string")
        self._value = value

    def reveal(self) -> str:
        return self._value

    def __repr__(self) -> str:
        return f"SecretStr('{MASK}')"

    __str__ = __repr__

    def __format__(self, spec: str) -> str:
        return repr(self)

    def __reduce__(self):  # pragma: no cover - defensive
        raise TypeError("SecretStr cannot be pickled")

    def __eq__(self, other: object) -> bool:
        return isinstance(other, SecretStr) and other._value == self._value

    def __hash__(self) -> int:
        return hash(("SecretStr", self._value))


def _validate(raw: str, source: str) -> SecretStr:
    value = raw.strip()
    if not value:
        raise CredentialError(f"API key from {source} is empty")
    if any(ch.isspace() for ch in value) or len(value) < 16:
        raise CredentialError(f"API key from {source} has an unexpected format")
    return SecretStr(value)


def key_file_is_private(path: Path) -> bool:
    """True when the file is not readable/writable by group or others."""
    mode = path.stat().st_mode
    return not (mode & (stat.S_IRWXG | stat.S_IRWXO))


def load_api_key(path: str | Path | None = None, *, env: dict | None = None) -> SecretStr:
    env = os.environ if env is None else env
    if path is None and env.get(ENV_KEY):
        return _validate(env[ENV_KEY], f"${ENV_KEY}")
    key_path = Path(path or env.get(ENV_KEY_FILE) or DEFAULT_KEY_FILE).expanduser()
    if not key_path.is_file():
        raise CredentialError(f"API key file not found: {key_path}")
    if not key_file_is_private(key_path):
        raise CredentialError(
            f"API key file {key_path} is accessible by group/others; run: chmod 600 {key_path}"
        )
    return _validate(key_path.read_text(encoding="utf-8"), str(key_path))


def redact(text: str, *secrets: SecretStr | None) -> str:
    """Remove any secret values from ``text`` (defence in depth for logs/output)."""
    for s in secrets:
        if s is not None:
            text = text.replace(s.reveal(), MASK)
    return text
