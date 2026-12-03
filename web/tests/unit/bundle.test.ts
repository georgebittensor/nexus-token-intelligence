/** fetchBundle orchestration with mocked upstreams (no network). All addresses are SYNTHETIC. */
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { b58decode, b58encode } from "@/lib/core/base58";
import { computeProfile } from "@/lib/core/engine";
import type { Bundle } from "@/lib/core/types";

const syn = (n: string) => b58encode(new Uint8Array(createHash("sha256").update(`nexus-solscan-synthetic-${n}`).digest()));
const MINT = "Db9nfL9jn693nQYyfFLowxUUwgguPAUQdTrRBtAYqX4t";   // synthetic
const HARD_POOL = "3SKuciWcKCoTAUY5U1LZzRx5SJiVTCfQ2hnwFzqVk6ow"; // synthetic
const SOFT_POOL = "DxMxYuHscjViKioeawB98RsvdmHMCrWbcefvgHLgLfJg"; // synthetic
const OTHER = "3jrqXJEYE2T5eCEKKGDEvwFYJDMiMBSBtF9qhSWCsbG6";     // synthetic
const SOL = "So11111111111111111111111111111111111111112";
const PUMPSWAP = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
const SYSTEM = "11111111111111111111111111111111";
const RAYDIUM_CPMM_AUTHORITY = "GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL";

const calls: { name: string; args: unknown }[] = [];
let holdersFixture: unknown[] = [];
let cgFail: Record<string, number | "budget" | "rate-limited"> = {}; // endpoint -> UpstreamError status to throw
let cgOverride: Record<string, unknown> = {};                       // endpoint -> response body replacing the default
let cgThrowPlain = new Set<string>();                               // endpoints that throw a NON-upstream (internal) error
vi.mock("@/lib/server/coingecko", () => ({
  cgGet: vi.fn(async (name: string, args: { address?: string }) => {
    calls.push({ name, args });
    if (cgThrowPlain.has(name)) throw new Error(`internal failure in ${name}`);
    if (cgFail[name] !== undefined) {
      const { UpstreamError } = await import("@/lib/server/errors");
      throw new UpstreamError("coingecko", cgFail[name], name, `synthetic failure ${cgFail[name]}`);
    }
    const ok = (data: unknown) => ({ endpoint: name, status: 200, fetched_at: "2026-12-01T00:00:00+00:00", data, from_cache: false });
    if (name in cgOverride) return ok(cgOverride[name]);
    if (name === "token") return ok({ data: { attributes: { fdv_usd: "1000000", price_usd: "1" } } });
    if (name === "pools") return ok({ data: [
      { attributes: { address: SOFT_POOL, reserve_in_usd: "500000000" }, relationships: { base_token: { data: { id: `solana_${OTHER}` } }, quote_token: { data: { id: `solana_${MINT}` } } } },
      { attributes: { address: HARD_POOL, reserve_in_usd: "200000" }, relationships: { base_token: { data: { id: `solana_${MINT}` } }, quote_token: { data: { id: `solana_${SOL}` } } } },
    ] });
    if (name === "ohlcv_day") return ok({ data: { attributes: { ohlcv_list: [[1, 1, 1, 1, 1, 1]] } } });
    if (name === "top_holders") return ok({ data: { attributes: { holders: holdersFixture } } });
    return ok({ data: { attributes: { ohlcv_list: [] } } });
  }),
}));

type RpcCall = { method: string; params: unknown[] };
const rpcCalls: RpcCall[] = [];
let rpcImpl: (method: string, params: unknown[]) => Promise<unknown>;
// rpc is faked; assertAddresses is the REAL validator (a no-op here would hide batch-rejection bugs, M1.5 item 2).
vi.mock("@/lib/server/solana", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/solana")>()),
  rpc: vi.fn(async (method: string, params: unknown[]) => { rpcCalls.push({ method, params }); return rpcImpl(method, params); }),
}));
const rateLimited = async () => {
  const { UpstreamError } = await import("@/lib/server/errors");
  throw new UpstreamError("solana-rpc", "rate-limited", "x", "RPC HTTP 429");
};

beforeEach(() => { calls.length = 0; rpcCalls.length = 0; holdersFixture = []; cgFail = {}; cgOverride = {}; cgThrowPlain = new Set(); rpcImpl = rateLimited; });

// ---- shared fixtures for the M1.5 tests (all SYNTHETIC) ----
const T = "2026-12-01T00:00:06+00:00";
const SPL = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const holder = (rank: unknown, address: unknown, amount = "1000") => ({ rank, address, label: "None", amount, percentage: "1" });
const acct = (amount: unknown, decimals: unknown = 6) => ({ account: { data: { parsed: { info: { tokenAmount: { amount, decimals, uiAmountString: "x" } } } } } });
/** RPC fake: every holder is a wallet (system-owned); token accounts per owner; optional mint decimals. */
const rpcWith = (accounts: Record<string, unknown>, mintDecimals?: number) => async (method: string, params: unknown[]) => {
  if (method === "getMultipleAccounts" && (params[1] as { dataSlice?: unknown })?.dataSlice)
    return { result: { value: (params[0] as string[]).map(() => ({ owner: SYSTEM })) }, fetched_at: T };
  if (method === "getTokenAccountsByOwner") {
    const v = accounts[params[0] as string];
    if (v instanceof Error) throw v;
    return { result: { context: { slot: 7 }, value: v ?? [] }, fetched_at: T };
  }
  if (method === "getAccountInfo" && mintDecimals !== undefined)
    return { result: { context: { slot: 1 }, value: { owner: SPL, data: { parsed: { type: "mint", info: { decimals: mintDecimals, supply: "1000", extensions: [] } } } } }, fetched_at: T };
  return rateLimited();
};
const balanceOwnersOf = () => rpcCalls.filter((c) => c.method === "getTokenAccountsByOwner").map((c) => c.params[0]);
const fetchB = async () => (await import("@/lib/server/bundle")).fetchBundle(MINT);
const H = (rpc: Record<string, unknown>) => rpc.holders as Record<string, { token_accounts: number; amount_ui: string }> | undefined;
const incomplete = (rpc: Record<string, unknown>) => (rpc.holders_incomplete as { owner: unknown; reason: string }[] | undefined) ?? [];

describe("fetchBundle", () => {
  it("uses the largest HARD-QUOTE, plausible pool for the OHLCV fallback and survives RPC rate limits", async () => {
    const { fetchBundle } = await import("@/lib/server/bundle");
    const b = await fetchBundle(MINT);
    const fallback = calls.find((c) => c.name === "pool_ohlcv_day");
    expect(fallback?.args).toEqual({ address: HARD_POOL });          // not the $500M soft/implausible pool
    expect(b.rpc.mint_error).toMatch(/rate-limited/);
    expect(b.rpc.pools_error).toMatch(/rate-limited/);
    expect(b.assembled_at).toBeTruthy();
    expect(calls.filter((c) => c.name === "pools_multi")).toHaveLength(1);
    // R1: rate-limited RPC components are recorded as transient so the bundle is cached only briefly
    expect(b.fetch_meta?.transient_failures).toEqual(expect.arrayContaining(["rpc:mint", "rpc:epoch", "rpc:pools"]));
    expect(b.fetch_meta?.transient_failures.some((c) => c.startsWith("cg:"))).toBe(false); // CoinGecko mocks all succeeded
  });

  it("R5: checks owner programs for the top 20 and verifies balances for the top 10 NON-pool owners", async () => {
    const addr = (rank: number) => (rank === 2 ? HARD_POOL : rank === 3 ? RAYDIUM_CPMM_AUTHORITY : syn(`holder-${rank}`));
    holdersFixture = Array.from({ length: 15 }, (_, i) => {
      const rank = i + 1, amount = 1_000_000 / rank;
      return { rank: String(rank), address: addr(rank), label: "None", amount: String(amount), percentage: String(amount / 10_000_000 * 100) };
    });
    const ammOwned = syn("holder-12"); // a pool account ranked 12: C7 never checked its owner program
    rpcImpl = async (method, params) => {
      if (method === "getMultipleAccounts") {
        const [addrs, opts] = params as [string[], { dataSlice?: unknown }];
        if (opts?.dataSlice) return { result: { value: addrs.map((a) => ({ owner: a === ammOwned || a === HARD_POOL ? PUMPSWAP : SYSTEM })) }, fetched_at: "2026-12-01T00:00:05+00:00" };
        return rateLimited(); // pool-state reads are not under test here
      }
      if (method === "getTokenAccountsByOwner") return { result: { context: { slot: 1 }, value: [] }, fetched_at: "2026-12-01T00:00:06+00:00" };
      return rateLimited();
    };
    const { fetchBundle } = await import("@/lib/server/bundle");
    const b = await fetchBundle(MINT);

    const programCall = rpcCalls.find((c) => c.method === "getMultipleAccounts" && (c.params[1] as { dataSlice?: unknown })?.dataSlice);
    expect((programCall?.params[0] as string[]).length).toBe(15);                       // all 15 (cap 20), not just 10
    const balanceOwners = rpcCalls.filter((c) => c.method === "getTokenAccountsByOwner").map((c) => c.params[0]);
    expect(balanceOwners).toHaveLength(10);
    expect(balanceOwners).not.toContain(HARD_POOL);                                   // pool in the pool list
    expect(balanceOwners).not.toContain(RAYDIUM_CPMM_AUTHORITY);                      // known AMM vault authority
    expect(balanceOwners).not.toContain(ammOwned);                                    // AMM-program-owned, ranked 12
    expect(balanceOwners).toEqual([1, 4, 5, 6, 7, 8, 9, 10, 11, 13].map(addr));        // exactly the engine's ex-pool top 10

    // End to end through the engine: the rank-12 AMM account is excluded from the top-10 metric.
    const p = computeProfile({ ...b, assembled_at: "2026-12-01T00:01:00+00:00" });
    const excluded = (p.metrics.top10_holder_share.inputs.excluded as { address: string }[]).map((e) => e.address);
    expect(excluded).toEqual(expect.arrayContaining([HARD_POOL, RAYDIUM_CPMM_AUTHORITY, ammOwned]));
  });

  it("T2: permanent CoinGecko failures (404, budget) are NOT transient; 429/5xx are", async () => {
    cgFail = { top_holders: 404, info: "budget", ohlcv_day: 503, pools_multi: 429 }; // A3: numeric 429, as the real CoinGecko client throws
    rpcImpl = async (method) => (method === "getEpochInfo" ? { result: { epoch: 1 }, fetched_at: "2026-12-01T00:00:01+00:00" } : rateLimited());
    const { fetchBundle } = await import("@/lib/server/bundle");
    const b = await fetchBundle(MINT);
    const t = b.fetch_meta?.transient_failures ?? [];
    expect(t).toEqual(expect.arrayContaining(["cg:ohlcv_day", "cg:pools_multi"]));
    expect(t).not.toContain("cg:top_holders");
    expect(t).not.toContain("cg:info");
    expect(b.cg.top_holders.status).toBe(404); // the permanent gap is still recorded, just not as transient
  });

  it("holder balances: transient if ANY owner failed transiently, not only the first failure", async () => {
    holdersFixture = [1, 2, 3].map((r) => ({ rank: String(r), address: syn(`h-${r}`), amount: "1", percentage: "1" }));
    const run = async (secondError: "rate-limited" | 400) => {
      rpcImpl = async (method, params) => {
        if (method === "getMultipleAccounts" && (params[1] as { dataSlice?: unknown })?.dataSlice)
          return { result: { value: (params[0] as string[]).map(() => ({ owner: SYSTEM })) }, fetched_at: "2026-12-01T00:00:05+00:00" };
        if (method === "getTokenAccountsByOwner") {
          const { UpstreamError } = await import("@/lib/server/errors");
          const owner = params[0] as string;
          if (owner === syn("h-1")) throw new UpstreamError("solana-rpc", 400, "x", "permanent");    // first failure: permanent
          if (owner === syn("h-2")) throw new UpstreamError("solana-rpc", secondError, "x", "second");
          return { result: { context: { slot: 1 }, value: [] }, fetched_at: "2026-12-01T00:00:06+00:00" };
        }
        return rateLimited();
      };
      const { fetchBundle } = await import("@/lib/server/bundle");
      return (await fetchBundle(MINT)).fetch_meta?.transient_failures ?? [];
    };
    expect(await run("rate-limited")).toContain("rpc:holders");
    expect(await run(400)).not.toContain("rpc:holders"); // all failures permanent: full TTL is correct
  });
});

/**
 * M1.5 Step 0 CHARACTERIZATION: M1 behaviour for VALID responses. These pass on M1 and must keep passing after WS1
 * (proves valid-input equivalence of the data-gathering layer).
 */
describe("fetchBundle: M1 behaviour preserved for valid responses (characterization)", () => {
  it("sums an owner's token accounts with exact decimals, in the M1 record format", async () => {
    const [a, b, c, d] = ["a", "b", "c", "d"].map((n) => syn(`ch-${n}`));
    holdersFixture = [holder("1", a), holder("2", b), holder("3", c), holder("4", d)];
    rpcImpl = rpcWith({ [a]: [acct("1000000"), acct("2500000")], [b]: [], [c]: [acct("123", 0)], [d]: [acct("1", 9)] });
    const bundle = await fetchB();
    expect(H(bundle.rpc)).toEqual({
      [a]: { token_accounts: 2, amount_ui: "3.5", fetched_at: T, slot: 7 },
      [b]: { token_accounts: 0, amount_ui: "0", fetched_at: T, slot: 7 },
      [c]: { token_accounts: 1, amount_ui: "123", fetched_at: T, slot: 7 },
      [d]: { token_accounts: 1, amount_ui: "0.000000001", fetched_at: T, slot: 7 },
    });
    expect(bundle.rpc.holders_error).toBeUndefined();
    expect(bundle.rpc.holders_incomplete).toBeUndefined(); // no new field for valid data
  });

  it("keeps the M1 holders_error format when an owner's RPC call fails", async () => {
    const owners = Array.from({ length: 10 }, (_, i) => syn(`ch-e-${i}`));
    holdersFixture = owners.map((o, i) => holder(String(i + 1), o));
    const { UpstreamError } = await import("@/lib/server/errors");
    rpcImpl = rpcWith(Object.fromEntries(owners.map((o, i) => [o, i === 4 ? new UpstreamError("solana-rpc", "rate-limited", "x", "RPC HTTP 429") : [acct("5")]])));
    const bundle = await fetchB();
    expect(bundle.rpc.holders_error).toBe("9/10 owners verified; solana-rpc rate-limited: RPC HTTP 429");
    expect(Object.keys(H(bundle.rpc) ?? {})).toHaveLength(9);
    expect(bundle.fetch_meta?.transient_failures).toContain("rpc:holders");
  });
});

/** M1.5 WS1: written FIRST (Step 0); each fails on M1 for the reason named in its title. */
describe("fetchBundle: WS1 hardened data gathering (M1.5)", () => {
  it("N1: a null or non-object holder entry does not throw; valid holders are still checked", async () => {
    const v = syn("n1-v");
    holdersFixture = [holder("1", v), null, "x", 5];
    rpcImpl = rpcWith({ [v]: [acct("10")] });
    const bundle = await fetchB();
    expect(H(bundle.rpc)?.[v]?.amount_ui).toBe("0.00001");
  });

  it("N1: a holders value that is not a list does not throw", async () => {
    cgOverride.top_holders = { data: { attributes: { holders: { oops: 1 } } } };
    const bundle = await fetchB();
    expect(balanceOwnersOf()).toEqual([]);
    expect(bundle.assembled_at).toBeTruthy();
  });

  it("N1: a pools value that is not a list does not throw", async () => {
    cgOverride.pools = { data: { oops: 1 } };
    const bundle = await fetchB();
    expect(bundle.assembled_at).toBeTruthy();
  });

  it("N1: malformed pool entries are dropped; only string addresses reach the RPC pool check", async () => {
    cgOverride.pools = { data: [null, 5, { attributes: { address: { a: 1 } } }, { attributes: { address: HARD_POOL, reserve_in_usd: "1" } }] };
    await fetchB();
    const poolRead = rpcCalls.find((c) => c.method === "getMultipleAccounts" && !(c.params[1] as { dataSlice?: unknown })?.dataSlice);
    expect(poolRead?.params[0]).toEqual([HARD_POOL]);
  });

  it.each([
    ["amount '1.5'", acct("1.5")], ["amount ''", acct("")], ["amount undefined", acct(undefined)], ["amount number", acct(1000)],
    ["amount u64+1", acct("18446744073709551616")], ["amount negative", acct("-5")], ["no tokenAmount", { account: { data: { parsed: { info: {} } } } }],
    ["decimals -2", acct("5", -2)], ["decimals 256", acct("5", 256)], ["decimals 1e9", acct("5", 1e9)], ["decimals 2.5", acct("5", 2.5)],
    ["decimals null", acct("5", null)],
  ])("N5 / item 1: an owner with a malformed token account (%s) is reported incomplete, never as a balance", async (_, bad) => {
    const [m, ok] = [syn("n5-m"), syn("n5-ok")];
    holdersFixture = [holder("1", m), holder("2", ok)];
    rpcImpl = rpcWith({ [m]: [bad], [ok]: [acct("7")] });
    const bundle = await fetchB();
    expect(H(bundle.rpc)?.[m]).toBeUndefined();
    expect(incomplete(bundle.rpc)).toEqual([expect.objectContaining({ owner: m, reason: expect.stringMatching(/malformed/) })]);
    expect(H(bundle.rpc)?.[ok]?.amount_ui).toBe("0.000007");  // the other owner is unaffected
  });

  it("item 1: the exact unsigned 64-bit maximum is accepted without precision loss", async () => {
    const o = syn("u64");
    holdersFixture = [holder("1", o)];
    rpcImpl = rpcWith({ [o]: [acct("18446744073709551615")] });
    expect(H((await fetchB()).rpc)?.[o]?.amount_ui).toBe("18446744073709.551615");
  });

  it("B3: no partial sums: one malformed account out of three excludes the owner", async () => {
    const o = syn("b3-partial");
    holdersFixture = [holder("1", o)];
    rpcImpl = rpcWith({ [o]: [acct("100"), acct("1.5"), acct("200")] });
    const bundle = await fetchB();
    expect(H(bundle.rpc)?.[o]).toBeUndefined();
    expect(incomplete(bundle.rpc)[0]).toMatchObject({ owner: o });
  });

  it("B3: inconsistent decimals (across accounts, or against the mint) exclude the owner", async () => {
    const [x, y] = [syn("b3-x"), syn("b3-y")];
    holdersFixture = [holder("1", x), holder("2", y)];
    rpcImpl = rpcWith({ [x]: [acct("1", 6), acct("1", 9)], [y]: [acct("1", 9)] }, 6);
    const bundle = await fetchB();
    expect(H(bundle.rpc) ?? {}).toEqual({});
    expect(incomplete(bundle.rpc).map((e) => e.owner).sort()).toEqual([x, y].sort());
  });

  it("item 2: one invalid address no longer blocks the other owners' checks", async () => {
    const owners = Array.from({ length: 10 }, (_, i) => (i === 3 ? "not-a-solana-address" : syn(`it2-${i}`)));
    holdersFixture = owners.map((o, i) => holder(String(i + 1), o));
    rpcImpl = rpcWith(Object.fromEntries(owners.map((o) => [o, [acct("1")]])));
    const bundle = await fetchB();
    expect(balanceOwnersOf()).toHaveLength(9);
    expect(balanceOwnersOf()).not.toContain("not-a-solana-address");
    expect(Object.keys(H(bundle.rpc) ?? {})).toHaveLength(9);
    expect(incomplete(bundle.rpc)).toEqual([expect.objectContaining({ owner: "not-a-solana-address", reason: expect.stringMatching(/invalid address/) })]);
  });

  it("formatUnits rejects out-of-range decimals and negative amounts instead of returning a wrong string", async () => {
    const { formatUnits } = await import("@/lib/server/bundle");
    expect([formatUnits(3500000n, 6), formatUnits(0n, 6), formatUnits(123n, 0), formatUnits(1n, 255).length]).toEqual(["3.5", "0", "123", 257]);
    for (const [raw, dec] of [[1n, -2], [1n, 256], [1n, 2.5], [1n, 1e9], [-1n, 6]] as [bigint, number][])
      expect(() => formatUnits(raw, dec), `${raw} ${dec}`).toThrow(RangeError);
  });

  it("N6: holders are ranked exactly like the engine (a missing rank sorts LAST, not first)", async () => {
    const unranked = syn("n6-unranked");
    holdersFixture = [holder("", unranked), ...Array.from({ length: 11 }, (_, i) => holder(String(i + 1), syn(`n6-${i + 1}`)))];
    rpcImpl = rpcWith({});
    await fetchB();
    expect(balanceOwnersOf()).toEqual(Array.from({ length: 10 }, (_, i) => syn(`n6-${i + 1}`)));
  });
});

/**
 * M1.5 WS2: formerly an EXPECTED FAILURE recorded in Step 0 (N4), flipped to a plain test with the WS2 fix.
 */
describe("fetchBundle: WS2 known failures (M1.5 Step 0, flip to it() in WS2)", () => {
  const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
  /** A PumpSwap pool state (layout offsets from LAYOUTS) referencing MINT/SOL and two synthetic vaults. */
  const pumpswapState = (vaultA: string, vaultB: string) => {
    const raw = new Uint8Array(203);
    raw.set(b58decode(MINT)!, 43); raw.set(b58decode(SOL)!, 75); raw.set(b58decode(vaultA)!, 139); raw.set(b58decode(vaultB)!, 171);
    return b64(raw);
  };
  it("N4: one undecodable pool does not stop verification of the other pools", async () => {
    const [good, bad, va, vb] = [syn("n4-good"), syn("n4-bad"), syn("n4-va"), syn("n4-vb")];
    const pool = (a: string) => ({ attributes: { address: a, reserve_in_usd: "1000" }, relationships: { base_token: { data: { id: `solana_${MINT}` } }, quote_token: { data: { id: `solana_${SOL}` } } } });
    cgOverride.pools = { data: [pool(good), pool(bad)] };
    const vault = (mint: string) => ({ data: { parsed: { info: { mint, tokenAmount: { amount: "1000000", decimals: 6, uiAmountString: "1" } } } } });
    rpcImpl = async (method, params) => {
      if (method === "getMultipleAccounts" && (params[1] as { encoding?: string })?.encoding === "base64" && !(params[1] as { dataSlice?: unknown })?.dataSlice)
        return { result: { context: { slot: 3 }, value: (params[0] as string[]).map((a) => ({ owner: PUMPSWAP, data: [a === good ? pumpswapState(va, vb) : "@@@ not base64"] })) }, fetched_at: T };
      if (method === "getMultipleAccounts" && (params[1] as { encoding?: string })?.encoding === "jsonParsed")
        return { result: { value: (params[0] as string[]).map((v) => vault(v === va ? MINT : SOL)) }, fetched_at: T };
      return rateLimited();
    };
    const bundle = await fetchB();
    expect((bundle.rpc.pools as Record<string, { validation: { status: string } }>)[good].validation.status).toBe("verified");
  });
});

/** M1.5 WS2 Step 0 CHARACTERIZATION: M1 fetch behaviour that WS2 must keep (green on M1 bundle.ts and on WS1). */
describe("fetchBundle: M1 call behaviour preserved (WS2 characterization)", () => {
  const cgCalls = (n: string) => calls.filter((c) => c.name === n);
  const poolStateReads = () => rpcCalls.filter((c) => c.method === "getMultipleAccounts" && !(c.params[1] as { dataSlice?: unknown })?.dataSlice
    && (c.params[1] as { encoding?: string })?.encoding === "base64");
  it("an empty pool list makes no pool-dependent calls and no price-history fallback calls (D1-A: no pools, no hourly)", async () => {
    cgOverride.pools = { data: [] };
    await fetchB();
    expect([cgCalls("pools_multi").length, poolStateReads().length, cgCalls("pool_ohlcv_day").length, cgCalls("ohlcv_hour").length]).toEqual([0, 0, 0, 0]);
  });
  it("an empty holder list makes no holder RPC calls", async () => {
    holdersFixture = [];
    await fetchB();
    expect(rpcCalls.filter((c) => c.method === "getTokenAccountsByOwner" || (c.params[1] as { dataSlice?: unknown })?.dataSlice)).toEqual([]);
  });
  it("valid pools with an EMPTY daily series still collect the pool and hourly fallbacks (D1-A)", async () => {
    cgOverride.ohlcv_day = { data: { attributes: { ohlcv_list: [] } } };
    await fetchB();
    expect(cgCalls("pool_ohlcv_day").map((c) => c.args)).toEqual([{ address: HARD_POOL }]);
    expect(cgCalls("ohlcv_hour")).toHaveLength(1);
  });
  it("an all-valid pool list is sent unchanged to pools_multi and the pool-state read", async () => {
    await fetchB();
    expect(cgCalls("pools_multi").map((c) => c.args)).toEqual([{ addresses: [SOFT_POOL, HARD_POOL] }]);
    expect(poolStateReads().map((c) => c.params[0])).toEqual([[SOFT_POOL, HARD_POOL]]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// M1.5 WS2 regression tests (written first, run RED against WS1): S1 pools, I1 pool addresses, registry (S4.1/S4.2, D2),
// allSettled-style isolation of internal failures, and P4 diagnostic redaction.
// ---------------------------------------------------------------------------------------------------------------------
type Comp = { state: string; cause?: string; required?: boolean; detail?: string; counts?: Record<string, number> };
const comps = (b: Bundle) => ((b.fetch_meta as unknown as { components?: Record<string, Comp> })?.components ?? {}) as Record<string, Comp>;
const b64s = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const pumpState = (va: string, vb: string, mintB = SOL) => {
  const raw = new Uint8Array(203);
  raw.set(b58decode(MINT)!, 43); raw.set(b58decode(mintB)!, 75); raw.set(b58decode(va)!, 139); raw.set(b58decode(vb)!, 171);
  return b64s(raw);
};
const poolE = (a: unknown, quote = SOL) => ({ attributes: { address: a, reserve_in_usd: "1000" },
  relationships: { base_token: { data: { id: `solana_${MINT}` } }, quote_token: { data: { id: `solana_${quote}` } } } });
const vaultAcct = (mint: string, ta: unknown = { amount: "1000000", decimals: 6, uiAmountString: "1" }) => ({ data: { parsed: { info: { mint, tokenAmount: ta } } } });
type Opts = { slice?: unknown; encoding?: string };
function rpcPools(states: Record<string, { owner: string; data: string }>, vaults: Record<string, unknown>, extra?: (m: string, p: unknown[]) => unknown) {
  return async (method: string, params: unknown[]) => {
    const o = (params[1] ?? {}) as Opts & { dataSlice?: unknown };
    if (method === "getMultipleAccounts" && o.encoding === "base64" && !o.dataSlice)
      return { result: { context: { slot: 3 }, value: (params[0] as string[]).map((a) => (states[a] ? { owner: states[a].owner, data: [states[a].data] } : null)) }, fetched_at: T };
    if (method === "getMultipleAccounts" && o.encoding === "jsonParsed")
      return { result: { value: (params[0] as string[]).map((v) => vaults[v] ?? null) }, fetched_at: T };
    const r = extra?.(method, params);
    if (r !== undefined) return r;
    return rateLimited();
  };
}
const [GOOD, BAD, VA1, VB1, VA2, VB2] = ["s1-good", "s1-bad", "s1-va1", "s1-vb1", "s1-va2", "s1-vb2"].map(syn);
const twoPools = (badVaultA: unknown, badOwner = PUMPSWAP, badData?: string) => {
  cgOverride.pools = { data: [poolE(GOOD), poolE(BAD)] };
  return rpcPools(
    { [GOOD]: { owner: PUMPSWAP, data: pumpState(VA1, VB1) }, [BAD]: { owner: badOwner, data: badData ?? pumpState(VA2, VB2) } },
    { [VA1]: vaultAcct(MINT), [VB1]: vaultAcct(SOL, { amount: "5000000000", decimals: 9, uiAmountString: "5" }), [VA2]: badVaultA, [VB2]: vaultAcct(SOL) },
  );
};
const validation = (b: Bundle, a: string) => (b.rpc.pools as Record<string, { validation: Record<string, unknown> | null }> | undefined)?.[a]?.validation;

describe("WS2 S1: per-pool validation", () => {
  it("an owner program named 'constructor' is simply not a known layout: no crash, the other pool is verified", async () => {
    rpcImpl = twoPools(vaultAcct(MINT), "constructor");
    const b = await fetchB();
    expect(validation(b, GOOD)?.status).toBe("verified");
    expect(validation(b, BAD)).toBeNull();
  });
  it("a vault without tokenAmount makes ONLY that pool unverified (vault balance malformed)", async () => {
    rpcImpl = twoPools({ data: { parsed: { info: { mint: MINT } } } });
    const b = await fetchB();
    expect(validation(b, GOOD)?.status).toBe("verified");
    expect(validation(b, BAD)).toMatchObject({ status: "unverified", reason: "vault balance malformed" });
    expect(comps(b)["rpc:pools"]).toMatchObject({ state: "partial", detail: "vault_balance_malformed" });
  });
  it.each([
    ["raw amount '1.5'", { amount: "1.5", decimals: 6, uiAmountString: "1" }], ["raw amount > u64", { amount: "18446744073709551616", decimals: 6, uiAmountString: "1" }],
    ["decimals 300", { amount: "1", decimals: 300, uiAmountString: "1" }], ["display amount 'abc'", { amount: "1", decimals: 0, uiAmountString: "abc" }],
    ["display amount '-1'", { amount: "1", decimals: 0, uiAmountString: "-1" }],
  ])("an invalid vault amount (%s) makes only that pool unverified", async (_, ta) => {
    rpcImpl = twoPools(vaultAcct(MINT, ta));
    const b = await fetchB();
    expect(validation(b, GOOD)?.status).toBe("verified");
    expect(validation(b, BAD)).toMatchObject({ status: "unverified", reason: "vault balance malformed" });
  });
  it("a scaled display amount stays VERIFIED and records the observation; a matching one records none", async () => {
    rpcImpl = twoPools(vaultAcct(MINT, { amount: "164141708192", decimals: 8, uiAmountString: "1646.04603327" }));
    const b = await fetchB();
    expect(validation(b, BAD)).toMatchObject({ status: "verified", observations: ["display_amount_differs"] });
    expect(validation(b, GOOD)?.status).toBe("verified");
    expect(validation(b, GOOD)).not.toHaveProperty("observations");
  });
  it("an invalid base64 pool state is counted as pool_undecodable; the other pool is verified", async () => {
    rpcImpl = twoPools(vaultAcct(MINT), PUMPSWAP, "@@@ not base64");
    const b = await fetchB();
    expect(validation(b, GOOD)?.status).toBe("verified");
    expect(comps(b)["rpc:pools"]).toMatchObject({ state: "partial", detail: "pool_undecodable" });
  });
});

describe("WS2 I1: valid pool addresses (isSolanaAddress) everywhere", () => {
  const INVALID = "not-a-pool-0OIl-but-long-enough-to-look-real";
  it.each([
    ["empty list", { data: [] }, { state: "ok", counts: { total: 0, ok: 0 } }],
    ["all valid", undefined, { state: "ok", counts: { total: 2, ok: 2 } }],
    ["mixed", { data: [poolE(HARD_POOL), poolE(INVALID), null] }, { state: "partial", counts: { total: 3, ok: 1, invalid_address: 2 } }],
    ["no valid entry", { data: [poolE(INVALID), 5] }, { state: "malformed", detail: "invalid_address", counts: { total: 2, ok: 0, invalid_address: 2 } }],
    ["not a list", { data: { oops: 1 } }, { state: "malformed" }],
  ])("cg:pools %s", async (_, body, expected) => {
    if (body) cgOverride.pools = body;
    expect(comps(await fetchB())["cg:pools"]).toMatchObject(expected);
  });
  it("invalid addresses are never sent to pools_multi or the pool-state read; valid ones still are", async () => {
    cgOverride.pools = { data: [poolE(HARD_POOL), poolE(INVALID)] };
    await fetchB();
    expect(calls.filter((c) => c.name === "pools_multi").map((c) => c.args)).toEqual([{ addresses: [HARD_POOL] }]);
    const reads = rpcCalls.filter((c) => c.method === "getMultipleAccounts" && (c.params[1] as Opts)?.encoding === "base64" && !(c.params[1] as { dataSlice?: unknown }).dataSlice);
    expect(reads.map((c) => c.params[0])).toEqual([[HARD_POOL]]);
  });
  it("D1-A: a pool list with no valid address makes no pool or fallback calls; dependents are dependency_unavailable", async () => {
    cgOverride.pools = { data: [poolE(INVALID)] };
    cgOverride.ohlcv_day = { data: { attributes: { ohlcv_list: [] } } };
    const b = await fetchB();
    expect(calls.filter((c) => ["pools_multi", "pool_ohlcv_day", "ohlcv_hour"].includes(c.name))).toEqual([]);
    for (const id of ["cg:pools_multi", "rpc:pools", "cg:pool_ohlcv_day", "cg:ohlcv_hour"])
      expect(comps(b)[id], id).toEqual({ state: "skipped", required: false, detail: "dependency_unavailable" });
  });
});

describe("WS2 registry through fetchBundle (S4.1, S4.2, D1-A, D2-A)", () => {
  it("records every component with its state, cause and required flag, and finalises completeness", async () => {
    const b = await fetchB();
    const c = comps(b);
    expect(c["cg:token"]).toMatchObject({ state: "ok", required: true });
    expect(c["rpc:mint"]).toMatchObject({ state: "unavailable", cause: "rate-limited", required: true });
    expect(c["rpc:epoch"]).toMatchObject({ state: "unavailable", cause: "rate-limited", required: true }); // D2-A: mint undetermined
    expect(c["rpc:pools"]).toMatchObject({ state: "unavailable", cause: "rate-limited", required: true });
    expect(c["cg:top_holders"]).toMatchObject({ state: "ok", counts: { total: 0, ok: 0 } });
    expect(c["rpc:holders"]).toEqual({ state: "skipped", required: false, detail: "not_needed" });
    expect(c["cg:pool_ohlcv_day"]).toMatchObject({ state: "ok", required: true });  // 0 daily returns, eligible pool
    expect(c["cg:ohlcv_hour"]).toMatchObject({ state: "ok", required: true });
    const { completenessOf } = await import("@/lib/core/components");
    expect(completenessOf(c as never)).toBe("incomplete");
  });
  // jsonParsed account shape: data is { parsed, program, space }; raw (unparsed) data is a [base64, encoding] pair.
  const mintAccount = (parsed: unknown, owner = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") =>
    ({ result: { context: { slot: 1 }, value: { owner, data: Array.isArray(parsed) ? parsed : { parsed, program: "spl-token", space: 82 } } }, fetched_at: T });
  const withMint = (r: unknown) => async (method: string) => {
    if (method === "getAccountInfo") return r;
    if (method === "getEpochInfo") return { result: { epoch: 1000 }, fetched_at: T };
    return rateLimited();
  };
  it.each([
    ["no account", { result: { context: { slot: 1 }, value: null }, fetched_at: T }, { state: "ok", detail: "no_mint_account" }, false],
    ["mint without extensions", mintAccount({ type: "mint", info: { decimals: 6, extensions: [] } }), { state: "ok" }, false],
    ["mint with transferFeeConfig", mintAccount({ type: "mint", info: { decimals: 6, extensions: [{ extension: "transferFeeConfig", state: {} }] } }), { state: "ok" }, true],
    ["extensions not a list", mintAccount({ type: "mint", info: { decimals: 6, extensions: "bad" } }), { state: "partial", detail: "extensions_undetermined" }, true],
    ["non-object extension entries", mintAccount({ type: "mint", info: { decimals: 6, extensions: [null, { extension: "metadataPointer" }] } }), { state: "partial", detail: "extensions_undetermined" }, true],
    ["token-program account without parsed data", mintAccount(["AAAA", "base64"]), { state: "malformed" }, true],
  ])("rpc:mint %s -> %o; D2-A rpc:epoch required %s (epoch always runs)", async (_, mintRes, mintComp, epochRequired) => {
    rpcImpl = withMint(mintRes);
    const b = await fetchB();
    expect(comps(b)["rpc:mint"]).toMatchObject(mintComp);
    expect(comps(b)["rpc:epoch"]).toMatchObject({ state: "ok", required: epochRequired });
    expect(rpcCalls.some((c) => c.method === "getEpochInfo")).toBe(true);
  });
  it.each(["token", "info", "pools", "top_holders", "ohlcv_day"])("an internal (non-upstream) failure in cg:%s is failed_internal; the bundle still assembles", async (name) => {
    cgThrowPlain = new Set([name]);
    const b = await fetchB();
    expect(comps(b)[`cg:${name}`]).toMatchObject({ state: "failed_internal", required: true });
    expect(b.assembled_at).toBeTruthy();
  });
  it.each(["getAccountInfo", "getEpochInfo"])("an internal failure in the %s RPC component is failed_internal", async (method) => {
    rpcImpl = async (m) => { if (m === method) throw new TypeError("internal"); return rateLimited(); };
    const id = method === "getAccountInfo" ? "rpc:mint" : "rpc:epoch";
    expect(comps(await fetchB())[id]).toMatchObject({ state: "failed_internal" });
  });
  it("rpc:holders counts: 9 verified, 1 invalid address -> partial with counts", async () => {
    const owners = Array.from({ length: 10 }, (_, i) => (i === 3 ? "not-a-solana-address" : syn(`hc-${i}`)));
    holdersFixture = owners.map((o, i) => holder(String(i + 1), o));
    rpcImpl = rpcWith(Object.fromEntries(owners.map((o) => [o, [acct("1")]])));
    expect(comps(await fetchB())["rpc:holders"]).toMatchObject({ state: "partial", required: true, counts: { total: 10, ok: 9, invalid_address: 1 } });
  });
});

describe("WS2 P4: diagnostics are redacted before they are stored", () => {
  it("wallet addresses and the configured key in upstream error text become [address] / [REDACTED]", async () => {
    const KEY = "unit-test-key-redaction-0123456789";
    process.env.COINGECKO_API_KEY = KEY;
    (await import("@/lib/server/credentials")).resetKeyCacheForTests();
    const o = syn("redact-owner");
    holdersFixture = [holder("1", o)];
    const { UpstreamError } = await import("@/lib/server/errors");
    rpcImpl = rpcWith({ [o]: new UpstreamError("solana-rpc", 400, "x", `RPC error: account ${o} rejected (${KEY})`) });
    const b = await fetchB();
    const texts = JSON.stringify([b.rpc.holders_error, (b.rpc.holders_incomplete as { reason: string }[]).map((e) => e.reason)]);
    expect(texts).not.toContain(o);
    expect(texts).not.toContain(KEY);
    expect(texts).toContain("[address]");
    delete process.env.COINGECKO_API_KEY;
  });
});
