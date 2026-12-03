"""Evidence ledger: every figure the agent reports is an entry here, cited in the memo as [E<n>].

An entry records the metric, value, unit, source, endpoint or on-chain program/account, retrieval time, slot (when the
value came from Solana RPC), validation status and limitations, plus a SHA-256 of the raw response it came from so a
reviewer can match it to the run's raw-response store. ``value=None`` means UNAVAILABLE and is never rendered as 0.
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import asdict, dataclass, field

# Validation statuses
VALIDATED = "validated"          # passed sanity checks and at least one independent cross-check
CONSISTENT = "consistent"        # passed sanity checks; no independent source to cross-check
UNCHECKED = "unchecked"          # recorded as reported; no check possible
CONTRADICTED = "contradicted"    # an independent source disagrees beyond tolerance
STALE = "stale"                  # older than the freshness limit
UNAVAILABLE = "unavailable"      # not retrievable (plan, provider failure, not listed); value is None
DERIVED = "derived"              # computed by the agent from other entries (inputs listed)
METHOD = "methodology"           # a fixed threshold or parameter of the method, not market data

SOURCE_CG_ONCHAIN = "CoinGecko API (on-chain data, GeckoTerminal)"
SOURCE_CG_AGG = "CoinGecko API (aggregated market data)"
SOURCE_RPC = "Solana JSON-RPC"
SOURCE_AGENT = "NEXUS agent (derived)"
SOURCE_METHOD = "NEXUS agent methodology"


def raw_hash(obj) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()


def finite(x) -> float | None:
    """A finite float or None. Strings are parsed; bools, NaN and infinities are rejected (never coerced to 0)."""
    if isinstance(x, bool) or x is None:
        return None
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


@dataclass
class Evidence:
    id: str
    metric: str
    value: object
    unit: str
    source: str
    endpoint: str
    retrieved_at: str | None
    slot: int | None = None
    status: str = UNCHECKED
    limitations: list[str] = field(default_factory=list)
    inputs: list[str] = field(default_factory=list)
    raw_sha256: str | None = None

    def to_dict(self) -> dict:
        return asdict(self)


class EvidenceLedger:
    def __init__(self) -> None:
        self._items: list[Evidence] = []
        self._by_metric: dict[str, Evidence] = {}

    def add(self, metric: str, value, unit: str, source: str, endpoint: str, retrieved_at: str | None, *,
            slot: int | None = None, status: str | None = None, limitations: list[str] | None = None,
            inputs: list[str] | None = None, raw=None) -> Evidence:
        if metric in self._by_metric:
            raise ValueError(f"duplicate evidence metric {metric}")
        if isinstance(value, float) and not math.isfinite(value):
            value = None
        if status is None:
            status = UNAVAILABLE if value is None else UNCHECKED
        if value is None and status not in (UNAVAILABLE, STALE, CONTRADICTED):
            status = UNAVAILABLE
        e = Evidence(f"E{len(self._items) + 1}", metric, value, unit, source, endpoint, retrieved_at, slot, status,
                     list(limitations or []), list(inputs or []), raw_hash(raw) if raw is not None else None)
        self._items.append(e)
        self._by_metric[metric] = e
        return e

    def get(self, metric: str) -> Evidence | None:
        return self._by_metric.get(metric)

    def by_id(self, eid: str) -> Evidence | None:
        for e in self._items:
            if e.id == eid:
                return e
        return None

    def value(self, metric: str):
        e = self._by_metric.get(metric)
        return None if e is None else e.value

    def mark(self, metric: str, status: str, limitation: str | None = None) -> None:
        e = self._by_metric.get(metric)
        if e is None:
            return
        # A contradiction or staleness is never downgraded back to "validated".
        if e.status in (CONTRADICTED,) and status != CONTRADICTED:
            pass
        elif not (e.status == STALE and status == VALIDATED):
            e.status = status
        if limitation and limitation not in e.limitations:
            e.limitations.append(limitation)

    def items(self) -> list[Evidence]:
        return list(self._items)

    def to_list(self) -> list[dict]:
        return [e.to_dict() for e in self._items]
