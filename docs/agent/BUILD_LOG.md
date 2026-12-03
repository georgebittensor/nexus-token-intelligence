# Build log: NEXUS Due Diligence Agent (hackathon feature)

The Long Tail rules allow an existing project to enter only with **a new, clearly separate feature built from 1 Dec**.
This file records which work is new, when it was written, and how it differs from the existing NEXUS app.

## Existing project (not the entry)

**NEXUS fragility analytics**: the Next.js web app in `web/`, the Python engine and clients in `prototype/nexus_solscan/`,
their tests and documentation. Features: fragility profile with 10 indicators, Exit Door liquidity scenarios, Reality
Check vault verification, holder ladder.

## New feature (the entry): the Due Diligence Agent

**Built on 2026-12-03 (UTC)**, inside the 1–15 Dec 2026 build window. All new files:

| File | Last modified (UTC) | Bytes | SHA-256 |
|---|---|---|---|
| `prototype/nexus_agent/__init__.py` | 2026-12-03T05:08:11Z | 759 | `e1e53352c888f396cf8ed147ffd4f122de8fcfa3a5177e542364dafb9aa208d4` |
| `prototype/nexus_agent/__main__.py` | 2026-12-03T05:14:51Z | 4,702 | `f1e0ddbb97ba8020e9f181f6560bfc2a5458caa2ad7a65e97daad21f35891db8` |
| `prototype/nexus_agent/agent.py` | 2026-12-03T05:17:14Z | 47,336 | `6d21ea4903031254a4f2ebf9aad0bcf5944eaff29cd748c878aeafd6d240e9af` |
| `prototype/nexus_agent/evidence.py` | 2026-12-03T05:08:37Z | 4,633 | `161eb3e7c00afc39c9fc12c6b53a81ee27b31d5d9c73c785f344638f00ad656e` |
| `prototype/nexus_agent/mcp_server.py` | 2026-12-03T05:14:51Z | 6,567 | `a5873da2ca731fdf9c042847ba27670c4f22e294eb1125a79f92b5091272ca92` |
| `prototype/nexus_agent/memo.py` | 2026-12-03T06:37:44Z | 13,404 | `379e31083551ef4a8f840a668678dc4acf09a1dd3678cf9f28c5d9e62e35b69c` |
| `prototype/nexus_agent/profiles.py` | 2026-12-03T05:08:11Z | 5,042 | `9eb5639fd8816388491bca63cd1ecbe88ffd0b2689867eb1a7c02d10bae8aaa9` |
| `prototype/nexus_agent/runner.py` | 2026-12-03T05:18:25Z | 3,029 | `29c4136523682406773bd5ee41c6644def8e1d2a67527c56b1a7a23a2a1dc9ec` |
| `prototype/nexus_agent/synthetic.py` | 2026-12-03T05:22:18Z | 8,097 | `e1be8506e3ed80076ed963e9bb31b446affdecbdb5bca96bd271ab33003e1ea4` |
| `prototype/nexus_agent/verify.py` | 2026-12-03T05:13:53Z | 3,737 | `19377e716e68901f587404c937f5abf6b91edb2871d64ccf53e6abb06e0e6cc7` |
| `tests/test_agent.py` | 2026-12-03T06:37:44Z | 14,438 | `13492f6d1ec84c9000b3da1ecf92ea63a9d60a31ea4125e08f3a4a1f862798fb` |
| `docs/agent/README.md` | 2026-12-03T06:37:44Z | 8,323 | `03208cd662c3b46748911ad9c42458a40c2b298db608bb050a549b495c475c7e` |
| `docs/agent/screenshots/agent-01-summary-pyusd.png` | 2026-12-03T08:53:13Z | 187,882 | `9adce1c58c46a4f1cf39b4e7749ca882dbdd41a293502f9e6c2e9e5a86a4e258` |
| `docs/agent/screenshots/agent-02-validation-jup.png` | 2026-12-03T05:22:00Z | 122,593 | `2cd8714c161b7bd5b8448cb7b9ad9cf4a6b863e6c07b44c5d41976ebdca150fc` |
| `docs/agent/screenshots/agent-03-evidence-jup.png` | 2026-12-03T05:22:00Z | 134,965 | `9d036828115299e61dc1079ea2a56bbef7d8c3fc7dcfd6e398f3f2e1832db2da` |

Hashes generated 2026-12-03T08:59:49Z for this public copy. They were first generated 2026-12-03T06:37:50Z in the private
development repository; since then only the `agent-01` screenshot has changed (see "Public export" below). Times are
file modification times; the commit that adds these files carries its own date.

Small supporting edits made at the same time (existing files): `README.md` (new section describing the agent) and
`.env.example` (key-file path placeholders, no values). The private repository also marked three earlier
Analytics-track planning documents as superseded; those internal documents are not part of this public repository.

## How it differs from the existing app

| | Existing NEXUS app | Due Diligence Agent (new) |
|---|---|---|
| Form | Web dashboard for a human reader | Autonomous agent: CLI and MCP tools for AI clients |
| Control flow | Fixed pipeline | Plans its own steps; stops, skips or switches sources based on what it finds; records each decision |
| Output | Fragility profile, charts, Markdown/JSON report | Research memo where every figure cites an evidence entry; evidence ledger; decision trace |
| Validation | Provider reserves vs on-chain vaults (Reality Check) | Cross-source checks: supply, decimals, price (DEX vs aggregated, vs last close), FDV, mint/freeze authority (CoinGecko flags vs mint account), pool identity, holder views, freshness |
| Token-2022 | Extension presence | Extension **state** (fee bps, hook program, delegate, pause, default state) with graded flags |
| Grounding | Formula and source per indicator | Self-verification: the memo fails if any number is uncited or mismatched; `verify_claims` checks any text (e.g. an LLM's) against the evidence |
| CoinGecko endpoints | token, info, pools, pools/multi, top_holders, token and pool OHLCV | token, info, pools, pool OHLCV, top_holders, **`/coins/solana/contract`** (aggregated listing), `/key` |
| Credentials | One key loader (env or default file) | Separate profiles (competition, commercial, offline) with no fallback |

Reused from the existing project, unchanged: `nexus_solscan.httpclient`, `.coingecko` (client), `.solana_rpc` (client and
program tables), `.budget`, `.credentials.SecretStr`, `.validation`.

## Public export

This repository is a fresh export of the private development repository (see [`docs/PUBLIC_EXPORT.md`](../PUBLIC_EXPORT.md)).
`agent-01-summary-pyusd.png` was re-captured at 2026-12-03T08:53:13Z from the same live run (`2b1kV6Dk-20261203T052136Z`, data
retrieved 2026-12-03T05:21Z) after the memo header gained the "Powered by CoinGecko" attribution required by the CoinGecko
API terms. No new data was requested; apart from the two attribution lines, the re-rendered memo is identical to the original.
