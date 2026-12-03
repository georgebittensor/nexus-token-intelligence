# Data methodology (v0.2)

Methodology version: **`fragility-methodology/0.2`** (Phase C7). Reference implementation: [`prototype/nexus_solscan/engine_v2.py`](prototype/nexus_solscan/engine_v2.py). Production port: [`web/lib/core/engine.ts`](web/lib/core/engine.ts). The two are kept equal by golden vectors and live-bundle parity (see [TEST_REPORT.md](TEST_REPORT.md)). Every sum of floating-point values is computed exactly and rounded once, with the same helper in both engines (`exact_sum` / `exactSum`), so both engines give bit-identical results whatever the order of the terms (C8 M1.5, D-5). Revisions made without a version bump in C8 M1 and M1.5 are listed in [METHODOLOGY_CHANGELOG.md](METHODOLOGY_CHANGELOG.md). The C6 modules (`profile.py`, `stress.py`, `metrics.py`) are preserved unchanged for traceability.

> Every displayed number is either **observed** (reported by CoinGecko or read from Solana) or **modelled** (Exit Door). Missing inputs are shown as **unavailable** and are never replaced by zero or by an unlabelled estimate. There is no composite risk score. A discrepancy between sources is reported as an observation, not as evidence of intent.

## 1. Inputs (evidence bundle, schema 2)

| Component | Source | Notes |
|---|---|---|
| `token` | CoinGecko `GET /onchain/networks/solana/tokens/{mint}` | price, FDV, market cap (may be `null`), 24h volume, decimals |
| `info` | `…/tokens/{mint}/info` | holder count/distribution (Beta), CoinGecko mint/freeze fields, image |
| `pools` | `…/tokens/{mint}/pools?include=dex` | first page (≤20): reported TVL (`reserve_in_usd`), 24h volume, base/quote ids, per-pool prices |
| `pools_multi` | `…/pools/multi/{≤20}?include_composition=true` | per-side balances for **every** pool |
| `top_holders` | `…/tokens/{mint}/top_holders?holders=40` (Analyst) | owner addresses and balances (Beta) |
| `ohlcv_day`, `pool_ohlcv_day`, `ohlcv_hour` | token / largest core-pool / hourly OHLCV | fallbacks fetched only when the default series is too short |
| `rpc.mint`, `rpc.epoch` | Solana `getAccountInfo` (jsonParsed), `getEpochInfo` | authorities, program, Token-2022 extensions, active fee epoch |
| `rpc.pools`, `rpc.pools_read` | `getMultipleAccounts` (pool states, base64) → decode → `getMultipleAccounts` (vaults, jsonParsed) | self-validating vault verification (§3) |
| `rpc.holders`, `rpc.holder_owner_programs` | Owner programs for the **top 20** holders (`getMultipleAccounts`); `getTokenAccountsByOwner` (mint filter) for the **first 10 non-pool owners** | owner balances summed across **all** token accounts (BigInt, exact decimals). Since C8 M1, see [METHODOLOGY_CHANGELOG.md](METHODOLOGY_CHANGELOG.md) F1 |

Each component records its own `fetched_at` and any error, so the profile degrades instead of failing. Malformed values are treated as missing: wrong JSON types, non-string ids and addresses, numbers that are not JSON numbers or plain decimal strings, out-of-range Token-2022 fee fields (an unparseable fee makes the fee indicator unavailable) and timestamps that are not ISO-8601 with a timezone. A pool's `identity` is "verified" only when the engine accepted its vault verification. See [METHODOLOGY_CHANGELOG.md](METHODOLOGY_CHANGELOG.md) H1–H4 for the exact rules and how they are tested.

**Numeric inputs (since C8 M1.5, rule B1, identical in both engines).**
- Full-width u64 values (token amounts, a text `maximumFee`) are accepted only as exact decimal text of 1–20 digits, at most 18,446,744,073,709,551,615.
- A JSON number outside ±(2⁵³ − 1) is **rejected, never rounded**.
- Token-2022 fee fields: `maximumFee` is exact u64 text or a safe JSON number ≥ 0; epochs are safe integers ≥ 0; basis points 0–10,000; decimals 0–255.
- Integers shown for information (`slot`, decimals, token-account count, verification rank) are safe integers or missing.

Holder balances are **all or nothing** per owner: an owner counts as checked only if every one of its token accounts parses strictly, and no partial sum is ever used. Holders are ranked exactly as the engines rank them.

**Profile completeness (since C8 M1.5)** is different from indicator 9 below.
- Each fetched component has a state: `ok`, `partial`, `unavailable` (with a cause such as rate-limited, transient, not found, auth/config or budget), `malformed`, `failed_internal` or `skipped`.
- Which components are required depends on the data. For example, pool composition is required only when usable pools were returned, and the epoch only when the mint has a transfer-fee configuration (or its configuration is unknown).
- A profile is **complete** only when every required component is `ok`, and a required component is never `skipped`. An incomplete profile still renders, with a notice naming the affected categories of data. Older snapshots that predate this record show "Completeness not recorded".
- A rate-limited or transient failure is never cached for the full 10 minutes.
- Indicator 9 measures how many of the engine's 10 inputs are available. Profile completeness says whether every required fetch succeeded.

## 2. Indicators

| # | Indicator | Formula | Unit | Confidence rules |
|---|---|---|---|---|
| 1 | Exit liquidity / FDV | L_exit / FDV. L_exit = Σ counter-asset USD over **core pools** | ratio | high if no pool uses the TVL/2 estimate, else medium |
| 2 | 24h turnover | Σ V₂₄ / Σ TVL over core pools | 1/day | medium (volume may include bot/wash trades) |
| 3 | Largest-pool concentration | max TVLᵢ / Σ TVLᵢ (core); HHI = Σ sᵢ²; N_eff = 1/HHI | share | "partial"/medium when the pool page is full (≥20 pools) |
| 4 | Top-10 holder concentration | Σ top-10 **non-pool owner** % of supply | % | high when ≥8 of the top owners match on-chain within 1% |
| 5 | Return volatility | σ(ln Cₜ/Cₜ₋₁)·√365 over consecutive complete daily candles. Fallbacks: largest core-pool daily, then hourly (√8760, low confidence, flagged). Fewer than 7 returns → unavailable | annualised σ | high for daily with ≥20 returns |
| 6 | Mint authority | `mintAuthority` of the mint account, cross-checked with CoinGecko | categorical | high if on-chain; low if CoinGecko-only |
| 7 | Freeze authority | `freezeAuthority`, same method | categorical | same |
| 8 | Token-2022 transfer fee | `transferFeeBasisPoints` of the config active in the current epoch (newer vs older by `epoch`), max-fee cap applied | bps | high when the epoch is known |
| 9 | Data completeness | available / required (10 inputs) | share | n/a |
| 10 | Data freshness | max over components of (t_snapshot − tᵢ). Provider observation times are used where exposed | seconds | n/a |

**Core pools** pair the token with a hard quote asset (SOL, USDC, USDT, USD1, PYUSD, mSOL, JitoSOL, JupSOL). They must be plausible (reported TVL ≤ 2 × FDV) and non-empty (effective TVL ≥ $1).

**Per-pool exit value (counter side), in order of authority:**
1. On-chain verified vault balance × CoinGecko per-pool counter price, if the vaults are verified and the observations are comparable.
2. CoinGecko composition balance × price.
3. TVL/2 estimate (labelled).

**Effective TVL** follows the same order.

## 3. Reality Check: vault verification (new in v0.2)

1. Read every pool account (`getMultipleAccounts`, base64) and its **owner program**.
2. For supported programs, decode `mint_a`, `mint_b`, `vault_a` and `vault_b` at fixed byte offsets:

   | Program | Program id | Design | Offsets (mint_a, mint_b, vault_a, vault_b) |
   |---|---|---|---|
   | PumpSwap AMM | `pAMMBay6…` | CPMM | 43, 75, 139, 171 |
   | Raydium AMM v4 | `675kPX9M…` | CPMM | 400, 432, 336, 368 |
   | Raydium CPMM | `CPMMoo8L…` | CPMM | 168, 200, 72, 104 |
   | Raydium CLMM | `CAMMCzo5…` | concentrated | 73, 105, 137, 169 |
   | Orca Whirlpool | `whirLbMi…` | concentrated | 101, 181, 133, 213 |
   | Meteora DLMM | `LBUZKhRx…` | concentrated | 88, 120, 152, 184 |

3. **Self-validation.** Accept only if both decoded vaults are SPL/Token-2022 token accounts **of the decoded mints**, and one decoded mint is the analysed token. An incorrect offset therefore yields "unverified", never a false "verified". These layouts were validated against 17 real pools in the C7 audit; in the final live run, 82 pools across 7 tokens passed validation.
4. **Orientation.** CoinGecko base/quote are mapped to the vault holding the same mint, so the token side is never assumed from position.
5. **Comparability.** Reported TVL comes from `pools` and balances from `pools_multi`. The comparison counts as contemporaneous only if the **larger** of |t_rpc − t_pools| and |t_rpc − t_pools_multi| is ≤ 15 minutes. Otherwise the status is "not comparable" and the on-chain value is not used for exit liquidity.
6. **Status.** consistent (≤5%); minor difference; **inconsistent** (> 50% **and** > $1,000, so dust ratios are never flagged); not comparable.

## 4. Exit Door model

Usable pools are core pools with exit value ≥ $1. They are merged into one constant-product pool: Y = Σ exit USD and X = Y / P.

For fee-less CPMM pools at a common price, this is **exactly** equivalent to optimal routing across them (proved numerically in `tests/test_stress.py`).

**Selling d tokens:**

| Quantity | Formula |
|---|---|
| Token-2022 fee | f = min(d·bps/10⁴, maxFee) |
| Net tokens into the pool | net = d − f |
| **Proceeds** | Y·net/(X+net) |
| **Average execution price** | proceeds / d |
| Execution shortfall vs. mark | 1 − proceeds/(d·P) |
| **Post-trade marginal price** | P·(X/(X+net))² |
| Sale for a marginal drop δ | net = X(1/√(1−δ) − 1). Gross d = net/(1 − bps/10⁴), or net + maxFee when the fee cap binds. At a 100% fee (10,000 bps) the first form is unbounded, so the cap always binds (C8 M1.5, D-4) |

**Definitions.** The *marginal* price is where the next trade would start. It always moves more than the sale's *average execution* price. *Slippage/shortfall* is the gap between the average execution price and the pre-trade mark. *Pool reserves* are balances in vaults. *Executable liquidity* is what a sale can actually extract, which is always less than reserves.

**Scenarios:**
- current liquidity;
- proportional 50% withdrawal (Y/2);
- removal of the largest eligible pool.

**Per-scenario confidence:**
- high when ≥ 80% of Y is in CPMM pools **and** ≥ 80% is measured (not TVL/2);
- medium when both are ≥ 50%;
- otherwise low;
- unavailable when Y < $1.

**Not modelled (stated in the UI):**
- LP/protocol swap fees;
- arbitrage refill;
- aggregator routing to other venues;
- CEX liquidity;
- exact concentrated-liquidity tick/bin depth. CLMM, DLMM and Whirlpool pools are approximated by a CPMM with the same counter value, labelled approximate, which lowers confidence.

## 5. C7 audit of the C6 methodology: findings and corrections

Audit run 2026-12-02 02:41–02:44 UTC with fresh CoinGecko responses (14 requests) and Solana RPC reads. Evidence summary is in §6.

| # | Topic | C6 behaviour | Finding | v0.2 correction |
|---|---|---|---|---|
| 1 | Vault identity | Treated any token account owned by the pool address as its vault | Unproven assumption. Shared-authority designs (Raydium AMM v4/CPMM) were missed entirely. | Decode the pool state and validate vault mints (§3). 6 programs supported. Raydium AMM v4/CPMM are now verifiable. |
| 2 | Token mint identification and orientation | From CoinGecko relationships only | Confirmed correct for every audited pool. Orientation was consistent in 100% of verified pools. | Cross-checked against decoded mints on every profile. |
| 3 | Decimals | uiAmount from RPC | CoinGecko and on-chain decimals agree (XTEN 6, STONK 9, USELESS 6) | Holder sums use BigInt raw amounts with exact decimal formatting |
| 4 | Quote USD conversion | TVL/2 or top-3 composition | Per-pool prices reconcile with on-chain balances within 0.0–0.5% on normal pools | Composition for **all** pools via `pools_multi`. Per-pool counter prices used. |
| 5 | Reserve comparison | Relative difference of balances | Relative difference of two near-zero balances is meaningless (XTEN showed "92% diff" between 0.0019 and 0.0236 tokens) | USD and absolute thresholds. Comparability window. |
| 6 | Wording | "stale" reserve | Cause not established by the data | "Inconsistent with on-chain vaults at observation time". No "stale" or "fraud" labels. |
| 7 | Exit Door outputs | "price impact" (marginal) and "exit efficiency" | The terms mixed marginal and execution concepts | Separate proceeds, average execution price, shortfall and marginal price |
| 8 | Token-2022 transfer fee | Ignored | SI charges **100 bps** on every transfer, and the fee authority is set | Fee deducted before the pool. Epoch-correct config. Shown as indicator #8. |
| 9 | CPMM vs concentrated liquidity | One confidence for the whole model | Most long-tail depth sits in DLMM/Whirlpool/CLMM pools | CPMM share and measured share per scenario. Confidence per scenario. |
| 10 | Duplicate pools | Not checked | 0 duplicates observed | De-duplicated by address |
| 11 | Timestamps | Not compared | Provider and RPC reads can differ | 15-minute window using the older provider timestamp |
| 12 | OHLCV fallback pool | Largest pool by reported TVL | Could select a soft-quote/implausible pool belonging to another token (found live for STONK in C7) | Fallback restricted to the largest **core** pool |

### Validated observations (fresh data)

- **XTEN.** Pool `4tm9bBHZ…` (PumpSwap):
  - The pool state references vaults holding **0.02355 XTEN and 0.000000001 wSOL**. CoinGecko reports **$208,961–$209,246 TVL**.
  - Observations are 0–16 seconds apart (slot-stamped).
  - CoinGecko's latest trade was 2026-12-01 12:55:56 UTC, and the vault's last on-chain activity was 12:55:59 UTC.
  - CoinGecko's own composition fields agree with the chain (≈0 balances).
  - **Conclusion:** the reported TVL is inconsistent with the referenced vaults. The cause is not established.
- **STONK.** Four StonkFun pools pair *other* launchpad tokens against STONK. Each reports a TVL roughly equal to **that other token's FDV**: $345.0M vs $349.9M; $97.8M vs $99.2M; $20,283 vs $20,230; $5,737 vs $6,924. STONK's own FDV is about $31.7M.
  - Including them would overstate STONK-relevant pool value about 340×.
  - Their accounts own no token accounts (`LanMV9sA…` program), so they are **not verifiable** with this method. The mechanism (another token's supply priced at its own price) is a well-supported hypothesis, not a verified fact.
  - All 15 verified STONK pools reconcile within 0.0–0.5%.
- **USELESS withdrawal scenario.** The largest pool (Raydium) reports $2.66M vs $2.67M on-chain (0.3%). The scenario input is verified.
  - Removing that one pool leaves **11–12%** of exit depth.
  - The $10k-sale marginal impact rises from about 1.3% to about 11% (1 − (1 + 10,000/169,669)⁻² ≈ 10.8%).

## 6. Remaining uncertainty and known limitations

- Pool coverage is the first API page (≤20 pools). The "partial" flag marks a full page.
- Concentrated-liquidity depth is approximated. The exact tick/bin simulation is technical debt (C8 candidate).
- Unsupported programs (e.g. StonkFun, Meteora DAMM, Lifinity, ZeroFi) cannot be vault-verified.
- Holder data is CoinGecko Beta. Exchanges and custodians appear as single owners, and one entity can control several owners.
- `getTokenLargestAccounts` is unavailable on the free public RPC (429/403), so holder verification starts from CoinGecko's owner list.
- Volume includes automated and possibly wash trading.
- FDV includes locked/unissued supply.
- Results are snapshots, and markets change within minutes.
