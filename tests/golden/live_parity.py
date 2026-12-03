"""Compare TypeScript profiles computed by the web app with the Python v0.2 reference on the SAME live bundles.

    python tests/golden/live_parity.py web/.cache/bundles
Bundles/profiles are local, git-ignored evidence (raw API data is not committed).
CoinGecko API ToS 6.1: cached data must be refreshed at least every 24 h, so bundles older than
24 h are REFUSED (exit code 3) rather than reused. Refresh them (costs credits) or delete them.
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

MAX_AGE_S = 24 * 3600


def bundle_age_seconds(bundle: dict, now: float | None = None) -> float | None:
    """Age of a bundle from its assembled_at timestamp; None if missing/unparseable."""
    raw = bundle.get("assembled_at") if isinstance(bundle, dict) else None
    try:
        t = datetime.fromisoformat(str(raw).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None
    return (datetime.now(timezone.utc).timestamp() if now is None else now) - t


def is_within_retention(bundle: dict, now: float | None = None) -> bool:
    age = bundle_age_seconds(bundle, now)
    return age is not None and 0 <= age <= MAX_AGE_S

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "prototype"))
from nexus_solscan.engine_v2 import compute_profile  # noqa: E402


def compare(a, b, at, diffs):
    if isinstance(a, bool) or isinstance(b, bool):
        if a != b:
            diffs.append(f"{at}: ts={a} py={b}")
    elif isinstance(a, (int, float)) and isinstance(b, (int, float)):
        if abs(a - b) > 1e-9 * max(1, abs(a), abs(b)):
            diffs.append(f"{at}: ts={a} py={b}")
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            diffs.append(f"{at}: len ts={len(a)} py={len(b)}")
        else:
            for i, (x, y) in enumerate(zip(a, b)):
                compare(x, y, f"{at}[{i}]", diffs)
    elif isinstance(a, dict) and isinstance(b, dict):
        for k in set(a) | set(b):
            if k != "interpretation":
                compare(a.get(k), b.get(k), f"{at}.{k}", diffs)
    elif a != b:
        diffs.append(f"{at}: ts={a!r} py={b!r}")


def main(d):
    d = Path(d)
    ok = True
    expired = [bf.name for bf in sorted(d.glob("*.bundle.json")) if not is_within_retention(json.loads(bf.read_text()))]
    if expired:
        print(f"REFUSED: {len(expired)} bundle(s) are older than 24 h or undated (CoinGecko ToS 6.1). "
              "Refresh them (requires approval: costs API credits) or delete them; they are not reused.")
        return 3
    for bf in sorted(d.glob("*.bundle.json")):
        mint = bf.name.split(".")[0]
        ts_prof = json.loads((d / f"{mint}.profile.json").read_text())
        py_prof = json.loads(json.dumps(compute_profile(json.loads(bf.read_text()))))
        diffs = []
        compare(ts_prof, py_prof, "profile", diffs)
        leaves = json.dumps(py_prof).count(":")
        print(f"{mint[:6]}… {ts_prof['token'].get('symbol')}: {'IDENTICAL' if not diffs else f'{len(diffs)} DIFFS'} (≈{leaves} fields compared)")
        for x in diffs[:10]:
            print("   ", x)
        ok &= not diffs
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "web/.cache/bundles"))
