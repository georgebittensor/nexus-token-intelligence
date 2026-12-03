"""Hard request budget with a persistent, credential-free ledger.

Every *network attempt* to CoinGecko (including failures and retries) is
appended to a JSON-lines ledger before the budget is checked again, so the
count survives process restarts. Cache hits are not network attempts and are
not counted.
"""

from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from pathlib import Path


class BudgetExceeded(RuntimeError):
    pass


class RequestBudget:
    def __init__(self, limit: int, ledger_path: str | Path | None = None) -> None:
        self.limit = int(limit)
        self.ledger_path = Path(ledger_path) if ledger_path else None
        self._lock = threading.Lock()
        self._entries: list[dict] = []
        if self.ledger_path and self.ledger_path.exists():
            with self.ledger_path.open(encoding="utf-8") as fh:
                self._entries = [json.loads(line) for line in fh if line.strip()]

    @property
    def used(self) -> int:
        return len(self._entries)

    @property
    def remaining(self) -> int:
        return max(0, self.limit - self.used)

    def check(self) -> None:
        if self.used >= self.limit:
            raise BudgetExceeded(f"request budget exhausted ({self.used}/{self.limit} attempts used)")

    def record(self, endpoint: str, status: int | str, *, attempt: int = 1, note: str = "") -> dict:
        """Record one network attempt. ``endpoint`` must never contain credentials."""
        with self._lock:
            entry = {
                "n": self.used + 1,
                "ts": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "endpoint": endpoint,
                "status": status,
                "attempt": attempt,
            }
            if note:
                entry["note"] = note
            self._entries.append(entry)
            if self.ledger_path:
                self.ledger_path.parent.mkdir(parents=True, exist_ok=True)
                with self.ledger_path.open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps(entry) + "\n")
            return entry

    def entries(self) -> list[dict]:
        return list(self._entries)

    def summary(self) -> dict:
        by_status: dict[str, int] = {}
        for e in self._entries:
            by_status[str(e["status"])] = by_status.get(str(e["status"]), 0) + 1
        return {"limit": self.limit, "used": self.used, "remaining": self.remaining, "by_status": by_status}
