# Security

## Credential handling

| Control | Python prototype | Web app (C7) |
|---|---|---|
| Key storage | `~/.config/nexus-solscan/coingecko.key` (mode 600) or `COINGECKO_PRO_API_KEY` | `COINGECKO_API_KEY` (server env/secret store), or the same key file locally; mode 600 enforced |
| No accidental rendering | `SecretStr` (masked repr/str/format, unpicklable) | `ApiKey` (masked toString/toJSON/inspect) |
| Single use site | `CoinGeckoClient.get` → header only | `cgGet` → `x-cg-pro-api-key` header only |
| Host pinning | `pro-api.coingecko.com` asserted | Same, plus https asserted, `redirect: "error"` |
| Never in URLs/logs/caches | ✓ | ✓ (cache keys = path+query; ledger = path, status, time) |
| Redaction of echoed values | `redact()` | `redact()` in errors and logs |
| Client isolation | n/a | `server-only` imports; CSP `connect-src 'self'`; client-bundle scan for header/host/env names |
| TLS | default verification | refuses to run if `NODE_TLS_REJECT_UNAUTHORIZED=0` |

## Request surface (no open proxy)

- Users supply only a Solana mint address, validated as base58 decoding to exactly 32 bytes before any upstream call.
- CoinGecko: a fixed set of path templates (`ENDPOINTS` in `lib/server/coingecko.ts`). No user-controlled paths, queries or hosts.
- Solana RPC: methods are allow-listed (`getAccountInfo`, `getMultipleAccounts`, `getTokenAccountsByOwner`, `getEpochInfo`). There are no write or transaction methods. The endpoint comes from operator config (https only).
- Rate limiting: a per-client token bucket. The client identity comes only from trusted proxy hops (`NEXUS_TRUSTED_PROXY_HOPS`), and the default is one shared bucket, so header spoofing cannot bypass it. There is also a global daily ceiling and a hard attempt budget.

## Data handling and publication hygiene

- Raw API responses, evidence bundles, request ledgers and dev caches stay in `.cache/` directories (git-ignored) and are excluded from deployment tracing (`outputFileTracingExcludes`).
- Cache TTLs are 10–60 min with a hard maximum of 24 h (CoinGecko ToS 6.1). Expired data is never shown as current.
- Committed results are dated, attributed research write-ups. The bulk machine-readable dump `results/profiles.json` is git-ignored.
- Non-pool wallet addresses are shortened in the UI and in committed results. Pool and program addresses are public infrastructure.
- Test fixtures are **synthetic** (sha256-derived addresses, round numbers). Real program ids and the SOL/USDC mints are used only as public constants.
- Agent transcripts, `.claude/`, `.env*` (except examples) and `*.key` are git-ignored.

## Verification performed in C7

See [TEST_REPORT.md](TEST_REPORT.md):
- `npm run scan:secrets`: 0 of 1,057 files (repo, caches, ledger, `.next`, test reports) contain the key; 0 banned strings in client chunks.
- E2E: a fake server key never appears in HTML, JS, API JSON or reports.
- Python repository scan and git-tracked-file checks pass.
- `npm audit`: 0 vulnerabilities. Dependencies were installed with `--ignore-scripts` (no install scripts were needed).

## Before publication (owner actions)

- Review `git log -p` and set the desired commit author (current local commits use a neutral placeholder identity).
- Re-run `npm run scan:secrets` and the Python security tests on the final tree.
- Demo video and screenshots must not show terminals, env settings, devtools, wallets or personal data.

## Reporting a vulnerability

Open a private security advisory on the GitHub repository once it is published. Do not include credentials in reports.
