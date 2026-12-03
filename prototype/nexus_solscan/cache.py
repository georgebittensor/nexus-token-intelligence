"""Small file-based JSON response cache.

Keys are SHA-256 hashes of (namespace, path, sorted params); credentials are
never part of the key or the stored entry. CoinGecko's API Terms (clause 6.1)
ask that cached data be refreshed at least every 24 hours, so the default TTL
is capped at 24h. ``replay`` mode ignores the TTL so a past run can be
recomputed bit-for-bit for reproducibility checks (local use only).
"""

from __future__ import annotations

import hashlib
import json
import time
from pathlib import Path

MAX_TTL_SECONDS = 24 * 3600


def cache_key(namespace: str, path: str, params: dict | None = None) -> str:
    canon = json.dumps({"ns": namespace, "path": path, "params": params or {}}, sort_keys=True)
    return hashlib.sha256(canon.encode()).hexdigest()


class FileCache:
    def __init__(self, directory: str | Path, ttl_seconds: int = 3600, *, replay: bool = False, clock=time.time):
        self.dir = Path(directory)
        self.ttl = min(int(ttl_seconds), MAX_TTL_SECONDS)
        self.replay = replay
        self.clock = clock
        self.hits = 0
        self.misses = 0

    def _file(self, key: str) -> Path:
        return self.dir / key[:2] / f"{key}.json"

    def get(self, key: str) -> dict | None:
        f = self._file(key)
        if not f.exists():
            self.misses += 1
            return None
        try:
            entry = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            self.misses += 1
            return None
        if not self.replay and self.clock() - entry.get("stored_at", 0) > self.ttl:
            self.misses += 1
            return None
        self.hits += 1
        return entry

    def put(self, key: str, entry: dict) -> None:
        f = self._file(key)
        f.parent.mkdir(parents=True, exist_ok=True)
        entry = dict(entry, stored_at=self.clock())
        tmp = f.with_suffix(".tmp")
        tmp.write_text(json.dumps(entry), encoding="utf-8")
        tmp.replace(f)


class NullCache:
    hits = misses = 0
    replay = False

    def get(self, key: str):
        return None

    def put(self, key: str, entry: dict) -> None:
        return None
