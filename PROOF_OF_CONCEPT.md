# Phase C6: technical proof of concept

> **Superseded (Phase C7, 2026-12-02).** This is a historical Phase C6 document (methodology v0.1). Where it calls the XTEN pool reserve "stale", read: *the reported reserve was inconsistent with the vaults referenced by the pool's on-chain state at the observation time; the cause is not established*. Pool-vault identity was later verified by decoding pool state. For the current methodology see [DATA_METHODOLOGY.md](DATA_METHODOLOGY.md).

> Data by CoinGecko API (on-chain DEX data via GeckoTerminal) · on-chain verification via Solana JSON-RPC.
> All values below come from live responses retrieved **2026-12-02 01:36–02:18 UTC**. Nothing is imputed: missing inputs are reported as **unavailable**. These are descriptive structural indicators and scenarios. They are **not** safety ratings, fraud findings, investment advice or price predictions.

## 1. Objective and outcome

The aim was to show, with real data and reusable code, that an explainable token-fragility profile can be built for long-tail Solana tokens. That means real exit-depth stress scenarios and per-metric confidence, using CoinGecko on-chain endpoints plus Solana RPC verification.

**Outcome:** all nine required metrics were computed for six tokens. The Exit Door stress model works. Three real data-quality problems were detected live and handled: a stale pool reserve, implausible soft-quote pools, and opaque reserve aggregates. Every profile recomputes bit-identically from stored evidence. 53 offline tests pass. CoinGecko attempts used: **70 / 100**.

## 2. Sample selection (deterministic, documented)

The rule is implemented in `prototype/nexus_solscan/discovery.py`. Calls are `GET /onchain/pools/megafilter?networks=solana&fdv_usd_min=100000&fdv_usd_max=100000000&sort=h24_volume_usd_desc&include=base_token,quote_token,dex` plus one band filter. In each band, the first pool by 24h volume wins if its non-quote token is eligible and not already chosen.

| Band | Filter | Selected | Note |
|---|---|---|---|
| L1 deep | reserve $1M–$5M, pool ≥ 30 d, vol ≥ $10k | **USELESS** (USELESS COIN) | Earlier candidates excluded: ZEC (bridged Zcash), MU (tokenized equity), HYPE (`wormhole-bridged-hype`) |
| L2 moderate | $250k–$1M, ≥ 30 d, vol ≥ $5k | **CLAUDIA** (Claudia) | Pump.fun graduate on PumpSwap |
| L3 shallow | $50k–$250k, ≥ 30 d, vol ≥ $2k | **STONK** | |
| L4 thin | $10k–$50k, ≥ 14 d, vol ≥ $1k | **SI** (Super Inu) | Earlier candidate excluded: BRK.Bx (tokenized equity) |
| L5 young | < 14 d old, reserve ≥ $50k, vol ≥ $5k | **XTEN** (Extended) | Selected on a reported reserve that turned out to be stale (§6.1) |
| Benchmark | Established token | **BONK** | Listed on CoinGecko since 2022, about 1.02M holders |

**Why tokens were excluded.** Tokenized securities are issuer-controlled and redeemable, so active authorities are expected by design and on-chain pools are not their only exit. Bridged assets have Solana liquidity and FDV that describe a wrapper, not a Solana long-tail asset. These rules were added during the phase, after inspecting the first draw. Both selection passes are documented in this table. The two tokenized equities are kept as a **supplementary appendix** in `results/RESULTS.md` for methodological contrast. HYPE's 5 requests are counted in the request total.

## 3. Key distinctions the method enforces

- **Token accounts ≠ holders.** CoinGecko `top_holders` returns *owner* addresses. We verify each top-10 owner on-chain with `getTokenAccountsByOwner` (mint filter), which sums **all** its token accounts, and we classify the owner with `getMultipleAccounts`: wallet (system-owned), PDA/unfunded, AMM pool account, or other program. Examples:
  - CLAUDIA's largest holder is a wallet with **5 token accounts**.
  - SI's #4 "holder" is the **Raydium CPMM vault authority**, holding SI across **33 pool vaults**. It is infrastructure, not an investor, and is excluded from concentration.
- **Pool reserves ≠ executable liquidity.** Pool TVL counts both sides. A seller can at most extract the **counter-asset side**, and in practice far less because of the AMM curve. So we report:
  - *exit liquidity* (counter-side reserves in hard-quote pools), and
  - *Exit Door* depth (USD sale needed to move the price by X%).
- **Pool design is verified on-chain.** The owning program id separates CPMM (PumpSwap, Raydium AMM/CPMM) from concentrated liquidity (Orca Whirlpool, Raydium CLMM, Meteora DLMM). CoinGecko's "Meteora" label was DLMM in every case observed. The share of depth in concentrated pools lowers the stress model's confidence.
- **Coverage and double counting.**
  - Only the first API page (≤ 20 pools) is covered, and the "page full" flag marks possible omissions.
  - Pools where the token is the *quote* of another long-tail token ("soft-quote" pools) count that other token's side in their TVL. They are excluded from TVL-based metrics and reported separately.
  - Pools reporting TVL > 2× the token's FDV are flagged as implausible and excluded.
  - TVL is never summed across different tokens.

## 4. Methodology (formulas, units, interpretation, limitations)

Methodology version `fragility-methodology/0.1`. The code is in `prototype/nexus_solscan/metrics.py` and `stress.py`.

| # | Metric | Formula | Units | Source endpoint(s) | Interpretation | Main limitations |
|---|---|---|---|---|---|---|
| 1 | Exit-liquidity-to-FDV | L_exit / FDV. L_exit = Σ counter-side USD over hard-quote pools. The counter side comes from, in order of preference, the on-chain vault balance, CoinGecko composition, or TVL/2. | ratio (%) | `tokens/{mint}?include=top_pools&include_composition=true`, `tokens/{mint}/pools`, RPC | Share of fully diluted value backed by on-chain counter-assets. Lower means a thinner exit relative to valuation. | Reserves ≠ executable. FDV includes locked supply. CEX liquidity excluded. TVL/2 estimates for pools without composition. |
| 2 | Volume-to-liquidity | V₂₄ / TVL over core pools | 1/day | `tokens/{mint}/pools` | How many times liquidity turns over per day. > 10× suggests launch-phase or automated trading. | Includes wash and bot volume. One 24h window. |
| 3 | Largest-pool concentration | max TVLᵢ / Σ TVLᵢ (core pools). Also HHI = Σ sᵢ² and N_eff = 1/HHI. | share | `tokens/{mint}/pools`, RPC | Dependence on one pool's LPs | First page only ("partial" when the page is full) |
| 4 | Top-10 holder concentration | Σ top-10 owner balances / total supply, reported raw, recomputed, and **excluding verified pool accounts** | % of supply | `tokens/{mint}/top_holders`, `tokens/{mint}/info`, RPC | Supply controllable by a few owners | Beta data. Exchanges and custodians look like single holders. Labels are sparse. |
| 5 | Return volatility | rₜ = ln(Cₜ/Cₜ₋₁) over consecutive complete candles. σ = stdev(r, ddof=1). Annualised: σ·√365 for daily, σ·√8760 for hourly (flagged). | annualised σ | `tokens/{mint}/ohlcv/day`, fallback `pools/{pool}/ohlcv/day`, then `tokens/{mint}/ohlcv/hour` | Historical dispersion of returns | Backward-looking. Gaps skipped. The in-progress candle is dropped. Fewer than 7 returns → unavailable; 7–19 → partial. |
| 6 | Mint authority | `mintAuthority` from `getAccountInfo` (jsonParsed, finalized), cross-checked with CoinGecko `mint_authority` | categorical | RPC, `tokens/{mint}/info` | Active means supply can still be inflated | A multisig or DAO may hold it. Token-2022 extensions can grant similar powers. |
| 7 | Freeze authority | `freezeAuthority`, same method | categorical | same | Active means accounts can be frozen | same |
| + | Token program & extensions | Mint owner program and `extensions[]` | categorical | RPC | Flags permanent delegate, transfer hook, transfer fee, pausable, default-frozen, etc. | Capability, not misuse |
| 8 | Data completeness | available ÷ required (14 fields) | share | all | Evidence coverage | Presence ≠ correctness |
| 9 | Data freshness | max over components of (t_report − tᵢ). Provider observation times are used where exposed. | seconds | all | Staleness of the oldest input | Provider caching |

### Exit Door stress model (flagship)

Each hard-quote pool contributes yᵢ, its counter-side USD reserve. Pools are merged into one constant-product pool with Y = Σ yᵢ and X = Y / P.

For fee-less CPMM pools at a common price, optimal routing across them is **exactly** equivalent to trading against the merged pool. `tests/test_stress.py` proves this numerically.

| Quantity | Formula |
|---|---|
| Sell size for a price drop d | s(d) = Y · (1/√(1−d) − 1) |
| Price impact of selling s USD | 1 − (1 + s/Y)⁻² |
| Holder exit of h tokens: realised USD | Y·h/(X+h) |
| Exit efficiency | X/(X+h) |
| Price impact | 1 − (X/(X+h))² |

The stress scenarios are: baseline, largest pool withdrawn, and all liquidity halved.

**Assumptions:**
- Fees are ignored.
- No arbitrage refills the pools during the sale.
- CEX venues are excluded.
- Concentrated pools are approximated as CPMM. The model is deeper than reality near the range edges and shallower near the price.
- It is a scenario, not a forecast.

Model confidence is set to *low* when ≥ 50% of Y sits in concentrated pools.

## 5. Results

### 5.1 Cross-token comparison

| Token | Exit liq / FDV | Turnover | Largest pool | Top-10 ex-pool | Volatility (ann.) | Mint auth | Freeze auth | Program | -10% depth | Completeness |
|---|---|---|---|---|---|---|---|---|---|---|
| USELESS | 1.66% (10.6x bench) | 0.79x / day | 78.4% | 38.16% | 186% (2.0x bench) | revoked | revoked | spl-token | $81.2k | 100.0% |
| CLAUDIA | 6.15% (39.3x bench) | 10.45x / day | 47.3% | 19.29% | 742% (8.2x bench) | revoked | revoked | spl-token-2022 | $41.8k | 100.0% |
| STONK | 1.57% (10.0x bench) | 8.32x / day | 39.5% | 20.61% | 391% (4.3x bench) | revoked | revoked | spl-token | $26.4k | 100.0% |
| SI | 2.14% (13.7x bench) | 2.47x / day | 79.3% | 18.36% | 522% (5.7x bench) | revoked | revoked | spl-token-2022 | $17.6k | 92.9% |
| XTEN | 0.00% (0.0x bench) | **unavailable** | **unavailable** | 96.88% | **unavailable** | revoked | revoked | spl-token | unavailable | 85.7% |
| Bonk (benchmark) | 0.16% | 1.10x / day | 27.9% | 40.58% | 91% | revoked | revoked | spl-token | $15.8k | 100.0% |

"× bench" is the ratio to BONK. "−10% depth" is the baseline USD sale that moves the price 10%.

### 5.2 Per-token evidence (actual inputs, results, timestamps)

The retrieval times are when CoinGecko data was fetched. "Snapshot" is when the evidence bundle was assembled; cached responses keep their original retrieval time.

#### USELESS COIN (USELESS): `Dz9mQ9NzkBcCsuGPFJ3r1bS4wgqKMHBPiVuniW8Mbonk`

Snapshot `2026-12-02T02:20:08+00:00` · fingerprint `318141ce9aaa8004` · price $0.0907978 · FDV $90.71M · market cap $90.79M · holders 71048 · core pools 6/20 · pools reconciled on-chain 2

| Metric | Actual inputs | Result | Status / confidence | Retrieved (UTC) |
|---|---|---|---|---|
| Exit-liquidity-to-FDV ratio | L_exit $1.50M; FDV $90.71M | 1.655% | ok / medium | 02:13:44, 02:13:54 |
| 24h volume-to-liquidity (turnover) | V24 $2.67M; core TVL $3.37M | 0.79 /day | ok / medium | 02:13:54 |
| Largest-pool liquidity concentration | largest $2.64M (raydium) of $3.37M; HHI 0.638; N_eff 1.57 | 78.4% | partial / medium | 02:13:54 |
| Top-10 holder concentration | CG top-10 38.16%; recomputed 38.16%; pool accounts excluded 2; on-chain match 10/10 | 38.16% (ex-pool) | ok / medium | 02:13:47, 02:13:56, 02:15:48 |
| Historical return volatility | token daily OHLCV (most liquid pool); 88 returns; gaps 0; σ_day 9.73%; max DD -80% | 186% annualised | ok / high | 02:14:05 |
| Mint authority status | RPC: null (slot 476396586); CoinGecko: no; agree: True | revoked | ok / high | 02:13:47, 02:14:16 |
| Freeze authority status | RPC: null (slot 476396586); CoinGecko: no; agree: True | revoked | ok / high | 02:13:47, 02:14:16 |
| Token program & Token-2022 extensions | extensions: none | spl-token | ok / high | 02:14:16 |
| Data completeness | missing: none | 100.0% | ok / high |  |
| Data freshness | oldest: latest_daily_candle_start | 2.3 h (acceptable (<24h)) | ok / high |  |

Exit Door: Y = $1.50M hard-quote reserves in 6 pools; concentrated-liquidity share 12.0%; model confidence **medium**.

| Scenario | −2% | −10% | −25% | −50% | impact $10k | impact $100k |
|---|---|---|---|---|---|---|
| Baseline | $15.2k | $81.2k | $232.3k | $621.9k | 1.3% | 12.1% |
| Largest pool withdrawn (depth retained 12.0%) | $1.8k | $9.8k | $28.0k | $74.9k | 10.2% | 58.5% |
| All liquidity halved | $7.6k | $40.6k | $116.1k | $310.9k | 2.6% | 22.1% |

| Holder exit (non-pool) | Mark value | Realised (model) | Exit efficiency | Price impact |
|---|---|---|---|---|
| Top-1 | $7.71M | $1.26M | 16.3% | 97.3% |
| Top-3 | $18.68M | $1.39M | 7.4% | 99.4% |
| Top-10 | $34.61M | $1.44M | 4.2% | 99.8% |

#### Claudia (CLAUDIA): `2j5SaS7xy776qCBpyPQbZjyQSAtKiFgrwjfErthnW2ZM`

Snapshot `2026-12-02T02:20:08+00:00` · fingerprint `41eca4df3f335d29` · price $0.0132911 · FDV $12.58M · market cap $12.58M · holders 18160 · core pools 8/20 · pools reconciled on-chain 3

| Metric | Actual inputs | Result | Status / confidence | Retrieved (UTC) |
|---|---|---|---|---|
| Exit-liquidity-to-FDV ratio | L_exit $773.6k; FDV $12.58M | 6.151% | ok / medium | 01:38:44, 01:38:51 |
| 24h volume-to-liquidity (turnover) | V24 $12.44M; core TVL $1.19M | 10.45 /day | ok / medium | 01:38:51 |
| Largest-pool liquidity concentration | largest $562.9k (pumpswap) of $1.19M; HHI 0.355; N_eff 2.82 | 47.3% | partial / medium | 01:38:51 |
| Top-10 holder concentration | CG top-10 20.35%; recomputed 20.35%; pool accounts excluded 1; on-chain match 9/10 | 19.29% (ex-pool) | ok / medium | 01:38:49, 01:38:56, 01:48:45 |
| Historical return volatility | token daily OHLCV (most liquid pool); 55 returns; gaps 0; σ_day 38.82%; max DD -81% | 742% annualised | ok / high | 01:39:03 |
| Mint authority status | RPC: null (slot 476387827); CoinGecko: no; agree: True | revoked | ok / high | 01:38:49, 01:43:01 |
| Freeze authority status | RPC: null (slot 476387827); CoinGecko: no; agree: True | revoked | ok / high | 01:38:49, 01:43:01 |
| Token program & Token-2022 extensions | extensions: metadataPointer, tokenMetadata | spl-token-2022 | ok / high | 01:43:01 |
| Data completeness | missing: none | 100.0% | ok / high |  |
| Data freshness | oldest: latest_daily_candle_start | 2.3 h (acceptable (<24h)) | ok / high |  |

Exit Door: Y = $773.6k hard-quote reserves in 8 pools; concentrated-liquidity share 63.6%; model confidence **low**.

| Scenario | −2% | −10% | −25% | −50% | impact $10k | impact $100k |
|---|---|---|---|---|---|---|
| Baseline | $7.9k | $41.8k | $119.7k | $320.4k | 2.5% | 21.6% |
| Largest pool withdrawn (depth retained 52.8%) | $4.1k | $22.1k | $63.2k | $169.3k | 4.7% | 35.5% |
| All liquidity halved | $3.9k | $20.9k | $59.8k | $160.2k | 5.0% | 36.9% |

| Holder exit (non-pool) | Mark value | Realised (model) | Exit efficiency | Price impact |
|---|---|---|---|---|
| Top-1 | $561.6k | $325.4k | 57.9% | 66.4% |
| Top-3 | $1.14M | $461.4k | 40.4% | 83.7% |
| Top-10 | $2.43M | $586.6k | 24.2% | 94.2% |

#### STONK (STONK): `6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx`

Snapshot `2026-12-02T02:20:08+00:00` · fingerprint `e1e2470993a3aa76` · price $0.0405854 · FDV $31.08M · market cap $31.11M · holders 112218 · core pools 5/20 · pools reconciled on-chain 3

| Metric | Actual inputs | Result | Status / confidence | Retrieved (UTC) |
|---|---|---|---|---|
| Exit-liquidity-to-FDV ratio | L_exit $488.4k; FDV $31.08M | 1.572% | ok / medium | 01:51:31, 01:51:39 |
| 24h volume-to-liquidity (turnover) | V24 $10.77M; core TVL $1.29M | 8.32 /day | ok / medium | 01:51:39 |
| Largest-pool liquidity concentration | largest $511.4k (orca) of $1.29M; HHI 0.285; N_eff 3.51 | 39.5% | partial / medium | 01:51:39 |
| Top-10 holder concentration | CG top-10 20.77%; recomputed 20.77%; pool accounts excluded 5; on-chain match 10/10 | 20.61% (ex-pool) | ok / medium | 01:51:33, 01:51:45, 01:53:38 |
| Historical return volatility | largest hard-quote pool daily OHLCV; 88 returns; gaps 0; σ_day 20.48%; max DD -92% | 391% annualised | ok / high | 02:07:32 |
| Mint authority status | RPC: null (slot 476390331); CoinGecko: no; agree: True | revoked | ok / high | 01:51:33, 01:51:56 |
| Freeze authority status | RPC: null (slot 476390331); CoinGecko: no; agree: True | revoked | ok / high | 01:51:33, 01:51:56 |
| Token program & Token-2022 extensions | extensions: none | spl-token | ok / high | 01:51:56 |
| Data completeness | missing: none | 100.0% | ok / high |  |
| Data freshness | oldest: latest_daily_candle_start | 26.3 h (stale (>=24h)) | ok / high |  |

Exit Door: Y = $488.4k hard-quote reserves in 5 pools; concentrated-liquidity share 100.0%; model confidence **low**.

| Scenario | −2% | −10% | −25% | −50% | impact $10k | impact $100k |
|---|---|---|---|---|---|---|
| Baseline | $5.0k | $26.4k | $75.6k | $202.3k | 4.0% | 31.1% |
| Largest pool withdrawn (depth retained 50.5%) | $2.5k | $13.3k | $38.2k | $102.2k | 7.6% | 49.4% |
| All liquidity halved | $2.5k | $13.2k | $37.8k | $101.2k | 7.7% | 49.7% |

| Holder exit (non-pool) | Mark value | Realised (model) | Exit efficiency | Price impact |
|---|---|---|---|---|
| Top-1 | $1.80M | $384.3k | 21.3% | 95.5% |
| Top-3 | $3.46M | $428.1k | 12.4% | 98.5% |
| Top-10 | $6.41M | $453.8k | 7.1% | 99.5% |

**Implausible pool excluded:** `GJ349iNoEq9akK5z2w1YKTMaTvfXpz6uRD5vNSrZAPh8` (STONK / STONK, StonkFun) reported TVL $345.82M.

**Implausible pool excluded:** `DRjjBaJHX4za7qSCDbFbanod9mgfn9LkPaBoc81keb2w` (STONK / STONK, StonkFun) reported TVL $97.99M.

#### Super Inu (SI): `DEW9dSN6QpWyNthphCpMmAbZP1Q4cEKR9xQXAri98WDP`

Snapshot `2026-12-02T02:20:08+00:00` · fingerprint `7b47204f84e6723b` · price $0.0152668 · FDV $15.18M · market cap $15.18M · holders 50126 · core pools 8/20 · pools reconciled on-chain 3

| Metric | Actual inputs | Result | Status / confidence | Retrieved (UTC) |
|---|---|---|---|---|
| Exit-liquidity-to-FDV ratio | L_exit $325.6k; FDV $15.18M | 2.145% | ok / medium | 02:07:37, 02:07:49 |
| 24h volume-to-liquidity (turnover) | V24 $856.7k; core TVL $347.4k | 2.47 /day | ok / medium | 02:07:49 |
| Largest-pool liquidity concentration | largest $275.6k (meteora) of $347.4k; HHI 0.65; N_eff 1.54 | 79.3% | partial / medium | 02:07:49 |
| Top-10 holder concentration | CG top-10 19.06%; recomputed 19.06%; pool accounts excluded 1; on-chain match 9/10 | 18.36% (ex-pool) | ok / medium | 02:07:41, 02:07:53, 02:09:34 |
| Historical return volatility | token daily OHLCV (most liquid pool); 71 returns; gaps 0; σ_day 27.30%; max DD -92% | 522% annualised | ok / high | 02:08:11 |
| Mint authority status | RPC: null (slot 476394971); CoinGecko: None; agree: None | revoked | ok / high | 02:07:41, 02:08:29 |
| Freeze authority status | RPC: null (slot 476394971); CoinGecko: None; agree: None | revoked | ok / high | 02:07:41, 02:08:29 |
| Token program & Token-2022 extensions | extensions: metadataPointer, transferFeeConfig, tokenMetadata | spl-token-2022 ⚠ transferFeeConfig | ok / high | 02:08:29 |
| Data completeness | missing: cg_mint_authority_field | 92.9% | ok / high |  |
| Data freshness | oldest: latest_daily_candle_start | 2.3 h (acceptable (<24h)) | ok / high |  |

Exit Door: Y = $325.6k hard-quote reserves in 8 pools; concentrated-liquidity share 100.0%; model confidence **low**.

| Scenario | −2% | −10% | −25% | −50% | impact $10k | impact $100k |
|---|---|---|---|---|---|---|
| Baseline | $3.3k | $17.6k | $50.4k | $134.9k | 5.9% | 41.5% |
| Largest pool withdrawn (depth retained 18.2%) | $603.17 | $3.2k | $9.2k | $24.6k | 26.7% | 86.1% |
| All liquidity halved | $1.7k | $8.8k | $25.2k | $67.4k | 11.2% | 61.6% |

| Holder exit (non-pool) | Mark value | Realised (model) | Exit efficiency | Price impact |
|---|---|---|---|---|
| Top-1 | $449.1k | $188.7k | 42.0% | 82.3% |
| Top-3 | $1.23M | $257.3k | 21.0% | 95.6% |
| Top-10 | $2.79M | $291.5k | 10.5% | 98.9% |

#### Extended (XTEN): `82B14d4Wt3UpA7nFf5weMcUCNHkwDFt1Dhz1SZS95mYp`

Snapshot `2026-12-02T02:20:08+00:00` · fingerprint `b4f5008a596627ba` · price <$0.01 · FDV $440.6k · market cap unavailable · holders 24 · core pools 0/1 · pools reconciled on-chain 1

| Metric | Actual inputs | Result | Status / confidence | Retrieved (UTC) |
|---|---|---|---|---|
| Exit-liquidity-to-FDV ratio | L_exit <$0.01; FDV $440.6k | 0.000% | ok / low | 01:55:21, 01:55:26 |
| 24h volume-to-liquidity (turnover) | V24 $0; core TVL $0 | unavailable | unavailable / none | 01:55:26 |
| Largest-pool liquidity concentration | no core pools | unavailable | unavailable / none | 01:55:26 |
| Top-10 holder concentration | CG top-10 96.88%; recomputed 96.88%; pool accounts excluded 1; on-chain match 10/10 | 96.88% (ex-pool) | ok / medium | 01:55:23, 01:55:28, 01:56:41 |
| Historical return volatility | token daily OHLCV (most liquid pool); 0 returns; gaps 0; σ_day n/a; max DD n/a | unavailable | unavailable / none | 01:55:31 |
| Mint authority status | RPC: null (slot 476391343); CoinGecko: no; agree: True | revoked | ok / high | 01:55:23, 01:55:34 |
| Freeze authority status | RPC: null (slot 476391343); CoinGecko: no; agree: True | revoked | ok / high | 01:55:23, 01:55:34 |
| Token program & Token-2022 extensions | extensions: none | spl-token | ok / high | 01:55:34 |
| Data completeness | missing: market_cap_usd, daily_ohlcv_volatility | 85.7% | ok / high |  |
| Data freshness | oldest: latest_daily_candle_start | 26.3 h (stale (>=24h)) | ok / high |  |

Exit Door: **unavailable** (no pools paired with hard quote assets hold counter-asset reserves).

**Reserve conflict:** `4tm9bBHZQ6ZxhsYu8dQ45DCFqSw67eJpYuBpaJALJnBL` reported TVL $209.2k; on-chain vaults 0.02355 tokens + 1e-09 counter-asset; CoinGecko composition 0.001958 tokens.

#### Bonk (Bonk): `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263`

Snapshot `2026-12-02T02:20:08+00:00` · fingerprint `aae0acb3d3b8216e` · price <$0.01 · FDV $186.46M · market cap $186.46M · holders 1020905 · core pools 12/20 · pools reconciled on-chain 3

| Metric | Actual inputs | Result | Status / confidence | Retrieved (UTC) |
|---|---|---|---|---|
| Exit-liquidity-to-FDV ratio | L_exit $292.0k; FDV $186.46M | 0.157% | ok / medium | 01:56:46, 01:56:59 |
| 24h volume-to-liquidity (turnover) | V24 $845.2k; core TVL $771.6k | 1.10 /day | ok / medium | 01:56:59 |
| Largest-pool liquidity concentration | largest $215.6k (orca) of $771.6k; HHI 0.177; N_eff 5.64 | 27.9% | partial / medium | 01:56:59 |
| Top-10 holder concentration | CG top-10 40.58%; recomputed 40.58%; pool accounts excluded 0; on-chain match 10/10 | 40.58% (ex-pool) | ok / medium | 01:56:50, 01:57:05, 01:58:08 |
| Historical return volatility | token daily OHLCV (most liquid pool); 88 returns; gaps 0; σ_day 4.75%; max DD -49% | 91% annualised | ok / high | 01:57:11 |
| Mint authority status | RPC: null (slot 476391809); CoinGecko: no; agree: True | revoked | ok / high | 01:56:50, 01:57:12 |
| Freeze authority status | RPC: null (slot 476391809); CoinGecko: no; agree: True | revoked | ok / high | 01:56:50, 01:57:12 |
| Token program & Token-2022 extensions | extensions: none | spl-token | ok / high | 01:57:12 |
| Data completeness | missing: none | 100.0% | ok / high |  |
| Data freshness | oldest: latest_daily_candle_start | 2.3 h (acceptable (<24h)) | ok / high |  |

Exit Door: Y = $292.0k hard-quote reserves in 12 pools; concentrated-liquidity share 83.1%; model confidence **low**.

| Scenario | −2% | −10% | −25% | −50% | impact $10k | impact $100k |
|---|---|---|---|---|---|---|
| Baseline | $3.0k | $15.8k | $45.2k | $121.0k | 6.5% | 44.5% |
| Largest pool withdrawn (depth retained 79.4%) | $2.4k | $12.5k | $35.9k | $96.1k | 8.1% | 51.2% |
| All liquidity halved | $1.5k | $7.9k | $22.6k | $60.5k | 12.4% | 64.8% |

| Holder exit (non-pool) | Mark value | Realised (model) | Exit efficiency | Price impact |
|---|---|---|---|---|
| Top-1 | $19.38M | $287.7k | 1.5% | 100.0% |
| Top-3 | $46.10M | $290.2k | 0.6% | 100.0% |
| Top-10 | $75.66M | $290.9k | 0.4% | 100.0% |


## 6. Findings

1. **Stale reported reserve detected on-chain (XTEN).** CoinGecko reported $209,245.79 TVL for XTEN/SOL (PumpSwap). The pool's vaults held 0.02355 XTEN and 0.000000001 wSOL. CoinGecko's own composition fields showed 0.001958 tokens. Hourly candles stop on 2026-12-01 at 12:00 UTC, and one PDA holds 92.75% of supply. NEXUS SOLSCAN reports this as *"on-chain reserves ≈ 0; reported reserve stale"*. It makes **no** claim about intent. A conventional dashboard showing reported TVL would have displayed a $209k pool.
2. **Soft-quote pools would have inflated STONK's liquidity about 340×.** Two StonkFun pools reported $345.8M and $98.0M TVL against a $31.1M FDV. Excluding them changed STONK's turnover from 0.03×/day (distorted) to **8.32×/day** and its largest-pool share from 77.5% to **39.5%**.
3. **Valuation is backed by thin exits.**
   - Exit liquidity is 1.6–6.2% of FDV for the four functioning long-tail tokens, and 0.16% for BONK, whose liquidity is mostly off-chain on CEXs.
   - A $100k sale would move USELESS about 12%, CLAUDIA about 22%, STONK about 31%, and SI about 41% (CPMM-equivalent model).
4. **Largest-pool fragility.** If USELESS's main Raydium pool were withdrawn, only **12%** of exit depth would remain. The $10k-sale impact would rise from 1.3% to 10.2%.
5. **Holder × liquidity coupling.** USELESS's top non-pool holder has a $7.7M mark value but would realise only about $1.26M (16%) before the model price falls about 97%. This is a scenario, and the holder may be an exchange or a custodian.
6. **Token-2022 controls matter.** SI uses `transferFeeConfig`, which taxes transfers. The tokenized equities carry `permanentDelegate`, `transferHook`, `pausableConfig` and `defaultAccountState`. None of these show up in mint/freeze flags alone.
7. **CoinGecko data quality is generally high where it can be checked.**
   - Top-10 holder balances: 58/60 match on-chain within 1%, and both mismatches are pool accounts that are trading.
   - Mint and freeze fields agreed with RPC in all 12 comparisons.
   - However, `total_reserve_in_usd` could not be reproduced from pool data and is not used.

## 7. Missing data and technical blockers

| Item | Impact | Workaround / plan |
|---|---|---|
| `getTokenLargestAccounts` rate-limited (429) on the public RPC. PublicNode requires a token (403). | Cannot list the largest *token accounts* independently of CoinGecko | Verify CoinGecko's owners per owner (done). A provider RPC would need an account, so it needs your approval. |
| Composition is returned only for the top 3 pools | Other pools use the TVL/2 estimate (flagged) | `pools/multi?include_composition=true` (verified working, 1 call for up to 50 pools) |
| Token OHLCV can be very short (STONK: 1 candle) | Volatility would be unavailable | Pool-OHLCV fallback (done). Hourly fallback for young tokens. |
| XTEN: no volatility, turnover or stress possible | Correctly **unavailable** | – |
| `market_cap_usd` null for XTEN; CoinGecko authority fields null for SI | Shown as unavailable; RPC is authoritative | – |
| `last_trade_timestamp` not returned | Freshness uses provider holder timestamps and the candle time instead | – |
| No live 429/5xx occurred | Retry logic verified offline only | – |
| No critical blockers | – | – |

## 8. Reproducibility

- `python -m nexus_solscan replay` recomputes every profile three times from the stored evidence bundles. Result: **8/8 fingerprints identical**.
- Selection is mechanical. Re-running `discover` on the same day yields the same picks within the cache window. Later, market changes will change the sample, by design.
- `compute_profile` is pure: no clock and no I/O.

## 9. Test summary

See `tests/`. The offline suite runs without network or key: **53 passed** (`pytest -q`). It covers:
- authentication header and host pinning;
- 429 `Retry-After` handling;
- 5xx and network retries;
- non-retried 4xx;
- budget enforcement;
- cache-without-credentials;
- address validation;
- every metric formula against reference implementations;
- missing-data degradation;
- reserve-conflict and soft-quote handling;
- merged-pool equivalence;
- RPC parsing (SPL and Token-2022);
- determinism;
- a repository-wide secret scan.

Live checks: authentication succeeded (HTTP 200 on `/ping` and `/key`), an invalid key returned 401 / code 10002, and a non-token address returned 404.
