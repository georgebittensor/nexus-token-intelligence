/**
 * M1.5 WS2 regression tests: profile caching (S5) and negative caching, completeness, the public boundary (S7 P1-P8),
 * wallet-privacy sentinels (P5 A/C/D; B is enforced by the static test and e2e), D3 client-props equivalence and fixture
 * registries. Written first and run RED against the WS1 code. fetchBundle is mocked; SYNTHETIC data only; no network.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { b58encode } from "@/lib/core/base58";
import { computeProfile } from "@/lib/core/engine";
import type { Bundle } from "@/lib/core/types";

let nextBundle: () => Bundle;
let throwInstead: unknown = null;
const fetchSpy = vi.fn(async () => { if (throwInstead) throw throwInstead; return nextBundle(); });
vi.mock("@/lib/server/bundle", () => ({ fetchBundle: (...a: unknown[]) => fetchSpy(...(a as [])) }));

const GOLDEN = path.join(__dirname, "..", "golden");
const golden = (n: string): Bundle => JSON.parse(readFileSync(path.join(GOLDEN, `${n}.json`), "utf8")).bundle;
const MINT = "Db9nfL9jn693nQYyfFLowxUUwgguPAUQdTrRBtAYqX4t"; // synthetic golden mint
const syn = (n: string) => b58encode(new Uint8Array(createHash("sha256").update(`nexus-solscan-synthetic-sentinel-${n}`).digest()));
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const ok = (required = true) => ({ state: "ok", required });
const ALWAYS = ["cg:token", "cg:info", "cg:pools", "cg:top_holders", "cg:ohlcv_day", "rpc:mint"];
const reg = (extra: Record<string, unknown> = {}) => ({ ...Object.fromEntries(ALWAYS.map((id) => [id, ok()])), ...extra });
const withReg = (b: Bundle, components: Record<string, unknown>) => ({ ...b, fetch_meta: { transient_failures: [], components } }) as unknown as Bundle;
const svc = () => import("@/lib/server/profileService");

beforeEach(async () => {
  for (const k of ["NEXUS_DATA_MODE", "NEXUS_PROFILE_TTL_S", "NEXUS_PARTIAL_TTL_S", "NEXUS_CACHE_DIR", "NEXUS_SAVE_BUNDLES_DIR", "NEXUS_TRUSTED_PROXY_HOPS"]) delete process.env[k];
  throwInstead = null;
  fetchSpy.mockClear();
  (await import("@/lib/server/cache")).clearMemory();
  ((await svc()) as unknown as { resetNegativeCache?: () => void }).resetNegativeCache?.();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("S5 cache TTL by component state", () => {
  it.each([
    ["complete", 600, reg()],
    ["required unavailable: not-found", 600, reg({ "cg:info": { state: "unavailable", cause: "not-found", required: true } })],
    ["required unavailable: invalid-request", 600, reg({ "cg:info": { state: "unavailable", cause: "invalid-request", required: true } })],
    ["required unavailable: budget", 600, reg({ "cg:info": { state: "unavailable", cause: "budget", required: true } })],
    ["required unavailable: rate-limited (429)", 60, reg({ "cg:info": { state: "unavailable", cause: "rate-limited", required: true } })],
    ["required unavailable: transient", 60, reg({ "rpc:mint": { state: "unavailable", cause: "transient", required: true } })],
    ["required unavailable: auth-config", 60, reg({ "cg:info": { state: "unavailable", cause: "auth-config", required: true } })],
    ["required unavailable: no cause", 60, reg({ "cg:info": { state: "unavailable", required: true } })],
    ["required partial", 60, reg({ "rpc:holders": { state: "partial", required: true } })],
    ["required malformed", 60, reg({ "cg:pools": { state: "malformed", required: true } })],
    ["required failed_internal", 60, reg({ "cg:token": { state: "failed_internal", required: true } })],
    ["NOT-required transient failure", 600, reg({ "rpc:epoch": { state: "unavailable", cause: "transient", required: false } })],
  ])("%s -> %i s", async (_, ttl, components) => {
    const { bundleTtlSeconds } = await svc();
    expect(bundleTtlSeconds(withReg(golden("cpmm_verified"), components))).toBe(ttl);
  });
});

describe("negative caching of whole-build failures", () => {
  it("an internal failure is negatively cached for 60 s (error only), then retried", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
    const { getProfileView } = await svc();
    throwInstead = new Error("boom");
    await expect(getProfileView(MINT)).rejects.toThrow();
    await expect(getProfileView(MINT)).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2026-12-02T12:01:01Z"));
    throwInstead = null; nextBundle = () => golden("cpmm_verified");
    await expect(getProfileView(MINT)).resolves.toBeTruthy();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
  it("a retryable (429/transient) failure is NOT negatively cached; budget/auth failures are", async () => {
    const { getProfileView } = await svc();
    const { UpstreamError } = await import("@/lib/server/errors");
    throwInstead = new UpstreamError("coingecko", 429, "token", "rate limited");
    await expect(getProfileView(MINT)).rejects.toThrow();
    await expect(getProfileView(MINT)).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    throwInstead = new UpstreamError("coingecko", "budget", "token", "budget");
    await expect(getProfileView(MINT)).rejects.toThrow();
    await expect(getProfileView(MINT)).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });
});

describe("completeness in meta", () => {
  it("complete / incomplete from the registry; 'unknown' without one (never falsely complete)", async () => {
    const { getProfileView } = await svc();
    const run = async (b: Bundle) => { (await import("@/lib/server/cache")).clearMemory(); nextBundle = () => b; return (await getProfileView(MINT)).meta as unknown as Record<string, unknown>; };
    expect((await run(withReg(golden("cpmm_verified"), reg()))).completeness).toBe("complete");
    expect((await run(withReg(golden("cpmm_verified"), reg({ "rpc:holders": { state: "partial", required: true } })))).completeness).toBe("incomplete");
    expect((await run(golden("cpmm_verified"))).completeness).toBe("unknown");
  });
});

/** Sentinel bundle: full synthetic non-pool wallet addresses in holders, balances and holders_incomplete; sentinel phrases. */
const W = [1, 2, 3, 4, 5].map((i) => syn(`wallet-${i}`));
const FAKE_KEY = "CG-SENTINEL-FAKE-KEY-0123456789";
const PHRASE = "UPSTREAM-SENTINEL-PHRASE";
function sentinelBundle(): Bundle {
  const b = golden("cpmm_verified");
  const attrs = (b.cg.top_holders.data as { data: { attributes: { holders: { address: string }[] } } }).data.attributes;
  const pool = "3SKuciWcKCoTAUY5U1LZzRx5SJiVTCfQ2hnwFzqVk6ow"; // the golden's pool (public infrastructure)
  let next = 0;
  for (const h of attrs.holders) if (h.address !== pool && next < W.length) h.address = W[next++]; // first 5 non-pool holders
  b.rpc.holders = { [W[0]]: { token_accounts: 2, amount_ui: "1000000" }, [W[2]]: { token_accounts: 1, amount_ui: "333333.33" } };
  (b.rpc as Record<string, unknown>).holders_incomplete = [{ owner: W[4], rank: 5, reason: `rpc error: solana-rpc 400: ${PHRASE} ${W[4]}` }];
  (b.rpc as Record<string, unknown>).holders_error = `8/10 owners verified; ${PHRASE} ${W[4]} ${FAKE_KEY}`;
  b.cg.info = { endpoint: "info", status: 404, error: `coingecko 404: ${PHRASE} ${W[1]} ${FAKE_KEY}`, data: null };
  return withReg(b, reg({ "cg:info": { state: "unavailable", cause: "not-found", required: true },
    "rpc:holders": { state: "partial", cause: "transient", required: true, detail: "rpc_error", counts: { ok: 8, total: 10, rpc_error: 1, invalid_address: 1 } } }));
}
/** Every string in a JSON value with its path. */
function strings(x: unknown, p = ""): [string, string][] {
  if (typeof x === "string") return [[p, x]];
  if (Array.isArray(x)) return x.flatMap((v, i) => strings(v, `${p}[${i}]`));
  if (x && typeof x === "object") return Object.entries(x).flatMap(([k, v]) => [...strings(k, `${p}{key}`), ...strings(v, p ? `${p}.${k}` : k)]);
  return [];
}
function assertWalletPrivacy(json: unknown, allowedShortPath: RegExp | null, label: string) {
  for (const [p, s] of strings(json)) {
    for (const w of W) {
      expect(s.includes(w), `${label}: full wallet at ${p}`).toBe(false);
      if (s.includes(short(w))) expect(allowedShortPath && allowedShortPath.test(p), `${label}: shortened wallet at ${p}`).toBe(true);
    }
    expect(s.includes(PHRASE), `${label}: upstream text at ${p}`).toBe(false);
    expect(s.includes(FAKE_KEY), `${label}: key at ${p}`).toBe(false);
  }
}

describe("S7 privacy: public output (P2, P5 A/C/D, P6, P8)", () => {
  const VERIFICATION = /^profile\.metrics\.top10_holder_share\.inputs\.verification\[\d+\]\.owner$/;
  const load = async () => { nextBundle = () => sentinelBundle(); (await import("@/lib/server/cache")).clearMemory(); return (await svc()).getProfileView(MINT); };

  it("the public profile carries fixed error codes and messages only (P2)", async () => {
    const v = await load();
    expect(v.profile.errors).toEqual({
      "cg:info": { code: "not_found", message: "This source has no data for this token." },
      "rpc:holders": { code: "partial_data", message: "8 of 10 items could be retrieved and validated." },
    });
  });
  it("C: /api/profile and JSON /api/report: no full wallet; shortened only in verification owners; no holder rows or holders_incomplete", async () => {
    await load();
    const prof = await import("@/app/api/profile/[mint]/route");
    const rep = await import("@/app/api/report/[mint]/route");
    const a = await (await prof.GET(new Request(`http://x/api/profile/${MINT}`), { params: Promise.resolve({ mint: MINT }) })).json();
    const r = await (await rep.GET(new Request(`http://x/api/report/${MINT}?format=json`), { params: Promise.resolve({ mint: MINT }) })).json();
    for (const [label, body] of [["api/profile", a], ["api/report json", r]] as const) {
      expect(Object.keys(body).sort(), label).toEqual(["meta", "profile"]);
      assertWalletPrivacy(body, VERIFICATION, label);
      expect(JSON.stringify(body), label).not.toMatch(/holders_incomplete|"ownerKind"|"poolReason"|"tokenAccounts"/);
    }
    expect(strings(a).some(([p, s]) => VERIFICATION.test(p) && s === short(W[0]))).toBe(true); // the approved location is used
  });
  it("D: the Markdown report has no wallet address of any kind and no upstream text", async () => {
    await load();
    const rep = await import("@/app/api/report/[mint]/route");
    const md = await (await rep.GET(new Request(`http://x/api/report/${MINT}?format=md`), { params: Promise.resolve({ mint: MINT }) })).text();
    for (const w of W) { expect(md).not.toContain(w); expect(md).not.toContain(short(w)); }
    expect(md).not.toContain(PHRASE);
    expect(md).toContain("- cg:info: This source has no data for this token. (not_found)");
  });
  it("A: client props (buildClientProps) carry shortened owners only at the BenchmarkLens verification path and no holder rows", async () => {
    const v = await load();
    const { buildClientProps } = await import("@/lib/server/clientProps");
    const cp = buildClientProps(v);
    assertWalletPrivacy(cp, /^benchmarkLens\.profile\.metrics\.top10_holder_share\.inputs\.verification\[\d+\]\.owner$/, "client props");
    expect(JSON.stringify(cp)).not.toMatch(/"holders"|ownerKind|poolReason|tokenAccounts|holders_incomplete/);
    expect(Object.keys(cp).sort()).toEqual(["benchmarkLens", "exitDoor", "priceChart"]);
  });
  it("P1: meta.components is sanitised (enumerated values and counts only)", async () => {
    const v = await load();
    const comps = (v.meta as unknown as { components: Record<string, Record<string, unknown>> }).components;
    expect(comps["rpc:holders"]).toEqual({ state: "partial", cause: "transient", required: true, detail: "rpc_error", counts: { ok: 8, total: 10, rpc_error: 1, invalid_address: 1 } });
    assertWalletPrivacy(v.meta, null, "meta");
  });
  it("P4/P7: an internal error with sentinel text gives a fixed {error} body and a redacted server log", async () => {
    process.env.COINGECKO_API_KEY = FAKE_KEY;
    (await import("@/lib/server/credentials")).resetKeyCacheForTests();
    const logs: string[] = [];
    for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(" ")); });
    throwInstead = new Error(`internal ${PHRASE} ${W[3]} ${FAKE_KEY}`);
    const prof = await import("@/app/api/profile/[mint]/route");
    const res = await prof.GET(new Request(`http://x/api/profile/${MINT}`), { params: Promise.resolve({ mint: MINT }) });
    expect([res.status, await res.json()]).toEqual([500, { error: "internal error" }]);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join("\n")).not.toContain(W[3]);
    expect(logs.join("\n")).not.toContain(FAKE_KEY);
    delete process.env.COINGECKO_API_KEY;
  });
});

describe("D3: buildClientProps is behaviour-preserving for valid data", () => {
  it.each(["cpmm_verified", "hourly_fallback", "not_comparable", "reserve_conflict", "soft_and_implausible", "token2022_fee", "missing_data"])(
    "%s: props equal the M1 page's inline props; the public profile equals the M1 engine profile when nothing failed", async (g) => {
      nextBundle = () => golden(g);
      const v = await (await svc()).getProfileView(MINT);
      const { buildClientProps } = await import("@/lib/server/clientProps");
      const { BENCHMARKS } = await import("@/lib/examples");
      const p = v.profile;
      expect(buildClientProps(v)).toEqual({
        priceChart: { data: v.chart, source: v.chartSource },
        exitDoor: { model: p.exit_door, symbol: p.token.symbol ?? "tokens", venues: Object.fromEntries(p.pools.map((x) => [x.address, x.program ?? x.dex_name])) },
        benchmarkLens: { profile: p, benchmarks: BENCHMARKS },
      });
      const m1 = computeProfile(golden(g));
      if (Object.keys(m1.errors).length === 0) expect(JSON.parse(JSON.stringify(p))).toEqual(JSON.parse(JSON.stringify(m1)));
    });
});

describe("fixtures carry their own registry (decision 2)", () => {
  it.each([["cpmm_verified", "complete"], ["token2022_fee", "complete"], ["missing_data", "incomplete"], ["rpc_rate_limited", "incomplete"]])(
    "fixture %s -> completeness %s", async (c, completeness) => {
      process.env.NEXUS_DATA_MODE = "fixture";
      const { fixtureMint } = await import("@/lib/server/fixtures");
      const v = await (await svc()).getProfileView(fixtureMint(c));
      expect((v.meta as unknown as Record<string, unknown>).completeness).toBe(completeness);
    });
  it("rpc_rate_limited fixture: RPC components report rate_limited publicly", async () => {
    process.env.NEXUS_DATA_MODE = "fixture";
    const { fixtureMint } = await import("@/lib/server/fixtures");
    const v = await (await svc()).getProfileView(fixtureMint("rpc_rate_limited"));
    expect(v.profile.errors["rpc:mint" as never]).toEqual({ code: "rate_limited", message: "The data provider is rate-limiting requests; this will be retried shortly." });
  });
});
