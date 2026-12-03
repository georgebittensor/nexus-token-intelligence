"""Grounding verifier: are the numbers in a text backed by the evidence ledger?

* ``cited`` figures (``$1.23M [E12]``) must match the cited entry (value, value x 100 for fractions shown as %, or the
  entry's slot) within display rounding.
* In ``strict`` mode every number must be cited. Otherwise an uncited number must match SOME numeric evidence value.

Numbers that are part of words or identifiers (``24h``, ``top-10``, ``Token-2022``, ``E12``), ISO dates/times, and
text inside backticks (addresses, endpoints) are ignored.
"""

from __future__ import annotations

import math
import re

from .evidence import finite

_NUM = r"(?<![\w.\-/:])(?P<neg>[-−])?(?P<cur>\$)?(?P<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?P<suf>[KMBT])?(?P<pct>%)?(?P<x>x)?(?![\w\-/:])"
NUM_RE = re.compile(_NUM)
CITE_RE = re.compile(_NUM + r"(?:\s+[A-Za-z][A-Za-z\-]*(?:\s[A-Za-z][A-Za-z\-]*){0,2})?\s*\[(?P<eid>E\d+)\]")
ISO_RE = re.compile(r"\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?")
CODE_RE = re.compile(r"`[^`]*`")
LINK_ID_RE = re.compile(r"\[E\d+\]")
SCALE = {"K": 1e3, "M": 1e6, "B": 1e9, "T": 1e12}


def _parse(m: re.Match) -> tuple[float, float]:
    """(value, half-ulp tolerance from the digits shown)."""
    raw = m.group("num").replace(",", "")
    v = float(raw)
    decimals = len(raw.split(".")[1]) if "." in raw else 0
    scale = SCALE.get(m.group("suf") or "", 1.0)
    tol = 0.5 * 10 ** (-decimals) * scale
    v *= scale
    if m.group("neg"):
        v = -v
    return v, tol


def _candidates(e: dict) -> list[float]:
    out = []
    v = finite(e.get("value")) if not isinstance(e.get("value"), bool) else None
    if v is not None:
        out.append(v)
        if e.get("unit") == "fraction":
            out.append(v * 100)
    s = e.get("slot")
    if isinstance(s, int):
        out.append(float(s))
    return out


def _matches(x: float, tol: float, cands: list[float]) -> bool:
    for c in cands:
        if abs(x - c) <= tol + 1e-12 or (c != 0 and abs(x - c) / abs(c) <= 0.005):
            return True
    return False


def _clean(text: str) -> str:
    text = CODE_RE.sub(lambda m: " " * len(m.group(0)), text)
    return ISO_RE.sub(lambda m: " " * len(m.group(0)), text)


def verify_text(text: str, evidence: list[dict], *, strict: bool = False) -> dict:
    by_id = {e["id"]: e for e in evidence}
    allc = [c for e in evidence for c in _candidates(e)]
    clean = _clean(text)
    cited_spans: list[tuple[int, int]] = []
    issues: list[dict] = []
    checked = 0
    for m in CITE_RE.finditer(clean):
        checked += 1
        cited_spans.append(m.span("num"))
        x, tol = _parse(m)
        e = by_id.get(m.group("eid"))
        if e is None:
            issues.append({"figure": m.group(0).strip(), "problem": "cites an evidence id that does not exist"})
        elif not _matches(x, tol, _candidates(e)):
            issues.append({"figure": m.group(0).strip(), "problem": f"does not match {m.group('eid')} ({e.get('metric')})"})
    no_ids = LINK_ID_RE.sub(lambda m: " " * len(m.group(0)), clean)
    for m in NUM_RE.finditer(no_ids):
        if any(s <= m.start("num") < e for s, e in cited_spans):
            continue
        checked += 1
        x, tol = _parse(m)
        if strict:
            issues.append({"figure": m.group(0).strip(), "problem": "number without an evidence citation"})
        elif not _matches(x, tol, allc):
            issues.append({"figure": m.group(0).strip(), "problem": "not found in the evidence ledger"})
    return {"numbers_checked": checked, "issues": issues, "grounded": not issues}


def is_finite_number(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)
