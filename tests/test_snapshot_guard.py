"""C8 M1: 24-hour retention guard for live snapshots (CoinGecko API ToS 6.1). No network; temp files only."""
import importlib.util
import os
import time
from pathlib import Path

from golden.live_parity import MAX_AGE_S, is_within_retention

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("expired_cache_report", ROOT / "scripts" / "expired_cache_report.py")
ecr = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ecr)

NOW = 1_796_169_600.0  # 2026-12-02T00:00:00Z


def iso(ts):
    from datetime import datetime, timezone
    return datetime.fromtimestamp(ts, timezone.utc).isoformat()


def test_retention_boundaries():
    assert is_within_retention({"assembled_at": iso(NOW - 3600)}, NOW)
    assert is_within_retention({"assembled_at": iso(NOW - MAX_AGE_S)}, NOW)          # exactly 24 h: still allowed
    assert not is_within_retention({"assembled_at": iso(NOW - MAX_AGE_S - 1)}, NOW)
    assert not is_within_retention({}, NOW)                                          # undated: refused
    assert not is_within_retention({"assembled_at": "garbage"}, NOW)
    assert not is_within_retention({"assembled_at": iso(NOW + 600)}, NOW)            # future: refused


def test_expired_cache_report_lists_only_old_raw_data_and_never_ledgers(tmp_path):
    def mk(rel, age_s):
        f = tmp_path / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text("{}")
        os.utime(f, (NOW - age_s, NOW - age_s))
        return f
    old_http = mk("web/.cache/http-final/ab/old.json", 25 * 3600)
    old_bundle = mk("prototype/.cache/bundles/x.json", 30 * 3600)
    mk("web/.cache/http/cd/new.json", 3600)                                          # fresh: kept
    mk("prototype/.cache/request_ledger.jsonl", 90 * 3600)                           # ledger: never listed
    mk(".cache/c7_coingecko_ledger.jsonl", 90 * 3600)                                # outside data dirs
    mk("docs/screenshots/a.png", 90 * 3600)                                          # not a data dir
    found = ecr.expired_files(root=tmp_path, now=NOW)
    assert found == sorted([old_http, old_bundle])


def test_expired_cache_report_is_dry_run_by_default(tmp_path, monkeypatch, capsys):
    f = tmp_path / "web/.cache/http/old.json"
    f.parent.mkdir(parents=True)
    f.write_text("{}")
    os.utime(f, (time.time() - 48 * 3600,) * 2)
    monkeypatch.setattr(ecr, "ROOT", tmp_path)
    monkeypatch.setattr(ecr, "expired_files", lambda: [f])
    assert ecr.main([]) == 0
    assert f.exists() and "dry run" in capsys.readouterr().out
    assert ecr.main(["--delete"]) == 0
    assert not f.exists()
