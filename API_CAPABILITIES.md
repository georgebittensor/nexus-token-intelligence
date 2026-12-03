# API capabilities: live verification (Phase C6)

> **Superseded (Phase C7, 2026-12-02).** This is a historical Phase C6 document (methodology v0.1). Where it calls the XTEN pool reserve "stale", read: *the reported reserve was inconsistent with the vaults referenced by the pool's on-chain state at the observation time; the cause is not established*. Pool-vault identity was later verified by decoding pool state. For the current methodology see [DATA_METHODOLOGY.md](DATA_METHODOLOGY.md).

The tests ran **2026-12-02 01:36–02:18 UTC** using this project's complimentary hackathon key against `https://pro-api.coingecko.com/api/v3`, authenticated with the `x-cg-pro-api-key` header. No headers or credentials were saved. The request ledger (`prototype/.cache/request_ledger.jsonl`, git-ignored) records the endpoint, status and time of every attempt.

**Plan as reported by `/key`:** `plan: "Other"`, `rate_limit_request_per_minute: 500`, `monthly_call_credit: 500000`. This matches the listing's "500k calls, 500RPM". Every endpoint below worked with this key, including the Analyst-gated ones.

## 1. CoinGecko endpoints tested

"Works with our access" means an actual HTTP 200 was received with the documented fields present.

| # | Endpoint | Purpose in NEXUS SOLSCAN | Docs plan gate | HTTP | Works with our access | Fields we rely on (verified present) | Limitations observed |
|---|---|---|---|---|---|---|---|
| 1 | `GET /ping` | Auth smoke test | all | 200 | ✅ | `gecko_says` | – |
| 2 | `GET /key` | Plan, limits, credit usage | paid | 200 ×2 | ✅ | `plan`, `rate_limit_request_per_minute`, `monthly_call_credit`, `current_total_monthly_calls` | Plan label is "Other", not "Analyst" |
| 3 | `GET /onchain/pools/megafilter?networks=solana&…` | Token discovery by liquidity band, age, volume, FDV | **Analyst+** | 200 ×6 | ✅ | pool `reserve_in_usd`, `fdv_usd`, `volume_usd.h24`, `pool_created_at`; included token `name`, `symbol`, `coingecko_coin_id` | Dominated by majors, tokenized equities and bridged assets, so client-side exclusion rules are needed. Selected one pool (XTEN) whose reported reserve turned out to be stale. 20 pools per page. |
| 4 | `GET /onchain/networks/solana/tokens/{mint}?include=top_pools&include_composition=true` | Price, FDV, market cap, 24h volume, per-side pool balances | all paid | 200 ×9 | ✅ | `price_usd`, `fdv_usd`, `market_cap_usd`, `total_reserve_in_usd`, `volume_usd.h24`, `total_supply`, `launchpad_details`; included pools: `base/quote_token_balance`, `base/quote_token_liquidity_usd` | Composition only for the **top 3 pools**. `market_cap_usd` can be `null` (XTEN). `total_reserve_in_usd` semantics are opaque (see §3). `last_trade_timestamp` was not returned for our tokens. |
| 5 | `GET /onchain/networks/solana/tokens/{mint}/info` | Holder count and distribution, CoinGecko authority fields, GT score, metadata | all paid | 200 ×9 | ✅ | `holders.count`, `holders.distribution_percentage.top_10`, `holders.last_updated`, `mint_authority`, `freeze_authority`, `gt_score`, `gt_score_details`, `is_honeypot`, `developer_holding_percentage` | Holder data is **Beta**. `mint_authority` and `freeze_authority` were absent (`null`) for SI, BRK.Bx and HYPE, so RPC is needed. |
| 6 | `GET /onchain/networks/solana/tokens/{mint}/pools` | Pool list: TVL, 24h volume, DEX, base/quote ids, prices | all paid (pages > 10 Analyst+) | 200 ×9 | ✅ | `reserve_in_usd`, `volume_usd.h24`, `base/quote_token_price_usd`, relationships `dex`, `base_token`, `quote_token`; included `dex.name` | 20 per page. **Includes pools where the token is the quote for other tokens**, whose TVL is dominated by the other token (double-counting risk). One StonkFun pool reported TVL $345.8M for a token with $31.1M FDV. |
| 7 | `GET /onchain/networks/solana/tokens/{mint}/top_holders?holders=40` | Top owner balances | **Analyst+** | 200 ×9 | ✅ | `holders[].address`, `amount`, `percentage`, `label`, `last_updated_at` | Max 40 on Solana. Addresses are **owners**, aggregated across token accounts: we verified on-chain that 58 of the 60 top-10 balances across our six tokens match within 1%; both mismatches are pool accounts. Pool accounts appear as holders. Labels are mostly `None`. |
| 8 | `GET /onchain/networks/solana/tokens/{mint}/ohlcv/day?limit=90` | Volatility (most liquid pool) | **Analyst+** | 200 ×9 | ✅ | `ohlcv_list[[t,o,h,l,c,v]]`, `meta.base`, `meta.quote` | **Can return a single candle** when the "most liquid pool" is new (STONK: 1 candle). Days without trades are omitted. |
| 9 | `GET /onchain/networks/solana/pools/{pool}/ohlcv/day?limit=90` | Volatility fallback | all paid | 200 ×3 | ✅ | `ohlcv_list` | Gave 88 returns for STONK where the token series gave 0 |
| 10 | `GET /onchain/networks/solana/tokens/{mint}/ohlcv/hour?limit=168` | Volatility fallback for young tokens | **Analyst+** | 200 ×2 | ✅ | `ohlcv_list` | XTEN: only 3 hourly candles (trading stopped) |
| 11 | `GET /onchain/networks/solana/tokens/{mint}/holders_chart?days=30` | Holder-count history | **Analyst+** (Beta) | 200 | ✅ | `token_holders_list` (26 points) | – |
| 12 | `GET /onchain/networks/solana/tokens/{mint}/top_traders` | PnL-ranked traders | **Analyst+** (Beta) | 200 | ✅ | `traders` (10) | Only tokens created after Sept 2023, per docs |
| 13 | `GET /onchain/networks/solana/tokens/{mint}/trades` | Recent swaps | paid | 200 | ✅ | `data` (300 trades) | – |
| 14 | `GET /onchain/simple/networks/solana/token_price/{6 mints}` | Batched price/mcap/volume/reserve | all paid (100 addresses Analyst+) | 200 | ✅ | `token_prices`, `total_reserve_in_usd` | Efficient for watchlists |
| 15 | `GET /onchain/networks/solana/pools/multi/{10 pools}?include_composition=true` | Batched per-side reserves for **all** pools | all paid (50 addresses Analyst+) | 200 | ✅ | `base_token_balance`, `quote_token_liquidity_usd` | **Production should use this** to remove the TVL/2 estimates |
| 16 | `GET /onchain/networks/solana/trending_pools` | Discovery | all paid | 200 | ✅ | 20 pools | – |
| 17 | `GET /onchain/networks/solana/new_pools` | Discovery (< 48h) | all paid | 200 | ✅ | 20 pools | – |
| 18 | `GET /coins/solana/contract/{BONK mint}` | Aggregated CEX+DEX coin data by Solana contract | all paid | 200 | ✅ | `id`, `market_data.current_price.usd`, `market_data.fully_diluted_valuation.usd` | Only for tokens listed on CoinGecko |
| 19 | `GET /coins/bonk/market_chart?days=90&interval=daily` | Aggregated price/volume/mcap history | all paid | 200 | ✅ | `prices` (91), `total_volumes`, `market_caps` | Listed coins only |
| 20 | `GET /onchain/networks/solana/tokens/11111111111111111111111111111111/info` | **Invalid-token handling** (valid base58, not a mint) | – | **404** | n/a (expected) | `{"status":{"error_code":404,"error_message":"Not found"}}` | Client raises `ApiError(404)`. No retry. |
| 21 | Same, with a **deliberately invalid key** | **Auth-failure handling** | – | **401** | n/a (expected) | `error_code: 10002`, message "API Key Missing" | An invalid key reports "Missing", not "Invalid". No retry. |

**Syntactically invalid addresses** (bad base58, wrong length) are rejected **client-side before any request** (`validation.py`, tested). They cost nothing.

### Requirement coverage (Task 2)

| Capability | Status | Source |
|---|---|---|
| Solana token discovery | ✅ | megafilter (3), trending/new pools (16, 17) |
| Token metadata and pricing | ✅ | token (4), info (5), simple price (14) |
| Market capitalisation | ✅, may be `null` | token (4) |
| Fully diluted valuation | ✅ | token (4) |
| Liquidity and trading volume | ✅, with caveats in §3 | pools (6), token (4), pools multi (15) |
| Liquidity-pool distribution | ✅ | pools (6), pools multi (15) |
| Historical OHLCV | ✅, can be sparse | token OHLCV (8, 10), pool OHLCV (9) |
| Holder concentration | ✅ (Beta) | info (5), top_holders (7), holders_chart (11) |
| Historical price and volume (aggregated) | ✅ for listed coins | market_chart (19) |
| Rate limits and Analyst endpoints | ✅ 500 RPM / 500k credits. All Analyst-gated endpoints tested returned 200. | `/key` (2) |
| Mint/freeze authority (RPC) | ✅ | §2 |
| SPL Token and Token-2022 | ✅ both observed live | §2 |

## 2. Solana JSON-RPC (public `api.mainnet-beta.solana.com`, keyless)

| Method | Purpose | Result |
|---|---|---|
| `getAccountInfo` (jsonParsed, finalized) on the mint | Mint and freeze authority, supply, decimals, **owner program** (SPL Token `Tokenkeg…` vs Token-2022 `Tokenz…`), Token-2022 `extensions` | ✅ Works for both programs. Observed SPL Token (USELESS, STONK, XTEN, BONK) and Token-2022 (CLAUDIA, SI, MU, BRK.Bx). Risk-relevant extensions detected live: `transferFeeConfig` (SI); `permanentDelegate`, `transferHook`, `pausableConfig`, `defaultAccountState`, `confidentialTransferMint` (MU, BRK.Bx). |
| `getMultipleAccounts` (dataSlice length 0) | Owning program of pool accounts and holder addresses | ✅ Verified pool designs: PumpSwap `pAMM…`, Raydium AMM v4/CPMM/CLMM, Orca Whirlpool, Meteora DLMM. CoinGecko's DEX label "Meteora" was in fact **DLMM (concentrated)** on-chain. |
| `getTokenAccountsByOwner` (mint filter, jsonParsed) | Owner balance across **all** token accounts. Pool vault balances. | ✅ CLAUDIA holder #1, a wallet, controls **5 token accounts**. SI "holder" #4 is the **Raydium CPMM vault authority**, holding SI across **33 pool vaults**: one owner, many accounts, zero sell intent. XTEN's pool vaults hold 0.02355 XTEN and 0.000000001 wSOL. |
| `getTokenLargestAccounts` | Top-20 token accounts | ❌ **HTTP 429** on the public endpoint ("Too many requests for a specific RPC call"). PublicNode returns **403** ("Indexed requests require a personal token"). Not used. Needs a provider RPC. |

## 3. Data-quality findings (important for methodology)

1. **`reserve_in_usd` can be stale.** XTEN/SOL (PumpSwap) reported $209,245.79 while its on-chain vaults held ≈ $0.00001. The `include_composition` balances in the same response agreed with the chain (0.001958 tokens). The megafilter still selected the pool on the stale value. **Mitigation:** reconcile against composition and on-chain vaults, and flag conflicts.
2. **Soft-quote pools inflate liquidity.** For STONK, two StonkFun pools where STONK is the *quote* of other launchpad tokens reported $345.8M and $98.0M TVL, 14× the token's FDV. **Mitigation:** TVL-based metrics use hard-quote, plausible, non-empty ("core") pools only. Pools with TVL > 2× FDV are flagged as implausible.
3. **`total_reserve_in_usd` (token endpoint) is not reproducible** from the pool list. Values: CLAUDIA $425.6k vs core TVL $1.19M; BONK $1.39M vs core TVL $0.77M; XTEN $8.6e-7. Neither "sum of TVL" nor "token side" fits. **It is reported for reference but not used in any metric.**
4. **DEX labels are not designs.** "Meteora" covers DLMM (concentrated) pools, so the program id is the reliable signal.
5. **Holder balances are accurate.** 58 of 60 top-10 owner balances across the six sample tokens matched on-chain within 1%, most of them exactly. Both mismatches (2.3% and 2.8%) were pool accounts, whose balances change with every trade.
6. **CoinGecko authority fields can be missing** (`null` for SI, BRK.Bx, HYPE) while RPC gives authoritative values. Where both existed, they **agreed in all 12 comparisons** (6 tokens × mint/freeze, including MU).

## 4. Rate limits, credits and errors

| Item | Finding | How verified |
|---|---|---|
| Rate limit | 500 req/min | `/key` (live) |
| Monthly credits | 500,000 | `/key` (live) |
| Credit accounting | The provider counter read **68** after our run, equal to our **68 HTTP-200 attempts**. The 404 and 401 were **not** charged. This is consistent with the docs ("Failed requests (4xx, 5xx) do not consume credits"). | live `/key` vs local ledger |
| Rate-limit headers | No `x-ratelimit-*` headers were returned. Only `cache-control` (e.g. megafilter `max-age=30`). | live response headers |
| 429 handling | **Not triggered live** (peak usage was far below 500 RPM). Verified offline: retries with `Retry-After`, bounded exponential backoff, each attempt counted. | `tests/test_coingecko_client.py` |
| 5xx / network errors | **Not triggered live.** Verified offline: bounded retries, then `ApiError`. | unit tests |
| Error codes seen live | 404 `Not found`; 401 with `error_code 10002` | live |

## 5. What production must add

- Use `pools/multi?include_composition=true` (up to 50 pools per call) so every pool has exact per-side reserves, removing the TVL/2 fallback.
- Use a provider RPC with a free tier (account required, so it needs approval), or keep to the keyless-safe methods with aggressive caching.
- Cache CoinGecko responses at most 24h (ToS 6.1). Planned TTLs are 10 min for profiles and 1 h for OHLCV.
