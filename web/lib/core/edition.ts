/**
 * Product editions (commercial data-plan compatibility). Pure: safe on client and server.
 *
 * - "full": every endpoint the methodology uses (needs CoinGecko Analyst or higher; also the hackathon key).
 * - "liquidity": only endpoints documented as available on CoinGecko Basic. The excluded endpoints are documented as
 *   Analyst-or-higher on the CoinGecko API reference plan badges (top holders; token-level OHLCV). They are refused
 *   locally BEFORE any cache lookup or network request, so a Basic-key session never requests them and never serves
 *   cached data that came from a higher plan. Missing data stays missing (null / "unavailable"), never zero.
 *
 * Default: "full" outside commercial mode (unchanged behaviour); "liquidity" in commercial mode (NEXUS_COMMERCIAL=1),
 * the cheapest licence. An unrecognised NEXUS_EDITION value selects the most restrictive edition ("liquidity").
 */
export const EDITIONS = ["full", "liquidity"] as const;
export type Edition = (typeof EDITIONS)[number];

/** CoinGecko endpoint names (see lib/server/coingecko.ts ENDPOINTS) an edition never requests. */
export const EDITION_EXCLUDED_ENDPOINTS: Readonly<Record<Edition, readonly string[]>> = {
  full: [],
  liquidity: ["top_holders", "ohlcv_day", "ohlcv_hour"],
};

/** Registry components affected by the exclusions above. */
export const EDITION_EXCLUDED_COMPONENTS: Readonly<Record<Edition, readonly string[]>> = {
  full: [],
  liquidity: ["cg:top_holders", "cg:ohlcv_day", "cg:ohlcv_hour"],
};

export const EDITION_LABEL: Readonly<Record<Edition, string>> = {
  full: "Full edition",
  liquidity: "Liquidity edition (CoinGecko Basic-compatible)",
};

/** Fixed public message for a component the edition deliberately does not request. */
export const EDITION_EXCLUDED_MESSAGE = "Not included in the Liquidity edition: this data needs a CoinGecko plan above Basic.";

/** One-line scope note shown in the page and in reports (null = nothing to disclose). */
export const EDITION_NOTE: Readonly<Record<Edition, string | null>> = {
  full: null,
  liquidity:
    "Liquidity edition: top-holder concentration, the holder ladder and top-holder sale scenarios are not included " +
    "(CoinGecko top holders is not on the Basic plan). Volatility uses the daily OHLCV of the largest eligible pool " +
    "instead of token-level OHLCV. Unavailable values are shown as unavailable, never as zero.",
};

export function parseEdition(raw: string | undefined, commercial: boolean): Edition {
  const v = (raw ?? "").trim();
  if (v === "") return commercial ? "liquidity" : "full";
  return (EDITIONS as readonly string[]).includes(v) ? (v as Edition) : "liquidity";
}

export const isExcludedEndpoint = (edition: Edition, endpointName: string) => EDITION_EXCLUDED_ENDPOINTS[edition].includes(endpointName);

/**
 * Replace the generic "provider_access" message on components the edition excludes with the fixed edition message.
 * Codes are unchanged; only components listed for the edition are touched; returns a new errors object.
 */
export function withEditionMessages<E extends Partial<Record<string, { code: string; message: string } | undefined>>>(errors: E, edition: Edition): E {
  const out: Record<string, { code: string; message: string } | undefined> = { ...errors };
  for (const c of EDITION_EXCLUDED_COMPONENTS[edition]) {
    const e = out[c];
    if (e && e.code === "provider_access") out[c] = { code: e.code, message: EDITION_EXCLUDED_MESSAGE };
  }
  return out as E;
}
