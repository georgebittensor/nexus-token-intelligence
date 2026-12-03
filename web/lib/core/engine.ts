/**
 * Methodology v0.2 analytical engine: a faithful port of prototype/nexus_solscan/engine_v2.py.
 * PURE: (bundle) -> profile. No I/O, no clock. Output keys intentionally mirror the Python
 * reference (snake_case) so parity can be checked field-by-field on shared golden vectors.
 */
import type { Bundle, ExitDoorModel, Fee, Metric, PoolRow, Profile, SaleResult, Scenario } from "./types";

export const METHODOLOGY_VERSION = "fragility-methodology/0.2";
export const MIN_LIQUIDITY_USD = 1.0;
export const COMPARABLE_WINDOW_S = 900;
const CONFLICT_REL = 0.5;
const CONFLICT_ABS_USD = 1000.0;
const CONSISTENT_REL = 0.05;
export const DROPS = [0.02, 0.1, 0.25, 0.5] as const;

export const HARD_QUOTES: Record<string, string> = {
  So11111111111111111111111111111111111111112: "SOL",
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
  USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB: "USD1",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "PYUSD",
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: "mSOL",
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: "JitoSOL",
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: "JupSOL",
};
export const KNOWN_POOL_OWNERS: Record<string, string> = {
  "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1": "Raydium AMM v4 authority",
  GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL: "Raydium CPMM authority",
};
export const AMM_PROGRAMS: Record<string, [string, "cpmm" | "concentrated"]> = {
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: ["PumpSwap AMM", "cpmm"],
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": ["Raydium AMM v4", "cpmm"],
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: ["Raydium CPMM", "cpmm"],
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: ["Raydium CLMM", "concentrated"],
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: ["Orca Whirlpool", "concentrated"],
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: ["Meteora DLMM", "concentrated"],
  Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB: ["Meteora DAMM v1", "cpmm"],
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: ["Meteora DAMM v2", "cpmm"],
};
export const RISK_EXTENSIONS: Record<string, string> = {
  permanentDelegate: "A permanent delegate can transfer or burn tokens from any account.",
  transferHook: "Every transfer invokes an external program that can reject it.",
  transferFeeConfig: "Transfers are taxed; the fee authority may be able to change the rate.",
  defaultAccountState: "New token accounts may start frozen.",
  nonTransferable: "Tokens cannot be transferred.",
  pausableConfig: "An authority can pause all transfers.",
  mintCloseAuthority: "The mint account can be closed by an authority.",
  confidentialTransferMint: "Confidential transfers hide amounts from public analytics.",
};

/* ----------------------------------------------------------------- helpers */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const NUM_RE = /^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;
/**
 * Finite number from a JSON number or a plain decimal string, else null. Mirrors num() in engine_v2.py.
 * Strings must be plain decimal notation (no whitespace, hex, underscores or words); arrays, objects and booleans
 * are rejected (Number([1]) would otherwise coerce to 1).
 */
export function num(x: unknown): number | null {
  let v: number;
  if (typeof x === "number") v = x;
  else if (typeof x === "string" && NUM_RE.test(x)) v = Number(x);
  else return null;
  return Number.isFinite(v) ? v : null;
}

/** Upstream string value (id, address, name, timestamp, message), or null for any other type. Mirrors text() in Python. */
export function text(x: unknown): string | null {
  return typeof x === "string" ? x : null;
}

/**
 * Own-property lookup with a string key. Upstream strings such as "constructor" or "__proto__" never match
 * inherited Object members, and non-string keys (arrays coerce to strings) never match at all.
 */
export function own<T>(m: Record<string, T>, k: unknown): T | undefined {
  return typeof k === "string" && Object.prototype.hasOwnProperty.call(m, k) ? m[k] : undefined;
}
const isRecord = (x: unknown): boolean => x !== null && typeof x === "object" && !Array.isArray(x);

/** ISO-8601 with seconds and an explicit timezone; hour 00-23. Mirrors _ISO_RE in engine_v2.py. */
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,6})?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;
/**
 * Epoch seconds from an ISO-8601 timestamp with a timezone (...Z or ...+00:00), else null. Mirrors ts() in engine_v2.py.
 * Rejects naive timestamps and impossible calendar dates (Date.parse would roll 30 February over to March; Python rejects it).
 */
export function ts(iso: unknown): number | null {
  if (typeof iso !== "string") return null;
  const m = ISO_RE.exec(iso);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const cal = new Date(0);
  cal.setUTCFullYear(y, mo - 1, d);
  if (y < 1 || cal.getUTCFullYear() !== y || cal.getUTCMonth() !== mo - 1 || cal.getUTCDate() !== d) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t / 1000;
}

/** Upstream value as an object, or {} for any other shape (malformed responses never crash the engine). */
export function obj(x: unknown): Any {
  return x !== null && typeof x === "object" && !Array.isArray(x) ? x : {};
}
/** Upstream value as an array, or [] for any other shape. */
export function arr(x: unknown): Any[] {
  return Array.isArray(x) ? x : [];
}
function dig(x: unknown, ...keys: string[]): Any {
  let v: Any = x;
  for (const k of keys) v = obj(v)[k];
  return v;
}
/**
 * Strict integer from a JSON number or a decimal-digit string, else null. Mirrors to_int() in engine_v2.py.
 * Booleans, arrays, objects, fractions, whitespace and values longer than 20 digits (beyond u64) are rejected.
 */
export function toInt(x: unknown): bigint | null {
  let s: string;
  if (typeof x === "string") s = x;
  else if (typeof x === "number" && Number.isInteger(x)) s = String(x);
  else if (typeof x === "bigint") s = x.toString();
  else return null;
  return /^-?[0-9]{1,20}$/.test(s) ? BigInt(s) : null;
}
const U8_MAX = 255, MAX_FEE_BPS = 10_000;

/* M1.5 B1 numeric limits and parsers, identical in engine_v2.py (shared limit cases: tests/fixtures/b1_cases.json).
 * Used by the data-gathering layer (WS1) and by the engine's fee fields and display integers (WS3). */
/** Largest unsigned 64-bit value (raw Solana token amounts). */
export const U64_MAX = 18446744073709551615n;
/** Largest integer JavaScript represents exactly (2^53 - 1); the same bound applies to negative values. */
export const SAFE_INT_MAX = Number.MAX_SAFE_INTEGER;
/**
 * Full-width unsigned 64-bit value. Accepted ONLY as decimal TEXT of 1-20 digits (no sign, whitespace or exponent),
 * compared exactly against U64_MAX; JSON numbers are never accepted because they may already have been rounded.
 */
export function parseU64Str(x: unknown): bigint | null {
  if (typeof x !== "string" || !/^[0-9]{1,20}$/.test(x)) return null;
  const v = BigInt(x);
  return v <= U64_MAX ? v : null;
}
/**
 * Safe integer from a whole JSON number within +/-SAFE_INT_MAX, or from digit text in that range, limited to [lo, hi].
 * JSON numbers outside the safe range are rejected (never rounded or saturated).
 */
export function parseSafeInt(x: unknown, lo = -SAFE_INT_MAX, hi = SAFE_INT_MAX): number | null {
  let v: number;
  if (typeof x === "number") {
    if (!Number.isSafeInteger(x)) return null;
    v = x;
  } else if (typeof x === "string" && /^-?[0-9]{1,16}$/.test(x)) {
    v = Number(x);
    if (!Number.isSafeInteger(v)) return null;
  } else return null;
  if (v === 0) v = 0; // normalise -0
  return v >= lo && v <= hi ? v : null;
}
/** Integer passed through for display (slot, token_decimals, token_accounts, rank): a safe integer, else null. */
export function intField(x: unknown): number | null {
  return parseSafeInt(x);
}
/** maximumFee (B1): exact u64 decimal text, or a JSON number within the safe range. */
function feeAmount(x: unknown): bigint | null {
  if (typeof x === "string") return parseU64Str(x);
  const v = parseSafeInt(x, 0, SAFE_INT_MAX);
  return v === null ? null : BigInt(v);
}
/** Non-negative safe integer (epochs, B1) as a bigint, else null. */
function safeU(x: unknown, hi = SAFE_INT_MAX): bigint | null {
  const v = parseSafeInt(x, 0, hi);
  return v === null ? null : BigInt(v);
}
class UnparseableFeeConfig extends Error {}

function relId(rel: Any): string | null {
  const i = dig(rel, "data", "id");
  if (typeof i !== "string") return null;
  const k = i.indexOf("_");
  return k >= 0 ? i.slice(k + 1) : i;
}

export function short(a: string | null | undefined): string | null | undefined {
  return a && a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a;
}

function metric(
  key: string, name: string, formula: string, unit: string, value: number | string | null, status: Metric["status"],
  o: Partial<Pick<Metric, "inputs" | "sources" | "retrieved_at" | "confidence" | "interpretation" | "limitations" | "assumptions">> = {},
): Metric {
  return {
    key, name, formula, unit, value, status,
    inputs: o.inputs ?? {},
    sources: (o.sources ?? []).filter((s): s is string => !!text(s)),
    retrieved_at: (o.retrieved_at ?? []).filter((t): t is string => !!text(t)),
    confidence: value !== null ? (o.confidence ?? "none") : "none",
    interpretation: o.interpretation ?? "",
    limitations: o.limitations ?? [],
    assumptions: o.assumptions ?? [],
  };
}

function unavailable(key: string, name: string, formula: string, unit: string, reason: string,
  o: Parameters<typeof metric>[6] = {}): Metric {
  return metric(key, name, formula, unit, null, "unavailable", { ...o, interpretation: `Unavailable: ${reason}` });
}

function cg(b: Bundle, name: string): [Any, string | null, string | null] {
  const e: Any = obj(own(obj(b.cg), name));
  return [e.data, text(e.endpoint), text(e.fetched_at)];
}

/**
 * Correctly rounded sum of doubles (D-5, M1.5): Shewchuk's exact partials with a final round-half-even correction,
 * the algorithm behind CPython's math.fsum, written out so that exact_sum() in engine_v2.py performs the same IEEE-754
 * double operations in the same order. The result is the exact sum rounded once, so it does not depend on the order
 * of the terms or on the language. Mirrors exact_sum() in engine_v2.py.
 * Shared rules: an empty list sums to 0; a zero result is +0; any NaN, or both +Infinity and -Infinity, gives NaN,
 * otherwise an infinity gives that infinity; if a finite intermediate overflows, the exact sum is computed with integers
 * instead (exactRationalSum), so the result is still the exact sum rounded once (+/-Infinity beyond the double range).
 */
export function exactSum(xs: number[]): number {
  if (!xs.every(Number.isFinite)) {
    if (xs.some(Number.isNaN) || (xs.includes(Infinity) && xs.includes(-Infinity))) return NaN;
    return xs.includes(Infinity) ? Infinity : -Infinity;
  }
  const partials: number[] = [];
  for (let x of xs) {
    let i = 0;
    for (let j = 0; j < partials.length; j++) {
      let y = partials[j];
      if (Math.abs(x) < Math.abs(y)) [x, y] = [y, x];
      const hi = x + y;
      if (!Number.isFinite(hi)) return exactRationalSum(xs);
      const lo = y - (hi - x);
      if (lo) partials[i++] = lo;
      x = hi;
    }
    partials.length = i;
    partials.push(x);
  }
  let n = partials.length;
  if (n === 0) return 0;
  n -= 1;
  let hi = partials[n], lo = 0;
  while (n > 0) {
    const x = hi;
    n -= 1;
    const y = partials[n];
    hi = x + y;
    lo = y - (hi - x);
    if (lo) break;
  }
  if (n > 0 && ((lo < 0 && partials[n - 1] < 0) || (lo > 0 && partials[n - 1] > 0))) {
    const y = lo * 2;
    const x = hi + y;
    if (y === x - hi) hi = x;
  }
  if (!Number.isFinite(hi)) return exactRationalSum(xs);
  return hi === 0 ? 0 : hi; // -0 -> 0, as reduce() starting from 0 gave
}
/**
 * Exact sum of finite doubles with BigInt arithmetic: every finite double is an integer multiple of 2^-1074, so the
 * terms are added exactly in those units and the total is rounded once to the nearest double, ties to even;
 * +/-Infinity beyond the double range, 0 as +0. Mirrors _exact_rational_sum() in engine_v2.py.
 */
function exactRationalSum(xs: number[]): number {
  const dv = new DataView(new ArrayBuffer(8));
  let total = 0n;
  for (const x of xs) {
    dv.setFloat64(0, x);
    const b = dv.getBigUint64(0);
    const ex = Number((b >> 52n) & 0x7ffn);
    const frac = b & 0xfffffffffffffn;
    const units = ex === 0 ? frac : (frac | 0x10000000000000n) << BigInt(ex - 1); // value / 2^-1074
    total += b >> 63n ? -units : units;
  }
  if (total === 0n) return 0;
  const neg = total < 0n;
  let a = neg ? -total : total;
  const len = a.toString(2).length;
  let e = 0; // the value is a * 2^(e - 1074) with a < 2^53 after rounding
  if (len > 53) {
    e = len - 53;
    const rem = a & ((1n << BigInt(e)) - 1n), half = 1n << BigInt(e - 1);
    a >>= BigInt(e);
    if (rem > half || (rem === half && (a & 1n) === 1n)) a += 1n;
    if (a === 1n << 53n) { a >>= 1n; e += 1; }
  }
  if (e > 2045) return neg ? -Infinity : Infinity; // above (2^53 - 1) * 2^971, the largest double
  const v = Number(a) * 2 ** (e - 1074);
  return neg ? -v : v;
}
const sum = exactSum;
function maxBy<T>(xs: T[], f: (x: T) => number): T {
  let best = xs[0];
  for (const x of xs) if (f(x) > f(best)) best = x; // first maximum wins (matches Python max)
  return best;
}
/** Holder sort key: numeric rank, missing or invalid ranks last (rank 0 is a rank). Mirrors by_rank() in engine_v2.py. */
export const byRank = (h: Any) => num(h.rank) ?? 1e9;

/* ------------------------------------------------------- Token-2022 fees */
export function transferFee(rpcMint: Any, epoch: number | bigint | null | undefined): Fee | null {
  if (rpcMint === null || typeof rpcMint !== "object" || Array.isArray(rpcMint) || !Object.keys(rpcMint).length) return null;
  const ext = arr(rpcMint.extensions).map(obj).find((e: Any) => e.extension === "transferFeeConfig");
  if (!ext) return null;
  const st = obj(ext.state);
  const newer = obj(st.newerTransferFee);
  const older = obj(st.olderTransferFee);
  // Mirror Python dict.get(key, 0): default only when the key is ABSENT (a present null stays null -> unparseable).
  const getOr0 = (o: Any, k: string) => (o[k] === undefined ? 0 : o[k]);
  const ep = typeof epoch === "bigint" ? epoch : typeof epoch === "number" && Number.isInteger(epoch) ? BigInt(epoch) : null;
  const newerEpoch = safeU(getOr0(newer, "epoch"));
  if (newerEpoch === null) throw new UnparseableFeeConfig("newerTransferFee.epoch");
  const active = ep === null || newerEpoch <= ep ? newer : older;
  const dec = rpcMint.decimals === undefined || rpcMint.decimals === null ? 0n : safeU(rpcMint.decimals, U8_MAX);
  const maxRaw = feeAmount(getOr0(active, "maximumFee"));
  const bps = safeU(getOr0(active, "transferFeeBasisPoints"), MAX_FEE_BPS);
  // B1 / Token-2022 bounds: decimals u8, maximumFee u64 (exact text, or a safe JSON number), basis points 0..10,000.
  // Anything else is malformed (a negative exponent would make 10n ** dec throw a RangeError).
  if (dec === null || maxRaw === null || bps === null) throw new UnparseableFeeConfig("maximumFee/transferFeeBasisPoints/decimals");
  // maximumFee is a raw u64 amount: divide via BigInt-safe math to avoid precision loss in the integer part
  const scale = 10n ** dec;
  const maxFeeTokens = Number(maxRaw / scale) + Number(maxRaw % scale) / Number(scale);
  return {
    bps: Number(bps),
    max_fee_tokens: maxFeeTokens,
    epoch_known: ep !== null,
    pending_change: feeFields(newer).some((v, i) => v !== feeFields(older)[i]),
    authority_set: !!text(st.transferFeeConfigAuthority),
  };
}

/** The fee-relevant fields of one transferFee entry, parsed (key order and extra keys do not matter). Mirrors _fee_fields(). */
const feeFields = (cfg: Any): (bigint | null)[] => [safeU(cfg.epoch), feeAmount(cfg.maximumFee), safeU(cfg.transferFeeBasisPoints, MAX_FEE_BPS)];

export function feeTokens(dx: number, fee: Fee | null): number {
  if (!fee || dx <= 0) return 0;
  return Math.min((dx * fee.bps) / 10_000, fee.max_fee_tokens);
}

/* ------------------------------------------------------------------ pools */
export function parsePools(b: Bundle, fdv: number | null): PoolRow[] {
  const mint = text(b.mint);
  const [data, , poolsT] = cg(b, "pools");
  const [multi, , multiT] = cg(b, "pools_multi");
  const dexNames: Record<string, string | null> = Object.create(null);
  for (const i0 of arr(dig(data, "included"))) {
    const i = obj(i0);
    if (i.type === "dex" && typeof i.id === "string") dexNames[i.id] = text(obj(i.attributes).name);
  }
  const comp: Record<string, Any> = Object.create(null);
  for (const p of arr(dig(multi, "data"))) {
    const k = text(obj(obj(p).attributes).address);
    if (k) comp[k] = obj(obj(p).attributes);
  }
  const rpc: Any = obj(b.rpc);
  const onchain: Any = obj(rpc.pools);
  const readT = ts(dig(rpc, "pools_read", "fetched_at"));
  // Reported TVL comes from `pools`, balances from `pools_multi`: use the larger time gap.
  const cgTimes = [ts(poolsT), ts(multiT)].filter((t): t is number => t !== null);
  const seen = new Set<string>();
  const out: PoolRow[] = [];
  for (const p0 of arr(dig(data, "data"))) {
    const p = obj(p0);
    const a = obj(p.attributes);
    const rel = obj(p.relationships);
    const addr = text(a.address);
    if (!addr || seen.has(addr)) continue;
    seen.add(addr);
    const base = relId(rel.base_token);
    const quote = relId(rel.quote_token);
    if (!mint || (mint !== base && mint !== quote)) continue;
    const tokenIsBase = base === mint;
    const counter = (tokenIsBase ? quote : base) as string;
    const dex = relId(rel.dex);
    const tvl = num(a.reserve_in_usd);
    const tp = num(tokenIsBase ? a.base_token_price_usd : a.quote_token_price_usd);
    const cp = num(tokenIsBase ? a.quote_token_price_usd : a.base_token_price_usd);
    const c = own(comp, addr) ?? {};
    const compTok = num(c[tokenIsBase ? "base_token_balance" : "quote_token_balance"]);
    const compCtr = num(c[tokenIsBase ? "quote_token_balance" : "base_token_balance"]);
    const oc = obj(own(onchain, addr));
    const prog = text(oc.owner_program);
    let design: PoolRow["design"] = "unknown";
    let programName: string | null = null;
    const layout = own(AMM_PROGRAMS, prog);
    if (layout) [programName, design] = layout;
    const val = obj(oc.validation);
    const verified = val.status === "verified" && val.counter_mint === counter
      && num(dig(val, "token_amount", "ui")) !== null && num(dig(val, "counter_amount", "ui")) !== null;
    // Identity reflects what the ENGINE accepted, not merely the status string in the input.
    const status: string | null = typeof val.status === "string" && val.status ? val.status : null;
    let identity: string, identityReason: string | null;
    if (verified) [identity, identityReason] = ["verified", text(val.reason)];
    else if (status === "verified") [identity, identityReason] = ["unverified", "validation record incomplete or counter asset mismatch"];
    else [identity, identityReason] = [status ?? (prog && !layout ? "unsupported-program" : "not-checked"), text(val.reason)];
    const pool: PoolRow = {
      address: addr, name: text(a.name), dex, dex_name: dex && dex in dexNames ? (dexNames[dex] ?? null) : dex, program: programName, design,
      tvl_usd: tvl, volume_24h_usd: num(dig(a, "volume_usd", "h24")), counter_asset: counter, counter_symbol: own(HARD_QUOTES, counter) ?? null,
      hard_quote: own(HARD_QUOTES, counter) !== undefined, token_is_base: tokenIsBase, token_price_usd: tp, counter_price_usd: cp,
      composition: compTok !== null || compCtr !== null ? { token: compTok, counter: compCtr } : null,
      identity, identity_reason: identityReason, onchain: null, reconciliation: null,
      exit_usd: null, exit_basis: "unavailable", effective_tvl_usd: null, implausible: false, core: false,
    };
    if (verified) {
      const tokAmt = num(dig(val, "token_amount", "ui")) as number;
      const ctrAmt = num(dig(val, "counter_amount", "ui")) as number;
      pool.onchain = {
        token_vault: text(val.token_vault), counter_vault: text(val.counter_vault), token_amount: tokAmt, counter_amount: ctrAmt,
        token_decimals: intField(dig(val, "token_amount", "decimals")), slot: intField(dig(rpc, "pools_read", "slot")),
        observed_at: text(dig(rpc, "pools_read", "fetched_at")),
      };
      const gap = readT !== null && cgTimes.length ? Math.max(...cgTimes.map((t) => Math.abs(readT - t))) : null;
      const rec: Any = { time_gap_s: gap, comparable: gap !== null && gap <= COMPARABLE_WINDOW_S };
      if (tp !== null && cp !== null) {
        const vTok = tokAmt * tp;
        const vCtr = ctrAmt * cp;
        Object.assign(pool.onchain, { token_side_usd: vTok, counter_side_usd: vCtr, value_usd: vTok + vCtr });
        if (tvl !== null) {
          const d = vTok + vCtr - tvl;
          const denom = Math.max(Math.abs(tvl), Math.abs(vTok + vCtr));
          const relD = tvl || vTok + vCtr ? Math.abs(d) / denom : 0.0;
          const status = relD <= CONSISTENT_REL ? "consistent" : relD > CONFLICT_REL && Math.abs(d) > CONFLICT_ABS_USD ? "conflict" : "minor-difference";
          Object.assign(rec, { reported_usd: tvl, onchain_usd: vTok + vCtr, diff_usd: d, rel_diff: relD, status: rec.comparable ? status : "not-comparable" });
        }
      }
      if (compTok !== null) rec.token_balance_diff = { coingecko: compTok, onchain: tokAmt, abs_diff: tokAmt - compTok };
      if (compCtr !== null) rec.counter_balance_diff = { coingecko: compCtr, onchain: ctrAmt, abs_diff: ctrAmt - compCtr };
      pool.reconciliation = rec;
    }
    const rec: Any = pool.reconciliation ?? {};
    if (pool.onchain && rec.comparable && pool.onchain.counter_side_usd !== undefined && pool.onchain.counter_side_usd !== null) {
      pool.exit_usd = pool.onchain.counter_side_usd;
      pool.exit_basis = "on-chain (verified vaults)";
      pool.effective_tvl_usd = pool.onchain.value_usd ?? null;
    } else if (compCtr !== null && cp !== null) {
      pool.exit_usd = compCtr * cp;
      pool.exit_basis = "CoinGecko composition";
      pool.effective_tvl_usd = compTok !== null && tp !== null ? compTok * tp + compCtr * cp : tvl;
    } else if (tvl !== null) {
      pool.exit_usd = tvl / 2;
      pool.exit_basis = "estimate (TVL/2)";
      pool.effective_tvl_usd = tvl;
    }
    pool.implausible = !!(fdv && tvl && tvl > 2 * fdv);
    pool.core = !!(pool.hard_quote && !pool.implausible && (pool.effective_tvl_usd ?? 0) >= MIN_LIQUIDITY_USD);
    out.push(pool);
  }
  return out;
}

/* -------------------------------------------------------------- Exit Door */
export function cpmmSale(dx: number, X: number, Y: number, fee: Fee | null): SaleResult {
  const f = feeTokens(dx, fee);
  const net = Math.max(dx - f, 0.0);
  const proceeds = X + net > 0 ? (Y * net) / (X + net) : 0.0;
  const post = X + net > 0 ? (X / (X + net)) ** 2 : 0.0;
  return {
    tokens_sold: dx, transfer_fee_tokens: f, tokens_into_pool: net, proceeds_usd: proceeds,
    avg_execution_price_ratio: dx > 0 && X > 0 ? proceeds / (dx * (Y / X)) : null,
    marginal_price_change: post - 1.0,
  };
}

export function saleForMarginalDrop(d: number, X: number, Y: number, fee: Fee | null, price: number): number {
  const net = X * (1 / Math.sqrt(1 - d) - 1);
  if (!fee || fee.bps === 0) return net * price;
  let gross = net / (1 - fee.bps / 10_000);
  if (gross - net > fee.max_fee_tokens) gross = net + fee.max_fee_tokens;
  return gross * price;
}

export const EXIT_DOOR_ASSUMPTIONS = [
  "Hypothetical instantaneous sale into on-chain pools paired with hard quote assets; not a live quote.",
  "Pools are merged and treated as constant-product (x*y=k); for fee-less CPMM pools at one price this equals optimal routing.",
  "Concentrated-liquidity pools (CLMM/DLMM/Whirlpool) are approximated by a CPMM with the same counter-asset value; " +
    "real depth can be higher near the current price and lower once liquidity ranges are exhausted.",
  "LP/protocol swap fees are NOT deducted; Token-2022 transfer fees ARE deducted when present.",
  "No arbitrage, aggregator routing to other venues, or CEX liquidity is assumed.",
];

export function exitDoorModel(pools: PoolRow[], price: number | null, fee: Fee | null, feeUnknown = false): ExitDoorModel {
  const assumptions = feeUnknown
    ? [...EXIT_DOOR_ASSUMPTIONS, "Token-2022 transfer-fee configuration could not be parsed: transfer fees are NOT deducted, " +
      "so modelled proceeds may be overstated (confidence capped at low)."]
    : EXIT_DOOR_ASSUMPTIONS;
  if (!price || price <= 0) return { status: "unavailable", reason: "token price unavailable", assumptions };
  const usable = pools.filter((p) => p.core && (p.exit_usd ?? 0) >= MIN_LIQUIDITY_USD);
  if (!usable.length) return { status: "unavailable", reason: "no hard-quote pools with counter-asset reserves >= $1", assumptions };
  const Y = sum(usable.map((p) => p.exit_usd as number));
  const cpY = sum(usable.filter((p) => p.design === "cpmm").map((p) => p.exit_usd as number));
  const verY = sum(usable.filter((p) => p.exit_basis !== "estimate (TVL/2)").map((p) => p.exit_usd as number));
  const largest = maxBy(usable, (p) => p.exit_usd as number);
  const ly = largest.exit_usd as number;
  const conf = (yC: number, yT: number, yB: number): Scenario["confidence"] => {
    if (yT < MIN_LIQUIDITY_USD) return "unavailable";
    const s = yC / yT, q = yB / yT;
    return s >= 0.8 && q >= 0.8 ? "high" : s >= 0.5 && q >= 0.5 ? "medium" : "low";
  };
  const defs: [string, string, number, number, number][] = [
    ["baseline", "Current modelled liquidity", Y, cpY, verY],
    ["halved", "Proportional 50% liquidity withdrawal", Y / 2, cpY / 2, verY / 2],
    ["largest_removed", `Largest eligible pool removed (${largest.name || largest.address})`, Y - ly,
      cpY - (largest.design === "cpmm" ? ly : 0.0), verY - (largest.exit_basis !== "estimate (TVL/2)" ? ly : 0.0)],
  ];
  const scenarios: Record<string, Scenario> = {};
  for (const [key, label, yT, yC, yB] of defs) {
    let c = conf(yC, yT, yB);
    if (feeUnknown && (c === "high" || c === "medium")) c = "low";
    const X = yT / price;
    const depth: Record<string, number | null> = {};
    for (const d of DROPS) depth[`-${Math.round(d * 100)}%`] = c !== "unavailable" ? saleForMarginalDrop(d, X, yT, fee, price) : null;
    scenarios[key] = {
      label, Y_usd: yT, X_tokens: X, cpmm_share: yT > 0 ? yC / yT : null, measured_share: yT > 0 ? yB / yT : null,
      confidence: c, depth_usd: depth,
    };
  }
  return {
    status: "ok", price_usd: price, transfer_fee: fee, scenarios, assumptions,
    pools_used: [...usable].sort((a, b) => (b.exit_usd as number) - (a.exit_usd as number))
      .map((p) => ({ address: p.address, name: p.name, design: p.design, exit_usd: p.exit_usd as number, basis: p.exit_basis })),
    largest_pool: largest.address,
  };
}

/* ------------------------------------------------------------- volatility */
export function volReturns(rows: Any[], nowTs: number, step: number) {
  const pts: [number, number][] = [];
  for (const r of arr(rows)) {
    if (!Array.isArray(r) || r.length <= 4) continue;
    const t = num(r[0]), c = num(r[4]);
    if (t === null || !(c && c > 0)) continue;
    pts.push([Math.trunc(t), c]);
  }
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const complete = pts.filter(([t]) => t + step <= nowTs);
  const rets: number[] = [];
  let gaps = 0;
  for (let i = 1; i < complete.length; i++) {
    const [t0, c0] = complete[i - 1], [t1, c1] = complete[i];
    if (t1 - t0 === step) rets.push(Math.log(c1 / c0));
    else gaps += 1;
  }
  return { pts, complete, rets, gaps };
}

function volatility(b: Bundle, nowTs: number): Metric {
  const series: [string, string, number][] = [
    ["token daily OHLCV", "ohlcv_day", 86400], ["largest-pool daily OHLCV", "pool_ohlcv_day", 86400], ["token hourly OHLCV", "ohlcv_hour", 3600],
  ];
  let best: [string, Any[], [string, string | null, number], number] | null = null;
  for (const [label, name, step] of series) {
    const [d, ep, t] = cg(b, name);
    if (!ep) continue;
    const rows = arr(dig(d, "data", "attributes", "ohlcv_list"));
    const n = volReturns(rows, nowTs, step).rets.length;
    if (best === null || (step === 86400 && n > best[3]) || (best[3] < 7 && n >= 7)) best = [label, rows, [ep, t, step], n];
    if (step === 86400 && n >= 20) break;
  }
  const key = "volatility", name = "Historical return volatility";
  if (!best) return unavailable(key, name, "stdev of log returns", "annualised", "no OHLCV series");
  const [label, rows, [ep, t, step]] = best;
  const ppy = Math.round((365 * 86400) / step);
  const res = step === 86400 ? "day" : "hour";
  const formula = `r = ln(C_t/C_(t-1)) over consecutive complete ${res} candles; sigma = stdev(r, ddof=1); annualised sigma*sqrt(${ppy})`;
  const { pts, complete, rets, gaps } = volReturns(rows, nowTs, step);
  const inputs: Any = { series: label, resolution: res, candles: pts.length, returns_used: rets.length, gaps_skipped: gaps };
  const lim = ["Backward-looking; not a forecast.", "Periods without trades are absent; returns only between consecutive candles."];
  if (rets.length < 7)
    return unavailable(key, name, formula, "annualised", `fewer than 7 returns (${rets.length})`, { inputs, sources: [ep], retrieved_at: [t as string], limitations: lim });
  const n = rets.length;
  const m = sum(rets) / n;
  const sd = Math.sqrt(sum(rets.map((x) => (x - m) ** 2)) / (n - 1));
  let peak = complete[0][1], mdd = 0.0;
  for (const [, c] of complete) { peak = Math.max(peak, c); mdd = Math.min(mdd, c / peak - 1); }
  inputs.sigma_per_period = sd;
  inputs.max_drawdown = mdd;
  const ann = sd * Math.sqrt(ppy);
  return metric(key, name, formula, "annualised stdev (1.0 = 100%)", ann, n >= 20 ? "ok" : "partial", {
    inputs, sources: [ep], retrieved_at: [t as string], confidence: n >= 20 && step === 86400 ? "high" : "low",
    interpretation: `${res}-level log-return stdev ${(sd * 100).toFixed(2)}%; annualised ${(ann * 100).toFixed(0)}% over ${n} returns.`,
    limitations: lim.concat(step !== 86400 ? ["Hourly series: not comparable with daily-based figures."] : []),
  });
}

function authority(kind: "mint" | "freeze", rpcMint: Any, cgValue: Any): Metric {
  const key = `${kind}_authority`, name = `${kind[0].toUpperCase()}${kind.slice(1)} authority`;
  const formula = `${kind}Authority of the mint account (getAccountInfo jsonParsed); cross-checked with CoinGecko token info`;
  const cgv = text(cgValue);
  const cgn = cgv === null || cgv === "None" || cgv === ""
    ? null : ["no", "false", "none"].includes(cgv.toLowerCase()) ? "revoked" : "active";
  const ok = !!(rpcMint && rpcMint.exists === true && rpcMint.is_token_mint === true);
  if (!ok) {
    if (cgn === null) return unavailable(key, name, formula, "categorical", "on-chain mint account not read");
    return metric(key, name, formula, "categorical", cgn, "partial", { inputs: { coingecko: cgv }, confidence: "low",
      interpretation: "On-chain read unavailable; CoinGecko value shown." });
  }
  const v = text(rpcMint[`${kind}_authority`]);
  const st = v ? "active" : "revoked";
  const agree = cgn === null ? null : cgn === st;
  return metric(key, name, formula, "categorical", st, "ok", {
    inputs: { onchain_authority: v, coingecko: cgv, sources_agree: agree, slot: intField(rpcMint.slot) },
    sources: ["solana-rpc:getAccountInfo"], retrieved_at: [text(rpcMint.fetched_at) as string], confidence: agree !== false ? "high" : "medium",
    interpretation: v ? "An authority can still " + (kind === "mint" ? "mint new supply." : "freeze token accounts.") : "Revoked (null) on-chain.",
    limitations: ["An active authority may be a multisig/DAO; Token-2022 extensions can grant similar powers."],
  });
}

/* --------------------------------------------------------------- profile */
export function computeProfile(b: Bundle): Profile {
  const mint = text(b.mint);
  const asOf = ts(b.assembled_at) ?? 0.0;
  const [tok, tokEp, tokT] = cg(b, "token");
  const [info] = cg(b, "info");
  const [, poolsEp, poolsT] = cg(b, "pools");
  const [hold, holdEp, holdT] = cg(b, "top_holders");
  const rpc: Any = obj(b.rpc);
  const m0 = rpc.mint;
  const rpcMint: Any = m0 !== null && typeof m0 === "object" && !Array.isArray(m0) ? m0 : null;
  const ta: Any = obj(dig(tok, "data", "attributes"));
  const ia: Any = obj(dig(info, "data", "attributes"));
  const price = num(ta.price_usd), fdv = num(ta.fdv_usd), mcap = num(ta.market_cap_usd);
  const pools = parsePools(b, fdv);
  const core = pools.filter((p) => p.core);
  let fee: Fee | null = null, feeUnparseable = false;
  try {
    fee = transferFee(rpcMint, safeU(rpc.epoch));
  } catch (e) {
    if (!(e instanceof UnparseableFeeConfig)) throw e;
    feeUnparseable = true;
  }
  const M: Record<string, Metric> = {};

  // 1. exit liquidity / FDV
  const f1 = "L_exit / FDV; L_exit = sum of counter-asset USD in core pools (on-chain verified > CoinGecko composition > TVL/2 estimate)";
  const exitLiq = pools.length ? sum(core.filter((p) => p.exit_usd !== null).map((p) => p.exit_usd as number)) : null;
  const est = core.filter((p) => p.exit_basis === "estimate (TVL/2)").length;
  if (exitLiq === null || !fdv) M.liquidity_to_fdv = unavailable("liquidity_to_fdv", "Exit liquidity / FDV", f1, "ratio", "pools or FDV unavailable");
  else M.liquidity_to_fdv = metric("liquidity_to_fdv", "Exit liquidity / FDV", f1, "ratio", exitLiq / fdv, "ok", {
    inputs: { exit_liquidity_usd: exitLiq, fdv_usd: fdv, core_pools: core.length, estimated_pools: est },
    sources: [tokEp as string, poolsEp as string, "solana-rpc:pool state + vaults"], retrieved_at: [tokT as string, poolsT as string],
    confidence: est === 0 ? "high" : "medium",
    interpretation: "Share of fully diluted value backed by counter-assets in on-chain pools. Reserves are not executable proceeds (see Exit Door).",
    limitations: ["First page of pools only (<=20).", "CEX liquidity excluded.", "FDV includes locked supply."],
  });

  // 2. turnover
  const tvl = sum(core.map((p) => p.effective_tvl_usd as number));
  const vol = sum(core.map((p) => p.volume_24h_usd ?? 0));
  const f2 = "V_24h / TVL over core pools";
  if (!core.length || tvl < MIN_LIQUIDITY_USD) M.turnover = unavailable("turnover", "24h turnover", f2, "1/day", "no core pool liquidity");
  else M.turnover = metric("turnover", "24h turnover", f2, "1/day", vol / tvl, "ok", {
    inputs: { volume_24h_usd: vol, tvl_usd: tvl }, sources: [poolsEp as string], retrieved_at: [poolsT as string], confidence: "medium",
    interpretation: "Times core-pool liquidity traded in 24h; >10x is typical of launch-phase or automated trading.",
    limitations: ["Volume includes bot/arbitrage and possible wash trading."],
  });

  // 3. largest-pool share
  const f3 = "max(TVL_i)/sum(TVL_i) over core pools; HHI = sum s_i^2";
  if (!core.length || tvl < MIN_LIQUIDITY_USD)
    M.largest_pool_share = unavailable("largest_pool_share", "Largest-pool concentration", f3, "share", "no core pool liquidity");
  else {
    const shares = core.map((p) => (p.effective_tvl_usd as number) / tvl).sort((a, b) => b - a);
    const hhi = sum(shares.map((s) => s * s));
    const top = maxBy(core, (p) => p.effective_tvl_usd as number);
    M.largest_pool_share = metric("largest_pool_share", "Largest-pool concentration", f3, "share", shares[0], pools.length >= 20 ? "partial" : "ok", {
      inputs: { largest_pool: top.address, largest_pool_name: top.name, hhi, effective_pools: 1 / hhi },
      sources: [poolsEp as string], retrieved_at: [poolsT as string], confidence: pools.length >= 20 ? "medium" : "high",
      interpretation: "Dependence of on-chain depth on a single pool.", limitations: ["First page of pools only."],
    });
  }

  // 4. holders
  const holders: Any[] = arr(dig(hold, "data", "attributes", "holders")).filter((h) => h !== null && typeof h === "object" && !Array.isArray(h));
  const poolAddrs = new Set(pools.map((p) => p.address));
  const progs: Any = obj(rpc.holder_owner_programs);
  const excluded: Any[] = [], nonPool: Any[] = [];
  for (const h of [...holders].sort((x, y) => byRank(x) - byRank(y))) {
    const a = text(h.address); // non-string addresses are treated as missing
    const layout = a ? own(AMM_PROGRAMS, text(own(progs, a))) : undefined;
    const why = (a !== null && poolAddrs.has(a) ? "liquidity pool account" : null)
      || own(KNOWN_POOL_OWNERS, a) || (layout ? `AMM pool account (${layout[0]})` : null);
    (why ? excluded : nonPool).push({ ...h, _why: why });
  }
  const hb: Any = obj(rpc.holders);
  // Only well-formed balance records (objects) count as on-chain checked.
  const verification = [...excluded, ...nonPool].sort((x, y) => byRank(x) - byRank(y))
    .filter((h) => text(h.address) && isRecord(own(hb, h.address))).map((h) => {
    const rec = own(hb, h.address) as Any;
    const amt = num(h.amount);
    const onchainAmt = num(rec.amount_ui);
    return {
      rank: intField(h.rank), owner: h._why ? h.address : short(h.address), token_accounts: intField(rec.token_accounts),
      rel_diff: amt && onchainAmt !== null ? Math.abs(onchainAmt - amt) / amt : null, is_pool: !!h._why,
    };
  });
  const f4 = "sum of the 10 largest non-pool owner balances / total supply";
  if (nonPool.length >= 10) {
    const v4 = sum(nonPool.slice(0, 10).map((h) => num(h.percentage) ?? 0));
    const matched = verification.filter((v) => v.rel_diff !== null && v.rel_diff < 0.01).length;
    M.top10_holder_share = metric("top10_holder_share", "Top-10 holder concentration (ex-pools)", f4, "% of supply", v4, "ok", {
      inputs: {
        raw_top10_pct: sum([...holders].sort((x, y) => byRank(x) - byRank(y)).slice(0, 10).map((h) => num(h.percentage) ?? 0)),
        excluded: excluded.map((h) => ({ address: h.address, reason: h._why, pct: num(h.percentage) })),
        onchain_verified: matched, onchain_checked: verification.length, verification,
      },
      sources: [holdEp as string, "solana-rpc:getTokenAccountsByOwner"], retrieved_at: [holdT as string],
      confidence: verification.length && matched >= 8 ? "high" : "medium",
      interpretation: "Supply held by the ten largest non-pool owners (aggregated across their token accounts).",
      limitations: ["CoinGecko holder data is Beta.", "Exchanges/custodians appear as single owners.", "One entity may control several owners."],
    });
  } else M.top10_holder_share = unavailable("top10_holder_share", "Top-10 holder concentration (ex-pools)", f4, "% of supply", "fewer than 10 non-pool holders returned");

  // 5. volatility
  M.volatility = volatility(b, asOf);
  // 6/7. authorities
  M.mint_authority = authority("mint", rpcMint, ia.mint_authority);
  M.freeze_authority = authority("freeze", rpcMint, ia.freeze_authority);
  // 8. transfer fee
  const okMint = !!(rpcMint && rpcMint.is_token_mint === true);
  const exts: (string | null)[] = arr(obj(rpcMint).extensions).map((e: Any) => text(obj(e).extension));
  if (okMint && feeUnparseable) M.transfer_fee = unavailable("transfer_fee", "Token-2022 transfer fee", "transferFeeConfig (current epoch)", "bps",
    "transferFeeConfig present but unparseable");
  else if (!okMint) M.transfer_fee = unavailable("transfer_fee", "Token-2022 transfer fee", "transferFeeConfig (current epoch)", "bps", "mint not read on-chain");
  else M.transfer_fee = metric("transfer_fee", "Token-2022 transfer fee", "transferFeeBasisPoints of the fee config active in the current epoch",
    "basis points", fee ? fee.bps : 0, "ok", {
      inputs: { program: text(rpcMint.program), extensions: exts, fee, risk_extensions: exts.filter((e) => own(RISK_EXTENSIONS, e) !== undefined) },
      sources: ["solana-rpc:getAccountInfo", "solana-rpc:getEpochInfo"], retrieved_at: [text(rpcMint.fetched_at) as string],
      confidence: !fee || fee.epoch_known ? "high" : "medium",
      interpretation: fee ? `Every transfer pays ${(fee.bps / 100).toFixed(2)}% (max ${fee.max_fee_tokens} tokens); deducted in Exit Door.`
        : "No transfer-fee extension: transfers are not taxed by the token program.",
      limitations: fee ? ["A fee authority can schedule a new rate (effective two epochs later)."] : [],
    });

  // 9/10. completeness, freshness
  const fields: Record<string, unknown> = {
    price_usd: price, fdv_usd: fdv, market_cap_usd: mcap, pools: pools.length ? pools : null,
    pool_composition: pools.some((p) => p.composition) || null, onchain_pool_verification: pools.some((p) => p.onchain) || null,
    top_holders: holders.length ? holders : null, holder_verification: verification.length ? verification : null,
    volatility: M.volatility.value, onchain_mint: okMint ? rpcMint : null,
  };
  const names = Object.keys(fields);
  const k = names.filter((n) => fields[n] !== null && fields[n] !== undefined).length;
  M.data_completeness = metric("data_completeness", "Data completeness", "available inputs / required inputs", "share", k / names.length, "ok", {
    inputs: { missing: names.filter((n) => fields[n] === null || fields[n] === undefined) }, confidence: "high",
    interpretation: `${k} of ${names.length} inputs available.`,
  });
  const stamps: Record<string, number | null> = {
    coingecko_token: ts(tokT), coingecko_pools: ts(poolsT), holders_provider_update: ts(dig(hold, "data", "attributes", "last_updated_at")),
    onchain_pool_read: ts(dig(rpc, "pools_read", "fetched_at")), onchain_mint_read: ts(obj(rpcMint).fetched_at),
  };
  const ages: Record<string, number | null> = {};
  for (const [n, t] of Object.entries(stamps)) ages[n] = t !== null ? asOf - t : null;
  const known = Object.entries(ages).filter(([, a]) => a !== null) as [string, number][];
  if (known.length) {
    const worst = maxBy(known, ([, a]) => a);
    M.data_freshness = metric("data_freshness", "Data freshness", "max over components of (t_report - t_i)", "seconds", worst[1],
      known.length === Object.keys(ages).length ? "ok" : "partial", { inputs: { ages_s: ages, oldest: worst[0] }, confidence: "high",
        interpretation: `Oldest component: ${worst[0]}.` });
  } else M.data_freshness = unavailable("data_freshness", "Data freshness", "max age", "seconds", "no timestamps");

  const model = exitDoorModel(pools, price, fee, feeUnparseable);
  const holderExit: (SaleResult & { top_n: number; mark_value_usd: number })[] = [];
  if (model.status === "ok" && nonPool.length >= 1) {
    const base = model.scenarios.baseline;
    let cum = 0.0;
    nonPool.slice(0, 10).forEach((h, idx) => {
      const i = idx + 1;
      cum += num(h.amount) ?? 0.0;
      if (i === 1 || i === 3 || i === 10) holderExit.push({ ...cpmmSale(cum, base.X_tokens, base.Y_usd, fee), top_n: i, mark_value_usd: cum * (price as number) });
    });
  }
  model.holder_exit = holderExit;

  const errors: Record<string, string> = {};
  for (const [n, e] of Object.entries(obj(b.cg))) { const m = text(obj(e).error); if (m) errors[n] = m; }
  for (const [n, v] of Object.entries(rpc)) { const m = text(v); if (n.endsWith("_error") && m) errors[n] = m; }

  const img = text(ia.image_url);
  return {
    methodology_version: METHODOLOGY_VERSION, as_of: text(b.assembled_at),
    token: {
      mint, name: text(ta.name) || text(ia.name) || null, symbol: text(ta.symbol) || text(ia.symbol) || null, price_usd: price, fdv_usd: fdv, market_cap_usd: mcap,
      volume_24h_usd: num(dig(ta, "volume_usd", "h24")), holder_count: num(dig(ia, "holders", "count")), decimals: num(ta.decimals),
      image_url: img && img !== "None" && img !== "missing.png" ? img : null,
    },
    pools: pools.map((p) => ({
      address: p.address, name: p.name, dex_name: p.dex_name, program: p.program, design: p.design, tvl_usd: p.tvl_usd,
      effective_tvl_usd: p.effective_tvl_usd, volume_24h_usd: p.volume_24h_usd, counter_symbol: p.counter_symbol, hard_quote: p.hard_quote,
      core: p.core, implausible: p.implausible, identity: p.identity, exit_usd: p.exit_usd, exit_basis: p.exit_basis, onchain: p.onchain,
      reconciliation: p.reconciliation, token_price_usd: p.token_price_usd, counter_price_usd: p.counter_price_usd,
    })),
    metrics: M, exit_door: model, errors,
    attribution: "Data by CoinGecko API (on-chain DEX data via GeckoTerminal); on-chain verification via Solana JSON-RPC.",
  };
}
