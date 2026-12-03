#!/usr/bin/env bash
# NEXUS SOLSCAN: full OFFLINE verification. Makes no CoinGecko or Solana requests and needs no API key.
#
#   scripts/verify.sh              # all steps
#   scripts/verify.sh --skip-e2e   # skip browser tests (e.g. no Playwright browser installed)
#   scripts/verify.sh --require-e2e  # CI: a missing Playwright browser FAILS the run instead of being skipped
#
# Each step's outcome is reported; the script exits non-zero if any step FAILED.
# A skipped step is reported as SKIPPED, never as passed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WEB="$ROOT/web"
PY="${PYTHON:-}"
if [[ -z "$PY" ]]; then
  if [[ -x "$ROOT/.venv/bin/python" ]]; then PY="$ROOT/.venv/bin/python"; else PY="python3"; fi
fi
SKIP_E2E=0
REQUIRE_E2E=0
for arg in "$@"; do
  case "$arg" in
    --skip-e2e) SKIP_E2E=1 ;;
    --require-e2e) REQUIRE_E2E=1 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done
if [[ "$SKIP_E2E" == 1 && "$REQUIRE_E2E" == 1 ]]; then
  echo "--require-e2e and --skip-e2e cannot be combined" >&2; exit 2
fi

declare -a RESULTS=()
FAILED=0
LOG_DIR="$(mktemp -d)"
trap 'rm -rf "$LOG_DIR"' EXIT

step() { # step <name> <command...>
  local name="$1"; shift
  local log="$LOG_DIR/$(echo "$name" | tr -c 'A-Za-z0-9' '_').log"
  printf '%-44s ' "$name"
  local start=$SECONDS
  if "$@" >"$log" 2>&1; then
    printf 'PASS  (%ss)\n' "$((SECONDS - start))"; RESULTS+=("PASS  $name")
  else
    printf 'FAIL  (%ss)\n' "$((SECONDS - start))"; RESULTS+=("FAIL  $name"); FAILED=1
    echo "----- last 40 lines of output -----"; tail -n 40 "$log"; echo "-----------------------------------"
  fi
}
skip() { printf '%-44s SKIPPED (%s)\n' "$1" "$2"; RESULTS+=("SKIP  $1 ($2)"); }
no_browser() { echo "browser tests are required (--require-e2e) but no Playwright Chromium is installed in ${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"; return 1; }

# Offline guarantees for every step below.
export NEXT_TELEMETRY_DISABLED=1
unset COINGECKO_API_KEY COINGECKO_PRO_API_KEY NEXUS_CG_LEDGER NEXUS_CACHE_DIR NEXUS_SAVE_BUNDLES_DIR LIVE_BASE_URL LIVE_BUNDLES_DIR || true
export NEXUS_CG_KEY_FILE=/nonexistent/nexus-solscan-verify.key

echo "NEXUS SOLSCAN verify: $(date -u +%Y-%m-%dT%H:%M:%SZ)  (offline, no credentials)"
cd "$ROOT"
step "python tests (pytest)"                "$PY" -m pytest -q
cd "$WEB"
step "typescript type check (tsc)"          npx --no-install tsc --noEmit
step "lint (eslint)"                        npx --no-install eslint .
step "unit + parity tests (vitest)"         npx --no-install vitest run
# M1.5 WS4 CI smoke: fixed seed, 300 differential engine cases + 300 TypeScript cases + the whole corpus, 60 s cap.
# Not enough to accept a milestone: the full suite is engine_fuzz.py --full and NEXUS_FUZZ_FULL=1 (tests/fuzz/README.md).
step "fuzz smoke (fixed seed + corpus, 60 s cap)" timeout 60 bash -c \
  '"$0" -I "$1/tests/fuzz/engine_fuzz.py" --smoke && npx --no-install vitest run tests/unit/adapters.fuzz.test.ts' "$PY" "$ROOT"
step "production build (no credentials)"    npx --no-install next build
if [[ "$SKIP_E2E" == 1 ]]; then
  skip "browser tests (playwright, fixtures)" "--skip-e2e"
elif ls "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"/chromium* >/dev/null 2>&1; then
  # Under CI an HTML report (with the accessibility summaries) is also written to web/playwright-report for upload on failure.
  step "browser tests (playwright, fixtures)" env PLAYWRIGHT_HTML_OPEN=never npx --no-install playwright test ${CI:+--reporter=list,html}
elif [[ "$REQUIRE_E2E" == 1 ]]; then
  step "browser tests (playwright, fixtures)" no_browser
else
  skip "browser tests (playwright, fixtures)" "no Playwright Chromium installed"
fi
# The key byte-comparison needs the real key locally (read only to compare bytes; never printed).
# In CI no key exists, so the byte-scan is reported as skipped and only the client-bundle checks run.
step "credential scan (repo + build output)" env -u NEXUS_CG_KEY_FILE node scripts/scan-secrets.mjs
grep -hE "^(key byte-scan|client bundle scan):" "$LOG_DIR"/credential_scan*.log | sed 's/^/    /' || true
cd "$ROOT"
whitespace_check() {
  # Tracked changes via git; untracked (not ignored) text files via a trailing-whitespace scan.
  git diff --check HEAD || return 1
  local bad
  bad="$(git ls-files --others --exclude-standard -z | xargs -0 -r grep -IlE '[[:blank:]]+$' 2>/dev/null || true)"
  if [[ -n "$bad" ]]; then echo "trailing whitespace in untracked files:"; echo "$bad"; return 1; fi
}
step "whitespace check (tracked + untracked)" whitespace_check

echo
echo "Summary:"; printf '  %s\n' "${RESULTS[@]}"
if [[ "$FAILED" == 1 ]]; then echo "RESULT: FAIL"; exit 1; fi
echo "RESULT: PASS"
