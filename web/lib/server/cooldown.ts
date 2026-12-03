import "server-only";
import { causeOf, type FailureCause } from "@/lib/core/components";
import { UpstreamError, type UpstreamKind, type UpstreamStatus } from "./errors";

/**
 * Upstream cooldowns (M1.5 S3). In memory, per instance.
 * - Retry-After >= IN_REQUEST_RETRY_LIMIT_S on 429 / 408 / 5xx: the whole upstream ("coingecko" or "solana-rpc") cools down.
 * - 401 / 403: only that endpoint ("coingecko:<EndpointName>") or method ("solana-rpc:<method>") cools down, for 600 s.
 * Keys never contain URLs, query strings, addresses or credentials (pattern-checked).
 */
export const COOLDOWN_KEY_RE = /^(coingecko|solana-rpc)(:[a-zA-Z_]+)?$/;
export const MAX_COOLDOWN_S = 3600;
export const AUTH_COOLDOWN_S = 600;
/** Retry within the same request only when Retry-After is BELOW this many seconds. */
export const IN_REQUEST_RETRY_LIMIT_S = 5;

export interface CooldownRecord { until: number; status: UpstreamStatus; cause: FailureCause; source: UpstreamKind }
const store = new Map<string, CooldownRecord>();

const IMF_FIXDATE = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;
/**
 * Retry-After in seconds: delta-seconds (digits only) or an IMF-fixdate HTTP date. A date in the past counts as 0.
 * Anything else (fractions, negatives, other date formats, empty) counts as no header (null). Capped at MAX_COOLDOWN_S.
 */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (/^[0-9]+$/.test(v)) return Math.min(Number(v), MAX_COOLDOWN_S);
  if (IMF_FIXDATE.test(v)) {
    const t = Date.parse(v);
    if (Number.isNaN(t)) return null;
    return Math.min(Math.max(0, Math.ceil((t - now) / 1000)), MAX_COOLDOWN_S);
  }
  return null;
}

function assertKey(key: string, source: UpstreamKind) {
  if (!COOLDOWN_KEY_RE.test(key)) throw new Error("invalid cooldown key");
  if (key.split(":")[0] !== source) throw new Error("cooldown source does not match key");
}

/**
 * Record a cooldown. If a record exists, the event with the LATER expiry wins as a whole record (status, cause and
 * source are never mixed); an earlier expiry leaves the existing record unchanged. Never shortened; capped.
 */
export function setCooldown(key: string, seconds: number, status: UpstreamStatus, source: UpstreamKind, now = Date.now()) {
  assertKey(key, source);
  const s = Math.min(Math.max(0, seconds), MAX_COOLDOWN_S);
  if (!(s > 0)) return;
  const until = now + s * 1000;
  const cur = store.get(key);
  if (cur && cur.until >= until) return;
  store.set(key, { until, status, cause: causeOf(status), source });
}

export function getCooldown(key: string, now = Date.now()): CooldownRecord | null {
  const r = store.get(key);
  if (!r) return null;
  if (r.until <= now) { store.delete(key); return null; }
  return r;
}

/**
 * Throw if the upstream (checked first) or the endpoint/method is cooling down. The error keeps the record's original
 * source, status and cause (so `retryable` is unchanged) and carries the remaining seconds. Called BEFORE any budget use,
 * request-log entry, rate-limiter slot or network request.
 */
export function checkCooldowns(source: UpstreamKind, endpoint: string, now = Date.now()) {
  for (const key of [source, `${source}:${endpoint}`]) {
    if (!COOLDOWN_KEY_RE.test(key)) continue;
    const r = getCooldown(key, now);
    if (!r) continue;
    const e = new UpstreamError(r.source, r.status, endpoint, "upstream cooldown active");
    e.retryAfterS = Math.max(1, Math.ceil((r.until - now) / 1000));
    throw e;
  }
}

export function cooldownKeys(): string[] { return [...store.keys()]; }
export function resetCooldowns() { store.clear(); }
