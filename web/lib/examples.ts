/** Curated examples. Rationale strings describe DATED observations (2 Dec 2026); every number shown in profiles is fetched live. */
export interface Example { mint: string; symbol: string; name: string; role: "sample" | "benchmark"; why: string }

export const EXAMPLES: Example[] = [
  { mint: "Dz9mQ9NzkBcCsuGPFJ3r1bS4wgqKMHBPiVuniW8Mbonk", symbol: "USELESS", name: "USELESS COIN", role: "sample", why: "Observed 2 Dec 2026: most on-chain liquidity in one pool" },
  { mint: "2j5SaS7xy776qCBpyPQbZjyQSAtKiFgrwjfErthnW2ZM", symbol: "CLAUDIA", name: "Claudia", role: "sample", why: "Pump.fun graduate on Token-2022; very high turnover when observed (2 Dec 2026)" },
  { mint: "6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx", symbol: "STONK", name: "STONK", role: "sample", why: "Observed 2 Dec 2026: pools quoted by other tokens reported implausible TVL" },
  { mint: "DEW9dSN6QpWyNthphCpMmAbZP1Q4cEKR9xQXAri98WDP", symbol: "SI", name: "Super Inu", role: "sample", why: "Token-2022 transfer fee configured (1% when observed, 2 Dec 2026)" },
  { mint: "82B14d4Wt3UpA7nFf5weMcUCNHkwDFt1Dhz1SZS95mYp", symbol: "XTEN", name: "Extended", role: "sample", why: "Observed 2 Dec 2026: reported pool reserve inconsistent with on-chain vaults" },
  { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK", name: "Bonk", role: "benchmark", why: "Established Solana token (benchmark)" },
  { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", role: "benchmark", why: "Established Solana token (benchmark)" },
];
export const BENCHMARKS = EXAMPLES.filter((e) => e.role === "benchmark");
