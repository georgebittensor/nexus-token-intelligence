"""Repository credential-exposure checks.

The real key (if present on this machine) is loaded only to compare bytes;
it is never printed, and assertion messages never include it.
"""

import subprocess
from pathlib import Path

import pytest

from nexus_solscan.credentials import CredentialError, load_api_key

ROOT = Path(__file__).resolve().parents[1]
SKIP_DIRS = {".git", ".venv", "__pycache__", ".pytest_cache", ".cache"}


def repo_files():
    for p in ROOT.rglob("*"):
        if p.is_file() and not (set(p.relative_to(ROOT).parts) & SKIP_DIRS):
            yield p


def test_no_real_key_in_any_project_file_including_local_cache():
    try:
        secret = load_api_key().reveal().encode()
    except CredentialError:
        pytest.skip("no local key configured")
    leaked = []
    for p in list(repo_files()) + [f for f in (ROOT / "prototype" / ".cache").rglob("*") if f.is_file()]:
        if secret in p.read_bytes():
            leaked.append(str(p.relative_to(ROOT)))
    assert not leaked, f"credential found in {len(leaked)} file(s): {leaked}"     # paths only, never the value


def test_gitignore_covers_secret_and_cache_paths():
    gi = (ROOT / ".gitignore").read_text()
    for pattern in (".env", "*.key", "prototype/.cache/", ".venv/"):
        assert pattern in gi


def test_no_key_assignment_patterns_in_source():
    suspicious = []
    for p in repo_files():
        if p.suffix in {".py", ".md", ".json", ".toml", ".txt", ".yml", ".yaml"} and "tests" not in p.parts:
            text = p.read_text(errors="ignore")
            for marker in ("x_cg_pro_api_key=", "CG-", "x-cg-pro-api-key: CG"):
                if marker in text:
                    suspicious.append(f"{p.relative_to(ROOT)}:{marker}")
    assert not suspicious, suspicious


def test_git_tracks_no_cache_or_env_files():
    try:
        out = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.split()
    except (OSError, subprocess.CalledProcessError):
        pytest.skip("git unavailable")
    bad = [f for f in out if f.startswith("prototype/.cache") or f.endswith(".key")
           or (Path(f).name.startswith(".env") and Path(f).name != ".env.example")]
    assert not bad
