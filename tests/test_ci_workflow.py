"""M1.5 WS5: structure of the CI workflow and verify.sh (offline: reads files; runs verify.sh only for argument errors).

The pins are table D of the approved M1.5 plan: the earliest Node 24 major of each action, pinned to its full commit
hash with the tag in a comment. Node 22.23.5 and pytest 9.2.0 are pinned exactly for the app and tests.
"""
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CI = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
VERIFY = ROOT / "scripts" / "verify.sh"

PINS = {
    "actions/checkout": ("fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09", "v5.1.0"),
    "actions/setup-python": ("ece7cb06caefa5fff74198d8649806c4678c61a1", "v6.3.0"),
    "actions/setup-node": ("a0853c24544627f65ddf259abe73b1d18a591444", "v5.0.0"),
    "actions/upload-artifact": ("b7c566a772e6b6bfb58ed0dc250532a479d7789f", "v6.0.0"),
}


def steps():
    """The workflow's steps as text blocks (each starts at '      - ')."""
    body = CI.split("    steps:\n", 1)[1]
    return ["      - " + s for s in re.split(r"^      - ", body, flags=re.M)[1:]]


def test_every_action_is_pinned_to_the_table_d_commit_with_its_tag():
    uses = re.findall(r"^\s*(?:- )?uses:\s*(\S+)(.*)$", CI, flags=re.M)
    assert sorted(u.split("@")[0] for u, _ in uses) == sorted(PINS), uses
    for ref, comment in uses:
        name, _, sha = ref.partition("@")
        want_sha, tag = PINS[name]
        assert sha == want_sha, f"{name} must be pinned to {want_sha}, found {sha!r}"
        assert comment.strip() == f"# {tag}", f"{name}: keep the tag in a comment ({tag})"


def test_node_and_pytest_versions_are_exact():
    assert re.findall(r"node-version:\s*\"?([^\"\s]+)", CI) == ["22.23.5"]
    assert re.findall(r"pytest[=<>!~]=?[^\"'\s]*", CI) == ["pytest==9.2.0"]
    assert re.search(r"^test = \[\"pytest==9\.2\.0\"\]$", (ROOT / "pyproject.toml").read_text(), flags=re.M)


def test_ci_requires_the_browser_tests():
    runs = [s for s in steps() if "scripts/verify.sh" in s]
    assert len(runs) == 1 and re.search(r"run:\s*bash scripts/verify\.sh --require-e2e\s*$", runs[0], flags=re.M), runs


def test_results_are_uploaded_only_when_the_run_fails():
    up = [s for s in steps() if "actions/upload-artifact@" in s]
    assert len(up) == 1, "exactly one upload step"
    s = up[0]
    assert re.search(r"^\s+if:\s*failure\(\)\s*$", s, flags=re.M)
    assert "web/playwright-report" in s and "web/test-results" in s
    assert re.search(r"if-no-files-found:\s*ignore", s) and re.search(r"retention-days:\s*\d+", s)
    assert steps().index(s) == len(steps()) - 1, "the upload runs after verification"


def test_workflow_keeps_least_privilege_and_needs_no_secrets():
    assert re.search(r"^permissions:\n  contents: read\n", CI, flags=re.M)
    assert "persist-credentials: false" in CI
    assert "secrets." not in CI and "COINGECKO_" not in CI  # no secret references, no API-key variables
    assert "npm ci --ignore-scripts" in CI


def test_verify_rejects_require_e2e_together_with_skip_e2e():
    r = subprocess.run(["bash", str(VERIFY), "--require-e2e", "--skip-e2e"], capture_output=True, text=True, timeout=30)
    assert r.returncode == 2 and "cannot be combined" in r.stderr, (r.returncode, r.stderr)


def test_verify_marks_a_missing_browser_as_failed_when_required():
    text = VERIFY.read_text(encoding="utf-8")
    assert "--require-e2e) REQUIRE_E2E=1" in text
    assert re.search(r'REQUIRE_E2E" == 1 \]\]; then\s*\n\s*step "browser tests \(playwright, fixtures\)" no_browser', text), \
        "with --require-e2e and no Chromium, the browser step must FAIL (not be skipped)"
