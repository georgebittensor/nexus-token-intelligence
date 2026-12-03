import { CG_API_URL, GT_URL } from "@/lib/core/brand";
import { ExternalLink } from "./ui";

const UTM = "utm_source=nexus-token-intelligence&utm_medium=referral";

/** CoinGecko attribution (API ToS 4.3 "Powered by", paid-plan FAQ "Data provided by" + link, attribution guide; text-xs = 12px, placed next to the data). */
export function Attribution({ className = "" }: { className?: string }) {
  return (
    <p className={`text-xs text-muted ${className}`}>
      Powered by <ExternalLink href={`${CG_API_URL}?${UTM}`}>CoinGecko</ExternalLink>
      {" · "}Data provided by <ExternalLink href={`${CG_API_URL}?${UTM}`}>CoinGecko</ExternalLink>
      {" · "}On-chain data provided by{" "}
      <ExternalLink href={`${GT_URL}?${UTM}`}>GeckoTerminal</ExternalLink>
      {" · "}On-chain verification via Solana JSON-RPC
    </p>
  );
}
