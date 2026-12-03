/**
 * Product name and data attribution shown to users: one source for the UI, the Markdown report and the JSON download.
 * Attribution follows the CoinGecko API Terms §4.3 ("Powered by Coingecko", legible, font size 10 or larger), the
 * pricing-page FAQ for paid plans ("Data provided by Coingecko" with a link to https://www.coingecko.com/en/api) and the
 * CoinGecko attribution guide for on-chain data ("On-chain data provided by GeckoTerminal"), placed next to the data.
 * The engine's own `profile.attribution` provenance string is unchanged (methodology output and goldens stay frozen).
 */
export const PRODUCT_NAME = "NEXUS Token Intelligence";
export const CG_API_URL = "https://www.coingecko.com/en/api";
export const GT_URL = "https://www.geckoterminal.com";
export const ATTRIBUTION_TEXT =
  `Powered by CoinGecko · Data provided by CoinGecko (${CG_API_URL}) · On-chain data provided by GeckoTerminal (${GT_URL}) · On-chain verification via Solana JSON-RPC.`;
export const DISCLAIMER =
  "Independent project; not affiliated with or endorsed by CoinGecko, GeckoTerminal or the Solana Foundation. Informational only, not financial advice.";
