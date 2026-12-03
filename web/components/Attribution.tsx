import { ExternalLink } from "./ui";

/** CoinGecko attribution (attribution guide + API ToS 4.3: visible, legible, close to the data). */
export function Attribution({ className = "" }: { className?: string }) {
  return (
    <p className={`text-xs text-muted ${className}`}>
      Data by <ExternalLink href="https://www.coingecko.com/en/api?utm_source=nexus-solscan&utm_medium=referral">CoinGecko API</ExternalLink>
      {" · "}On-chain DEX data provided by{" "}
      <ExternalLink href="https://www.geckoterminal.com?utm_source=nexus-solscan&utm_medium=referral">GeckoTerminal</ExternalLink>
      {" · "}On-chain verification via Solana JSON-RPC
    </p>
  );
}
