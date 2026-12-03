/**
 * M1.5 WS2 audit defect D-1 (written first; red against the WS2 code): a request that is queued in the Solana pacing
 * limiter, or waiting to retry, must never reach upstream once a concurrent request has established a cooldown.
 * A blocked request uses no budget and writes no ledger entry. All upstreams are faked (no network); data is SYNTHETIC.
 */
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { budget } from "@/lib/server/budget";
import { clearMemory } from "@/lib/server/cache";
import { cgGet } from "@/lib/server/coingecko";
import { getCooldown, resetCooldowns } from "@/lib/server/cooldown";
import { resetKeyCacheForTests } from "@/lib/server/credentials";
import { rpc, rpcLimiterState } from "@/lib/server/solana";

const KEY = "unit-test-key-d1-0123456789abcdef"; // fake key: never a real credential
const MINT = "Db9nfL9jn693nQYyfFLowxUUwgguPAUQdTrRBtAYqX4t";  // synthetic
const ACC_A = "3SKuciWcKCoTAUY5U1LZzRx5SJiVTCfQ2hnwFzqVk6ow"; // synthetic
const ACC_B = "DxMxYuHscjViKioeawB98RsvdmHMCrWbcefvgHLgLfJg"; // synthetic
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const rpcOk = () => json(200, { jsonrpc: "2.0", id: 1, result: { ok: true } });
const asFetch = (f: unknown) => f as typeof fetch;
const noSleep = async () => {};
/** A sleep that waits until `open()` is called: lets a test order a retry after a concurrent request. */
const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { sleep: () => p, open }; };

let ledger = "";
const lines = () => (existsSync(ledger) ? readFileSync(ledger, "utf8").split("\n").filter(Boolean).length : 0);

beforeEach(() => {
  process.env.COINGECKO_API_KEY = KEY;
  process.env.NEXUS_RPC_MIN_GAP_MS = "40"; // queued Solana calls start 40 ms apart
  ledger = path.join(mkdtempSync(path.join(os.tmpdir(), "nexus-d1-")), "ledger.jsonl"); // never the real ledger
  process.env.NEXUS_CG_LEDGER = ledger;
  for (const k of ["NODE_TLS_REJECT_UNAUTHORIZED", "SOLANA_RPC_URL"]) delete process.env[k];
  resetKeyCacheForTests();
  clearMemory();
  resetCooldowns();
});
afterEach(() => {
  for (const k of ["NEXUS_RPC_MIN_GAP_MS", "NEXUS_CG_LEDGER", "COINGECKO_API_KEY"]) delete process.env[k];
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("D-1 Solana: queued and retrying requests cannot bypass a cooldown", () => {
  it("three concurrent requests; the first gets 429 + Retry-After 30; the two QUEUED ones never reach upstream", async () => {
    const f = vi.fn(async () => (f.mock.calls.length === 1 ? json(429, {}, { "retry-after": "30" }) : rpcOk()));
    const o = { fetchImpl: asFetch(f), sleep: noSleep, ttlS: 0 };
    const r = await Promise.allSettled([rpc("getEpochInfo", [], o), rpc("getAccountInfo", [ACC_A], o), rpc("getAccountInfo", [ACC_B], o)]);
    expect(getCooldown("solana-rpc")).toMatchObject({ status: "rate-limited", cause: "rate-limited", source: "solana-rpc" });
    expect(f).toHaveBeenCalledTimes(1); // only the first request was sent
    expect(r.map((x) => x.status)).toEqual(["rejected", "rejected", "rejected"]);
    for (const x of r.slice(1))
      expect((x as PromiseRejectedResult).reason).toMatchObject({ status: "rate-limited", failureCause: "rate-limited", message: "upstream cooldown active" });
    expect(rpcLimiterState().active).toBe(0); // blocked requests released their concurrency slot
  });

  it("a request waiting to RETRY (after a 503) does not retry once a concurrent 429 has set the cooldown", async () => {
    const g = gate();
    const fa = vi.fn(async () => (fa.mock.calls.length === 1 ? json(503, {}) : rpcOk()));
    const fb = vi.fn(async () => json(429, {}, { "retry-after": "30" }));
    const a = rpc("getEpochInfo", [], { fetchImpl: asFetch(fa), sleep: g.sleep, ttlS: 0, retries: 1 });
    const b = rpc("getAccountInfo", [ACC_A], { fetchImpl: asFetch(fb), sleep: noSleep, ttlS: 0 }).finally(g.open);
    const [ra, rb] = await Promise.allSettled([a, b]);
    expect([fa.mock.calls.length, fb.mock.calls.length]).toEqual([1, 1]);
    expect(rb.status).toBe("rejected");
    expect((ra as PromiseRejectedResult).reason).toMatchObject({ status: "rate-limited", message: "upstream cooldown active" });
  });

  it("without a cooldown, retry and pacing behaviour is unchanged (503, then a successful retry)", async () => {
    const f = vi.fn(async () => (f.mock.calls.length === 1 ? json(503, {}) : rpcOk()));
    await expect(rpc("getEpochInfo", [], { fetchImpl: asFetch(f), sleep: noSleep, ttlS: 0, retries: 1 })).resolves.toMatchObject({ result: { ok: true } });
    expect(f).toHaveBeenCalledTimes(2);
    expect(getCooldown("solana-rpc")).toBeNull();
  });
  it("normal requests resume once the cooldown has expired", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Kept LAST among the Solana tests: the pacing slot is an absolute time, so moving the clock forward would make a
    // later real-time rpc() call wait for it.
    vi.setSystemTime(Date.now());
    const f = vi.fn(async () => json(429, {}, { "retry-after": "30" }));
    await rpc("getEpochInfo", [], { fetchImpl: asFetch(f), sleep: noSleep, ttlS: 0 }).catch(() => null);
    const g = vi.fn(async () => rpcOk());
    expect(await rpc("getAccountInfo", [ACC_A], { fetchImpl: asFetch(g), sleep: noSleep, ttlS: 0 }).catch((e) => e)).toMatchObject({ message: "upstream cooldown active" });
    expect(g).toHaveBeenCalledTimes(0);
    vi.setSystemTime(Date.now() + 31_000);
    await expect(rpc("getAccountInfo", [ACC_A], { fetchImpl: asFetch(g), sleep: noSleep, ttlS: 0 })).resolves.toMatchObject({ result: { ok: true } });
    expect(g).toHaveBeenCalledTimes(1);
  });

});

describe("D-1 CoinGecko: a retrying request cannot bypass a cooldown; no extra budget or ledger entry", () => {
  it("info sets the upstream cooldown (429 + Retry-After 30) while token waits to retry after a 503: the retry is blocked", async () => {
    const used0 = budget.summary().used, lines0 = lines();
    const g = gate();
    const ft = vi.fn(async () => (ft.mock.calls.length === 1 ? json(503, {}) : json(200, { data: {} })));
    const fi = vi.fn(async () => json(429, {}, { "retry-after": "30" }));
    const token = cgGet("token", { address: MINT }, { fetchImpl: asFetch(ft), sleep: g.sleep, useCache: false });
    const info = cgGet("info", { address: MINT }, { fetchImpl: asFetch(fi), sleep: noSleep, useCache: false }).finally(g.open);
    const [rt, ri] = await Promise.allSettled([token, info]);
    expect(getCooldown("coingecko")).toMatchObject({ status: 429, cause: "rate-limited", source: "coingecko" });
    expect([ft.mock.calls.length, fi.mock.calls.length]).toEqual([1, 1]);   // no request during the cooldown
    expect(ri.status).toBe("rejected");
    expect((rt as PromiseRejectedResult).reason).toMatchObject({ status: 429, failureCause: "rate-limited", message: "upstream cooldown active" });
    expect([budget.summary().used - used0, lines() - lines0]).toEqual([2, 2]); // only the two requests actually sent
  });

  it("normal requests resume once the cooldown has expired (one budget unit and one ledger entry)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 10 * 60_000);
    const fi = vi.fn(async () => json(429, {}, { "retry-after": "30" }));
    await cgGet("info", { address: MINT }, { fetchImpl: asFetch(fi), sleep: noSleep, useCache: false }).catch(() => null);
    const used0 = budget.summary().used, lines0 = lines();
    const ft = vi.fn(async () => json(200, { data: {} }));
    expect(await cgGet("token", { address: MINT }, { fetchImpl: asFetch(ft), sleep: noSleep, useCache: false }).catch((e) => e)).toMatchObject({ message: "upstream cooldown active" });
    expect([ft.mock.calls.length, budget.summary().used - used0, lines() - lines0]).toEqual([0, 0, 0]);
    vi.setSystemTime(Date.now() + 31_000);
    await expect(cgGet("token", { address: MINT }, { fetchImpl: asFetch(ft), sleep: noSleep, useCache: false })).resolves.toMatchObject({ status: 200 });
    expect([ft.mock.calls.length, budget.summary().used - used0, lines() - lines0]).toEqual([1, 1, 1]);
  });

  it("without a cooldown, retry behaviour is unchanged (503, then a successful retry)", async () => {
    const f = vi.fn(async () => (f.mock.calls.length === 1 ? json(503, {}) : json(200, { data: {} })));
    await expect(cgGet("token", { address: MINT }, { fetchImpl: asFetch(f), sleep: noSleep, useCache: false })).resolves.toMatchObject({ status: 200 });
    expect(f).toHaveBeenCalledTimes(2);
    expect(getCooldown("coingecko")).toBeNull();
  });
});
