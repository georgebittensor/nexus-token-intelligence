"""Credential profiles. Strict separation, no fallback between them.

* ``competition``: the complimentary CoinGecko hackathon key (Analyst access). For the hackathon entry only:
  development, demonstrations and judging. Never for paid customer work.
* ``commercial``: a separately purchased CoinGecko key for customer work. Basic-compatible endpoint allow-list
  (no top holders). Refuses the hackathon key by path, symlink or identical content.
* ``offline``: no key, no network. Uses built-in SYNTHETIC data; every output is labelled synthetic.

Keys are read only from the profile's own key file, never from environment variables, and never printed.
"""

from __future__ import annotations

import os
import stat
from dataclasses import dataclass
from pathlib import Path

from nexus_solscan.credentials import CredentialError, SecretStr

COMPETITION_KEY_FILE = Path("~/.config/nexus-solscan/coingecko.key")
COMMERCIAL_KEY_FILE = Path("~/.config/nexus-005-commercial/coingecko.key")

# Endpoint families each profile may call (checked before every CoinGecko request).
BASIC_ENDPOINTS = frozenset({"token", "token_info", "token_pools", "pool_ohlcv_day", "coin_by_contract"})
ANALYST_ONLY = frozenset({"top_holders", "key_usage"})


@dataclass(frozen=True)
class Profile:
    name: str
    key_file: Path | None
    allowed: frozenset
    live: bool
    purpose: str

    def allows(self, endpoint: str) -> bool:
        return endpoint in self.allowed


def _expand(p: Path, home: str | None) -> Path:
    s = str(p)
    if s.startswith("~/") and home:
        return Path(home) / s[2:]
    return p.expanduser()


def get_profile(name: str, *, env: dict | None = None) -> Profile:
    env = os.environ if env is None else env
    home = env.get("HOME")
    if name == "competition":
        f = Path(env["NEXUS_AGENT_COMPETITION_KEY_FILE"]) if env.get("NEXUS_AGENT_COMPETITION_KEY_FILE") else _expand(COMPETITION_KEY_FILE, home)
        return Profile("competition", f, BASIC_ENDPOINTS | ANALYST_ONLY, True,
                       "Hackathon entry only (development, demo, judging). Not for paid customer work.")
    if name == "commercial":
        f = Path(env["NEXUS_AGENT_COMMERCIAL_KEY_FILE"]) if env.get("NEXUS_AGENT_COMMERCIAL_KEY_FILE") else _expand(COMMERCIAL_KEY_FILE, home)
        return Profile("commercial", f, BASIC_ENDPOINTS, True,
                       "Paid customer work with a separately licensed key; CoinGecko Basic-compatible endpoints only.")
    if name == "offline":
        return Profile("offline", None, BASIC_ENDPOINTS | {"top_holders"}, False,
                       "Offline demonstration with SYNTHETIC data. Not market data.")
    raise CredentialError(f"unknown profile {name!r} (use competition, commercial or offline)")


def _read_private(path: Path) -> str:
    if path.is_symlink():
        raise CredentialError(f"key file must not be a symlink: {path}")
    if not path.is_file():
        raise CredentialError(f"key file not found: {path}")
    st = path.stat()
    if st.st_mode & (stat.S_IRWXG | stat.S_IRWXO):
        raise CredentialError(f"key file {path} is accessible by group/others; run: chmod 600 {path}")
    value = path.read_text(encoding="utf-8").strip()
    if not value or len(value) < 16 or any(c.isspace() for c in value):
        raise CredentialError(f"key file {path} has an unexpected format")
    return value


def load_profile_key(profile: Profile, *, env: dict | None = None) -> SecretStr | None:
    """Load the profile's key. No environment-variable keys and no fallback to another profile's file."""
    env = os.environ if env is None else env
    if not profile.live:
        return None
    assert profile.key_file is not None
    if profile.name == "commercial":
        other = get_profile("competition", env=env).key_file
        if other is not None and Path(os.path.abspath(profile.key_file)) == Path(os.path.abspath(other)):
            raise CredentialError("commercial profile refuses the competition (hackathon) key file")
        value = _read_private(profile.key_file)
        if other is not None and other.is_file():
            try:
                same = os.path.samefile(profile.key_file, other) or other.read_text(encoding="utf-8").strip() == value
            except OSError:
                same = False
            if same:
                raise CredentialError("commercial profile refuses a key identical to the competition (hackathon) key")
        return SecretStr(value)
    if profile.name == "competition":
        value = _read_private(profile.key_file)
        other = get_profile("commercial", env=env).key_file
        if other is not None and other.is_file():
            try:
                if os.path.samefile(profile.key_file, other) or other.read_text(encoding="utf-8").strip() == value:
                    raise CredentialError("competition profile refuses the commercial key")
            except OSError:
                pass
        return SecretStr(value)
    raise CredentialError(f"profile {profile.name} has no key")
