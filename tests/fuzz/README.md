# Fuzzing and regression corpus (M1.5 WS4)

Offline only: no network requests, no credentials, no repository writes (scratch files go to a temporary directory).

## Two levels

| Level | Engine differential (Python vs TypeScript) | Data gathering and display (TypeScript) | When |
|---|---|---|---|
| **CI smoke** | `python tests/fuzz/engine_fuzz.py --smoke`: seed 20261202, 300 cases, whole engine corpus | `cd web && npx vitest run tests/unit/adapters.fuzz.test.ts`: seed 20261202, 300 cases, display and adapter corpora | Every `scripts/verify.sh` run (60 s cap). Not enough to accept a milestone. |
| **Full suite** | `python tests/fuzz/engine_fuzz.py --full`: seeds 20261202-20261204 x 3,200 cases (9,600) + 1 random seed x 500, printed so a failure can be replayed with `--random-seed` | `cd web && NEXUS_FUZZ_FULL=1 npx vitest run tests/unit/adapters.fuzz.test.ts`: seeds 20261202-20261204 x 700 cases (2,100); `NEXUS_FUZZ_SEED=<n>` adds a seed | Required before accepting a milestone |

Zero tolerance: any crash, hang (3 s per engine case; 2 GiB Python address space; 1 GiB Node heap), Python/TypeScript
output difference, throw, or violation of the rules below fails the run.

## Rules checked

| # | Rule |
|---|---|
| I1 | No component is left `pending`; every component has a recorded state |
| I2 | A profile reported `complete` has every required component `ok` |
| I3 | No required component is `skipped` |
| I4 | No incomplete balance or pool is counted as verified (checked against an independent oracle of the fuzzed inputs) |
| I5 | No JSON number outside the safe range is accepted for a parsed field; unsafe integer text from Solana stays exact |
| I6 | No bundle with a required `rate-limited`, `transient`, `auth-config`, `malformed`, `failed_internal` or `partial` component gets the 600 s TTL (approved S5 table) |
| D-2 | Chart points are finite, positive and representable as dates |
| D-3 | Holder ranks are finite or `null` (shown as missing), React keys in the holder ladder are unique, and no `NaN`/`Infinity` is rendered |
| P5 | No full wallet address in public output (pool and AMM accounts are public infrastructure) |
| S2/S3 | Every client failure is an `UpstreamError` with the S2 cause of its status; Retry-After and cooldown rules; one budget unit per request sent; nothing sent during a cooldown |

## Corpus (`corpus/`)

One JSON file per case; every entry is replayed by both levels.

- `engine/`: `{"id", "origin", "note", "base": <golden name>, "set": [[path, value], ...]}` applied to a golden from
  `web/tests/golden`; both engines must agree and not crash. An entry may carry `"known": "<workstream>: <reason>"`: it must
  then still fail, and an unexpected pass fails the run (remove the marker when the fix lands).
- `display/`: the same shape, rendered through `getProfileView` and the holder ladder, with optional `expect`
  (`chartLength`, `lastRank`, `pctOfFirstHolder`). JSON cannot hold `NaN` or `Infinity`: write `{"$num": "NaN"}`.
- `adapters/`: `{"case": {"client": "rpc" | "cg", "status", "ra", "body"}, "expect": {...}}` replayed through the real
  `rpc()` / `cgGet()` with a fake fetch. `"ra": "+60s"` is an HTTP date 60 s in the future.

To add a regression: write a minimal entry that fails before the fix, and keep it after the fix.
