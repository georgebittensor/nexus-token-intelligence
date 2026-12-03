/**
 * M1.5 S7 public boundary (pure; safe for client and server). Everything that leaves the server (page, client props,
 * /api/profile, JSON and Markdown reports) carries a PublicProfile: the engine profile with its raw error text replaced
 * by fixed {code, message} entries derived ONLY from the component registry (P2, P3), plus allow-listed component
 * metadata (P1). Raw diagnostics stay in the bundle and in redacted server logs (P4).
 */
import {
  cleanCounts, COMPONENT_IDS, COMPONENT_STATES, DETAIL_CODES, FAILURE_CAUSES,
  type ComponentEntry, type PublicErrorComponentId, type Registry, type RegistryComponentId,
} from "./components";
import type { Bundle, Profile } from "./types";

export const PUBLIC_ERROR_MESSAGES = {
  rate_limited: "The data provider is rate-limiting requests; this will be retried shortly.",
  upstream_unavailable: "The data provider did not respond; this will be retried shortly.",
  not_found: "This source has no data for this token.",
  invalid_request: "The data provider rejected the request.",
  provider_access: "The server's access to this data provider is not available.",
  quota_exhausted: "The request budget is exhausted for now.",
  malformed_response: "The data provider returned data that failed validation.",
  partial_data: "Some items could not be retrieved or validated.",
  internal_error: "This component could not be processed.",
  unclassified: "Unavailable; details were not recorded for this snapshot.",
} as const;
export type PublicErrorCode = keyof typeof PUBLIC_ERROR_MESSAGES;
export interface PublicError { code: PublicErrorCode; message: string }
export type PublicErrors = Partial<Record<PublicErrorComponentId, PublicError>>;

/** The only profile shape that may leave the server (P8). */
export type PublicProfile = Omit<Profile, "errors"> & { errors: PublicErrors };

const isRecord = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const err = (code: PublicErrorCode, message: string = PUBLIC_ERROR_MESSAGES[code]): PublicError => ({ code, message });

const UNAVAILABLE_CODE: Record<string, PublicErrorCode> = {
  "rate-limited": "rate_limited", transient: "upstream_unavailable", "not-found": "not_found",
  "invalid-request": "invalid_request", "auth-config": "provider_access", budget: "quota_exhausted",
};

/** "{ok} of {total} items ..." only for safe, consistent counts; otherwise the fixed text. */
function partialMessage(counts: unknown): string {
  const c = isRecord(counts) ? counts : {};
  const ok = c.ok, total = c.total;
  if (typeof ok === "number" && typeof total === "number" && Number.isSafeInteger(ok) && Number.isSafeInteger(total) && ok >= 0 && ok <= total)
    return `${ok} of ${total} items could be retrieved and validated.`;
  return PUBLIC_ERROR_MESSAGES.partial_data;
}

/** The S7 mapping table: the state decides the code, except for "unavailable", where the cause decides. */
export function publicErrorFor(entry: Partial<ComponentEntry> | Record<string, unknown>): PublicError | null {
  const e = (isRecord(entry) ? entry : {}) as Record<string, unknown>;
  switch (e.state) {
    case "ok": return null;
    case "skipped": return e.required === true ? err("internal_error") : null;
    case "failed_internal": return err("internal_error");
    case "malformed": return err("malformed_response");
    case "partial": return err("partial_data", partialMessage(e.counts));
    case "unavailable": {
      const code = typeof e.cause === "string" && Object.prototype.hasOwnProperty.call(UNAVAILABLE_CODE, e.cause) ? UNAVAILABLE_CODE[e.cause] : "unclassified";
      return err(code);
    }
    default: return err("internal_error"); // "pending" or any state not in the list
  }
}

/** Fixed map from the engine's legacy error keys (bundles without a registry) to public component ids. */
const LEGACY_KEYS: Record<string, RegistryComponentId> = {
  token: "cg:token", info: "cg:info", pools: "cg:pools", pools_multi: "cg:pools_multi", top_holders: "cg:top_holders",
  ohlcv_day: "cg:ohlcv_day", pool_ohlcv_day: "cg:pool_ohlcv_day", ohlcv_hour: "cg:ohlcv_hour",
  mint_error: "rpc:mint", epoch_error: "rpc:epoch", pools_error: "rpc:pools",
  holder_owner_programs_error: "rpc:holder_owner_programs", holders_error: "rpc:holders",
};

/**
 * Public errors, in the fixed component order. With a registry they come ONLY from it (the raw engine errors are
 * ignored); without one, each raw key maps through LEGACY_KEYS (anything else collapses into a single "other") with code
 * "unclassified". No input text is ever copied.
 */
export function publicErrors(bundle: Pick<Bundle, "fetch_meta"> | null | undefined, rawErrors: Record<string, unknown> | null | undefined): PublicErrors {
  const out: PublicErrors = {};
  const reg = bundle?.fetch_meta?.components as unknown;
  if (isRecord(reg)) {
    for (const id of COMPONENT_IDS) {
      if (!isRecord(reg[id])) continue;
      const e = publicErrorFor(reg[id] as Record<string, unknown>);
      if (e) out[id] = e;
    }
    return out;
  }
  const keys = isRecord(rawErrors) ? Object.keys(rawErrors) : [];
  const ids = new Set(keys.map((k) => (Object.prototype.hasOwnProperty.call(LEGACY_KEYS, k) ? LEGACY_KEYS[k] : "other")));
  for (const id of [...COMPONENT_IDS, "other"] as const) if (ids.has(id)) out[id] = err("unclassified");
  return out;
}

/** P1: allow-listed component metadata (enumerated ids, states, causes, details; safe non-negative integer counts). */
export function sanitizeComponents(x: unknown): Registry | undefined {
  if (!isRecord(x)) return undefined;
  const out: Registry = {};
  for (const id of COMPONENT_IDS) {
    const r = x[id];
    if (!isRecord(r)) continue;
    const stateOk = typeof r.state === "string" && (COMPONENT_STATES as readonly string[]).includes(r.state);
    const e: ComponentEntry = { state: stateOk ? (r.state as ComponentEntry["state"]) : "failed_internal", required: r.required === true };
    if (stateOk) {
      if (typeof r.cause === "string" && (FAILURE_CAUSES as readonly string[]).includes(r.cause)) e.cause = r.cause as ComponentEntry["cause"];
      if (typeof r.detail === "string" && (DETAIL_CODES as readonly string[]).includes(r.detail)) e.detail = r.detail as ComponentEntry["detail"];
      const c = cleanCounts(r.counts);
      if (c) e.counts = c;
    }
    out[id] = e;
  }
  return out;
}

/** The engine profile with raw error text replaced by public errors (the single way a profile becomes public). */
export function toPublicProfile(profile: Profile, bundle: Pick<Bundle, "fetch_meta">): PublicProfile {
  return { ...profile, errors: publicErrors(bundle, profile.errors) };
}

/** Plain-language categories for the completeness notice (no ids, no free text). */
const CATEGORY: Record<RegistryComponentId, string> = {
  "cg:token": "market data", "cg:info": "token information", "cg:pools": "pools", "cg:pools_multi": "pools",
  "cg:top_holders": "holders", "cg:ohlcv_day": "price history", "cg:pool_ohlcv_day": "price history", "cg:ohlcv_hour": "price history",
  "rpc:mint": "on-chain mint data", "rpc:epoch": "on-chain mint data", "rpc:pools": "on-chain pool verification",
  "rpc:holder_owner_programs": "holders", "rpc:holders": "on-chain holder verification",
};
/** Categories of required components that are not ok, in fixed order, without duplicates. */
export function affectedCategories(components: Registry | undefined): string[] {
  if (!components) return [];
  const out: string[] = [];
  for (const id of COMPONENT_IDS) {
    const e = components[id];
    if (e && e.required && e.state !== "ok" && !out.includes(CATEGORY[id])) out.push(CATEGORY[id]);
  }
  return out;
}
