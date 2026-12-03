# Architecture (as built in Phase C7; hardened in C8 M1 and M1.5)

## 1. Overview

```
Browser ── only talks to this app (CSP connect-src 'self') ─────────────────────────────────────┐
  /  /token/[mint]  /methodology        (server-rendered pages; Exit Door & charts hydrate client-side)
  /api/profile/[mint]  /api/report/[mint]?format=json|md                                         │
                                                                                                 ▼
Next.js 16 server (Node runtime) ─────────────────────────────────────────── lib/server (server-only)
  validate mint (base58 → 32 bytes) → rate limit (token bucket, trusted-proxy aware)
  profileService: fresh cache? → dedupe in-flight → fetchBundle → computeProfile
     fetchBundle  Stage A ║ CoinGecko token · info · pools · top_holders · ohlcv_day ║ RPC mint · epoch
                  Stage B ║ CoinGecko pools_multi (+ OHLCV fallbacks) ║ RPC pool-state decode → vaults ║ RPC owner balances
                  each component records a state; the profile is complete only if every required one is ok
     coingecko.ts  fixed host pro-api.coingecko.com, fixed path templates, header auth, timeouts,
                   bounded retries + backoff (Retry-After), budget ledger, TTL cache ≤ 24 h, redaction
     solana.ts     allow-listed read methods, https-only operator URL, start-rate limiter, retries,
                   429 → "rate-limited" (component unavailable, profile still renders),
                   lossless JSON (integers beyond 2^53 kept as exact text)
     cooldown.ts   Retry-After (seconds or HTTP date) ≥ 5 s → per-upstream cooldown: no request is sent
                                                                                                 │
lib/core (pure, shared with the browser) ◄──────────────────────────────────────────────────────┘
  engine.ts (methodology v0.2: Python parity) · poolState.ts (self-validating decoders) · base58.ts · report.ts
  components.ts (component states, required matrix, completeness) · publicView.ts (public data boundary) · units.ts
```

## 2. Stack (versions verified 2026-12-01/02; `npm audit`: 0 vulnerabilities)

| Layer | Choice |
|---|---|
| Framework | Next.js **16.4.6** (App Router, Turbopack), React **19.3.1**, TypeScript **5.9.3** (strict) |
| Styling | Tailwind CSS **4.3.5** with design tokens (`app/globals.css`); system font stacks (offline-buildable) |
| Charts | Recharts **3.11.3** (MIT), every chart paired with text or a table |
| Tests | Vitest **5.1.2**, Playwright **1.65.2** (Chromium headless shell), pytest (Python reference) |
| Lint | ESLint **10.16.0** + eslint-config-next 16.4.6 |
| Runtime dependencies | `next`, `react`, `react-dom`, `react-is` (Recharts peer), `recharts`, `server-only`: six packages |

Python remains the **reference implementation** (`prototype/nexus_solscan/engine_v2.py`). The TypeScript engine is a field-for-field port, held to it by 11 synthetic golden vectors (7 valid-input cases and 4 malformed-input cases; CI-style), by shared limit cases for numeric parsing and summation, by differential fuzzing of both engines (`tests/fuzz`), and by live-bundle parity checks.

## 3. Directory layout (`web/`)

```
app/
  layout.tsx                 # shell, header/footer, fixture banner (force-dynamic: data mode is runtime config)
  page.tsx                   # overview, search, examples, scope
  token/[mint]/page.tsx      # profile: indicators, chart, Exit Door, Reality Check, liquidity, holders, program, benchmarks, quality
  token/[mint]/loading.tsx, error.tsx
  methodology/page.tsx       # formulas, assumptions, supported programs, scope, disclaimer
  api/profile/[mint]/route.ts, api/report/[mint]/route.ts
components/                  # ExitDoor (client), PriceChart (client), BenchmarkLens (client), RealityCheck, MetricCard, Panels, SearchBox, SiteChrome, Attribution, ui
lib/core/                    # engine.ts, poolState.ts, base58.ts, report.ts, types.ts, components.ts, publicView.ts, units.ts: pure, no I/O
lib/server/                  # credentials, coingecko, solana, bundle, profileService, cache, budget, rateLimit, fixtures, http, errors, cooldown, clientProps
lib/format.ts, lib/examples.ts
tests/unit/ (vitest) · tests/e2e/ (playwright) · tests/golden/ (Python-generated vectors) · scripts/scan-secrets.mjs
```

At the repository root, `tests/` holds the Python tests, the shared limit cases (`tests/fixtures/`) and the differential fuzzer with its regression corpora (`tests/fuzz/`, see its README).

## 4. Key protection

1. The key is read only in `lib/server/credentials.ts`: `COINGECKO_API_KEY` env, or a local key file with mode 600. It is wrapped in `ApiKey`, whose `toString`, `toJSON` and `inspect` return `[REDACTED]`.
2. `lib/server/*` imports `server-only`, so any client import fails the build.
3. The key is used only as the `x-cg-pro-api-key` header to `https://pro-api.coingecko.com` (host and protocol asserted), with `redirect: "error"`. It is never in URLs, cache keys, the ledger or responses.
4. Users supply only a base58 mint, validated before any request. They cannot supply URLs, paths, query strings or RPC methods.
5. Errors are sanitised (`UpstreamError.toPublic`, generic API errors, redaction of anything echoed).
6. TLS verification cannot be disabled (`NODE_TLS_REJECT_UNAUTHORIZED=0` makes the app refuse upstream calls).
7. Build hygiene:
   - `outputFileTracingExcludes` keeps `.cache/`, keys, env files and tests out of the server bundle;
   - dynamic file reads are marked `turbopackIgnore`;
   - `npm run scan:secrets` checks the client chunks for header, host and env names.
8. Security headers: CSP (`connect-src 'self'`, `frame-ancestors 'none'`, image allow-list), nosniff, DENY framing, strict referrer policy, permissions policy, no `x-powered-by`.

## 5. Resilience and data integrity

- **Per-component degradation.** Each CoinGecko or RPC component records its own error. A failed RPC never blocks the profile, and missing inputs become "unavailable".
- **Component states and completeness (C8 M1.5).**
  - Each component records a state: `ok`, `partial`, `unavailable` with a cause, `malformed`, `failed_internal` or `skipped`.
  - Which components are required follows from the data (`lib/core/components.ts`). A required component that was skipped or recorded no state becomes `failed_internal`.
  - The profile is `complete` only when every required component is `ok`; an incomplete profile renders with a notice.
  - Components settle independently (`allSettled`); one malformed pool or holder is excluded on its own.
- **Failure causes.** HTTP 429 → rate-limited; 408, 5xx, network and timeout → transient; 404 → not found; 401, 403, missing key and TLS misconfiguration → auth/config; own budget → budget; other 4xx → invalid request. Only rate-limited and transient failures are retried.
- **Upstream down.** When both the token and pools calls fail, the page shows "Data provider unavailable" (API 503). An older snapshot (≤ 24 h) is shown **only** with an explicit "stale snapshot" badge.
- **Caching.**
  - Endpoint TTLs are 10–60 min.
  - The profile bundle gets a 10 min TTL only when every required component is `ok` or a permanent gap (not found, invalid request, budget). Otherwise it gets **60 s**, so a rate-limited profile is never kept for 10 min.
  - A failed build is negatively cached for 60 s only if the failure is not retryable.
  - Expired entries are never returned by `getFresh`.
- **Rate limits and cooldowns.**
  - `Retry-After` is honoured in both forms (seconds or HTTP date). A wait under 5 s is retried within the request, while retry attempts remain.
  - A longer wait sets a per-upstream cooldown, capped at 3,600 s. During it, calls fail immediately without spending budget, writing a request-log line or sending a request.
  - 401 and 403 cool down only that endpoint, for 600 s.
  - The cooldown is re-checked before every attempt, including queued requests and retries.
- **Public boundary.** Everything that leaves the server (page, client props, `/api/profile`, reports) carries fixed error codes and messages derived from the component record (`publicView.ts`, `clientProps.ts`). Raw upstream messages stay in the bundle and the redacted server logs.
- **Deduplication.** Concurrent identical CoinGecko calls, RPC calls and bundle builds share one promise.
- **Quota.** Every attempt (including failures and retries) is counted. There is a hard budget, a daily ceiling, and a per-client token bucket (20 burst, 20/min).

## 6. Performance (measured locally, WSL2)

- Cold profile: 13–37 s end to end for 7 tokens. It is dominated by multi-second upstream responses, which run in two parallel stages.
- Cached profile: ~4 ms (`/api/profile`, 32 KB JSON) and ~27 ms (full server-rendered page), measured with curl on the local production server.
- Each profile costs about 6–9 CoinGecko requests and about 15–20 RPC calls.

## 7. Verification and CI

- `scripts/verify.sh` (`npm run verify` in `web/`) runs every offline check: pytest, tsc, ESLint, Vitest (including parity), a fuzz smoke test (fixed seed plus the regression corpus, under a 60 s cap), the production build without credentials, Playwright on fixtures (including accessibility), the credential scan and `git diff --check`. It reports PASS/FAIL/SKIPPED per step and exits non-zero on any failure.
  - Without a Playwright browser the browser step is SKIPPED.
  - With `--require-e2e` a missing browser makes the step FAIL. Combining `--require-e2e` with `--skip-e2e` is rejected.
- `.github/workflows/ci.yml` runs `verify.sh --require-e2e` on GitHub.
  - It needs no secrets and has read-only permissions.
  - Every action is pinned to a full commit hash, with its tag in a comment: checkout v5.1.0, setup-python v6.3.0, setup-node v5.0.0, upload-artifact v6.0.0 (all Node 24 action runtimes). Node 22.23.5 and pytest 9.2.0 are pinned exactly.
  - Browser test results are uploaded only when the run fails.
  - It has **not yet run on GitHub**; it becomes active only when the repository is pushed. CI uses Python 3.12, while local verification ran on Python 3.13.
- Live-data parity tools refuse bundles older than 24 h (CoinGecko ToS 6.1). `scripts/expired_cache_report.py` lists expired raw-data cache files (dry run by default).

## 8. Known technical debt

- Exact concentrated-liquidity simulation (tick/bin traversal) is approximated by a CPMM.
- Only the first page of pools is fetched (≤20).
- The cache and rate limiter are in-memory per instance. A shared store would need an account (requires approval).
- No dedicated `/terms` page yet (ToS 7.1 user agreement); the disclaimer lives on the methodology page and in the footer.
- Demo-API support after 31 Dec requires a small config change (the host is pinned to Pro).
- Accessibility: automated axe-core checks (WCAG 2.0/2.1/2.2 A and AA rules) gate 9 key pages on zero serious or critical violations (C8 M1; 9 pages since M1.5, including partially failed and stale-snapshot profiles). Automated rules cover only part of WCAG, so a manual screen-reader and keyboard review is still advisable.
