# NEXUS Due Diligence Agent

An evidence-linked research agent for Solana tokens. You give it a mint address. It decides which checks to run, gathers
CoinGecko market and pool data and Solana on-chain state, cross-checks the sources against each other, applies
documented risk rules, and writes a memo in which **every figure links to the evidence entry it came from**. Before the
memo is returned, the agent verifies its own text: a figure without a matching citation fails the run.

It is the new feature entered in the CoinGecko *Long Tail* **AI Agents** track. It is separate from the existing NEXUS
fragility web app (see [BUILD_LOG.md](BUILD_LOG.md) for what is new and when it was built).

> Powered by CoinGecko · Data provided by [CoinGecko](https://www.coingecko.com/en/api) · On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com) · On-chain verification via Solana JSON-RPC.
> Independent project; not affiliated with or endorsed by CoinGecko, GeckoTerminal or the Solana Foundation. Informational only; no buy/sell recommendations.

## Quick start

Python 3.11+ and the standard library only. No install step.

```bash
cd prototype

# 1. Offline demo: no key, no network, SYNTHETIC data (clearly labelled in the memo)
python3 -m nexus_agent run Dy8LQer5oGFiAJ8zJSfCTjuRkLtKBhGpy89VHk8Y3rsB --profile offline

# 2. Live run with your CoinGecko key (Analyst access unlocks top holders)
#    Put the key in a file outside the repo, readable only by you:
#      mkdir -p ~/.config/nexus-solscan && chmod 700 ~/.config/nexus-solscan
#      (write the key into ~/.config/nexus-solscan/coingecko.key with an editor) && chmod 600 ~/.config/nexus-solscan/coingecko.key
python3 -m nexus_agent run JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN --profile competition

# 3. Use it from an AI client over MCP (Claude Code shown; any MCP host works)
claude mcp add nexus-dd -- python3 -m nexus_agent mcp --profile competition   # run from prototype/
```

Each run writes `memo.md`, `memo.html` (evidence links are clickable), `run.json` (all evidence, checks, flags and the
decision trace) and `verification.json` to `.cache/agent-runs/<run-id>/`, which git ignores. Live outputs contain
CoinGecko data and follow the repository's 24-hour retention for cached data.

## What the agent does

| Step | Tool | Decision it can take |
|---|---|---|
| 1 Validate the input | base58 / 32-byte check | stop on malformed input, before any network call |
| 2 Read the mint account | Solana RPC `getAccountInfo` (jsonParsed, finalized) | stop if no account or not an SPL Token / Token-2022 mint |
| 3 Market data | CoinGecko `/onchain/networks/solana/tokens/{mint}` | skip market steps if CoinGecko does not index the token |
| 4 Security flags and holder summary | CoinGecko `/tokens/{mint}/info` | continue without, recording the gap |
| 5 Pools | CoinGecko `/tokens/{mint}/pools` (first page) | skip liquidity steps if none |
| 6 Pool identity | Solana RPC `getMultipleAccounts` on the 5 largest pools | flag pools missing on-chain or owned by a different program than the reported DEX |
| 7 Price history | CoinGecko `/pools/{pool}/ohlcv/day` for the largest pool, oriented to the token's side | mark stale if the last candle is old |
| 8 Holder concentration | CoinGecko `/tokens/{mint}/top_holders` | skipped on plans without it; uses the token-info summary instead |
| 9 Aggregated listing | CoinGecko `/coins/solana/contract/{mint}` | a 404 means "not listed", not an error |
| 10 Cross-source validation | agent | marks evidence validated, contradicted or stale |
| 11 Risk rules | agent | flags with severity and the evidence behind them |
| 12 Memo and self-verification | agent | the run fails if any memo figure is uncited or does not match |

Requests per run: 6 CoinGecko calls with Analyst access (5 on Basic) and 2 Solana RPC calls.

### Token-2022, read by state

The agent reads each extension's configured state, not just its presence. Examples: a transfer fee of 0 bps with a
fee authority is "zero now, can be changed" (review), not "taxed"; a transfer hook without a program is "not active,
can be enabled" (review); a permanent delegate that is set is high severity.

## Evidence and validation methodology

Every figure is an evidence entry with: metric, value, unit, source, endpoint or on-chain account, retrieval time,
slot (for RPC data), validation status, limitations, inputs (for derived values) and the SHA-256 of the raw response.

**Statuses:** `validated` (agrees with an independent source), `consistent` (sane, no independent source),
`unchecked`, `contradicted`, `stale`, `unavailable` (value is null), `derived`, `methodology` (fixed thresholds).

**Cross-checks** (tolerances are themselves evidence entries, so every threshold is cited):
- decimals: CoinGecko vs mint account (exact);
- total supply: CoinGecko vs mint account (0.5%);
- price: on-chain DEX price vs CoinGecko aggregated price (5%);
- price: current vs last daily close of the largest pool (15%);
- FDV: reported vs price x on-chain supply (2%);
- mint and freeze authority: CoinGecko's reported flags vs the mint account (the on-chain state prevails);
- top-10 share: top-holders list vs token-info summary;
- first-page pool reserves and volume vs token totals. Both come from CoinGecko and their definitions are not
  documented as identical, so an excess is reported as "differs", not as a contradiction.

**Rules** (no invented scores): mint authority live, freeze authority live, Token-2022 extension states, low
liquidity, thin liquidity vs FDV, single-pool dependence, top-10 concentration, high turnover, pool identity
mismatch, stale history, and any cross-source contradiction. The summary lists the triggered rules and the run's
evidence coverage (steps completed of planned, contradictions, unavailable items). There is no buy/sell/hold output.

**Honesty rules:** unavailable data stays `unavailable` and is never shown as zero; a null market cap from CoinGecko
is reported as null and not computed; holder figures are labelled as including pools, exchanges and programs;
synthetic data is labelled synthetic in every output.

## Credential profiles (no fallback)

| Profile | Key file | Endpoints | Purpose |
|---|---|---|---|
| `competition` | `~/.config/nexus-solscan/coingecko.key` | all above, plus `/key` | hackathon development, demo and judging only |
| `commercial` | `~/.config/nexus-005-commercial/coingecko.key` | Basic-compatible only (no top holders) | paid work with a separately licensed key |
| `offline` | none | synthetic data | demos and tests without a key or network |

The key is read only from the profile's own file (mode 600, not a symlink), never from environment variables, and is
sent only as a header to `pro-api.coingecko.com`. The commercial profile refuses the competition key by path,
symlink or identical content, and the competition profile refuses the commercial key. Each live profile has its own
request ledger with a per-run budget.

## MCP tools

| Tool | Purpose |
|---|---|
| `token_due_diligence(mint)` | run the agent; returns the memo with evidence ids |
| `get_evidence(run_id, evidence_id?)` | the evidence entries behind any figure |
| `verify_claims(run_id, text)` | check every number in a text (for example an LLM's own summary) against the run's evidence |

The profile is fixed when the server starts; tool arguments cannot change it.

## Tests

`tests/test_agent.py` (38 tests, offline, synthetic data, fake keys) covers malformed inputs, profile separation,
the Basic allow-list, citation and matching of every memo figure, unavailable-is-not-zero, provider failures,
contradictions, stale data, Token-2022 state, the verifier, the MCP server and key non-disclosure.

```bash
.venv/bin/python -m pytest -q tests/test_agent.py
```

## Limitations

- Pool reserves are as reported by CoinGecko; the agent verifies pool account ownership on-chain, not vault balances
  (the existing NEXUS Reality Check does that for supported pool types).
- Only the first page of pools (up to 20) is used.
- Holder lists can include pools, exchanges and program accounts; the agent labels this and does not claim a count
  of independent holders.
- Public Solana RPC can rate-limit; the agent then reports the gap.
- Snapshot only; re-run for current data.
