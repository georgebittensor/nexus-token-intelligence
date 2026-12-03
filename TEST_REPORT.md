# Test report (Phase C7)

All results below were **actually executed** on 2026-12-02 (UTC) in this workspace: WSL2 Linux, Node 22.23.5, Python 3.13 venv. Commands are reproducible from the repository root unless noted.

## Summary

| Suite | Command | Result |
|---|---|---|
| Python unit/integration (C6 + v0.2 golden drift) | `.venv/bin/python -m pytest -q` | **54 passed** |
| TypeScript unit + integration + golden parity | `cd web && npx vitest run` | **36 passed** (4 files); 1 gated live-bundle helper skipped |
| Type check (strict) | `cd web && npx tsc --noEmit` | **0 errors** |
| Lint (ESLint 10 + next/core-web-vitals + next/typescript) | `cd web && npx eslint .` | **0 problems** |
| Production build, **without credentials** | `env -u COINGECKO_API_KEY NEXUS_CG_KEY_FILE=/nonexistent npx next build` | **success, 0 warnings**, all routes dynamic |
| Browser smoke tests (offline, synthetic fixtures, production server) | `cd web && npx playwright test` | **15 passed** (14 desktop + 1 mobile) |
| Live-data screenshot run (local production server) | `LIVE_BASE_URL=http://localhost:3000 npx playwright test` | **9 passed**, 10 screenshots |
| Python ↔ TypeScript parity on **live** bundles | `python tests/golden/live_parity.py web/.cache/bundles-final` | **7/7 IDENTICAL** (~7,280 fields) |
| Credential scan (repo + caches + ledger + build output) | `cd web && npm run scan:secrets` | **0 of 1,057 files contain the key; 0 banned strings in 15 client chunks** |
| Dependency audit | `npm audit` | **0 vulnerabilities** |

## What each suite verifies

### Python (`tests/`)
- Everything from C6: credentials, budget, client retries, metrics, stress maths, RPC parsing, discovery, repository secret scan.
- `test_golden.py`: the committed golden vectors equal the current v0.2 Python engine output.

### TypeScript unit/integration (`web/tests/unit/`)
- **`parity.test.ts`**: 7 synthetic golden vectors → identical profile.
  - Numbers must match within 1e-9 relative tolerance, and all other fields must match exactly. Only free-text interpretations are excluded.
  - A mutation test proves the comparator detects a 1 ppm change and a one-character string change.
- **`core.test.ts`**:
  - base58 and address validation (including path-traversal and `0x` inputs);
  - self-validating pool decoding (rejects wrong mints, wrong pool, truncated data, unknown programs);
  - Exit Door maths: proceeds vs average execution vs marginal price, transfer fee with cap, inverse depth function, fee-epoch selection.
- **`server.test.ts`**:
  - the key is only sent as a header to the pinned host, never in the URL;
  - invalid input is rejected before any fetch;
  - 429 `Retry-After` handling;
  - bounded 5xx/network retries;
  - a body timeout after HTTP 200 is retryable (a live regression);
  - 401 is not retried and the key is redacted;
  - deduplication of concurrent requests;
  - fresh-cache hits make no request;
  - refuses to run with no key or with TLS verification disabled;
  - RPC method allow-list (`sendTransaction` and `requestAirdrop` rejected);
  - RPC 429 maps to rate-limited;
  - non-https RPC rejected;
  - 24h cache cap and stale-only-within-24h;
  - token-bucket limiter.
- **`bundle.test.ts`**: the OHLCV fallback picks the largest **core** pool, never a $500M soft/implausible pool (a live regression), and the bundle assembles when every RPC call is rate-limited.
- A global `fetch` is replaced by a thrower in test setup, so **no unit test can reach the network**.

### Browser (`web/tests/e2e/`, Chromium headless shell, production build)

All on synthetic fixtures. External requests are aborted and asserted to be **zero**.
- Homepage purpose and fixture banner; search validation (invalid → alert; valid → navigation).
- Invalid mint URL → "Invalid address" page and API 400, with no data request.
- Profile renders indicators, price chart, Exit Door (three scenarios, typing $100,000 changes proceeds, chart renders) and Reality Check (verified/consistent badges, GeckoTerminal source links, attribution).
- Reserve conflict → neutral "inconsistent" wording, with no "fraud/scam/rug" text anywhere on the page.
- Soft-quote/implausible pool exclusion is explained.
- Missing data → "—" and "unavailable", never 0.
- **CoinGecko failure** → provider-unavailable page; API 503.
- **Solana RPC rate limit** → profile renders. On-chain parts are unavailable, and mint authority falls back to CoinGecko at low confidence.
- Token-2022 fee (1.00%) shown and applied in Exit Door; `permanentDelegate` listed.
- Methodology page: formulas, scope, disclaimer.
- **Credential isolation:** a fake server key never appears in HTML, JS chunks, API JSON or reports. CSP `connect-src 'self'` is present and `x-powered-by` is absent.
- Report downloads: attachment headers and CoinGecko attribution. An unsupported format returns 400.
- **Rate limit:** 20 requests allowed, then 429 with `Retry-After: 60`, per client.
- **Mobile (Pixel 7):** no horizontal overflow on home, profile and methodology; Exit Door controls usable.

### Live end-to-end (real CoinGecko + Solana mainnet)

- All 7 tokens were profiled through the production server between 03:26 and 03:31 UTC.
- Every pool comparison was comparable (gaps 0–24 s for the main run). All verified pools were consistent except XTEN (inconsistent, as expected).
- Real transient upstream failures occurred: 1 timeout and 5 network errors. All were **recovered automatically** by bounded retries, and all were counted in the ledger.

## Defects found by testing and fixed in C7

| Defect | Found by | Fix |
|---|---|---|
| Body-read timeout after HTTP 200 surfaced as an untyped error (CLAUDIA `pools_multi`) | live run | Typed retryable timeout; 30 s timeout for `pools_multi`; regression test |
| 51 s cold-cache latency | live run | Two parallel fetch stages; start-rate RPC limiter (now 13–37 s cold, instant when cached) |
| OHLCV fallback selected an implausible soft-quote pool (STONK) | live run | Fallback restricted to core pools; regression test |
| Comparability window used only the `pools_multi` time | screenshot review | Uses the larger gap in both engines; goldens regenerated; parity re-verified |
| Whole-project file tracing could ship local caches in a deployment | build warning | `turbopackIgnore` on dynamic reads + `outputFileTracingExcludes` |
| Home/layout would freeze data mode at build time | review | Root layout is `force-dynamic` |
| Global focus style overrode component utilities | screenshot review | Moved into `@layer base` |
| Next.js auto-generated an AI-agent `AGENTS.md` | dev server log | `agentRules: false`, generated file removed |
| Playwright `testMatch` pulled the live spec into the offline run | test output | Pattern anchored to the file name |
| C6 commit initially created with one failing test (my `&&` chain checked `tail`, not pytest) | re-run | Test rule fixed; local commit amended before any publication |

## Not tested / limitations
- No real 429 from CoinGecko occurred (usage stayed far below 500 RPM). 429 handling is verified with fakes.
- Visual regression (pixel diffs) and automated accessibility scoring (axe/Lighthouse) were not run. Keyboard focus, labels, roles and contrast were reviewed manually and via role-based selectors.
- Cross-browser: Chromium only (WebKit/Firefox not installed).
