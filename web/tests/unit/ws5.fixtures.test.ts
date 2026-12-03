/**
 * M1.5 WS5: the two SYNTHETIC fixtures behind the new accessibility pages (offline, fixture mode).
 *   partial_failure: a profile with some components failed and some partial, so the completeness notice shows.
 *   stale_snapshot:  a valid profile served as an older snapshot (2 h), as the live path serves one when upstream is down.
 * Only stale_snapshot is stale; every other fixture keeps stale = null and servedFromCache = false (preservation).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const svc = () => import("@/lib/server/profileService");
const fixtures = () => import("@/lib/server/fixtures");

beforeEach(() => {
  vi.resetModules();
  process.env.NEXUS_DATA_MODE = "fixture";
});
afterEach(() => { delete process.env.NEXUS_DATA_MODE; });

describe("stale_snapshot fixture (WS5)", () => {
  it("is served as a 2 h old snapshot through the same build path as the live stale case", async () => {
    const { fixtureMint } = await fixtures();
    const v = await (await svc()).getProfileView(fixtureMint("stale_snapshot"));
    expect(v.meta.stale).toEqual({ ageS: 7200 });
    expect(v.meta.servedFromCache).toBe(true);
    expect(v.meta.upstreamDown).toBe(false);
    expect(v.meta.completeness).toBe("complete");
    expect(v.meta.fixtureCase).toBe("stale_snapshot");
    expect(v.profile.pools.length).toBeGreaterThan(0);
  });

  it.each(["cpmm_verified", "reserve_conflict", "missing_data", "cg_failure", "rpc_rate_limited", "privacy_sentinel", "partial_failure"])(
    "fixture %s is not stale (preservation)", async (c) => {
      const { fixtureMint } = await fixtures();
      const v = await (await svc()).getProfileView(fixtureMint(c));
      expect([v.meta.stale, v.meta.servedFromCache]).toEqual([null, false]);
    });
});

describe("partial_failure fixture (WS5)", () => {
  it("is incomplete: one required component unavailable, one partial, one optional failed; the rest renders", async () => {
    const { fixtureMint } = await fixtures();
    const v = await (await svc()).getProfileView(fixtureMint("partial_failure"));
    const c = v.meta.components!;
    expect(v.meta.completeness).toBe("incomplete");
    expect([v.meta.stale, v.meta.upstreamDown]).toEqual([null, false]);
    expect([c["cg:info"]?.state, c["cg:info"]?.cause]).toEqual(["unavailable", "not-found"]);
    expect([c["cg:pools_multi"]?.state, c["cg:pools_multi"]?.cause]).toEqual(["unavailable", "transient"]);
    expect(c["rpc:holders"]?.state).toBe("partial");
    for (const id of ["cg:token", "cg:pools", "cg:top_holders", "cg:ohlcv_day", "rpc:mint", "rpc:pools"] as const) expect(c[id]?.state, id).toBe("ok");
    expect(v.profile.token.price_usd).not.toBeNull();
    expect(v.profile.pools.length).toBeGreaterThan(0);
    expect(v.chart.length).toBeGreaterThan(0);
    expect(v.holders.length).toBeGreaterThan(0);
  });
});
