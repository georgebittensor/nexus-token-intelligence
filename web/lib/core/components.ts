/**
 * M1.5 component model (pure; shared by server, fixtures and the public boundary).
 * Failure causes (S2). The component registry, required matrix and completeness (S4) are added below in WS2 step 4.
 */

import { isSolanaAddress } from "./base58";
import { AMM_PROGRAMS, arr, byRank, HARD_QUOTES, KNOWN_POOL_OWNERS, num, obj, own, text, ts, volReturns } from "./engine";
import type { Bundle } from "./types";

/** Why an upstream call failed. Only "rate-limited" and "transient" are worth retrying soon. */
export type FailureCause = "rate-limited" | "transient" | "not-found" | "invalid-request" | "auth-config" | "budget";
export const FAILURE_CAUSES: readonly FailureCause[] = ["rate-limited", "transient", "not-found", "invalid-request", "auth-config", "budget"];

/**
 * Classify an upstream status (S2). A Retry-After header never changes this classification.
 * 429 / "rate-limited": rate-limited · 408, 5xx, network, timeout: transient · 404: not-found ·
 * 401, 403, missing key, configuration (e.g. TLS verification disabled): auth-config · own budget: budget · other 4xx: invalid-request.
 */
export function causeOf(status: unknown): FailureCause {
  if (status === 429 || status === "rate-limited") return "rate-limited";
  if (status === 408 || status === "network" || status === "timeout" || (typeof status === "number" && status >= 500)) return "transient";
  if (status === 404) return "not-found";
  if (status === 401 || status === 403 || status === "no-key" || status === "config") return "auth-config";
  if (status === "budget") return "budget";
  return "invalid-request";
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* S4 component registry (pure).                                                                                        */
/* ------------------------------------------------------------------------------------------------------------------ */

/** Fixed component ids, in the fixed public order. */
export const COMPONENT_IDS = [
  "cg:token", "cg:info", "cg:pools", "cg:pools_multi", "cg:top_holders", "cg:ohlcv_day", "cg:pool_ohlcv_day", "cg:ohlcv_hour",
  "rpc:mint", "rpc:epoch", "rpc:pools", "rpc:holder_owner_programs", "rpc:holders",
] as const;
export type RegistryComponentId = (typeof COMPONENT_IDS)[number];
/** "other" exists ONLY in public errors (legacy keys that map to no component); never in a registry. */
export type PublicErrorComponentId = RegistryComponentId | "other";
export const COMPONENT_STATES = ["ok", "partial", "unavailable", "malformed", "failed_internal", "skipped"] as const;
export type ComponentState = (typeof COMPONENT_STATES)[number];
export const DETAIL_CODES = [
  "invalid_address", "rpc_error", "malformed_account", "pool_undecodable", "vault_balance_malformed", "display_amount_differs",
  "required_component_skipped", "no_state_recorded", "internal_error", "not_needed", "dependency_unavailable",
  "extensions_undetermined", "no_mint_account",
] as const;
export type DetailCode = (typeof DETAIL_CODES)[number];
export const COUNT_NAMES = ["ok", "total", "verified", "unverified", "invalid_address", "rpc_error", "malformed_account"] as const;
export type CountName = (typeof COUNT_NAMES)[number];
export interface ComponentEntry {
  state: ComponentState;
  cause?: FailureCause;
  required: boolean;
  detail?: DetailCode;
  counts?: Partial<Record<CountName, number>>;
}
export type Registry = Partial<Record<RegistryComponentId, ComponentEntry>>;
export type Completeness = "complete" | "incomplete" | "unknown";

export const ALWAYS_REQUIRED: readonly RegistryComponentId[] = ["cg:token", "cg:info", "cg:pools", "cg:top_holders", "cg:ohlcv_day", "rpc:mint"];
const POOL_DEPENDENTS: readonly RegistryComponentId[] = ["cg:pools_multi", "rpc:pools", "cg:pool_ohlcv_day", "cg:ohlcv_hour"];
const HOLDER_DEPENDENTS: readonly RegistryComponentId[] = ["rpc:holder_owner_programs", "rpc:holders"];

export const isComponentId = (x: unknown): x is RegistryComponentId => typeof x === "string" && (COMPONENT_IDS as readonly string[]).includes(x);
const isState = (x: unknown): x is ComponentState => typeof x === "string" && (COMPONENT_STATES as readonly string[]).includes(x);
const isCause = (x: unknown): x is FailureCause => typeof x === "string" && (FAILURE_CAUSES as readonly string[]).includes(x);
const isDetail = (x: unknown): x is DetailCode => typeof x === "string" && (DETAIL_CODES as readonly string[]).includes(x);
const isRecord = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

/** Only allow-listed count names with non-negative safe integers. */
export function cleanCounts(x: unknown): Partial<Record<CountName, number>> | undefined {
  if (!isRecord(x)) return undefined;
  const out: Partial<Record<CountName, number>> = {};
  for (const n of COUNT_NAMES) { const v = x[n]; if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) out[n] = v; }
  return Object.keys(out).length ? out : undefined;
}

/** "usable": ok/partial with at least one valid item · "empty": ok with no items · "unusable": anything else. */
export type CollectionUse = "usable" | "empty" | "unusable";
export interface Applicability {
  pools: CollectionUse;
  holders: CollectionUse;
  /** valid holder addresses among the owner-program candidates (top 20 by rank) */
  programCandidates: number;
  /** holders in the engine's ex-pool top-10 selection (valid address or not) */
  selectedHolders: number;
  mintFee: "present" | "absent" | "undetermined";
  dailyReturns: number;
  poolReturns: number;
  eligiblePool: boolean;
}

/** S4.2 required matrix (authoritative). D1-A for the hourly fallback; D2-A for rpc:epoch. */
export function requiredComponents(a: Applicability): Set<RegistryComponentId> {
  const r = new Set<RegistryComponentId>(ALWAYS_REQUIRED);
  if (a.mintFee !== "absent") r.add("rpc:epoch");
  if (a.pools === "usable") {
    r.add("cg:pools_multi"); r.add("rpc:pools");
    if (a.dailyReturns < 20 && a.eligiblePool) r.add("cg:pool_ohlcv_day");
    if (Math.max(a.dailyReturns, a.poolReturns) < 7) r.add("cg:ohlcv_hour");
  }
  if (a.holders === "usable") {
    if (a.programCandidates >= 1) r.add("rpc:holder_owner_programs");
    if (a.selectedHolders >= 1) r.add("rpc:holders");
  }
  return r;
}

/** Entry for a component that was NOT attempted: not_needed (valid input, nothing to do) or dependency_unavailable. */
export function skippedEntryFor(id: RegistryComponentId, a: Applicability): ComponentEntry {
  const unusable = (POOL_DEPENDENTS.includes(id) && a.pools === "unusable") || (HOLDER_DEPENDENTS.includes(id) && a.holders === "unusable");
  return { state: "skipped", required: false, detail: unusable ? "dependency_unavailable" : "not_needed" };
}

/**
 * S4.3: normalise states, compute `required` from the matrix (overriding stored flags), insert missing required
 * components as failed_internal (no_state_recorded), turn a required "skipped" into failed_internal, drop unknown ids.
 * Output keys follow COMPONENT_IDS order.
 */
export function finalizeComponents(reg: Record<string, unknown>, a: Applicability): Registry {
  const required = requiredComponents(a);
  const out: Registry = {};
  for (const id of COMPONENT_IDS) {
    const raw = isRecord(reg) ? reg[id] : undefined;
    const req = required.has(id);
    if (!isRecord(raw)) {
      if (req) out[id] = { state: "failed_internal", required: true, detail: "no_state_recorded" };
      continue;
    }
    let e: ComponentEntry;
    if (!isState(raw.state)) e = { state: "failed_internal", required: req, detail: "no_state_recorded" };
    else {
      e = { state: raw.state, required: req };
      if (isCause(raw.cause)) e.cause = raw.cause;
      if (isDetail(raw.detail)) e.detail = raw.detail;
      const c = cleanCounts(raw.counts);
      if (c) e.counts = c;
    }
    if (e.state === "skipped" && req) e = { state: "failed_internal", required: true, detail: "required_component_skipped" };
    out[id] = e;
  }
  return out;
}

/** complete only when every always-required component is present and every required component is ok; no registry: unknown. */
export function completenessOf(reg: unknown): Completeness {
  if (!isRecord(reg)) return "unknown";
  for (const id of ALWAYS_REQUIRED) if (!isRecord(reg[id])) return "incomplete";
  for (const id of COMPONENT_IDS) {
    const e = reg[id];
    if (isRecord(e) && e.required === true && e.state !== "ok") return "incomplete";
  }
  return "complete";
}

const CAUSE_PRECEDENCE: readonly FailureCause[] = ["rate-limited", "transient", "auth-config", "budget", "invalid-request", "not-found"];
/** The cause recorded for a component with several failures (retryable causes first, so the short cache applies). */
export function pickCause(causes: (FailureCause | undefined)[]): FailureCause | undefined {
  return CAUSE_PRECEDENCE.find((c) => causes.includes(c));
}

/** State of a many-item component. Malformed or invalid items never set a cause. */
export function itemsState(x: { ok: number; failedCauses: FailureCause[]; invalid: number }): { state: ComponentState; cause?: FailureCause } {
  const notOk = x.failedCauses.length + x.invalid;
  const cause = pickCause(x.failedCauses);
  if (x.ok > 0 && notOk > 0) return cause ? { state: "partial", cause } : { state: "partial" };
  if (x.ok > 0 || notOk === 0) return { state: "ok" };
  if (x.failedCauses.length > 0) return cause ? { state: "unavailable", cause } : { state: "unavailable" };
  return { state: "malformed" };
}

/* --------------------------- shared data rules (used by fetchBundle, fixtures and applicability) ------------------ */
export const validPoolAddress = (a: unknown): a is string => typeof a === "string" && isSolanaAddress(a);
/** Pool entries of a CoinGecko pools response (objects only). */
export const poolEntries = (b: Bundle): Record<string, unknown>[] => arr(obj(b.cg.pools?.data).data).filter(isRecord);
export const poolAddressOf = (p: unknown) => text(obj(obj(p).attributes).address);
/** Holder records ranked exactly like the engine (byRank). */
export const rankedHolderRecords = (b: Bundle): Record<string, unknown>[] =>
  arr(obj(obj(obj(b.cg.top_holders?.data).data).attributes).holders).filter(isRecord).sort((x, y) => byRank(x) - byRank(y));
export const PROGRAM_CHECK_N = 20, BALANCE_CHECK_N = 10;

/** The engine's ex-pool top-10 selection (same rules as top10_holder_share), given known pool addresses and owner programs. */
export function selectBalanceHolders(ranked: Record<string, unknown>[], poolAddrs: Set<string>, programs: Record<string, unknown> | null) {
  const isPool = (a: string) => poolAddrs.has(a) || own(KNOWN_POOL_OWNERS, a) !== undefined || (!!programs && own(AMM_PROGRAMS, own(programs, a)) !== undefined);
  return ranked.filter((h) => { const a = text(h.address); return a === null || !isPool(a); }).slice(0, BALANCE_CHECK_N);
}

/** Largest plausible hard-quote pool with a valid address, for the pool OHLCV fallback (M1 rule, I1 address check). */
export function eligibleFallbackPool(b: Bundle): Record<string, unknown> | null {
  const mint = b.mint;
  const fdv = Number(obj(obj(obj(b.cg.token?.data).data).attributes).fdv_usd);
  const idOf = (r: unknown) => String(obj(obj(r).data).id ?? "").split("_").slice(1).join("_");
  const cands = poolEntries(b).filter((p) => {
    const at = obj(p.attributes), rel = obj(p.relationships);
    const tvl = Number(at.reserve_in_usd);
    const base = idOf(rel.base_token), quote = idOf(rel.quote_token);
    const counter = base === mint ? quote : quote === mint ? base : null;
    return validPoolAddress(at.address) && Number.isFinite(tvl) && tvl > 0 && counter !== null && own(HARD_QUOTES, counter) !== undefined
      && !(Number.isFinite(fdv) && fdv > 0 && tvl > 2 * fdv);
  });
  return cands.sort((x, y) => Number(obj(y.attributes).reserve_in_usd) - Number(obj(x.attributes).reserve_in_usd))[0] ?? null;
}

const usability = (e: ComponentEntry | undefined, items: number): CollectionUse =>
  !e || !(e.state === "ok" || e.state === "partial") ? "unusable" : items > 0 ? "usable" : e.state === "ok" ? "empty" : "unusable";

/** Mint fee configuration as far as the mint read positively establishes it (D2). */
export function mintFeeConfig(mintRecord: unknown, mintState: ComponentEntry | undefined): Applicability["mintFee"] {
  if (!mintState || !(mintState.state === "ok" || mintState.state === "partial")) return "undetermined";
  const m = obj(mintRecord);
  if (m.exists === false || m.is_token_mint !== true) return "absent";
  const ext = m.extensions;
  if (!Array.isArray(ext)) return "undetermined";
  if (ext.some((e) => isRecord(e) && e.extension === "transferFeeConfig")) return "present";
  if (ext.some((e) => !isRecord(e))) return "undetermined";
  return "absent";
}

/** Applicability inputs computed from the assembled bundle and the recorded component states. */
export function applicabilityFrom(b: Bundle, reg: Record<string, unknown>, nowS?: number): Applicability {
  const r = reg as Record<string, ComponentEntry | undefined>;
  const now = nowS ?? ts(b.assembled_at) ?? Date.now() / 1000;
  const validPools = poolEntries(b).map(poolAddressOf).filter(validPoolAddress);
  const ranked = rankedHolderRecords(b);
  const programs = isRecord(b.rpc?.holder_owner_programs) ? (b.rpc.holder_owner_programs as Record<string, unknown>) : null;
  const rows = (name: string) => arr(obj(obj(obj(b.cg[name]?.data).data).attributes).ohlcv_list);
  return {
    pools: usability(r["cg:pools"], validPools.length),
    holders: usability(r["cg:top_holders"], ranked.length),
    programCandidates: ranked.map((h) => text(h.address)).filter(validPoolAddress).slice(0, PROGRAM_CHECK_N).length,
    selectedHolders: selectBalanceHolders(ranked, new Set(validPools), programs).length,
    mintFee: mintFeeConfig(b.rpc?.mint, r["rpc:mint"]),
    dailyReturns: volReturns(rows("ohlcv_day"), now, 86400).rets.length,
    poolReturns: volReturns(rows("pool_ohlcv_day"), now, 86400).rets.length,
    eligiblePool: eligibleFallbackPool(b) !== null,
  };
}

/** S4.1 state of a successful CoinGecko response, from its shape. */
export function cgPayloadEntry(name: string, data: unknown): Omit<ComponentEntry, "required"> {
  const collection = (list: unknown, valid: (x: unknown) => boolean, invalidCount?: CountName): Omit<ComponentEntry, "required"> => {
    if (!Array.isArray(list)) return { state: "malformed" };
    const total = list.length, ok = list.filter(valid).length, bad = total - ok;
    const counts: Partial<Record<CountName, number>> = { total, ok };
    if (bad && invalidCount) counts[invalidCount] = bad;
    if (total === 0 || bad === 0) return { state: "ok", counts };
    if (ok > 0) return { state: "partial", counts };
    return invalidCount ? { state: "malformed", detail: invalidCount as DetailCode, counts } : { state: "malformed", counts };
  };
  const d = obj(data);
  switch (name) {
    case "pools": return collection(d.data, (p) => isRecord(p) && validPoolAddress(obj(p.attributes).address), "invalid_address");
    case "pools_multi": return collection(d.data, (p) => isRecord(p) && isRecord(p.attributes));
    case "top_holders": return collection(obj(obj(d.data).attributes).holders, isRecord);
    case "ohlcv_day": case "pool_ohlcv_day": case "ohlcv_hour":
      return collection(obj(obj(d.data).attributes).ohlcv_list, (r) => Array.isArray(r) && r.length >= 5 && num(r[0]) !== null && num(r[4]) !== null);
    default: return isRecord(data) ? { state: "ok" } : { state: "malformed" };
  }
}
