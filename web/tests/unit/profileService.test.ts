/**
 * R1 (C8 M1): bundles with TRANSIENT failures are cached briefly; complete bundles and bundles with only
 * PERMANENT gaps keep the normal TTL. Fetch layer mocked; only the clock is faked; no network.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bundle } from "@/lib/core/types";

const GOLDEN_MINT = "Db9nfL9jn693nQYyfFLowxUUwgguPAUQdTrRBtAYqX4t"; // synthetic
const golden = (): Bundle => JSON.parse(readFileSync(path.join(__dirname, "..", "golden", "cpmm_verified.json"), "utf8")).bundle;

let nextBundle: () => Bundle;
const fetchSpy = vi.fn(async () => nextBundle());
vi.mock("@/lib/server/bundle", () => ({ fetchBundle: (...a: unknown[]) => fetchSpy(...(a as [])) }));

beforeEach(async () => {
  delete process.env.NEXUS_DATA_MODE;
  delete process.env.NEXUS_PROFILE_TTL_S;
  delete process.env.NEXUS_PARTIAL_TTL_S;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-02T00:00:00Z"));
  fetchSpy.mockClear();
  (await import("@/lib/server/cache")).clearMemory();
});
afterEach(() => vi.useRealTimers());

async function fetchesAfter(secondsList: number[], bundle: () => Bundle): Promise<number[]> {
  nextBundle = bundle;
  const { getProfileView } = await import("@/lib/server/profileService");
  const counts: number[] = [];
  const t0 = Date.now();
  for (const s of secondsList) {
    vi.setSystemTime(t0 + s * 1000);
    await getProfileView(GOLDEN_MINT);
    counts.push(fetchSpy.mock.calls.length);
  }
  return counts;
}

describe("profile cache TTL by bundle completeness (R1)", () => {
  it("re-fetches a bundle with a transient failure after ~60 s", async () => {
    const counts = await fetchesAfter([0, 30, 61], () => ({ ...golden(), fetch_meta: { transient_failures: ["rpc:pools"] } }));
    expect(counts).toEqual([1, 1, 2]);
  });

  it("keeps a complete bundle for the full TTL (600 s)", async () => {
    const counts = await fetchesAfter([0, 61, 599, 601], () => ({ ...golden(), fetch_meta: { transient_failures: [] } }));
    expect(counts).toEqual([1, 1, 1, 2]);
  });

  it("does not shorten the TTL for permanent gaps (e.g. a 404 with no transient failure)", async () => {
    const b = golden();
    b.cg.top_holders = { endpoint: "top_holders", status: 404, error: "coingecko 404: HTTP 404: Not found", data: null };
    const counts = await fetchesAfter([0, 61, 599], () => ({ ...b, fetch_meta: { transient_failures: [] } }));
    expect(counts).toEqual([1, 1, 1]);
  });

  it("bundleTtlSeconds: 60 s with a transient failure, full TTL otherwise (defaults)", async () => {
    const { bundleTtlSeconds } = await import("@/lib/server/profileService");
    expect(bundleTtlSeconds({ ...golden(), fetch_meta: { transient_failures: ["cg:pools"] } })).toBe(60);
    expect(bundleTtlSeconds({ ...golden(), fetch_meta: { transient_failures: [] } })).toBe(600);
    expect(bundleTtlSeconds(golden())).toBe(600); // legacy bundles without fetch_meta: full TTL
  });

  it("bundleTtlSeconds honours NEXUS_PARTIAL_TTL_S and never exceeds NEXUS_PROFILE_TTL_S", async () => {
    // The TTLs are read when the module loads, so each configuration needs a fresh module instance.
    const load = async (env: Record<string, string>) => {
      Object.assign(process.env, env);
      vi.resetModules();
      return (await import("@/lib/server/profileService")).bundleTtlSeconds;
    };
    const partial = (b: Bundle) => ({ ...b, fetch_meta: { transient_failures: ["rpc:pools"] } });
    let ttl = await load({ NEXUS_PARTIAL_TTL_S: "30", NEXUS_PROFILE_TTL_S: "900" });
    expect([ttl(partial(golden())), ttl(golden())]).toEqual([30, 900]);
    ttl = await load({ NEXUS_PARTIAL_TTL_S: "1200", NEXUS_PROFILE_TTL_S: "300" });
    expect([ttl(partial(golden())), ttl(golden())]).toEqual([300, 300]); // capped at the profile TTL
    delete process.env.NEXUS_PARTIAL_TTL_S;
    delete process.env.NEXUS_PROFILE_TTL_S;
    vi.resetModules();
  });
});

describe("profile view robustness (M1.5 WS2; formerly expected failures N2 and B2)", () => {
  it("N2: every golden bundle, including the malformed ones, renders through getProfileView without throwing", async () => {
    const dir = path.join(__dirname, "..", "golden");
    const { getProfileView } = await import("@/lib/server/profileService");
    const { clearMemory } = await import("@/lib/server/cache");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
      clearMemory();
      const b = JSON.parse(readFileSync(path.join(dir, f), "utf8")).bundle as Bundle;
      nextBundle = () => b;
      await expect(getProfileView(GOLDEN_MINT), f).resolves.toBeTruthy();
    }
  });

  it("B2 / item 3: a failed required component makes meta.completeness 'incomplete' (never falsely complete)", async () => {
    const components = { "rpc:holders": { state: "failed_internal", cause: null, required: true, detail: "synthetic" } };
    nextBundle = () => ({ ...golden(), fetch_meta: { transient_failures: [], components } }) as unknown as Bundle;
    const { getProfileView } = await import("@/lib/server/profileService");
    const v = await getProfileView(GOLDEN_MINT);
    expect((v.meta as unknown as Record<string, unknown>).completeness).toBe("incomplete");
  });

  // B5 is covered by tests/unit/ws2.registry.test.ts ("S4.3 finalisation, completeness and B5").
});
