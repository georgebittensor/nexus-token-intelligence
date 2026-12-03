# NEXUS Token Intelligence

*Formerly developed under the working name "NEXUS SOLSCAN" (earlier commits and dated reports keep that name).*

**See beyond market cap.** Explainable fragility analytics for native Solana tokens. Paste a mint and see:
- how much real on-chain exit liquidity sits behind the price;
- how concentrated that liquidity and the token's holders are;
- what a hypothetical sale would do (**Exit Door**);
- whether the reserves a data provider reports match the vault balances that each pool's own on-chain state points to (**Reality Check**).

> **Independent project.** Not affiliated with, endorsed by, or an official product of CoinGecko, GeckoTerminal or the Solana Foundation.
> *Powered by CoinGecko · Data provided by [CoinGecko](https://www.coingecko.com/en/api) · On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com) · on-chain verification via Solana JSON-RPC.*
> Informational research only, not financial advice. Exit Door results are hypothetical models, not quotes.

## New for the Long Tail hackathon (AI Agents track): the Due Diligence Agent

**What is new (built from 2026-12-03, inside the 1–15 Dec build window):** the **NEXUS Due Diligence Agent**, a separate
feature in [`prototype/nexus_agent/`](prototype/nexus_agent/). Give it a Solana mint. It plans its own checks, reads the mint
account on-chain (mint and freeze authority, supply, Token-2022 extension *state*), pulls CoinGecko token, security,
pool, price-history, holder and aggregated-listing data, verifies pool accounts on-chain, cross-checks every source
against the others, applies documented risk rules, and writes a memo in which **every figure links to its evidence**
(source, endpoint or account, retrieval time, slot, validation status, limitations). It then verifies its own memo:
an uncited or mismatched number fails the run. It also runs as an **MCP server**, so an AI client can call it and use
`verify_claims` to check its own summaries against the evidence.

```bash
cd prototype
python3 -m nexus_agent run Dy8LQer5oGFiAJ8zJSfCTjuRkLtKBhGpy89VHk8Y3rsB --profile offline      # no key: SYNTHETIC demo
python3 -m nexus_agent run JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN --profile competition  # live, key file in ~/.config
```

| Memo summary (live, PYUSD) | Cross-source validation (live, JUP) | Evidence ledger |
|---|---|---|
| ![Agent memo](docs/agent/screenshots/agent-01-summary-pyusd.png) | ![Validation](docs/agent/screenshots/agent-02-validation-jup.png) | ![Evidence](docs/agent/screenshots/agent-03-evidence-jup.png) |

Full documentation: [`docs/agent/README.md`](docs/agent/README.md). What existed before and what is new, with file
hashes: [`docs/agent/BUILD_LOG.md`](docs/agent/BUILD_LOG.md).

**What existed before:** the NEXUS fragility analytics web app and engine described in the rest of this README (profile,
indicators, Exit Door, Reality Check). The agent reuses only its low-level HTTP, CoinGecko, Solana RPC, budget and
address-validation clients.

## The existing NEXUS app

Originally built for the CoinGecko *Long Tail* Solana hackathon (Analytics, Data & Media); the hackathon entry is now the AI Agents track with the agent above. Status: **Phase C8 (production readiness) in progress locally: the core application works and the data pipeline and CI have been hardened; not deployed as a hosted service.**

![Exit Door](docs/screenshots/04-exit-door-useless.png)

*Genuine screenshot of the local app with live data captured on 2026-12-02 (snapshot time shown in the image). The profile, Reality Check and other views are in [`docs/screenshots/`](docs/screenshots/).*

## Features

- **Token intelligence profile.** Price, FDV, market cap, volume and holders, plus 10 explainable indicators. Each comes with formula, inputs, sources, retrieval time, confidence and limitations:
  - exit liquidity / FDV;
  - turnover;
  - largest-pool concentration;
  - top-10 owner concentration (pool accounts excluded and balances re-verified on-chain);
  - volatility;
  - mint authority and freeze authority;
  - Token-2022 transfer fee;
  - data freshness and completeness.
- **Exit Door.** An interactive sale-size slider across three scenarios: current liquidity, a 50% proportional withdrawal, and the largest pool removed. It shows modelled proceeds, average execution price, shortfall versus mark, and post-trade marginal price, with per-scenario confidence, pool coverage, Token-2022 fee deduction, holder-exit markers and explicit assumptions.
- **Reality Check.** Decodes each pool's on-chain state (PumpSwap, Raydium AMM v4/CPMM/CLMM, Orca Whirlpool, Meteora DLMM), validates its vaults, and compares on-chain value with reported TVL at comparable timestamps, with explorer and GeckoTerminal links. Implausible and soft-quote pools are excluded with explanations.
- **Benchmark lens** against BONK and JUP, **liquidity map**, **holder ladder** (owners, not token accounts), **token program and authorities**, and a **data-quality** panel.
- **Downloadable evidence**: JSON or Markdown report per token.
- **No composite risk score; no "safe/scam" labels; unavailable data is never shown as zero.**

## Quick start (local)

Requirements: Node ≥ 20.9 to run the app, Node ≥ 22.12 for the accessibility tests (`@axe-core/playwright`) and therefore for `scripts/verify.sh` (tested with 22.23), Python ≥ 3.11 (for the reference engine and tests), and a CoinGecko API key with Analyst-level access for `top_holders` and token OHLCV.

```bash
cd nexus-solscan/web
npm ci --ignore-scripts                      # no install scripts are needed

# Provide the key OUTSIDE the repository (never commit it). Either:
mkdir -p ~/.config/nexus-solscan && chmod 700 ~/.config/nexus-solscan
$EDITOR ~/.config/nexus-solscan/coingecko.key && chmod 600 ~/.config/nexus-solscan/coingecko.key
#   ...or export COINGECKO_API_KEY=... in your shell / host secret store (see web/.env.example)

npm run build && npm start                   # http://localhost:3000
# or: npm run dev
```

Without a key the app still runs. Market data shows as "data provider unavailable", and nothing is invented. To explore the UI offline with clearly bannered **synthetic** data, run `NEXUS_DATA_MODE=fixture npm start`.

## How CoinGecko API is used

All calls are **server-side** to `https://pro-api.coingecko.com/api/v3`, with the `x-cg-pro-api-key` header taken from server-only configuration, through an allow-listed client (fixed host, fixed path templates, validated Solana addresses only).

| Endpoint | Used for |
|---|---|
| `/onchain/networks/solana/tokens/{mint}` | price, FDV, market cap, 24h volume, decimals |
| `/onchain/networks/solana/tokens/{mint}/info` | holder count/distribution, CoinGecko authority fields, logo |
| `/onchain/networks/solana/tokens/{mint}/pools` | pool list, reported TVL, 24h volume, per-pool prices, DEX |
| `/onchain/networks/solana/pools/multi/{pools}?include_composition=true` | per-side pool balances for every pool |
| `/onchain/networks/solana/tokens/{mint}/top_holders` | top owners (Beta) |
| `/onchain/networks/solana/tokens/{mint}/ohlcv/day` (+ pool daily / token hourly fallbacks) | price history and volatility |

Responses are cached for 10–60 minutes (never more than 24 h, per the API terms). Every attempt is counted against a request budget, and concurrent identical requests are deduplicated.

When CoinGecko or the Solana RPC answers HTTP 429 (rate limited), the affected part of the profile is shown as unavailable and the profile is kept for only 60 s. A `Retry-After` wait is honoured, and no request is sent during it. Each profile records which data is missing and why, and says when it is incomplete. See [ARCHITECTURE.md §5](ARCHITECTURE.md).

## How Solana is used

Read-only JSON-RPC. There are no wallets and no transactions, and only allow-listed methods are callable.
- `getAccountInfo` (jsonParsed) on the **mint**: mint and freeze authority, supply, decimals, SPL Token vs **Token-2022**, and extensions (transfer fee, permanent delegate, transfer hook, pausable…).
- `getEpochInfo`: selects the Token-2022 transfer-fee config active in the current epoch.
- `getMultipleAccounts` on **pool accounts**: the owner program, plus decoding of the mints and vault addresses referenced by the pool's own state. A second call on the **vaults** validates them (they must be token accounts of the decoded mints) and reads the balances. This is the Reality Check.
- `getTokenAccountsByOwner` (mint filter) on the **top owners**: sums balances across all of an owner's token accounts, separating owners from token accounts.

## Scope

Native Solana fungible tokens (SPL Token and Token-2022) trading in on-chain pools. Bridged/wrapped assets and tokenized securities are outside the initial analytical scope: their liquidity describes a bridge wrapper or an issuer-controlled, redeemable instrument. See the [methodology page](web/app/methodology/page.tsx) and [DATA_METHODOLOGY.md](DATA_METHODOLOGY.md).

## Testing

```bash
scripts/verify.sh                                     # everything below in one offline run (PASS/FAIL/SKIPPED per step)
scripts/verify.sh --require-e2e                       # as CI runs it: a missing Playwright browser FAILS instead of SKIPPING

.venv/bin/python -m pytest -q                         # Python reference engine, golden drift, malformed inputs, numeric limits, retention guards (545, 1 skipped)
.venv/bin/python -I tests/fuzz/engine_fuzz.py --full  # full differential fuzz of both engines (verify.sh runs only a smoke test)
cd web
npx vitest run                                        # unit, integration, Python↔TS parity on 11 golden vectors (825, 1 skipped)
npx tsc --noEmit && npx eslint .                      # strict types, lint
npx playwright install chromium --only-shell          # once
npx playwright test                                   # offline browser tests on synthetic fixtures, incl. axe accessibility checks on 9 pages (28)
npm run scan:secrets                                  # credential scan of repo, caches and build output
```

Unit tests cannot reach the network (global `fetch` is blocked), and the browser suite aborts and asserts zero external requests. The skipped tests are a gated live-bundle helper (Vitest) and the local key-leak scan (pytest), which is skipped when the test process cannot load an API key. Results up to Phase C7 are in [TEST_REPORT.md](TEST_REPORT.md).

## Repository map

| Path | Contents |
|---|---|
| `web/` | Next.js 16 app. `lib/core` holds the pure analytical engine (shared by server and client). `lib/server` holds server-only clients, cache, budget and rate limit. `components/` and `app/` hold the UI. |
| `prototype/nexus_solscan/` | Python reference implementation: C6 modules (preserved), `engine_v2.py` (v0.2 reference), `pool_state.py`, `audit.py` |
| `tests/` | Python tests, plus `golden/` (synthetic golden-vector builder and live parity script), `fixtures/` (shared limit cases for both engines) and `fuzz/` (differential fuzzer and regression corpora) |
| `docs/screenshots/` | Genuine local screenshots |
| [DATA_METHODOLOGY.md](DATA_METHODOLOGY.md) · [ARCHITECTURE.md](ARCHITECTURE.md) · [SECURITY.md](SECURITY.md) · [TEST_REPORT.md](TEST_REPORT.md) | Project documentation |
| [API_CAPABILITIES.md](API_CAPABILITIES.md) · [PROOF_OF_CONCEPT.md](PROOF_OF_CONCEPT.md) | Phase C6 research (historical; methodology v0.1) |

## Known limitations

- First page of pools only (≤20).
- Concentrated-liquidity depth is approximated, and labelled as such.
- Some AMM programs are not verifiable.
- The free public RPC is rate-limited; on-chain parts degrade to "unavailable".
- Holder data is CoinGecko Beta.
- Cold profiles take about 13–37 s locally; cached profiles are instant.
- The GitHub Actions workflow has been checked only offline. It has not run on GitHub yet, because the repository is not pushed.

## After 31 December 2026

The complimentary Analyst access ends then. Without a key, the app shows provider-unavailable states rather than old data. Analyst-only indicators become "unavailable" on lower plans.

## AI-assisted development disclosure

Developed with AI assistance (Claude Code) under the direction of a human owner who reviews and owns the entry. The hackathon FAQ says: "AI tools can help you build, but a real person must own the entry and receive the prize." All reported numbers come from real API responses or are explicitly labelled as synthetic fixtures.

## License

Code and docs: MIT ([LICENSE](LICENSE)). Third-party data and trademarks are not covered; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
