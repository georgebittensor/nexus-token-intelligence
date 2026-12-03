import "server-only";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { ALWAYS_REQUIRED, COMPONENT_IDS, completenessOf, type Completeness, type Registry } from "@/lib/core/components";
import { arr, byRank, computeProfile, num, obj, text } from "@/lib/core/engine";
import { sanitizeComponents, toPublicProfile, type PublicProfile } from "@/lib/core/publicView";
import { withEditionMessages, type Edition } from "@/lib/core/edition";
import { currentEdition } from "./edition";
import type { Bundle, Profile } from "@/lib/core/types";
import { fetchBundle } from "./bundle";
import { cacheKey, dedupe, getFresh, getStale, put } from "./cache";
import { UpstreamError } from "./errors";
import { fixtureBundle, fixtureStale } from "./fixtures";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const PROFILE_TTL_S = Number(process.env.NEXUS_PROFILE_TTL_S || 600);
/** Bundles with transient failures (rate limits, timeouts, 5xx) are cached briefly so they recover quickly;
 *  permanent gaps (e.g. 404: no data for this token) keep the normal TTL to avoid re-spending requests. */
const PARTIAL_TTL_S = Number(process.env.NEXUS_PARTIAL_TTL_S || 60);

const isRecord = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
/** Causes that are permanent for this snapshot: re-fetching soon would not help (S5). */
const PERMANENT_GAPS = new Set(["not-found", "invalid-request", "budget"]);

/**
 * S5 cache TTL. With a registry: the full TTL only when every required component is ok, or unavailable with a permanent
 * cause (not-found, invalid-request, budget); anything else (429, transient, auth/config, partial, malformed, internal,
 * a missing always-required entry) gets the short TTL, so a rate-limited snapshot is never kept for 600 s.
 * Without a registry (legacy bundles): the M1 rule (short TTL when transient_failures is non-empty).
 */
export function bundleTtlSeconds(b: Bundle): number {
  const short = Math.min(PARTIAL_TTL_S, PROFILE_TTL_S);
  const reg = b.fetch_meta?.components as unknown;
  if (isRecord(reg)) {
    for (const id of ALWAYS_REQUIRED) if (!isRecord(reg[id])) return short;
    for (const id of COMPONENT_IDS) {
      const e = reg[id];
      if (!isRecord(e) || e.required !== true || e.state === "ok") continue;
      if (e.state === "unavailable" && typeof e.cause === "string" && PERMANENT_GAPS.has(e.cause)) continue;
      return short;
    }
    return PROFILE_TTL_S;
  }
  return (b.fetch_meta?.transient_failures?.length ?? 0) > 0 ? short : PROFILE_TTL_S;
}

/**
 * Negative cache for whole-build failures (S5): an error that is NOT retryable (internal, budget, auth/config, ...) is
 * remembered for NEGATIVE_TTL_S, error only (no data), so repeated requests do not repeat a failing build. Retryable
 * failures (rate-limited, transient) are never negatively cached.
 */
const NEGATIVE_TTL_S = 60;
const negative = new Map<string, { until: number; error: unknown }>();
export function resetNegativeCache() { negative.clear(); }

/** rank: the engine's rank (num), or null when the upstream rank is malformed (displayed as missing, ranked last). */
export interface HolderRow { rank: number | null; owner: string; pct: number | null; isPool: boolean; poolReason: string | null; tokenAccounts: number | null; ownerKind: string }

/** Public view metadata: fixed values, completeness and allow-listed component metadata only (P1). */
export interface PublicMeta {
  mode: "live" | "fixture";
  fixtureCase?: string;
  servedFromCache: boolean;
  stale: { ageS: number } | null;
  upstreamDown: boolean;
  completeness: Completeness;
  components?: Registry;
  /** Present only when the server runs a restricted edition (absent = full edition, unchanged output). */
  edition?: Edition;
}

export interface ProfileView {
  /** The PUBLIC profile (P8): raw engine error text never leaves this module. */
  profile: PublicProfile;
  chart: { t: number; close: number }[];
  chartSource: string | null;
  /** Server-only holder rows (P5 B): rendered only by the server component HolderLadder, never serialised. */
  holders: HolderRow[];
  meta: PublicMeta;
}

/** Synthetic fixtures are never served in commercial mode (NEXUS_COMMERCIAL=1): reports there are always live. */
export const dataMode = () => (process.env.NEXUS_DATA_MODE === "fixture" && process.env.NEXUS_COMMERCIAL !== "1" ? "fixture" : "live");

/** Largest |epoch seconds| a JavaScript Date can represent (±8.64e15 ms); the chart formats every point as a date. */
const MAX_DATE_S = 8.64e12;

/**
 * First series with at least two rows (daily, then pool daily, then hourly). A row is used exactly when the engine
 * would use it (S6; WS4 D-2): an array of 5+ items whose time and close pass the engine's num() (finite, plain decimal,
 * no coercion of "", [x], true or hex) with close > 0; the time must also be a representable date.
 */
function chartFrom(b: Bundle): { series: { t: number; close: number }[]; source: string | null } {
  for (const name of ["ohlcv_day", "pool_ohlcv_day", "ohlcv_hour"]) {
    const rows: Any[] = arr(obj(obj(obj(b.cg[name]?.data).data).attributes).ohlcv_list);
    if (rows.length >= 2) {
      const series = rows.filter((r): r is unknown[] => Array.isArray(r) && r.length > 4)
        .map((r) => ({ t: num(r[0]), close: num(r[4]) }))
        .filter((p): p is { t: number; close: number } => p.t !== null && Math.abs(p.t) <= MAX_DATE_S && p.close !== null && p.close > 0)
        .sort((a, c) => a.t - c.t);
      const endpoint = b.cg[name]?.endpoint;
      return { series, source: typeof endpoint === "string" ? endpoint.split("?")[0] : name };
    }
  }
  return { series: [], source: null };
}

function upstreamDown(b: Bundle) {
  return !!(b.cg.token?.error && b.cg.pools?.error);
}

const SYSTEM = "11111111111111111111111111111111";

const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Top-15 holder ladder for display, ranked like the engine (byRank). Non-pool owner addresses are shortened (privacy);
 * pools are public infrastructure. Malformed entries never throw (S6): a holder without a string address is shown as
 * "unknown" and is never treated as a pool.
 */
function holderRows(b: Bundle, profile: Profile): HolderRow[] {
  const raw = arr(obj(obj(obj(b.cg.top_holders?.data).data).attributes).holders).filter(isRecord);
  const excluded = new Map<string, string>();
  for (const e of arr(obj(profile.metrics.top10_holder_share?.inputs).excluded)) {
    const a = text(obj(e).address);
    if (a !== null) excluded.set(a, String(obj(e).reason ?? ""));
  }
  const progs = isRecord(b.rpc.holder_owner_programs) ? b.rpc.holder_owner_programs : {};
  const bal = isRecord(b.rpc.holders) ? b.rpc.holders : {};
  const poolAddrs = new Set(profile.pools.map((p) => p.address));
  return raw.slice().sort((x, y) => byRank(x) - byRank(y)).slice(0, 15).map((h) => {
    const a = text(h.address);
    const isPool = a !== null && (excluded.has(a) || poolAddrs.has(a));
    const known = a !== null && hasOwn(progs, a);
    const prog = known ? progs[a] : undefined;
    const ownerKind = !known ? "not checked" : prog === null ? "no account (PDA/unfunded)" : prog === SYSTEM ? "wallet" : "program-owned";
    const accounts = a !== null && hasOwn(bal, a) ? obj(bal[a]).token_accounts : undefined;
    return {
      rank: num(h.rank), owner: a === null ? "unknown" : isPool ? a : `${a.slice(0, 4)}…${a.slice(-4)}`,
      pct: num(h.percentage), isPool,
      poolReason: (a !== null ? excluded.get(a) : undefined) ?? (isPool ? "liquidity pool account" : null),
      tokenAccounts: typeof accounts === "number" ? accounts : (num(accounts) ?? null), ownerKind,
    };
  });
}

function build(b: Bundle, served: boolean, stale: { ageS: number } | null): ProfileView {
  const { series, source } = chartFrom(b);
  const profile = computeProfile(b);
  const components = sanitizeComponents(b.fetch_meta?.components);
  const edition = currentEdition();
  const pub = toPublicProfile(profile, b);
  return {
    profile: edition === "full" ? pub : { ...pub, errors: withEditionMessages(pub.errors, edition) }, chart: series, chartSource: source, holders: holderRows(b, profile),
    meta: {
      mode: b.fixture ? "fixture" : "live", fixtureCase: b.fixture, servedFromCache: served, stale, upstreamDown: upstreamDown(b),
      completeness: completenessOf(b.fetch_meta?.components), ...(components ? { components } : {}),
      ...(edition === "full" ? {} : { edition }),
    },
  };
}

export async function getProfileView(mint: string): Promise<ProfileView> {
  if (dataMode() === "fixture") {
    const fb = fixtureBundle(mint);
    if (!fb) throw new Error("unknown fixture mint");
    const stale = fixtureStale(fb); // M1.5 WS5: only the stale_snapshot fixture, served like the live stale case below
    return build(fb, stale !== null, stale);
  }
  const key = cacheKey("bundle", mint);
  const fresh = getFresh<Bundle>(key);
  if (fresh) return build(fresh, true, null);
  const neg = negative.get(key);
  if (neg && neg.until > Date.now()) throw neg.error;
  if (neg) negative.delete(key);
  return dedupe(key, async () => {
    let b: Bundle;
    try { b = await fetchBundle(mint); } catch (e) {
      if (!(e instanceof UpstreamError && e.retryable)) negative.set(key, { until: Date.now() + NEGATIVE_TTL_S * 1000, error: e });
      throw e;
    }
    if (upstreamDown(b)) {
      // Never silently reuse expired data: an older bundle is returned only with an explicit stale flag.
      const st = getStale<Bundle>(key);
      if (st) return build(st.value, true, { ageS: st.ageS });
      return build(b, false, null);
    }
    put(key, b, bundleTtlSeconds(b));
    const dir = process.env.NEXUS_SAVE_BUNDLES_DIR; // local parity checks only (git-ignored)
    if (dir) {
      mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
      writeFileSync(/*turbopackIgnore: true*/ path.join(dir, `${mint}.bundle.json`), JSON.stringify(b));
      writeFileSync(/*turbopackIgnore: true*/ path.join(dir, `${mint}.profile.json`), JSON.stringify(computeProfile(b)));
    }
    return build(b, false, null);
  });
}
