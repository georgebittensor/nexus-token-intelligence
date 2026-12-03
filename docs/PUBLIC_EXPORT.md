# About this public repository

This repository is a **fresh export** of the private development repository of NEXUS Token Intelligence
(working name during development: NEXUS SOLSCAN). The code, tests and documentation are the same. The private
history is not published, to keep personal data private.

## Commits

The five commits follow the development milestones. Each matches a reviewed tree of the private repository, apart
from the differences listed below.

| # | Milestone | Private source tree |
|---|---|---|
| 1 | feat: NEXUS fragility analytics app, existing project through milestone M1.5 | `56d17d7a148274a1ac63fb404d251d02731cea33` |
| 2 | feat(brand): rename user-facing product to NEXUS Token Intelligence; CoinGecko attribution per API ToS 4.3 | `a2813460488900e40ba4d1ef0e9fe09518838941` |
| 3 | feat(security): commercial mode refuses the hackathon key and fixture data | `0b27ac6b186dcb757a11dccf29ab8309a3a41bd6` |
| 4 | feat(commercial): CoinGecko Basic-compatible Liquidity edition | `59a99b26909b370514517a4b6a535a36f8389ec4` |
| 5 | feat(agent): evidence-linked token due diligence agent (Long Tail AI Agents track) | `e41bd28779b153241c36d909f1e31ccf1d893cc7` |

## Differences from the private repository

- Seven internal planning, deployment and business documents are left out. Links to them were removed from
  `README.md`, `API_CAPABILITIES.md`, `PROOF_OF_CONCEPT.md`, `METHODOLOGY_CHANGELOG.md` and `results/RESULTS.md`.
  Apart from that and the commit-5 changes below, no text was changed.
- This note was added.
- In commit 5, the README shows four screenshots instead of six (the hackathon listing asks for two to four; the
  others remain in `docs/screenshots/`), and its status line says the app is not deployed as a hosted service
  instead of "not yet deployed or published".
- In commit 5, `docs/agent/screenshots/agent-01-summary-pyusd.png` was re-captured from the same live run so that it
  shows the "Powered by CoinGecko" attribution, and `docs/agent/BUILD_LOG.md` was regenerated for this copy.
- Local caches, CoinGecko responses, request ledgers, credentials and evidence files were never part of either
  repository (see `.gitignore` and `SECURITY.md`).

## Dates

Commit dates are the dates the commits were made for this export. The development times and SHA-256 hashes of the hackathon feature (the Due
Diligence Agent) are recorded in [`docs/agent/BUILD_LOG.md`](agent/BUILD_LOG.md).
