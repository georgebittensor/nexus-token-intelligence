/**
 * M1.5 WS2 regression tests: failure causes (S2), Retry-After and cooldowns (S3), Solana status-before-body (F-A).
 * Written first and run RED against the WS1 code. All upstreams are faked (no network); data is SYNTHETIC.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cgGet } from "@/lib/server/coingecko";
import { clearMemory } from "@/lib/server/cache";
import { resetKeyCacheForTests } from "@/lib/server/credentials";
import { UpstreamError } from "@/lib/server/errors";
import { rpc } from "@/lib/server/solana";

const KEY = "unit-test-key-0123456789abcdef"; // fake key: never a real credential
const MINT = "Db9nfL9jn693nQYyfFLowxUUwgguPAUQdTrRBtAYqX4t"; // synthetic
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const text = (status: number, body: string, type = "text/plain") => new Response(body, { status, headers: { "content-type": type } });
const noSleep = async () => {};
const cooldown = () => import("@/lib/server/cooldown");
const asFetch = (f: unknown) => f as typeof fetch;

beforeEach(async () => {
  process.env.COINGECKO_API_KEY = KEY;
  for (const k of ["NEXUS_CG_LEDGER", "NODE_TLS_REJECT_UNAUTHORIZED", "SOLANA_RPC_URL"]) delete process.env[k];
  resetKeyCacheForTests();
  clearMemory();
  (await cooldown().catch(() => null))?.resetCooldowns();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("S2 failure causes", () => {
  it.each([
    [400, "invalid-request"], [401, "auth-config"], [403, "auth-config"], [404, "not-found"], [405, "invalid-request"], [408, "transient"],
    [410, "invalid-request"], [422, "invalid-request"], [429, "rate-limited"], [500, "transient"], [502, "transient"], [503, "transient"],
    ["rate-limited", "rate-limited"], ["no-key", "auth-config"], ["config", "auth-config"], ["budget", "budget"], ["network", "transient"], ["timeout", "transient"],
  ] as const)("status %s is classified as %s; retryable only for rate-limited and transient", (status, cause) => {
    const e = new UpstreamError("coingecko", status as never, "token", "x") as UpstreamError & { failureCause?: string };
    expect(e.failureCause).toBe(cause);
    expect(e.retryable).toBe(cause === "rate-limited" || cause === "transient");
  });
});

describe("S3 Retry-After parsing", () => {
  it("accepts delta-seconds and IMF-fixdate HTTP dates; a past date is 0; invalid values are no header; capped at 3600", async () => {
    const { parseRetryAfter } = await cooldown();
    const now = Date.UTC(2026, 11, 2, 12, 0, 0);
    const date = (s: number) => new Date(now + s * 1000).toUTCString();
    expect([parseRetryAfter("2", now), parseRetryAfter("120", now), parseRetryAfter("0", now), parseRetryAfter("99999", now)]).toEqual([2, 120, 0, 3600]);
    expect([parseRetryAfter(date(120), now), parseRetryAfter(date(-300), now)]).toEqual([120, 0]);
    for (const bad of ["2.5", "-1", "abc", "", "2026-12-02T12:02:00Z", "120 seconds", null]) expect(parseRetryAfter(bad, now), String(bad)).toBeNull();
  });
});

describe("S3 cooldown record", () => {
  it("stores {until, status, cause, source}; a later expiry replaces the WHOLE record; an earlier one never shortens it", async () => {
    const { setCooldown, getCooldown } = await cooldown();
    const t = Date.UTC(2026, 11, 2, 12, 0, 0);
    setCooldown("coingecko", 120, 429, "coingecko", t);
    expect(getCooldown("coingecko", t)).toEqual({ until: t + 120_000, status: 429, cause: "rate-limited", source: "coingecko" });
    setCooldown("coingecko", 300, 503, "coingecko", t);
    expect(getCooldown("coingecko", t)).toEqual({ until: t + 300_000, status: 503, cause: "transient", source: "coingecko" });
    setCooldown("coingecko", 10, 429, "coingecko", t);
    expect(getCooldown("coingecko", t)?.status).toBe(503);
    setCooldown("coingecko", 99999, 429, "coingecko", t);
    expect(getCooldown("coingecko", t)?.until).toBe(t + 3600_000);
    expect(getCooldown("coingecko", t + 3600_001)).toBeNull();
  });

  it("rejects keys outside the sanitised pattern and a source that differs from the key prefix", async () => {
    const { setCooldown, COOLDOWN_KEY_RE } = await cooldown();
    expect(() => setCooldown("coingecko", 10, 429, "solana-rpc")).toThrow();
    for (const k of ["coingecko:/onchain/x", "solana-rpc:getEpochInfo?api-key=S", "https://x", "coingecko:"]) {
      expect(COOLDOWN_KEY_RE.test(k)).toBe(false);
      expect(() => setCooldown(k, 10, 429, "coingecko")).toThrow();
    }
  });
});

describe("S3 CoinGecko client: Retry-After and cooldowns", () => {
  it("429 with Retry-After >= 5 s: no early retry, upstream cooldown, classification kept", async () => {
    const f = vi.fn(async () => json(429, {}, { "retry-after": "120" }));
    const err = await cgGet("token", { address: MINT }, { fetchImpl: asFetch(f), sleep: noSleep, useCache: false }).catch((e) => e);
    expect(f).toHaveBeenCalledTimes(1);
    expect(err).toMatchObject({ status: 429, failureCause: "rate-limited", retryable: true });
    const { getCooldown } = await cooldown();
    expect(getCooldown("coingecko")).toMatchObject({ status: 429, cause: "rate-limited", source: "coingecko" });
  });

  it("503 with Retry-After >= 5 s keeps cause 'transient' (a header never changes the classification)", async () => {
    const f = vi.fn(async () => json(503, {}, { "retry-after": "60" }));
    const err = await cgGet("token", { address: MINT }, { fetchImpl: asFetch(f), sleep: noSleep, useCache: false }).catch((e) => e);
    expect(f).toHaveBeenCalledTimes(1);
    expect(err).toMatchObject({ status: 503, failureCause: "transient" });
    const g = vi.fn(async () => json(200, { data: 1 }));
    const blocked = await cgGet("info", { address: MINT }, { fetchImpl: asFetch(g), sleep: noSleep, useCache: false }).catch((e) => e);
    expect(g).not.toHaveBeenCalled();
    expect(blocked).toMatchObject({ status: 503, failureCause: "transient", retryable: true, message: "upstream cooldown active" });
    expect(blocked.retryAfterS).toBeGreaterThan(0);
  });

  it("408 is retried as transient; 429 without a header keeps the M1 backoff and sets no cooldown", async () => {
    const f = vi.fn().mockResolvedValueOnce(json(408, {})).mockResolvedValue(json(200, { ok: 1 }));
    expect((await cgGet("token", { address: MINT }, { fetchImpl: asFetch(f), sleep: noSleep, useCache: false })).data).toEqual({ ok: 1 });
    expect(f).toHaveBeenCalledTimes(2);
    const g = vi.fn(async () => json(429, {}));
    await cgGet("token", { address: MINT }, { fetchImpl: asFetch(g), sleep: noSleep, useCache: false, maxRetries: 2 }).catch(() => null);
    expect(g).toHaveBeenCalledTimes(3);
    expect((await cooldown()).getCooldown("coingecko")).toBeNull();
  });

  it("401/403 set a 600 s cooldown for THAT endpoint only (Retry-After ignored); other endpoints still request; expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 2, 12, 0, 0));
    const f = vi.fn(async () => json(401, { status: { error_message: "bad key" } }, { "retry-after": "5" }));
    await cgGet("top_holders", { address: MINT }, { fetchImpl: asFetch(f), sleep: noSleep, useCache: false }).catch(() => null);
    const { getCooldown } = await cooldown();
    expect(getCooldown("coingecko:top_holders")).toMatchObject({ status: 401, cause: "auth-config", source: "coingecko" });
    expect(getCooldown("coingecko")).toBeNull();
    const ok = vi.fn(async () => json(200, { data: 1 }));
    await cgGet("token", { address: MINT }, { fetchImpl: asFetch(ok), sleep: noSleep, useCache: false });
    expect(ok).toHaveBeenCalledTimes(1);
    const blocked = await cgGet("top_holders", { address: MINT }, { fetchImpl: asFetch(ok), sleep: noSleep, useCache: false }).catch((e) => e);
    expect(blocked).toMatchObject({ status: 401, failureCause: "auth-config", retryable: false });
    expect(ok).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.UTC(2026, 11, 2, 12, 10, 1)); // 601 s later
    await cgGet("top_holders", { address: MINT }, { fetchImpl: asFetch(ok), sleep: noSleep, useCache: false });
    expect(ok).toHaveBeenCalledTimes(2);
  });

  it("404 with Retry-After: header ignored, no cooldown", async () => {
    const f = vi.fn(async () => json(404, {}, { "retry-after": "120" }));
    await cgGet("token", { address: MINT }, { fetchImpl: asFetch(f), sleep: noSleep, useCache: false }).catch(() => null);
    const { getCooldown } = await cooldown();
    expect([getCooldown("coingecko"), getCooldown("coingecko:token")]).toEqual([null, null]);
  });

  it("during a cooldown: no budget use, no request-log line, no request; a fresh cache hit is still served", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "nx-ledger-"));
    process.env.NEXUS_CG_LEDGER = path.join(dir, "ledger.jsonl");
    writeFileSync(process.env.NEXUS_CG_LEDGER, "");
    const ok = vi.fn(async () => json(200, { data: "cached" }));
    await cgGet("info", { address: MINT }, { fetchImpl: asFetch(ok) }); // cached for later
    const { budget } = await import("@/lib/server/budget");
    const { setCooldown } = await cooldown();
    setCooldown("coingecko", 120, 429, "coingecko");
    const lines = () => readFileSync(process.env.NEXUS_CG_LEDGER!, "utf8").split("\n").filter(Boolean).length;
    const [used0, lines0] = [budget.summary().used, lines()];
    const spy = vi.fn(async () => json(200, { data: 1 }));
    const err = await cgGet("token", { address: MINT }, { fetchImpl: asFetch(spy), sleep: noSleep, useCache: false }).catch((e) => e);
    expect(err).toMatchObject({ status: 429, failureCause: "rate-limited" });
    expect([spy.mock.calls.length, budget.summary().used, lines()]).toEqual([0, used0, lines0]);
    expect((await cgGet("info", { address: MINT }, { fetchImpl: asFetch(spy) })).from_cache).toBe(true);
  });
});

describe("S3 Solana client: Retry-After, cooldowns and status-before-body (F-A)", () => {
  it("429 with Retry-After >= 5 s: upstream cooldown; later calls fail fast without a rate-limiter slot or request", async () => {
    const f = vi.fn(async () => json(429, {}, { "retry-after": "120" }));
    await rpc("getEpochInfo", [], { fetchImpl: asFetch(f), sleep: noSleep, ttlS: 0, retries: 1 }).catch(() => null);
    expect(f).toHaveBeenCalledTimes(1);
    const { getCooldown } = await cooldown();
    expect(getCooldown("solana-rpc")).toMatchObject({ status: "rate-limited", cause: "rate-limited", source: "solana-rpc" });
    const sol = (await import("@/lib/server/solana")) as unknown as { rpcLimiterState: () => unknown };
    const before = sol.rpcLimiterState();
    const g = vi.fn(async () => json(200, { jsonrpc: "2.0", id: 1, result: {} }));
    const err = await rpc("getAccountInfo", [MINT], { fetchImpl: asFetch(g), sleep: noSleep, ttlS: 0 }).catch((e) => e);
    expect(err).toMatchObject({ status: "rate-limited", failureCause: "rate-limited", message: "upstream cooldown active" });
    expect([g.mock.calls.length, sol.rpcLimiterState()]).toEqual([0, before]);
  });

  it.each([
    ["JSON body", () => json(401, { error: "unauthorized" })], ["text body", () => text(401, "Unauthorized")],
    ["HTML body", () => text(401, "<html><body>401</body></html>", "text/html")], ["403 HTML body", () => text(403, "<html>forbidden</html>", "text/html")],
  ])("401/403 with a %s is auth-config: never retried, never 'transient', method cooldown 600 s", async (_, make) => {
    const f = vi.fn(async () => make());
    const err = await rpc("getEpochInfo", [], { fetchImpl: asFetch(f), sleep: noSleep, ttlS: 0, retries: 2 }).catch((e) => e);
    expect(f).toHaveBeenCalledTimes(1);
    expect(err).toMatchObject({ failureCause: "auth-config", retryable: false });
    const { getCooldown } = await cooldown();
    expect(getCooldown("solana-rpc:getEpochInfo")).toMatchObject({ cause: "auth-config", source: "solana-rpc" });
    const ok = vi.fn(async () => json(200, { jsonrpc: "2.0", id: 1, result: { value: null } }));
    await rpc("getAccountInfo", [MINT], { fetchImpl: asFetch(ok), sleep: noSleep, ttlS: 0 });
    expect(ok).toHaveBeenCalledTimes(1); // another method is not cooled down
  });

  it("HTTP 200 with a JSON-RPC error keeps the M1 mapping (429 rate-limited, other codes invalid-request)", async () => {
    const f = vi.fn(async () => json(200, { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "invalid params" } }));
    expect(await rpc("getEpochInfo", [], { fetchImpl: asFetch(f), sleep: noSleep, ttlS: 0 }).catch((e) => e)).toMatchObject({ status: 400, failureCause: "invalid-request" });
  });

  it("an RPC URL containing a credential never leaks into cooldown keys, errors or logs", async () => {
    process.env.SOLANA_RPC_URL = "https://rpc.example.invalid/?api-key=SECRET-SENTINEL-123";
    const logs: string[] = [];
    for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(" ")); });
    const f = vi.fn(async () => text(401, "Unauthorized"));
    const err = await rpc("getEpochInfo", [], { fetchImpl: asFetch(f), sleep: noSleep, ttlS: 0 }).catch((e) => e);
    const { cooldownKeys, COOLDOWN_KEY_RE } = await cooldown();
    const keys = cooldownKeys();
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) expect(COOLDOWN_KEY_RE.test(k), k).toBe(true);
    expect(JSON.stringify([keys, String(err?.message), String(err?.endpoint), logs])).not.toContain("SECRET-SENTINEL-123");
  });

  it("upstream cooldowns are isolated: a CoinGecko cooldown never blocks Solana and vice versa", async () => {
    const { setCooldown } = await cooldown();
    setCooldown("coingecko", 120, 429, "coingecko");
    const r = vi.fn(async () => json(200, { jsonrpc: "2.0", id: 1, result: { epoch: 1 } }));
    await rpc("getEpochInfo", [], { fetchImpl: asFetch(r), sleep: noSleep, ttlS: 0 });
    expect(r).toHaveBeenCalledTimes(1);
    (await cooldown()).resetCooldowns();
    setCooldown("solana-rpc", 120, "rate-limited", "solana-rpc");
    const c = vi.fn(async () => json(200, { data: 1 }));
    await cgGet("token", { address: MINT }, { fetchImpl: asFetch(c), sleep: noSleep, useCache: false });
    expect(c).toHaveBeenCalledTimes(1);
  });
});
