import "server-only";
import { isSolanaAddress } from "@/lib/core/base58";
import { budget, BudgetExceededError } from "./budget";
import { cacheKey, dedupe, getFresh, put } from "./cache";
import { assertTlsVerification, loadApiKey, redact } from "./credentials";
import { AUTH_COOLDOWN_S, checkCooldowns, IN_REQUEST_RETRY_LIMIT_S, parseRetryAfter, setCooldown } from "./cooldown";
import { isExcludedEndpoint } from "@/lib/core/edition";
import { currentEdition } from "./edition";
import { UpstreamError } from "./errors";

/**
 * CoinGecko Pro API client. Fixed host; ONLY the endpoint templates below can be requested.
 * Users never supply URLs: they supply a validated Solana address that fills a template.
 */
export const CG_BASE = "https://pro-api.coingecko.com/api/v3";
const CG_HOST = "pro-api.coingecko.com";

type Args = { address?: string; addresses?: string[] };
interface Template { path: (a: Args) => string; query?: Record<string, string>; ttl: number }

export const ENDPOINTS = {
  token: { path: (a) => `/onchain/networks/solana/tokens/${a.address}`, ttl: 600 },
  info: { path: (a) => `/onchain/networks/solana/tokens/${a.address}/info`, ttl: 3600 },
  pools: { path: (a) => `/onchain/networks/solana/tokens/${a.address}/pools`, query: { page: "1", include: "dex" }, ttl: 600 },
  pools_multi: { path: (a) => `/onchain/networks/solana/pools/multi/${(a.addresses ?? []).join(",")}`, query: { include_composition: "true" }, ttl: 600 },
  top_holders: { path: (a) => `/onchain/networks/solana/tokens/${a.address}/top_holders`, query: { holders: "40" }, ttl: 1800 },
  ohlcv_day: { path: (a) => `/onchain/networks/solana/tokens/${a.address}/ohlcv/day`, query: { aggregate: "1", limit: "90", currency: "usd" }, ttl: 3600 },
  ohlcv_hour: { path: (a) => `/onchain/networks/solana/tokens/${a.address}/ohlcv/hour`, query: { aggregate: "1", limit: "168", currency: "usd" }, ttl: 1800 },
  pool_ohlcv_day: { path: (a) => `/onchain/networks/solana/pools/${a.address}/ohlcv/day`, query: { limit: "90", currency: "usd" }, ttl: 3600 },
} satisfies Record<string, Template>;
export type EndpointName = keyof typeof ENDPOINTS;

export interface CgResult { endpoint: string; status: number; fetched_at: string; data: unknown; from_cache: boolean }

export interface CgOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  maxRetries?: number;
  useCache?: boolean;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function validateArgs(name: EndpointName, a: Args) {
  if (name === "pools_multi") {
    if (!a.addresses?.length || a.addresses.length > 50 || !a.addresses.every(isSolanaAddress))
      throw new UpstreamError("coingecko", 400, name, "invalid pool address list");
  } else if (!isSolanaAddress(a.address)) {
    throw new UpstreamError("coingecko", 400, name, "invalid Solana address");
  }
}

export async function cgGet(name: EndpointName, args: Args, opts: CgOptions = {}): Promise<CgResult> {
  const tpl: Template = ENDPOINTS[name];
  validateArgs(name, args);
  // Edition guard: refused locally, BEFORE the cache and any network request (no ledger entry, no cooldown).
  if (isExcludedEndpoint(currentEdition(), name)) throw new UpstreamError("coingecko", 403, name, "endpoint not included in the configured edition");
  const path = tpl.path(args);
  const query = new URLSearchParams(Object.entries(tpl.query ?? {}).sort()).toString();
  const endpoint = path + (query ? `?${query}` : "");
  const key = cacheKey("cg", endpoint);
  const useCache = opts.useCache ?? true;
  if (useCache) {
    const hit = getFresh<CgResult>(key);
    if (hit) return { ...hit, from_cache: true };
  }
  return dedupe(key, async () => {
    checkCooldowns("coingecko", name); // S3: before key/TLS checks, budget, request log and any request
    const apiKey = loadApiKey();
    if (!apiKey) throw new UpstreamError("coingecko", "no-key", name, "CoinGecko API key not configured on the server");
    try { assertTlsVerification(); } catch (e) { throw new UpstreamError("coingecko", "config", name, (e as Error).message); }
    const url = new URL(CG_BASE + endpoint);
    if (url.protocol !== "https:" || url.hostname !== CG_HOST) throw new UpstreamError("coingecko", 400, name, "host not allowed");
    const doFetch = opts.fetchImpl ?? fetch;
    const sleep = opts.sleep ?? defaultSleep;
    const maxRetries = opts.maxRetries ?? 2;
    let last: UpstreamError | null = null;
    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      // D-1: re-check before every attempt (incl. retries), BEFORE budget use and the request-ledger entry, so a request
      // waiting to retry while a concurrent request set a cooldown never reaches upstream.
      checkCooldowns("coingecko", name);
      try { budget.check(); } catch (e) {
        if (e instanceof BudgetExceededError) throw new UpstreamError("coingecko", "budget", name, e.message);
        throw e;
      }
      let res: Response;
      try {
        res = await doFetch(url, {
          method: "GET",
          headers: { accept: "application/json", "x-cg-pro-api-key": apiKey.reveal() },
          signal: AbortSignal.timeout(opts.timeoutMs ?? (name === "pools_multi" ? 30_000 : 20_000)),
          cache: "no-store",
          redirect: "error",
        });
      } catch (e) {
        const timeout = (e as Error)?.name === "TimeoutError";
        budget.record(endpoint, timeout ? "timeout" : "network_error", attempt);
        last = new UpstreamError("coingecko", timeout ? "timeout" : "network", name, timeout ? "upstream timeout" : "network error");
        if (attempt <= maxRetries) { await sleep(1000 * 2 ** (attempt - 1)); continue; }
        throw last;
      }
      budget.record(endpoint, res.status, attempt);
      if (res.ok) {
        let data: unknown;
        try {
          data = await res.json(); // the timeout signal also covers body streaming
        } catch (e) {
          const timeout = ["TimeoutError", "AbortError"].includes((e as Error)?.name);
          last = new UpstreamError("coingecko", timeout ? "timeout" : 502, name, timeout ? "response body timed out" : "invalid JSON body");
          if (attempt <= maxRetries) { await sleep(1000 * 2 ** (attempt - 1)); continue; }
          throw last;
        }
        const out: CgResult = { endpoint, status: res.status, fetched_at: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"), data, from_cache: false };
        if (useCache) put(key, out, tpl.ttl);
        return out;
      }
      let msg = `HTTP ${res.status}`;
      try {
        const body = await res.json();
        const em = body?.status?.error_message ?? body?.error ?? body?.errors?.[0]?.title;
        if (em) msg += `: ${redact(String(em)).slice(0, 120)}`;
      } catch { /* non-JSON body */ }
      last = new UpstreamError("coingecko", res.status === 429 ? 429 : res.status, name, msg);
      if (res.status === 401 || res.status === 403) {
        // auth-config: cool down THIS endpoint only; Retry-After is ignored for these statuses (S3).
        setCooldown(`coingecko:${name}`, AUTH_COOLDOWN_S, res.status, "coingecko");
        throw last;
      }
      if (res.status === 429 || res.status === 408 || res.status >= 500) {
        const ra = parseRetryAfter(res.headers.get("retry-after"));
        if (ra !== null && ra >= IN_REQUEST_RETRY_LIMIT_S) {
          setCooldown("coingecko", ra, last.status, "coingecko"); // the whole upstream; classification unchanged
          last.retryAfterS = ra;
          throw last;
        }
        if (attempt <= maxRetries) { await sleep(ra !== null ? ra * 1000 : 1000 * 2 ** (attempt - 1)); continue; }
      }
      throw last;
    }
    throw last ?? new UpstreamError("coingecko", "network", name, "unknown error");
  });
}
