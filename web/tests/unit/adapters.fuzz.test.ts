/**
 * M1.5 WS4: permanent TypeScript fuzz of data gathering and display (approved plan, section F), plus corpus replay.
 *
 *   A. Upstream clients (the REAL rpc() and cgGet() with a fake fetch): raw response text with unsafe integers, invalid
 *      JSON, JSON-RPC errors, HTTP 404/408/429/5xx/401/403/400 and Retry-After as seconds, as an HTTP date and invalid.
 *   B. The whole pipeline (fetchBundle -> getProfileView -> holder ladder) on seeded synthetic upstream "worlds" with
 *      malformed values and failures injected everywhere.
 *   C. Replay of the permanent corpora in tests/fuzz/corpus/{adapters,display}.
 *
 * Zero tolerance for throws and for violations of the rules I1-I6 and the display and privacy rules checked below.
 * Size: NEXUS_FUZZ_FULL=1 runs the milestone gate (3 fixed seeds, 2,100 cases); the default is the CI smoke size
 * (1 fixed seed, 300 cases). NEXUS_FUZZ_SEED adds one extra (recorded) seed. Offline: every upstream is faked.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { b58encode } from "@/lib/core/base58";
import { COMPONENT_IDS, COMPONENT_STATES, completenessOf } from "@/lib/core/components";
import { AMM_PROGRAMS, own } from "@/lib/core/engine";
import type { Bundle } from "@/lib/core/types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/* ------------------------------------------------------------------------------------------------ mocks (switchable) */
let mode: "real" | "pipeline" = "real";
let world: World | null = null;
let bundleOverride: (() => Bundle) | null = null;
vi.mock("@/lib/server/coingecko", async (orig) => {
  const real = await orig<typeof import("@/lib/server/coingecko")>();
  return { ...real, cgGet: (name: Any, args: Any, opts?: Any) => (mode === "pipeline" ? fakeCg(name) : real.cgGet(name, args, opts)) };
});
vi.mock("@/lib/server/solana", async (orig) => {
  const real = await orig<typeof import("@/lib/server/solana")>();
  return { ...real, rpc: (method: string, params: unknown[], opts?: Any) => (mode === "pipeline" ? fakeRpc(method, params) : real.rpc(method, params, opts)) };
});
vi.mock("@/lib/server/bundle", async (orig) => {
  const real = await orig<typeof import("@/lib/server/bundle")>();
  return { ...real, fetchBundle: (mint: string) => (bundleOverride ? Promise.resolve(bundleOverride()) : real.fetchBundle(mint)) };
});

/* ------------------------------------------------------------------------------------------------ sizes and seeds */
const FULL = process.env.NEXUS_FUZZ_FULL === "1";
const SEEDS = [...(FULL ? [20261202, 20261203, 20261204] : [20261202]), ...(process.env.NEXUS_FUZZ_SEED ? [Number(process.env.NEXUS_FUZZ_SEED)] : [])];
const CLIENT_CASES = FULL ? 250 : 100, PIPELINE_CASES = FULL ? 450 : 200; // per seed: 700 (full) or 300 (smoke)
const CORPUS = path.join(__dirname, "..", "..", "..", "tests", "fuzz", "corpus");
const tally = { client: 0, pipeline: 0, corpus: 0, complete: 0, incomplete: 0, verifiedPools: 0, verifiedBalances: 0, chartPoints: 0, rejected: 0 };
afterAll(() => console.log(`adapters fuzz: seeds ${SEEDS.join(",")}; client ${tally.client}, pipeline ${tally.pipeline}, corpus ${tally.corpus} cases; `
  + `coverage: ${tally.complete} complete / ${tally.incomplete} incomplete bundles, ${tally.verifiedPools} verified pools, `
  + `${tally.verifiedBalances} verified balances, ${tally.chartPoints} chart points, ${tally.rejected} rejected client calls`));

/** mulberry32: small deterministic PRNG. */
function rngFrom(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)], chance: (p: number) => next() < p };
}
type Rng = ReturnType<typeof rngFrom>;

/* ------------------------------------------------------------------------------------------------ shared values */
const syn = (n: string) => b58encode(new Uint8Array(createHash("sha256").update(`nexus-solscan-fuzz-${n}`).digest()));
const MINT = syn("mint");
const SOL = "So11111111111111111111111111111111111111112", USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SPL = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const PUMPSWAP = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA", SYSTEM = "11111111111111111111111111111111";
const U64_MAX = 18446744073709551615n;
/** Malformed scalars (in-memory objects can also carry NaN and +-Infinity: the Solana reviver yields Infinity for 1e400). */
const BAD: unknown[] = ["1.5", "", "-1", "+5", "007", " 5", "5\n", "0x10", "1e3", "18446744073709551616", "18446744073709551615", "9007199254740993",
  9007199254740993, 2 ** 64, 1e300, -1, 1.5, NaN, Infinity, -Infinity, null, undefined, true, [1], {}, "abc", "constructor", "__proto__"];
const isSafe = (x: unknown) => typeof x !== "number" || !Number.isInteger(x) || Number.isSafeInteger(x);

/* ------------------------------------------------------------------------------------------------ independent oracle */
const strictU64 = (x: unknown): bigint | null => (typeof x === "string" && /^[0-9]{1,20}$/.test(x) && BigInt(x) <= U64_MAX ? BigInt(x) : null);
const strictDec = (x: unknown): number | null => {
  const v = typeof x === "number" ? x : typeof x === "string" && /^-?[0-9]{1,16}$/.test(x) ? Number(x) : NaN;
  return Number.isSafeInteger(v) && v >= 0 && v <= 255 ? v : null;
};
const strictUi = (x: unknown) => typeof x === "string" && /^[0-9]+(\.[0-9]+)?$/.test(x);
const fmtUnits = (raw: bigint, d: number) => { const s = raw.toString().padStart(d + 1, "0"); const i = s.slice(0, s.length - d), f = s.slice(s.length - d).replace(/0+$/, ""); return f ? `${i}.${f}` : i; };

/* ------------------------------------------------------------------------------------------------ B. synthetic worlds */
interface World {
  cg: Record<string, unknown>; cgFail: Record<string, unknown>;
  mintResp: unknown; epoch: unknown; poolStates: Record<string, unknown>; vaults: Record<string, Any>; programs: Record<string, unknown>;
  accounts: Record<string, Any[]>; rpcFail: Record<string, unknown>; ownerFail: Record<string, unknown>;
  poolVaults: Record<string, [string, string]>; wallets: string[];
}
/** About 30% of worlds are clean (no injected malformation or failure), so complete profiles are exercised too (I2). */
let noisy = true;
const maybe = <T,>(r: Rng, good: T, p = 0.12): unknown => (noisy && r.chance(p) ? r.pick(BAD) : good);
const inject = (r: Rng, p: number) => noisy && r.chance(p);
const failure = async (r: Rng, kind: "coingecko" | "solana-rpc"): Promise<unknown> => {
  const { UpstreamError } = await import("@/lib/server/errors");
  if (r.chance(0.08)) return new Error("synthetic internal failure");
  const st = kind === "coingecko" ? r.pick([404, 408, 429, 500, 503, 401, 403, 400, "budget", "no-key", "network", "timeout"] as const)
    : r.pick(["rate-limited", 408, 500, 503, 400, 401, 403, "timeout", "network"] as const);
  return new UpstreamError(kind, st as never, "x", `synthetic ${String(st)}`);
};
function poolState(mintA: string, mintB: string, va: string, vb: string) {
  const raw = new Uint8Array(203);
  for (const [a, o] of [[mintA, 43], [mintB, 75], [va, 139], [vb, 171]] as const) raw.set(decode(a), o); // PumpSwap layout offsets
  return Buffer.from(raw).toString("base64");
}
let decode: (a: string) => Uint8Array = () => new Uint8Array(32);

async function makeWorld(r: Rng, i: number): Promise<World> {
  noisy = !r.chance(0.3);
  const cgFail: Record<string, unknown> = {}, rpcFail: Record<string, unknown> = {}, ownerFail: Record<string, unknown> = {};
  for (const n of ["token", "info", "pools", "pools_multi", "top_holders", "ohlcv_day", "pool_ohlcv_day", "ohlcv_hour"]) if (inject(r, 0.1)) cgFail[n] = await failure(r, "coingecko");
  for (const m of ["mint", "epoch", "poolStates", "vaults", "programs"]) if (inject(r, 0.1)) rpcFail[m] = await failure(r, "solana-rpc");
  // pools
  const nPools = r.pick([0, 1, 2, 3, 4]);
  const poolVaults: Record<string, [string, string]> = {}, poolStates: Record<string, unknown> = {}, vaults: Record<string, Any> = {};
  const poolList: unknown[] = [];
  const validPools: string[] = [];
  for (let k = 0; k < nPools; k++) {
    const a = !inject(r, 0.15) ? syn(`pool-${i}-${k}`) : r.pick(BAD.concat(["not-a-pool-address-0OIl", syn(`pool-${i}-${k}`).slice(0, 20)]));
    const quote = r.pick([SOL, SOL, USDC, syn(`other-${i}`)]);
    poolList.push(inject(r, 0.05) ? r.pick(BAD) : { attributes: { address: a, reserve_in_usd: maybe(r, String(1000 + r.int(1e6))), name: `P${k}` },
      relationships: { base_token: { data: { id: `solana_${MINT}` } }, quote_token: { data: { id: `solana_${quote}` } }, dex: { data: { id: "pumpswap" } } } });
    if (typeof a !== "string") continue;
    validPools.push(a);
    const [va, vb] = [syn(`va-${i}-${k}`), syn(`vb-${i}-${k}`)];
    poolVaults[a] = [va, vb];
    const dec = r.pick([6, 9, 0]);
    const amount = maybe(r, String(1_000_000 + r.int(1e9)), 0.2);
    const ui = typeof amount === "string" && /^[0-9]+$/.test(amount) ? (r.chance(0.1) ? "1646.04603327" : fmtUnits(BigInt(amount), dec)) : "1";
    poolStates[a] = inject(r, 0.08) ? { owner: r.pick([PUMPSWAP, "constructor", SYSTEM]), data: [r.pick(["@@@ not base64", "", "AAAA"]), "base64"] }
      : { owner: PUMPSWAP, data: [poolState(MINT, quote, va, vb), "base64"] };
    vaults[va] = inject(r, 0.05) ? r.pick(BAD) : { data: { parsed: { info: { mint: MINT, tokenAmount: { amount, decimals: maybe(r, dec), uiAmountString: maybe(r, ui) } } } } };
    vaults[vb] = { data: { parsed: { info: { mint: quote, tokenAmount: { amount: maybe(r, "5000000000"), decimals: maybe(r, 9), uiAmountString: maybe(r, "5") } } } } };
  }
  // holders
  const nHolders = r.pick([0, 3, 10, 12, 14]);
  const holders: unknown[] = [], wallets: string[] = [], programs: Record<string, unknown> = {}, accounts: Record<string, Any[]> = {};
  const mintDec = r.pick([6, 9]);
  for (let k = 0; k < nHolders; k++) {
    const isPoolHolder = validPools.length > 0 && r.chance(0.15);
    const addr = isPoolHolder ? r.pick(validPools) : !inject(r, 0.12) ? syn(`w-${i}-${k}`) : r.pick(BAD.concat(["not-a-solana-address"]));
    const rank = inject(r, 0.12) ? r.pick(BAD.concat([String(k), "0"])) : String(k + 1);
    holders.push(inject(r, 0.04) ? r.pick(BAD) : { rank, address: addr, label: "None", amount: maybe(r, "1000"), percentage: maybe(r, String((20 - k) / 2)) });
    if (typeof addr === "string" && !isPoolHolder) {
      programs[addr] = r.chance(0.1) ? r.pick([null, PUMPSWAP, SPL]) : SYSTEM;
      // A holder owned by an AMM program is a pool account (public infrastructure, P5); every other one is a wallet.
      if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr) && own(AMM_PROGRAMS, programs[addr]) === undefined) wallets.push(addr);
      const n = r.pick([0, 1, 1, 2, 3]);
      accounts[addr] = Array.from({ length: n }, () => ({ account: { data: { parsed: { info: { tokenAmount: {
        amount: maybe(r, String(r.int(1e12)), 0.15), decimals: maybe(r, inject(r, 0.05) ? mintDec + 1 : mintDec, 0.08), uiAmountString: "x" } } } } } }));
      if (inject(r, 0.05)) ownerFail[addr] = await failure(r, "solana-rpc");
    }
  }
  // OHLCV
  const T0 = 1764460800;
  const rows = (n: number, step: number) => Array.from({ length: n }, (_, k) => (inject(r, 0.06) ? r.pick(BAD.concat([[T0], "row"])) : [maybe(r, T0 - (n - k) * step, 0.06), 1, 1, 1, maybe(r, 1 + r.next(), 0.08), 100]));
  const fee = r.chance(0.3) ? [{ extension: "transferFeeConfig", state: {
    newerTransferFee: { epoch: maybe(r, 1000), maximumFee: maybe(r, r.pick(["5000000000", 5000000000, "18446744073709551615"])), transferFeeBasisPoints: maybe(r, r.pick([100, 10000, 10001])) },
    olderTransferFee: { epoch: 900, maximumFee: "1000", transferFeeBasisPoints: 50 } } }] : [];
  const mintResp = inject(r, 0.05) ? { result: { context: { slot: 1 }, value: null } }
    : { result: { context: { slot: 1 }, value: { owner: r.pick([SPL, SPL, T22]), data: inject(r, 0.04) ? ["AAAA", "base64"] : { parsed: { type: "mint", info: {
      decimals: maybe(r, mintDec, 0.08), supply: maybe(r, "1000000000000"), mintAuthority: null, freezeAuthority: null, extensions: inject(r, 0.05) ? r.pick(BAD) : fee } } } } } };
  const cg: Record<string, unknown> = {
    token: { data: { attributes: { fdv_usd: maybe(r, "1000000"), price_usd: maybe(r, "1"), name: "Fuzz", symbol: "FZ", volume_usd: { h24: maybe(r, "5000") } } } },
    info: { data: { attributes: { holders: { count: maybe(r, 100) } } } },
    pools: inject(r, 0.04) ? { data: r.pick(BAD) } : { data: poolList },
    pools_multi: { data: validPools.map((a) => ({ attributes: { address: a, reserve_in_usd: "1000" } })) },
    top_holders: inject(r, 0.04) ? { data: { attributes: { holders: r.pick(BAD) } } } : { data: { attributes: { holders } } },
    ohlcv_day: { data: { attributes: { ohlcv_list: inject(r, 0.04) ? r.pick(BAD) : rows(r.pick([0, 1, 5, 25, 40]), 86400) } } },
    pool_ohlcv_day: { data: { attributes: { ohlcv_list: rows(r.pick([0, 10, 30]), 86400) } } },
    ohlcv_hour: { data: { attributes: { ohlcv_list: rows(r.pick([0, 10, 30]), 3600) } } },
  };
  return { cg, cgFail, mintResp, epoch: maybe(r, 1000), poolStates, vaults, programs, accounts, rpcFail, ownerFail, poolVaults, wallets };
}

const T = "2026-12-01T00:00:00+00:00";
async function fakeCg(name: string) {
  const w = world!;
  if (w.cgFail[name]) throw w.cgFail[name];
  return { endpoint: name, status: 200, fetched_at: T, data: structuredClone(w.cg[name]), from_cache: false };
}
async function fakeRpc(method: string, params: unknown[]) {
  const w = world!;
  const o = (params[1] ?? {}) as Any;
  const ok = (result: unknown) => ({ result: structuredClone(result), fetched_at: T });
  if (method === "getAccountInfo") { if (w.rpcFail.mint) throw w.rpcFail.mint; return { ...(structuredClone(w.mintResp) as object), fetched_at: T }; }
  if (method === "getEpochInfo") { if (w.rpcFail.epoch) throw w.rpcFail.epoch; return ok({ epoch: w.epoch }); }
  if (method === "getMultipleAccounts" && o.dataSlice) { if (w.rpcFail.programs) throw w.rpcFail.programs; return ok({ value: (params[0] as string[]).map((a) => (a in w.programs ? { owner: w.programs[a] } : null)) }); }
  if (method === "getMultipleAccounts" && o.encoding === "base64") { if (w.rpcFail.poolStates) throw w.rpcFail.poolStates; return ok({ context: { slot: 3 }, value: (params[0] as string[]).map((a) => w.poolStates[a] ?? null) }); }
  if (method === "getMultipleAccounts") { if (w.rpcFail.vaults) throw w.rpcFail.vaults; return ok({ value: (params[0] as string[]).map((v) => w.vaults[v] ?? null) }); }
  if (method === "getTokenAccountsByOwner") { const a = params[0] as string; if (w.ownerFail[a]) throw w.ownerFail[a]; return ok({ context: { slot: 7 }, value: w.accounts[a] ?? [] }); }
  throw new Error(`unexpected RPC ${method}`);
}

/* ------------------------------------------------------------------------------------------------ invariants */
function siblingKeyLists(node: ReactNode, out: (string | null)[][] = []): (string | null)[][] {
  if (Array.isArray(node)) {
    const els = node.filter(isValidElement) as ReactElement[];
    if (els.some((e) => e.key !== null)) out.push(els.map((e) => e.key));
    for (const n of node) siblingKeyLists(n, out);
  } else if (isValidElement(node)) siblingKeyLists((node.props as { children?: ReactNode }).children, out);
  return out;
}
function leaves(x: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(x)) for (const v of x) leaves(v, out);
  else if (x && typeof x === "object") for (const v of Object.values(x)) leaves(v, out);
  else out.push(x);
  return out;
}

/** I1-I4, I6 and the registry shape, on a bundle produced by fetchBundle. */
async function checkBundle(b: Bundle, w: World | null, label: string) {
  const reg = b.fetch_meta?.components as Record<string, Any> | undefined;
  expect(reg, `${label}: registry`).toBeTruthy();
  expect(Object.keys(reg!).sort(), `${label}: every component recorded`).toEqual([...COMPONENT_IDS].sort());
  for (const [id, e] of Object.entries(reg!)) {
    expect((COMPONENT_STATES as readonly string[]).includes(e.state), `${label}: I1 ${id} state ${e.state}`).toBe(true);
    expect(e.required && e.state === "skipped", `${label}: I3 required ${id} skipped`).toBe(false);
    for (const v of Object.values(e.counts ?? {})) expect(Number.isSafeInteger(v) && (v as number) >= 0, `${label}: ${id} count`).toBe(true);
  }
  tally[completenessOf(reg) === "complete" ? "complete" : "incomplete"]++;
  tally.verifiedBalances += Object.keys((b.rpc.holders ?? {}) as object).length;
  tally.verifiedPools += Object.values((b.rpc.pools ?? {}) as Record<string, Any>).filter((p) => p?.validation?.status === "verified").length;
  if (completenessOf(reg) === "complete")
    for (const [id, e] of Object.entries(reg!)) if (e.required) expect(e.state, `${label}: I2 complete but ${id} ${e.state}`).toBe("ok");
  const { bundleTtlSeconds } = await import("@/lib/server/profileService");
  const shortTtl = Object.values(reg!).some((e: Any) => e.required && (["malformed", "failed_internal", "partial"].includes(e.state)
    || ["rate-limited", "transient", "auth-config"].includes(e.cause) || (e.state === "unavailable" && !["not-found", "invalid-request", "budget"].includes(e.cause))));
  if (shortTtl) expect(bundleTtlSeconds(b), `${label}: I6 short TTL`).toBe(60);
  // I4 / I5 (data gathering): balances and pools are verified only from strictly valid inputs; exact amounts
  const holders = (b.rpc.holders ?? {}) as Record<string, Any>;
  const mintDec = strictDec((b.rpc.mint as Any)?.decimals);
  for (const [owner, rec] of Object.entries(holders)) {
    expect(typeof rec.amount_ui === "string" && Number.isSafeInteger(rec.token_accounts), `${label}: holder record shape`).toBe(true);
    if (!w) continue;
    const accts = w.accounts[owner] ?? [];
    let sum = 0n, dec: number | null = null, valid = true;
    for (const a of accts) {
      const ta = a?.account?.data?.parsed?.info?.tokenAmount ?? {};
      const amt = strictU64(ta.amount), d = strictDec(ta.decimals);
      if (amt === null || d === null || (dec !== null && d !== dec)) { valid = false; break; }
      dec = d; sum += amt;
    }
    if (dec !== null && mintDec !== null && dec !== mintDec) valid = false;
    if (sum > U64_MAX) valid = false;
    expect(valid, `${label}: I4 balance of ${owner.slice(0, 6)} verified from invalid accounts`).toBe(true);
    expect([rec.token_accounts, rec.amount_ui], `${label}: exact balance`).toEqual([accts.length, fmtUnits(sum, dec ?? mintDec ?? 0)]);
  }
  for (const [addr, p] of Object.entries((b.rpc.pools ?? {}) as Record<string, Any>)) {
    if (p?.validation?.status !== "verified" || !w) continue;
    const [va, vb] = w.poolVaults[addr] ?? [];
    for (const v of [va, vb]) {
      const ta = w.vaults[v]?.data?.parsed?.info?.tokenAmount ?? {};
      expect(strictU64(ta.amount) !== null && strictDec(ta.decimals) !== null && strictUi(ta.uiAmountString), `${label}: I4 pool ${addr.slice(0, 6)} verified from malformed vault`).toBe(true);
    }
  }
}

/** Display rules (D-2, D-3) and the privacy boundary, on the profile view and the rendered holder ladder. */
async function checkView(b: Bundle, wallets: string[], label: string) {
  bundleOverride = () => structuredClone(b);
  (await import("@/lib/server/cache")).clearMemory();
  const svc = await import("@/lib/server/profileService");
  svc.resetNegativeCache();
  const v = await svc.getProfileView(b.mint);
  tally.chartPoints += v.chart.length;
  for (const p of v.chart) expect(Number.isFinite(p.t) && Number.isFinite(new Date(p.t * 1000).getTime()) && Number.isFinite(p.close) && p.close > 0, `${label}: D-2 chart point ${JSON.stringify(p)}`).toBe(true);
  for (const h of v.holders) {
    expect(h.rank === null || Number.isFinite(h.rank), `${label}: D-3 rank ${h.rank}`).toBe(true);
    expect(h.pct === null || Number.isFinite(h.pct), `${label}: pct ${h.pct}`).toBe(true);
    expect(h.tokenAccounts === null || Number.isSafeInteger(h.tokenAccounts), `${label}: tokenAccounts`).toBe(true);
  }
  const { HolderLadder } = await import("@/components/Panels");
  const tree = HolderLadder({ holders: v.holders, profile: v.profile });
  for (const keys of siblingKeyLists(tree)) expect(new Set(keys).size, `${label}: D-3 duplicate React keys ${JSON.stringify(keys)}`).toBe(keys.length);
  const html = renderToStaticMarkup(tree);
  expect(/NaN|Infinity/.test(html), `${label}: NaN/Infinity rendered in the holder ladder`).toBe(false);
  const pub = JSON.stringify({ profile: v.profile, meta: v.meta });
  for (const w of wallets) expect(pub.includes(w), `${label}: full wallet in public output`).toBe(false);
  for (const x of leaves(v.meta)) expect(isSafe(x), `${label}: unsafe number in meta`).toBe(true);
  bundleOverride = null;
}

/* ------------------------------------------------------------------------------------------------ A. clients */
const RA_VALUES = [null, "0", "2", "4", "5", "30", "120", "3601", "99999999999999999999", "+3s", "+60s", "-60s", "abc", "-1", "1.5", ""];
const UNSAFE_TEXT = ["9007199254740991", "9007199254740992", "9007199254740993", "18446744073709551615", "18446744073709551616", "1e400", "-9007199254740993", "1.5", "0"];
interface ClientCase { client: "rpc" | "cg"; status: number; ra: string | null; body: string; literal?: string; networkError?: string }
function clientCase(r: Rng): ClientCase {
  const client = r.pick(["rpc", "cg"] as const);
  const status = r.pick([200, 200, 200, 200, 404, 408, 429, 500, 503, 401, 403, 400]);
  const ra = r.pick(RA_VALUES);
  const literal = r.pick(UNSAFE_TEXT);
  const bodyKind = r.pick(["value", "value", "value", "invalid", "rpcerror429", "rpcerror", "null", "html"]);
  const body = bodyKind === "invalid" ? "{not json" : bodyKind === "html" ? "<html>oops</html>" : bodyKind === "null" ? "null"
    : bodyKind === "rpcerror429" ? '{"jsonrpc":"2.0","id":1,"error":{"code":429,"message":"rate limited"}}'
    : bodyKind === "rpcerror" ? '{"jsonrpc":"2.0","id":1,"error":{"code":-32005,"message":"node is behind"}}'
    : `{"jsonrpc":"2.0","id":1,"result":{"value":{"amount":${literal},"decimals":6}},"data":{"amount":${literal}}}`;
  const networkError = r.chance(0.06) ? r.pick(["TypeError", "TimeoutError"]) : undefined;
  return { client, status, ra, body, literal, networkError };
}
async function runClientCase(c: ClientCase, label: string, expectExtra?: Any) {
  const { resetCooldowns, getCooldown, cooldownKeys, COOLDOWN_KEY_RE, parseRetryAfter, IN_REQUEST_RETRY_LIMIT_S, MAX_COOLDOWN_S } = await import("@/lib/server/cooldown");
  const { UpstreamError } = await import("@/lib/server/errors");
  const { causeOf } = await import("@/lib/core/components");
  const { budget } = await import("@/lib/server/budget");
  const { rpc } = await import("@/lib/server/solana");
  const { cgGet } = await import("@/lib/server/coingecko");
  resetCooldowns();
  (await import("@/lib/server/cache")).clearMemory();
  // "+60s" / "-60s": an HTTP date relative to now (resolved at run time so corpus entries stay valid)
  const raHeader = c.ra && /^[+-][0-9]+s$/.test(c.ra) ? new Date(Date.now() + Number(c.ra.slice(0, -1)) * 1000).toUTCString() : c.ra;
  const headers: Record<string, string> = raHeader === null ? {} : { "retry-after": raHeader };
  const f = vi.fn(async () => {
    if (c.networkError) { const e = new Error("synthetic"); e.name = c.networkError; throw e; }
    return new Response(c.body, { status: c.status, headers: { "content-type": "application/json", ...headers } });
  });
  const sleeps: number[] = [];
  const sleep = async (ms: number) => { sleeps.push(ms); };
  const used0 = budget.summary().used;
  const call = (fetchImpl: typeof fetch) => (c.client === "rpc"
    ? rpc("getAccountInfo", [MINT, { encoding: "jsonParsed" }], { fetchImpl, sleep, ttlS: 0 })
    : cgGet("token", { address: MINT }, { fetchImpl, sleep, useCache: false }));
  let res: Any = null, err: Any = null;
  try { res = await call(f as unknown as typeof fetch); } catch (e) { err = e; }
  // every failure is an UpstreamError with the S2 cause of its status
  if (err) {
    tally.rejected++;
    expect(err instanceof UpstreamError, `${label}: non-upstream throw ${err}`).toBe(true);
    expect(err.failureCause, `${label}: cause`).toBe(causeOf(err.status));
  }
  const raS = parseRetryAfter(raHeader);
  const retryable = !c.networkError && (c.status === 429 || c.status === 408 || c.status >= 500);
  const maxAttempts = c.client === "rpc" ? 2 : 3;
  if (c.networkError) expect([f.mock.calls.length, err?.failureCause], `${label}: network error`).toEqual([maxAttempts, "transient"]);
  else if (retryable && raS !== null && raS >= IN_REQUEST_RETRY_LIMIT_S) {
    expect(f.mock.calls.length, `${label}: Retry-After >= 5 s: no in-request retry`).toBe(1);
    const rec = getCooldown(c.client === "rpc" ? "solana-rpc" : "coingecko");
    expect(rec?.cause, `${label}: upstream cooldown cause`).toBe(err.failureCause);
    expect(rec!.until - Date.now() <= MAX_COOLDOWN_S * 1000 + 1000, `${label}: cooldown cap`).toBe(true);
  } else if (retryable) {
    expect(f.mock.calls.length, `${label}: retries`).toBe(maxAttempts);
    if (raS !== null) for (const ms of sleeps) expect(ms, `${label}: retry waits Retry-After`).toBe(raS * 1000);
  } else if (c.status === 401 || c.status === 403) {
    expect(f.mock.calls.length, `${label}: auth: one request`).toBe(1);
    expect(getCooldown(c.client === "rpc" ? "solana-rpc:getAccountInfo" : "coingecko:token")?.cause, `${label}: endpoint cooldown`).toBe("auth-config");
    expect(getCooldown(c.client === "rpc" ? "solana-rpc" : "coingecko"), `${label}: no upstream cooldown for auth`).toBeNull();
  } else if (c.status !== 200) {
    expect([f.mock.calls.length, err?.failureCause], `${label}: permanent status`).toEqual([1, causeOf(c.status)]);
  }
  for (const k of cooldownKeys()) expect(COOLDOWN_KEY_RE.test(k), `${label}: cooldown key ${k}`).toBe(true);
  if (c.client === "cg") expect(budget.summary().used - used0, `${label}: one budget unit per request sent`).toBe(f.mock.calls.length);
  // I5 for the Solana client: unsafe integer TEXT is kept exactly; no integer-valued number outside the safe range
  if (res && c.client === "rpc") {
    for (const x of leaves(res.result)) if (typeof x === "number" && Number.isInteger(x)) expect(Number.isSafeInteger(x), `${label}: unsafe integer ${x} accepted as a number`).toBe(true);
    if (c.literal && /^-?[0-9]+$/.test(c.literal) && !Number.isSafeInteger(Number(c.literal))) expect(res.result.value.amount, `${label}: exact text`).toBe(c.literal);
  }
  // during an active cooldown a second call sends nothing and uses no budget
  const active = getCooldown(c.client === "rpc" ? "solana-rpc" : "coingecko") ?? getCooldown(c.client === "rpc" ? "solana-rpc:getAccountInfo" : "coingecko:token");
  if (active) {
    const g = vi.fn(async () => new Response("{}", { status: 200 }));
    const used1 = budget.summary().used;
    const e2 = await call(g as unknown as typeof fetch).catch((e) => e);
    expect([g.mock.calls.length, e2?.message, e2?.failureCause, budget.summary().used - used1], `${label}: cooldown`).toEqual([0, "upstream cooldown active", active.cause, 0]);
  }
  if (expectExtra) expectExtra({ res, err, calls: f.mock.calls.length, sleeps });
}

/* ------------------------------------------------------------------------------------------------ corpus helpers */
/** JSON cannot hold NaN or +-Infinity: corpus files write them as {"$num": "NaN" | "Infinity" | "-Infinity"}. */
const revive = (x: unknown): unknown => (Array.isArray(x) ? x.map(revive) : x && typeof x === "object"
  ? ("$num" in (x as object) && Object.keys(x as object).length === 1 ? Number((x as { $num: string }).$num) : Object.fromEntries(Object.entries(x as object).map(([k, v]) => [k, revive(v)]))) : x);
const corpus = (dir: string) => readdirSync(path.join(CORPUS, dir)).filter((f) => f.endsWith(".json")).sort().map((f) => revive(JSON.parse(readFileSync(path.join(CORPUS, dir, f), "utf8"))) as Any);
const golden = (n: string): Bundle => JSON.parse(readFileSync(path.join(__dirname, "..", "golden", `${n}.json`), "utf8")).bundle;
function setPath(o: Any, p: (string | number)[], v: unknown) { let c = o; for (const k of p.slice(0, -1)) c = c[k]; c[p[p.length - 1]] = v; }

/* ------------------------------------------------------------------------------------------------ the suites */
beforeEach(async () => {
  for (const k of ["NEXUS_CG_LEDGER", "NEXUS_CACHE_DIR", "NEXUS_DATA_MODE", "NEXUS_SAVE_BUNDLES_DIR", "SOLANA_RPC_URL", "NODE_TLS_REJECT_UNAUTHORIZED"]) delete process.env[k];
  process.env.COINGECKO_API_KEY = "fuzz-test-key-0123456789abcdef"; // fake key: never a real credential
  process.env.NEXUS_RPC_MIN_GAP_MS = "0";
  (await import("@/lib/server/credentials")).resetKeyCacheForTests();
  mode = "real"; world = null; bundleOverride = null;
});

describe("WS4 fuzz A: upstream clients (raw text, statuses, Retry-After)", () => {
  for (const seed of SEEDS) it(`seed ${seed}: ${CLIENT_CASES} cases`, async () => {
    const r = rngFrom(seed);
    for (let i = 0; i < CLIENT_CASES; i++) { const c = clientCase(r); await runClientCase(c, `client seed ${seed} #${i} ${JSON.stringify(c).slice(0, 160)}`); tally.client++; }
  }, 120_000);
});

describe("WS4 fuzz B: data gathering and display pipeline", () => {
  for (const seed of SEEDS) it(`seed ${seed}: ${PIPELINE_CASES} cases`, async () => {
    const { b58decode } = await import("@/lib/core/base58");
    decode = (a) => b58decode(a) ?? new Uint8Array(32);
    const { fetchBundle } = await import("@/lib/server/bundle");
    const r = rngFrom(seed + 7);
    for (let i = 0; i < PIPELINE_CASES; i++) {
      world = await makeWorld(r, i);
      mode = "pipeline";
      const label = `pipeline seed ${seed} #${i}`;
      const b = await fetchBundle(MINT);
      await checkBundle(b, world, label);
      await checkView(b, world.wallets, label);
      mode = "real";
      tally.pipeline++;
    }
  }, 300_000);
});

describe("WS4 corpus replay", () => {
  it.each(corpus("display").map((e) => [e.id, e]))("display corpus %s", async (_, e) => {
    const b = golden(e.base);
    for (const [p, v] of e.set) setPath(b, p, v);
    await checkView(b, [], `display corpus ${e.id}`);
    if (e.expect) {
      bundleOverride = () => structuredClone(b);
      (await import("@/lib/server/cache")).clearMemory();
      const v = await (await import("@/lib/server/profileService")).getProfileView(b.mint);
      bundleOverride = null;
      if ("chartLength" in e.expect) expect(v.chart.length).toBe(e.expect.chartLength);
      if ("lastRank" in e.expect) expect(v.holders.at(-1)?.rank ?? null).toBe(e.expect.lastRank);
      if ("pctOfFirstHolder" in e.expect) {
        const first = (b.cg.top_holders.data as Any).data.attributes.holders[0].address as string;
        expect(v.holders.find((h) => h.owner.startsWith(first.slice(0, 4)))?.pct ?? null).toBe(e.expect.pctOfFirstHolder);
      }
    }
    tally.corpus++;
  });
  it.each(corpus("adapters").map((e) => [e.id, e]))("adapters corpus %s", async (_, e) => {
    await runClientCase(e.case, `adapters corpus ${e.id}`, (o: Any) => {
      if (e.expect.cause !== undefined) expect(o.err?.failureCause ?? null).toBe(e.expect.cause);
      if (e.expect.calls !== undefined) expect(o.calls).toBe(e.expect.calls);
      if (e.expect.exactAmount !== undefined) expect(o.res?.result?.value?.amount).toBe(e.expect.exactAmount);
      if (e.expect.minSleepMs !== undefined) expect(Math.min(...o.sleeps)).toBeGreaterThanOrEqual(e.expect.minSleepMs);
    });
    tally.corpus++;
  });
});
