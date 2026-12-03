import "server-only";
import { isSolanaAddress } from "@/lib/core/base58";
import { cacheKey, dedupe, getFresh, put } from "./cache";
import { AUTH_COOLDOWN_S, checkCooldowns, IN_REQUEST_RETRY_LIMIT_S, parseRetryAfter, setCooldown } from "./cooldown";
import { assertTlsVerification } from "./credentials";
import { UpstreamError } from "./errors";

/**
 * Read-only Solana JSON-RPC client. Only allow-listed methods; the endpoint comes from operator
 * configuration (SOLANA_RPC_URL, https only), never from users. Rate limits (429) degrade
 * gracefully: callers record the component as unavailable and the profile still renders.
 */
const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";
const METHODS = new Set(["getAccountInfo", "getMultipleAccounts", "getTokenAccountsByOwner", "getEpochInfo"]);

export interface RpcOptions { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; timeoutMs?: number; retries?: number; ttlS?: number }
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let nextSlot = 0;
let active = 0;
const MAX_CONCURRENT = 4;
/**
 * Start-rate limiter for the free public endpoint: call starts are spaced >= minGapMs apart
 * (≈8 req/s, below the documented public limits) and at most MAX_CONCURRENT run at once.
 */
async function paced<T>(fn: () => Promise<T>, minGapMs = Number(process.env.NEXUS_RPC_MIN_GAP_MS || 120)): Promise<T> {
  const now = Date.now();
  const slot = Math.max(now, nextSlot);
  nextSlot = slot + minGapMs;
  if (slot > now) await defaultSleep(slot - now);
  while (active >= MAX_CONCURRENT) await defaultSleep(25);
  active++;
  try { return await fn(); } finally { active--; }
}

/** Rate-limiter state (tests: a call rejected by a cooldown must not take a slot). */
export function rpcLimiterState() { return { nextSlot, active }; }

/**
 * JSON.parse reviver (M1.5 B1): integers outside the JavaScript safe range are kept as their exact decimal TEXT, so
 * full-width u64 values (e.g. a Token-2022 maximumFee of 18446744073709551615, or rentEpoch) are never rounded.
 * Fails closed: if the runtime does not pass the source text, such integers become null (treated as malformed
 * downstream, never rounded). Decimals and safe integers are returned unchanged.
 */
export function losslessReviver(_key: string, value: unknown, context?: { source?: string }): unknown {
  if (typeof value !== "number" || Number.isSafeInteger(value)) return value;
  const src = context?.source;
  if (src === undefined) return Number.isInteger(value) || !Number.isFinite(value) ? null : value;
  return /^-?[0-9]+$/.test(src) ? src : value;
}

/** True when this runtime passes source text to JSON.parse revivers (Node >= 21; verified on 22.23.5). */
export function losslessJsonSupported(): boolean {
  try {
    return (JSON.parse("[9007199254740993]", losslessReviver) as unknown[])[0] === "9007199254740993";
  } catch {
    return false;
  }
}
if (!losslessJsonSupported())
  console.warn("solana-rpc: exact JSON integer parsing unavailable; integers beyond 2^53 are treated as malformed (fail closed)");

export function rpcUrl(env: NodeJS.ProcessEnv = process.env): URL {
  const u = new URL(env.SOLANA_RPC_URL || DEFAULT_RPC);
  if (u.protocol !== "https:") throw new Error("SOLANA_RPC_URL must use https");
  return u;
}

export async function rpc<T = unknown>(method: string, params: unknown[], opts: RpcOptions = {}): Promise<{ result: T; fetched_at: string }> {
  if (!METHODS.has(method)) throw new UpstreamError("solana-rpc", 400, method, "method not allowed");
  const key = cacheKey("rpc", [method, params]);
  const ttl = opts.ttlS ?? 60;
  const hit = ttl > 0 ? getFresh<{ result: T; fetched_at: string }>(key) : null;
  if (hit) return hit;
  return dedupe(key, async () => {
    checkCooldowns("solana-rpc", method); // S3: before any rate-limiter slot or request
    return paced(async () => {
    try { assertTlsVerification(); } catch (e) { throw new UpstreamError("solana-rpc", "config", method, (e as Error).message); }
    const url = rpcUrl();
    const doFetch = opts.fetchImpl ?? fetch;
    const sleep = opts.sleep ?? defaultSleep;
    const retries = opts.retries ?? 1;
    let last: UpstreamError | null = null;
    for (let attempt = 1; attempt <= retries + 1; attempt++) {
      // D-1: re-check after the pacing wait and before every retry, so a request queued or waiting while a concurrent
      // request set a cooldown never reaches upstream.
      checkCooldowns("solana-rpc", method);
      let res: Response;
      try {
        res = await doFetch(url, {
          method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", redirect: "error",
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(opts.timeoutMs ?? 12_000),
        });
      } catch (e) {
        const timeout = (e as Error)?.name === "TimeoutError";
        last = new UpstreamError("solana-rpc", timeout ? "timeout" : "network", method, timeout ? "RPC timeout" : "RPC network error");
        if (attempt <= retries) { await sleep(800 * attempt); continue; }
        throw last;
      }
      if (res.status === 429 || res.status === 408 || res.status >= 500) {
        last = new UpstreamError("solana-rpc", res.status === 429 ? "rate-limited" : res.status, method, `RPC HTTP ${res.status}`);
        const ra = parseRetryAfter(res.headers.get("retry-after"));
        if (ra !== null && ra >= IN_REQUEST_RETRY_LIMIT_S) {
          setCooldown("solana-rpc", ra, last.status, "solana-rpc");
          last.retryAfterS = ra;
          throw last;
        }
        if (attempt <= retries) { await sleep(ra !== null ? ra * 1000 : 1500 * attempt); continue; }
        throw last;
      }
      // F-A: classify any other non-OK status BEFORE reading the body (an HTML/text 401 must never look like invalid JSON).
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) setCooldown(`solana-rpc:${method}`, AUTH_COOLDOWN_S, res.status, "solana-rpc");
        throw new UpstreamError("solana-rpc", res.status, method, `RPC HTTP ${res.status}`);
      }
      let body: { result?: unknown; error?: { code?: number; message?: string } } | null = null;
      try { body = JSON.parse(await res.text(), losslessReviver); } catch (e) {
        const timeout = ["TimeoutError", "AbortError"].includes((e as Error)?.name);
        last = new UpstreamError("solana-rpc", timeout ? "timeout" : 502, method, timeout ? "RPC body timed out" : "invalid RPC JSON");
        if (attempt <= retries) { await sleep(800 * attempt); continue; }
        throw last;
      }
      if (!body) throw new UpstreamError("solana-rpc", res.status, method, `RPC HTTP ${res.status}`);
      if (body.error) {
        const code = body.error.code;
        throw new UpstreamError("solana-rpc", code === 429 ? "rate-limited" : 400, method, `RPC error: ${String(body.error.message).slice(0, 120)}`);
      }
      const out = { result: body.result as T, fetched_at: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00") };
      if (ttl > 0) put(key, out, ttl);
      return out;
    }
    throw last ?? new UpstreamError("solana-rpc", "network", method, "unknown RPC error");
    });
  });
}

export function assertAddresses(xs: string[]) {
  if (!xs.every(isSolanaAddress)) throw new UpstreamError("solana-rpc", 400, "address", "invalid address");
}
