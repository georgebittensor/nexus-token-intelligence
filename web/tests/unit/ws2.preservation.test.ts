/**
 * M1.5 WS2 Step 0: PRESERVATION / CHARACTERIZATION tests. They pin M1 behaviour that WS2 must keep, and were run green
 * against M1 code before any WS2 change (the modules exercised here were byte-identical to c88ef7c at that point).
 * Expected values were produced by the M1 code (display fingerprints). All data is SYNTHETIC; no network.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bundle } from "@/lib/core/types";

let nextBundle: () => Bundle;
let throwInstead: Error | null = null;
vi.mock("@/lib/server/bundle", () => ({
  fetchBundle: async () => { if (throwInstead) throw throwInstead; return nextBundle(); },
}));

const GOLDEN = path.join(__dirname, "..", "golden");
const golden = (n: string): Bundle => JSON.parse(readFileSync(path.join(GOLDEN, `${n}.json`), "utf8")).bundle;
const canon = (x: unknown): unknown => Array.isArray(x) ? x.map(canon) : x && typeof x === "object"
  ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon((x as Record<string, unknown>)[k])])) : x;
const sha16 = (x: unknown) => createHash("sha256").update(JSON.stringify(canon(x))).digest("hex").slice(0, 16);
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

beforeEach(async () => {
  for (const k of ["NEXUS_DATA_MODE", "NEXUS_CACHE_DIR", "NEXUS_SAVE_BUNDLES_DIR", "NEXUS_CG_LEDGER", "NEXUS_TRUSTED_PROXY_HOPS"]) delete process.env[k];
  throwInstead = null;
  (await import("@/lib/server/cache")).clearMemory();
});

const view = async (b: Bundle) => {
  nextBundle = () => structuredClone(b);
  (await import("@/lib/server/cache")).clearMemory();
  return (await import("@/lib/server/profileService")).getProfileView(b.mint);
};

/** Fingerprints produced by the M1 display code (profileService.ts byte-identical to c88ef7c). */
const M1_DISPLAY: Record<string, { chartSource: string | null; points: number; first: unknown; last: unknown; chartSha: string; rows: number; rowsSha: string }> = {
  cpmm_verified: { chartSource: "ohlcv", points: 40, first: { t: 1792627200, close: 0.505 }, last: { t: 1795996800, close: 0.49 }, chartSha: "86c44549175e4578", rows: 12, rowsSha: "785590f2811b7e47" },
  hourly_fallback: { chartSource: "ohlcv_hour", points: 11, first: { t: 1796083200, close: 0.4975 }, last: { t: 1796119200, close: 0.4975 }, chartSha: "366531b02a5f4827", rows: 12, rowsSha: "785590f2811b7e47" },
  missing_data: { chartSource: null, points: 0, first: null, last: null, chartSha: "4f53cda18c2baa0c", rows: 0, rowsSha: "4f53cda18c2baa0c" },
  not_comparable: { chartSource: "ohlcv", points: 40, first: { t: 1792627200, close: 0.505 }, last: { t: 1795996800, close: 0.49 }, chartSha: "86c44549175e4578", rows: 12, rowsSha: "785590f2811b7e47" },
  reserve_conflict: { chartSource: "ohlcv", points: 40, first: { t: 1792627200, close: 0.505 }, last: { t: 1795996800, close: 0.49 }, chartSha: "86c44549175e4578", rows: 12, rowsSha: "785590f2811b7e47" },
  soft_and_implausible: { chartSource: "ohlcv", points: 40, first: { t: 1792627200, close: 0.505 }, last: { t: 1795996800, close: 0.49 }, chartSha: "86c44549175e4578", rows: 12, rowsSha: "785590f2811b7e47" },
  token2022_fee: { chartSource: "ohlcv", points: 40, first: { t: 1792627200, close: 0.505 }, last: { t: 1795996800, close: 0.49 }, chartSha: "86c44549175e4578", rows: 12, rowsSha: "785590f2811b7e47" },
};

describe("M1 display behaviour (characterization)", () => {
  it.each(Object.keys(M1_DISPLAY))("%s: chart source, point count, first/last point and holder rows are unchanged", async (g) => {
    const v = await view(golden(g));
    const fp = { chartSource: v.chartSource, points: v.chart.length, first: v.chart[0] ?? null, last: v.chart.at(-1) ?? null, chartSha: sha16(v.chart), rows: v.holders.length, rowsSha: sha16(v.holders) };
    expect(fp).toEqual(M1_DISPLAY[g]);
  });

  it("holder-row owner kinds (wallet, program-owned, no account, not checked) are unchanged", async () => {
    const b = golden("cpmm_verified");
    const hs = (b.cg.top_holders.data as { data: { attributes: { holders: { address: string }[] } } }).data.attributes.holders;
    b.rpc.holder_owner_programs = { [hs[0].address]: "11111111111111111111111111111111", [hs[2].address]: null, [hs[3].address]: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" };
    const v = await view(b);
    expect({ rows: v.holders.length, rowsSha: sha16(v.holders), kinds: [...new Set(v.holders.map((h) => h.ownerKind))].sort() })
      .toEqual({ rows: 12, rowsSha: "058a908da7c2815a", kinds: ["no account (PDA/unfunded)", "not checked", "program-owned", "wallet"] });
  });
});

describe("M1 Markdown report has no non-pool holder owners (characterization)", () => {
  it("contains neither full nor shortened non-pool owner addresses", async () => {
    const b = golden("cpmm_verified");
    const v = await view(b);
    const { profileMarkdown } = await import("@/lib/core/report");
    const md = profileMarkdown(v.profile as never);
    const poolAddrs = new Set(v.profile.pools.map((p) => p.address));
    const owners = (b.cg.top_holders.data as { data: { attributes: { holders: { address: string }[] } } }).data.attributes.holders
      .map((h) => h.address).filter((a) => !poolAddrs.has(a));
    expect(owners.length).toBeGreaterThan(5);
    for (const a of owners) { expect(md).not.toContain(a); expect(md).not.toContain(short(a)); }
  });
});

describe("M1 API error responses are fixed { error } bodies (characterization)", () => {
  const MINT = "Db9nfL9jn693nQYyfFLowxUUwgguPAUQdTrRBtAYqX4t"; // synthetic
  const call = async (route: "profile" | "report", mint: string, query = "", headers: Record<string, string> = {}) => {
    const mod = route === "profile" ? await import("@/app/api/profile/[mint]/route") : await import("@/app/api/report/[mint]/route");
    const res = await mod.GET(new Request(`http://localhost/api/${route}/${mint}${query}`, { headers }), { params: Promise.resolve({ mint }) });
    return { status: res.status, body: await res.json().catch(() => null), retryAfter: res.headers.get("retry-after") };
  };
  it("400 invalid address, 400 bad format, 404 unknown fixture, 500 internal, 503 provider down", async () => {
    expect(await call("profile", "not-an-address")).toMatchObject({ status: 400, body: { error: "invalid Solana address" } });
    expect(await call("report", MINT, "?format=xml")).toMatchObject({ status: 400, body: { error: "format must be json or md" } });
    process.env.NEXUS_DATA_MODE = "fixture";
    expect(await call("profile", MINT)).toMatchObject({ status: 404, body: { error: "not available in fixture mode" } });
    delete process.env.NEXUS_DATA_MODE;
    throwInstead = new Error(`boom ${MINT} secret-ish detail`);
    const internal = await call("profile", MINT);
    expect(internal).toMatchObject({ status: 500, body: { error: "internal error" } });
    expect(Object.keys(internal.body)).toEqual(["error"]);
    throwInstead = null;
    // WS2 S5: the internal failure above is negatively cached for 60 s (error only). This test characterises the fixed
    // response bodies, not cache sequencing, so the negative cache is cleared before the provider-down scenario.
    ((await import("@/lib/server/profileService")) as unknown as { resetNegativeCache?: () => void }).resetNegativeCache?.();
    const down = golden("cpmm_verified");
    down.cg.token = { endpoint: "token", status: 503, error: "coingecko 503: HTTP 503", data: null };
    down.cg.pools = { endpoint: "pools", status: 503, error: "coingecko 503: HTTP 503", data: null };
    nextBundle = () => structuredClone(down);
    expect(await call("profile", MINT)).toMatchObject({ status: 503, body: { error: "data provider unavailable" } });
  });
  it("429 rate limited with Retry-After: 60", async () => {
    process.env.NEXUS_TRUSTED_PROXY_HOPS = "1";
    nextBundle = () => golden("cpmm_verified");
    const ip = { "x-forwarded-for": "203.0.113.77" }; // documentation range (synthetic client)
    for (let i = 0; i < 20; i++) await call("profile", MINT, "", ip);
    expect(await call("profile", MINT, "", ip)).toMatchObject({ status: 429, body: { error: "rate limited" }, retryAfter: "60" });
  });
});

describe("client/server boundary (characterization, static)", () => {
  const WEB = path.join(__dirname, "..", "..");
  const read = (rel: string) => readFileSync(path.join(WEB, rel), "utf8");
  const clientFiles = [...readdirSync(path.join(WEB, "components")).map((f) => `components/${f}`)]
    .filter((f) => f.endsWith(".tsx") && read(f).includes('"use client"'));
  /** Local imports (relative or @/components, @/lib/core, @/lib/format) of a component file, transitively. */
  const closure = (start: string[]): string[] => {
    const seen = new Set<string>(), todo = [...start];
    while (todo.length) {
      const f = todo.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      for (const m of read(f).matchAll(/from\s+"([^"]+)"/g)) {
        const spec = m[1];
        const rel = spec.startsWith("./") ? path.posix.join(path.posix.dirname(f), spec) : spec.startsWith("@/") ? spec.slice(2) : null;
        if (!rel) continue;
        for (const ext of [".tsx", ".ts"]) { try { read(rel + ext); todo.push(rel + ext); break; } catch { /* next */ } }
      }
    }
    return [...seen];
  };
  it("client components (and everything they import locally) never import server modules or holder rows", () => {
    expect(clientFiles.sort()).toEqual(["components/BenchmarkLens.tsx", "components/ExitDoor.tsx", "components/PriceChart.tsx", "components/SearchBox.tsx"]);
    for (const f of closure(clientFiles)) {
      const src = read(f);
      expect(src, f).not.toMatch(/from\s+"@\/lib\/server\//);
      expect(src, f).not.toMatch(/\bHolderRow\b/);
    }
  });
  it("holder-row code stays server-only", () => {
    for (const f of ["components/Panels.tsx", "lib/server/profileService.ts"]) expect(read(f), f).not.toContain('"use client"');
  });
});
