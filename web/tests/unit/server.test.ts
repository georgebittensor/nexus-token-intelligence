import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cgGet } from "@/lib/server/coingecko";
import { clearMemory, getFresh, getStale, put } from "@/lib/server/cache";
import { ApiKey, loadApiKey, redact, resetKeyCacheForTests } from "@/lib/server/credentials";
import { allow } from "@/lib/server/rateLimit";
import { losslessJsonSupported, losslessReviver, rpc } from "@/lib/server/solana";
import { UpstreamError } from "@/lib/server/errors";

const KEY = "unit-test-key-0123456789abcdef";       // fake key: never a real credential
const MINT = "Db9nfL9jn693nQYyfFLowxUUwgguPAUQdTrRBtAYqX4t"; // synthetic address
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const noSleep = async () => {};

beforeEach(() => {
  process.env.COINGECKO_API_KEY = KEY;
  delete process.env.NEXUS_CG_LEDGER;
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  resetKeyCacheForTests();
  clearMemory();
  return import("@/lib/server/cooldown").then((m) => m.resetCooldowns()).catch(() => undefined); // WS2: isolate cooldown state
});

describe("credentials", () => {
  it("never renders the key", () => {
    const k = loadApiKey()!;
    expect(k.reveal()).toBe(KEY);
    for (const s of [String(k), JSON.stringify({ k }), inspect(k), `${k}`]) expect(s).not.toContain(KEY);
    expect(redact(`oops ${KEY} leaked`, k)).toBe("oops [REDACTED] leaked");
  });
  it("rejects a group/world-readable key file and accepts mode 600", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "nx-"));
    const f = path.join(dir, "k.key");
    writeFileSync(f, KEY);
    chmodSync(f, 0o644);
    expect(loadApiKey({ NEXUS_CG_KEY_FILE: f } as unknown as NodeJS.ProcessEnv)).toBeNull();
    chmodSync(f, 0o600);
    expect(loadApiKey({ NEXUS_CG_KEY_FILE: f } as unknown as NodeJS.ProcessEnv)?.reveal()).toBe(KEY);
  });
  it("is not an ApiKey string leak via toJSON", () => expect(JSON.stringify(new ApiKey("x".repeat(20)))).toBe('"[REDACTED]"'));
});

describe("CoinGecko client", () => {
  it("sends the key only as a header to the pinned host and never in the URL", async () => {
    const f = vi.fn(async () => json(200, { data: { attributes: {} } }));
    const r = await cgGet("info", { address: MINT }, { fetchImpl: f as unknown as typeof fetch, useCache: false });
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.hostname).toBe("pro-api.coingecko.com");
    expect(url.protocol).toBe("https:");
    expect(String(url)).not.toContain(KEY);
    expect((init.headers as Record<string, string>)["x-cg-pro-api-key"]).toBe(KEY);
    expect(init.redirect).toBe("error");
    expect(r.endpoint).not.toContain(KEY);
  });
  it("rejects invalid addresses before any request", async () => {
    const f = vi.fn();
    for (const bad of ["", "abc", "0OIl".repeat(10), MINT + "x", "https://evil.example/x"])
      await expect(cgGet("token", { address: bad }, { fetchImpl: f as unknown as typeof fetch })).rejects.toBeInstanceOf(UpstreamError);
    expect(f).not.toHaveBeenCalled();
  });
  it("retries 429 honouring Retry-After, then succeeds", async () => {
    const sleeps: number[] = [];
    const f = vi.fn().mockResolvedValueOnce(json(429, {}, { "retry-after": "2" })).mockResolvedValueOnce(json(200, { ok: 1 }));
    const r = await cgGet("token", { address: MINT }, { fetchImpl: f as unknown as typeof fetch, sleep: async (ms) => { sleeps.push(ms); }, useCache: false });
    expect(r.data).toEqual({ ok: 1 });
    expect(f).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([2000]);
  });
  it("gives up after bounded retries on 5xx and network errors", async () => {
    const f = vi.fn().mockResolvedValue(json(503, {}));
    await expect(cgGet("token", { address: MINT }, { fetchImpl: f as unknown as typeof fetch, sleep: noSleep, useCache: false, maxRetries: 2 }))
      .rejects.toMatchObject({ status: 503 });
    expect(f).toHaveBeenCalledTimes(3);
    const g = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    await expect(cgGet("token", { address: MINT }, { fetchImpl: g as unknown as typeof fetch, sleep: noSleep, useCache: false }))
      .rejects.toMatchObject({ status: "network" });
  });
  it("treats a body that times out after HTTP 200 as a retryable timeout (regression)", async () => {
    const bodyTimeout = { ok: true, status: 200, headers: new Headers(), json: async () => { throw new DOMException("aborted", "TimeoutError"); } };
    const f = vi.fn().mockResolvedValueOnce(bodyTimeout).mockResolvedValueOnce(json(200, { data: [1] }));
    const r = await cgGet("pools_multi", { addresses: [MINT] }, { fetchImpl: f as unknown as typeof fetch, sleep: noSleep, useCache: false });
    expect(r.data).toEqual({ data: [1] });
    const g = vi.fn().mockResolvedValue(bodyTimeout);
    await expect(cgGet("pools_multi", { addresses: [MINT] }, { fetchImpl: g as unknown as typeof fetch, sleep: noSleep, useCache: false }))
      .rejects.toMatchObject({ status: "timeout" });
  });
  it("does not retry 401 and redacts an echoed key", async () => {
    const f = vi.fn().mockResolvedValue(json(401, { status: { error_code: 10002, error_message: `bad key ${KEY}` } }));
    const err = await cgGet("token", { address: MINT }, { fetchImpl: f as unknown as typeof fetch, sleep: noSleep, useCache: false }).catch((e) => e);
    expect(f).toHaveBeenCalledTimes(1);
    expect(err.status).toBe(401);
    expect(err.message).not.toContain(KEY);
  });
  it("deduplicates concurrent identical requests and serves fresh cache without network", async () => {
    let resolve!: (r: Response) => void;
    const f = vi.fn(() => new Promise<Response>((r) => { resolve = r; }));
    const p1 = cgGet("pools", { address: MINT }, { fetchImpl: f as unknown as typeof fetch });
    const p2 = cgGet("pools", { address: MINT }, { fetchImpl: f as unknown as typeof fetch });
    await new Promise((r) => setTimeout(r, 0));
    resolve(json(200, { data: [] }));
    await Promise.all([p1, p2]);
    expect(f).toHaveBeenCalledTimes(1);
    const r3 = await cgGet("pools", { address: MINT }, { fetchImpl: f as unknown as typeof fetch });
    expect(r3.from_cache).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("refuses to run without a key or with TLS verification disabled", async () => {
    delete process.env.COINGECKO_API_KEY;
    process.env.NEXUS_CG_KEY_FILE = "/nonexistent/key";
    resetKeyCacheForTests();
    await expect(cgGet("token", { address: MINT }, { fetchImpl: vi.fn() as unknown as typeof fetch, useCache: false })).rejects.toMatchObject({ status: "no-key" });
    delete process.env.NEXUS_CG_KEY_FILE;
    process.env.COINGECKO_API_KEY = KEY;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    resetKeyCacheForTests();
    await expect(cgGet("token", { address: MINT }, { fetchImpl: vi.fn() as unknown as typeof fetch, useCache: false })).rejects.toThrow(/TLS/);
  });
});

describe("Solana RPC client", () => {
  it("only allows allow-listed read methods", async () => {
    await expect(rpc("sendTransaction", [])).rejects.toMatchObject({ status: 400 });
    await expect(rpc("requestAirdrop", [])).rejects.toMatchObject({ status: 400 });
  });
  it("maps 429 to a rate-limited error after bounded retries", async () => {
    const f = vi.fn().mockResolvedValue(new Response("{}", { status: 429 }));
    await expect(rpc("getEpochInfo", [], { fetchImpl: f as unknown as typeof fetch, sleep: noSleep, ttlS: 0, retries: 1 }))
      .rejects.toMatchObject({ status: "rate-limited" });
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("maps JSON-RPC error 429 to rate-limited", async () => {
    const f = vi.fn().mockResolvedValue(json(200, { jsonrpc: "2.0", id: 1, error: { code: 429, message: "Too many requests" } }));
    await expect(rpc("getEpochInfo", [], { fetchImpl: f as unknown as typeof fetch, sleep: noSleep, ttlS: 0 })).rejects.toMatchObject({ status: "rate-limited" });
  });
  it("rejects a non-https RPC endpoint", async () => {
    process.env.SOLANA_RPC_URL = "http://insecure.example";
    await expect(rpc("getEpochInfo", [], { fetchImpl: vi.fn() as unknown as typeof fetch, ttlS: 0 })).rejects.toThrow(/https/);
    delete process.env.SOLANA_RPC_URL;
  });
});

describe("client identity for rate limiting", () => {
  it("ignores forwarding headers unless proxy hops are configured, then takes the trusted hop", async () => {
    const { clientIdFrom } = await import("@/lib/server/rateLimit");
    const h = new Headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" }); // first entry is client-spoofable
    expect(clientIdFrom(h, {} as unknown as NodeJS.ProcessEnv)).toBe("shared");
    expect(clientIdFrom(h, { NEXUS_TRUSTED_PROXY_HOPS: "1" } as unknown as NodeJS.ProcessEnv)).toBe("203.0.113.9");
    expect(clientIdFrom(h, { NEXUS_TRUSTED_PROXY_HOPS: "2" } as unknown as NodeJS.ProcessEnv)).toBe("6.6.6.6");
    expect(clientIdFrom(new Headers(), { NEXUS_TRUSTED_PROXY_HOPS: "1" } as unknown as NodeJS.ProcessEnv)).toBe("unknown");
  });
});

describe("cache and rate limiting", () => {
  it("serves fresh entries, never expired ones via getFresh, and stale only within 24h", () => {
    const t0 = 1_000_000_000_000;
    put("k", { v: 1 }, 600, t0);
    expect(getFresh("k", t0 + 599_000)).toEqual({ v: 1 });
    expect(getFresh("k", t0 + 601_000)).toBeNull();
    expect(getStale("k", t0 + 601_000)?.ageS).toBeCloseTo(601);
    expect(getStale("k", t0 + 25 * 3600_000)).toBeNull();
    put("big", 1, 10 * 24 * 3600, t0);
    expect(getFresh("big", t0 + 25 * 3600_000)).toBeNull(); // TTL capped at 24h (ToS 6.1)
  });
  it("token bucket blocks bursts and refills", () => {
    const t = 5_000_000;
    let ok = 0;
    for (let i = 0; i < 25; i++) if (allow("ip-a", { capacity: 20, refillPerSec: 1 }, t)) ok++;
    expect(ok).toBe(20);
    expect(allow("ip-a", { capacity: 20, refillPerSec: 1 }, t + 2000)).toBe(true);
  });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const raw = (status: number, text: string, headers: Record<string, string> = {}) =>
  new Response(text, { status, headers: { "content-type": "application/json", ...headers } });

describe("Solana RPC client: exact large integers (M1.5 WS1, B1)", () => {
  it("keeps integers outside the safe range as exact decimal TEXT; safe integers and decimals are unchanged", async () => {
    const body = '{"jsonrpc":"2.0","id":1,"result":{"context":{"slot":476414805},"value":{"rentEpoch":18446744073709551615,"lamports":1461600,'
      + '"data":{"parsed":{"info":{"decimals":6,"supply":"1000","extensions":[{"extension":"transferFeeConfig","state":{"newerTransferFee":'
      + '{"epoch":900,"maximumFee":18446744073709551615,"transferFeeBasisPoints":250},"olderTransferFee":{"epoch":800,"maximumFee":5000,"transferFeeBasisPoints":2.5}}}]}}}}}}';
    const f = vi.fn(async () => raw(200, body));
    const r = await rpc<Any>("getAccountInfo", [MINT, { encoding: "jsonParsed" }], { fetchImpl: f as unknown as typeof fetch, ttlS: 0 });
    const st = r.result.value.data.parsed.info.extensions[0].state;
    expect(st.newerTransferFee).toEqual({ epoch: 900, maximumFee: "18446744073709551615", transferFeeBasisPoints: 250 });
    expect(st.olderTransferFee).toEqual({ epoch: 800, maximumFee: 5000, transferFeeBasisPoints: 2.5 });
    expect(r.result.value.rentEpoch).toBe("18446744073709551615");
    expect([r.result.context.slot, r.result.value.lamports, r.result.value.data.parsed.info.decimals]).toEqual([476414805, 1461600, 6]);
  });

  it("the reviver fails closed (null) when the runtime gives no source text, and never rounds", () => {
    const rounded = 2 ** 64; // what JSON.parse yields for the u64 maximum 18446744073709551615 without source access
    expect(losslessReviver("k", rounded, undefined)).toBeNull();
    expect(losslessReviver("k", rounded, { source: "18446744073709551615" })).toBe("18446744073709551615");
    expect(losslessReviver("k", -rounded, { source: "-18446744073709551615" })).toBe("-18446744073709551615");
    expect(losslessReviver("k", 9007199254740991, undefined)).toBe(9007199254740991);
    expect(losslessReviver("k", 1.5, { source: "1.5" })).toBe(1.5);
    expect(losslessReviver("k", 1e21, { source: "1e21" })).toBe(1e21); // not plain digit text; the B1 parsers reject it later
    expect(losslessReviver("k", "18446744073709551615", undefined)).toBe("18446744073709551615");
    expect(losslessJsonSupported()).toBe(true); // Node 22.23.5 passes the source text to revivers
  });

  it("invalid RPC JSON is still a retryable 502 (characterization: unchanged from M1)", async () => {
    const f = vi.fn(async () => raw(200, "{not json"));
    await expect(rpc("getEpochInfo", [], { fetchImpl: f as unknown as typeof fetch, sleep: noSleep, ttlS: 0, retries: 1 })).rejects.toMatchObject({ status: 502 });
    expect(f).toHaveBeenCalledTimes(2);
  });
});

/** M1.5 WS2: formerly expected failures G1-G5 (Step 0), flipped to plain tests with the WS2 fixes. */
describe("upstream retry classification and Retry-After (WS2 known failures, M1.5 Step 0)", () => {
  it("G1: a CoinGecko Retry-After above the in-request limit is not shortened: no early retry", async () => {
    const f = vi.fn().mockResolvedValueOnce(json(429, {}, { "retry-after": "120" })).mockResolvedValue(json(200, { data: 1 }));
    const err = await cgGet("token", { address: MINT }, { fetchImpl: f as unknown as typeof fetch, sleep: noSleep, useCache: false }).catch((e) => e);
    expect(f).toHaveBeenCalledTimes(1);
    expect(err).toMatchObject({ status: 429 });
  });

  it("G2: an HTTP-date Retry-After is honoured", async () => {
    const when = new Date(Date.now() + 120_000).toUTCString();
    const f = vi.fn().mockResolvedValueOnce(json(429, {}, { "retry-after": when })).mockResolvedValue(json(200, { data: 1 }));
    const err = await cgGet("token", { address: MINT }, { fetchImpl: f as unknown as typeof fetch, sleep: noSleep, useCache: false }).catch((e) => e);
    expect(f).toHaveBeenCalledTimes(1);
    expect(err).toMatchObject({ status: 429 });
  });

  it("G3: HTTP 408 is a transient (retryable) failure", () => {
    expect(new UpstreamError("coingecko", 408, "token", "HTTP 408").retryable).toBe(true);
  });

  it("G4: the Solana client honours Retry-After (no retry before it elapses)", async () => {
    const f = vi.fn().mockResolvedValueOnce(json(429, {}, { "retry-after": "120" })).mockResolvedValue(json(200, { jsonrpc: "2.0", id: 1, result: { epoch: 1 } }));
    const err = await rpc("getEpochInfo", [], { fetchImpl: f as unknown as typeof fetch, sleep: noSleep, ttlS: 0, retries: 1 }).catch((e) => e);
    expect(f).toHaveBeenCalledTimes(1);
    expect(err).toMatchObject({ status: "rate-limited" });
  });

  it("G5: during a Retry-After window, later calls fail fast without sending a request", async () => {
    const f = vi.fn(async () => json(429, {}, { "retry-after": "120" }));
    await cgGet("token", { address: MINT }, { fetchImpl: f as unknown as typeof fetch, sleep: noSleep, useCache: false, maxRetries: 0 }).catch(() => null);
    const g = vi.fn(async () => json(200, { data: 1 }));
    const err = await cgGet("info", { address: MINT }, { fetchImpl: g as unknown as typeof fetch, sleep: noSleep, useCache: false }).catch((e) => e);
    expect(g).not.toHaveBeenCalled();
    expect(err).toMatchObject({ status: 429 });
  });
});
