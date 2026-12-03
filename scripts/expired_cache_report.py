#!/usr/bin/env python3
"""Report (and optionally delete) local raw-data cache files older than 24 hours.

CoinGecko API ToS 6.1 asks that cached data be refreshed at least every 24 hours. This tool lists
git-ignored local cache files holding raw provider responses or evidence bundles that have passed
that window.

    python scripts/expired_cache_report.py            # DRY RUN: list only (default)
    python scripts/expired_cache_report.py --delete   # delete the listed files (owner decision)

Request ledgers (paths, statuses, timestamps; no provider data) are never listed or deleted.
Prints paths, counts and sizes only, never file contents.
"""
from __future__ import annotations

import argparse
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MAX_AGE_S = 24 * 3600
# Directories that hold raw provider data or bundles (all git-ignored).
DATA_DIRS = ["prototype/.cache", "web/.cache"]
# Never touch request ledgers.
EXCLUDE_NAMES = {"request_ledger.jsonl", "c7_coingecko_ledger.jsonl"}


def expired_files(root: Path = ROOT, now: float | None = None, max_age_s: int = MAX_AGE_S) -> list[Path]:
    now = time.time() if now is None else now
    out = []
    for d in DATA_DIRS:
        base = root / d
        if not base.is_dir():
            continue
        for f in base.rglob("*"):
            if f.is_file() and f.name not in EXCLUDE_NAMES and not f.name.endswith(".jsonl") and now - f.stat().st_mtime > max_age_s:
                out.append(f)
    return sorted(out)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--delete", action="store_true", help="delete the expired files (default: dry run)")
    args = ap.parse_args(argv)
    files = expired_files()
    size = sum(f.stat().st_size for f in files)
    by_dir: dict[str, int] = {}
    for f in files:
        key = str(f.relative_to(ROOT)).split("/")[0] + "/" + str(f.relative_to(ROOT)).split("/")[1]
        by_dir[key] = by_dir.get(key, 0) + 1
    print(f"{len(files)} expired raw-data file(s), {size / 1024:.0f} KiB, older than 24 h:")
    for k, v in sorted(by_dir.items()):
        print(f"  {k}: {v}")
    if args.delete:
        for f in files:
            f.unlink()
        print(f"deleted {len(files)} file(s)")
    elif files:
        print("dry run: nothing deleted (re-run with --delete to remove them)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
