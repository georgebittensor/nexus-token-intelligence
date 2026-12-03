/**
 * Liquidity (CoinGecko Basic-compatible) edition. Offline: fetch is stubbed, RPC is mocked, addresses are SYNTHETIC and
 * the API key is a FAKE test string. Proves that the edition never requests Analyst-only endpoints, never serves them
 * from cache, keeps missing data as null (never zero) and discloses the edition in public output.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeProfile } from "@/lib/core/engine";
import {
  EDITION_EXCLUDED_MESSAGE, EDITION_NOTE, isExcludedEndpoint, parseEdition, withEditionMessages,
} from "@/lib/core/edition";
import { profileMarkdown } from "@/lib/core/report";
import type { PublicProfile } from "@/lib/core/publicView";

const MINT = "Db9nfL9jn693nQYyfFLowxUUwgguPAUQdTrRBtAYqX4t"; // synthetic
const POOL = "3SKuciWcKCoTAUY5U1LZzRx5SJiVTCfQ2hnwFzqVk6ow"; // synthetic
const SOL = "So11111111111111111111111111111111111111112";
const FAKE_KEY = "fake-edition-test-key-0123456789";

vi.mock("@/lib/server/solana", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/solana")>()),
  rpc: vi.fn(async () => {
    const { UpstreamError } = await import("@/lib/server/errors");
    throw new UpstreamError("solana-rpc", "rate-limited", "x", "RPC HTTP 429");
  }),
}));

const urls: string[] = [];
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const day = 86400;
const now = Math.floor(Date.now() / 1000 / day) * day;
const poolRows = Array.from({ length: 40 }, (_, i) => [now - i * day, 1, 1.1, 0.9, 1 + 0.01 * Math.sin(i), 1000]);
const fakeFetch = vi.fn(async (input: string | URL) => {
  const u = String(input);
  urls.push(u);
  if (u.includes(`/pools/${POOL}/ohlcv/day`)) return json({ data: { attributes: { ohlcv_list: poolRows } } });
  if (u.includes("/pools/multi/")) return json({ data: [] });
  if (u.includes(`/tokens/${MINT}/pools`)) return json({ data: [
    { attributes: { address: POOL, reserve_in_usd: "200000" }, relationships: { base_token: { data: { id: `solana_${MINT}` } }, quote_token: { data: { id: `solana_${SOL}` } } } },
  ] });
  if (u.includes(`/tokens/${MINT}/info`)) return json({ data: { attributes: {} } });
  if (u.endsWith(`/tokens/${MINT}`)) return json({ data: { attributes: { fdv_usd: "1000000", price_usd: "1" } } });
  if (u.includes("/top_holders")) return json({ data: { attributes: { holders: [{ rank: 1, address: POOL, percentage: "50" }] } } });
  if (u.includes(`/tokens/${MINT}/ohlcv`)) return json({ data: { attributes: { ohlcv_list: poolRows } } });
  return json({ data: {} });
});

async function fresh(edition: string | undefined, commercial = false) {
  vi.resetModules();
  for (const k of ["NEXUS_EDITION", "NEXUS_COMMERCIAL", "NEXUS_CG_LEDGER", "NEXUS_CACHE_DIR", "NEXUS_CG_KEY_FILE"]) delete process.env[k];
  if (edition !== undefined) process.env.NEXUS_EDITION = edition;
  if (commercial) process.env.NEXUS_COMMERCIAL = "1";
  process.env.COINGECKO_API_KEY = FAKE_KEY;
  (await import("@/lib/server/credentials")).resetKeyCacheForTests();
  (await import("@/lib/server/cache")).clearMemory();
}

beforeEach(() => { urls.length = 0; fakeFetch.mockClear(); vi.stubGlobal("fetch", fakeFetch); });
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ["NEXUS_EDITION", "NEXUS_COMMERCIAL", "COINGECKO_API_KEY"]) delete process.env[k];
});

describe("edition selection (pure)", () => {
  it("defaults: full outside commercial mode, liquidity in commercial mode", () => {
    expect(parseEdition(undefined, false)).toBe("full");
    expect(parseEdition("", true)).toBe("liquidity");
    expect(parseEdition("full", true)).toBe("full");
    expect(parseEdition("liquidity", false)).toBe("liquidity");
  });
  it("an unrecognised value selects the most restrictive edition", () => {
    expect(parseEdition("analyst", false)).toBe("liquidity");
    expect(parseEdition("FULL", false)).toBe("liquidity");
  });
  it("liquidity excludes exactly top holders and token-level OHLCV", () => {
    for (const n of ["top_holders", "ohlcv_day", "ohlcv_hour"]) expect(isExcludedEndpoint("liquidity", n)).toBe(true);
    for (const n of ["token", "info", "pools", "pools_multi", "pool_ohlcv_day"]) expect(isExcludedEndpoint("liquidity", n)).toBe(false);
    for (const n of ["top_holders", "ohlcv_day", "ohlcv_hour"]) expect(isExcludedEndpoint("full", n)).toBe(false);
  });
});

describe("adapter guard (cgGet)", () => {
  it("liquidity: excluded endpoints are refused before any request, ledger entry or cache read", async () => {
    await fresh("liquidity");
    const { cgGet } = await import("@/lib/server/coingecko");
    const { cacheKey, put } = await import("@/lib/server/cache");
    const { budget } = await import("@/lib/server/budget");
    // A cached Analyst response must NOT be served in the Liquidity edition.
    put(cacheKey("cg", `/onchain/networks/solana/tokens/${MINT}/top_holders?holders=40`), { endpoint: "x", status: 200, fetched_at: "t", data: { cached: true }, from_cache: false }, 600);
    const before = budget.summary?.() ?? null;
    for (const name of ["top_holders", "ohlcv_day", "ohlcv_hour"] as const) {
      const err = await cgGet(name, { address: MINT }).then(() => null, (e) => e);
      expect(err?.name).toBe("UpstreamError");
      expect(err.status).toBe(403);
      expect(err.failureCause).toBe("auth-config");
    }
    expect(fakeFetch).not.toHaveBeenCalled();
    expect(budget.summary?.() ?? null).toEqual(before);
  });
  it("liquidity: Basic endpoints are still requested", async () => {
    await fresh("liquidity");
    const { cgGet } = await import("@/lib/server/coingecko");
    const r = await cgGet("token", { address: MINT });
    expect(r.status).toBe(200);
    expect(urls).toHaveLength(1);
  });
  it("full edition (default outside commercial mode) is unchanged: top holders is requested", async () => {
    await fresh(undefined);
    const { cgGet } = await import("@/lib/server/coingecko");
    await cgGet("top_holders", { address: MINT });
    expect(urls.some((u) => u.includes("/top_holders"))).toBe(true);
  });
  it("commercial mode without NEXUS_EDITION defaults to liquidity", async () => {
    await fresh(undefined, true);
    const { currentEdition } = await import("@/lib/server/edition");
    expect(currentEdition()).toBe("liquidity");
  });
});

describe("liquidity edition end to end (fetchBundle -> engine)", () => {
  it("never requests Analyst-only endpoints, falls back to pool OHLCV, keeps holder data null", async () => {
    await fresh("liquidity");
    const { fetchBundle } = await import("@/lib/server/bundle");
    const b = await fetchBundle(MINT);
    expect(urls.some((u) => u.includes("/top_holders"))).toBe(false);
    expect(urls.some((u) => u.includes(`/tokens/${MINT}/ohlcv`))).toBe(false);
    expect(urls.some((u) => u.includes(`/pools/${POOL}/ohlcv/day`))).toBe(true);
    const reg = b.fetch_meta?.components as Record<string, { state: string; cause?: string }>;
    expect(reg["cg:top_holders"]).toMatchObject({ state: "unavailable", cause: "auth-config" });
    expect(reg["cg:ohlcv_day"]).toMatchObject({ state: "unavailable", cause: "auth-config" });
    expect(reg["cg:pool_ohlcv_day"].state).toBe("ok");
    const p = computeProfile(b);
    expect(p.metrics.top10_holder_share?.value ?? null).toBeNull(); // unavailable, never 0
  });
});

describe("public disclosure", () => {
  const errors = {
    "cg:top_holders": { code: "provider_access", message: "The server's access to this data provider is not available." },
    "cg:info": { code: "provider_access", message: "The server's access to this data provider is not available." },
    "cg:ohlcv_day": { code: "rate_limited", message: "x" },
  };
  it("only excluded components with provider_access get the edition message; codes unchanged", () => {
    const out = withEditionMessages(errors, "liquidity");
    expect(out["cg:top_holders"]).toEqual({ code: "provider_access", message: EDITION_EXCLUDED_MESSAGE });
    expect(out["cg:info"]).toEqual(errors["cg:info"]);
    expect(out["cg:ohlcv_day"]).toEqual(errors["cg:ohlcv_day"]);
    expect(withEditionMessages(errors, "full")).toEqual(errors);
  });
  it("the Markdown report states the edition only when one is passed", () => {
    const p = {
      token: { mint: MINT, name: "Synthetic", symbol: "SYN", price_usd: null, fdv_usd: null, market_cap_usd: null, volume_24h_usd: null },
      as_of: null, methodology_version: "test", metrics: {}, exit_door: { status: "unavailable", reason: "test" }, pools: [], errors: {},
    } as unknown as PublicProfile;
    expect(profileMarkdown(p)).not.toContain("Liquidity edition");
    const md = profileMarkdown(p, { edition: "liquidity" });
    expect(md).toContain("Liquidity edition");
    expect(md).toContain(EDITION_NOTE.liquidity!);
  });
});
