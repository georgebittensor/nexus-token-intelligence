import { describe, expect, it } from "vitest";
import { b58decode, b58encode, isSolanaAddress } from "@/lib/core/base58";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  byRank, computeProfile, cpmmSale, num, own, parseSafeInt, parseU64Str, SAFE_INT_MAX, saleForMarginalDrop, toInt, transferFee, ts, U64_MAX,
} from "@/lib/core/engine";
import { decodePool, validateDecoded } from "@/lib/core/poolState";

const SOL = "So11111111111111111111111111111111111111112";
const MINT = "Db9nfL9jn693nQYyfFLowxUUwgguPAUQdTrRBtAYqX4t";   // synthetic
const VA = "3SKuciWcKCoTAUY5U1LZzRx5SJiVTCfQ2hnwFzqVk6ow";     // synthetic
const VB = "8VYw9qi5DeWgZyKxhHZJqDcunBmRvp1vLgu8QExNP2BE";     // synthetic
const PUMPSWAP = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";

describe("base58 / address validation", () => {
  it("round-trips and validates 32-byte keys", () => {
    for (const a of [SOL, MINT, "11111111111111111111111111111111"]) {
      expect(isSolanaAddress(a)).toBe(true);
      expect(b58encode(b58decode(a)!)).toBe(a);
    }
    for (const bad of ["", "0x12", "O".repeat(44), SOL + "1", "abc", null, 42, "../../etc/passwd"]) expect(isSolanaAddress(bad)).toBe(false);
  });
});

describe("pool-state decoding (synthetic PumpSwap account)", () => {
  const raw = new Uint8Array(211);
  const put = (o: number, a: string) => raw.set(b58decode(a)!, o);
  put(43, MINT); put(75, SOL); put(139, VA); put(171, VB);
  const b64 = btoa(String.fromCharCode(...raw));
  const acct = (mint: string, amount: string, decimals: number) => ({ data: { parsed: { info: { mint, tokenAmount: { amount, decimals, uiAmountString: amount } } } } });

  it("decodes mints/vaults and validates orientation", () => {
    const d = decodePool(PUMPSWAP, b64)!;
    expect(d).toMatchObject({ program: "PumpSwap AMM", mint_a: MINT, mint_b: SOL, vault_a: VA, vault_b: VB });
    const v = validateDecoded(d, MINT, { [VA]: acct(MINT, "100", 6), [VB]: acct(SOL, "2", 9) });
    expect(v).toMatchObject({ status: "verified", token_side: "a", counter_mint: SOL, token_vault: VA });
  });
  it("never verifies when vault mints do not match or the pool lacks the mint", () => {
    const d = decodePool(PUMPSWAP, b64)!;
    expect(validateDecoded(d, MINT, { [VA]: acct(SOL, "1", 9), [VB]: acct(SOL, "2", 9) }).status).toBe("unverified");
    expect(validateDecoded(d, VA, { [VA]: acct(MINT, "1", 6), [VB]: acct(SOL, "2", 9) }).status).toBe("unverified");
    expect(validateDecoded(d, MINT, {}).status).toBe("unverified");
  });
  it("rejects unknown programs and truncated data", () => {
    expect(decodePool("11111111111111111111111111111111", b64)).toBeNull();
    expect(decodePool(PUMPSWAP, btoa("short"))).toBeNull();
  });
});

describe("Exit Door maths", () => {
  it("separates marginal price change, execution price and proceeds", () => {
    const X = 1_000_000, Y = 500_000;               // price 0.5
    const r = cpmmSale(100_000, X, Y, null);
    expect(r.proceeds_usd).toBeCloseTo(Y * 100_000 / 1_100_000, 6);
    expect(r.avg_execution_price_ratio).toBeCloseTo(X / (X + 100_000), 12);   // avg execution vs mark
    expect(r.marginal_price_change).toBeCloseTo((X / (X + 100_000)) ** 2 - 1, 12); // post-trade spot change
    expect(Math.abs(r.marginal_price_change)).toBeGreaterThan(1 - (r.avg_execution_price_ratio as number));
  });
  it("deducts a Token-2022 transfer fee (bps with cap) before the pool", () => {
    const fee = { bps: 100, max_fee_tokens: 500, epoch_known: true, pending_change: false, authority_set: true };
    const r = cpmmSale(10_000, 1_000_000, 500_000, fee);
    expect(r.transfer_fee_tokens).toBeCloseTo(100);
    expect(r.tokens_into_pool).toBeCloseTo(9_900);
    expect(cpmmSale(1_000_000, 1_000_000, 500_000, fee).transfer_fee_tokens).toBe(500); // cap binds
  });
  it("sale-for-drop inverts the marginal price change", () => {
    const X = 2_000_000, Y = 1_000_000, P = Y / X;
    for (const d of [0.02, 0.1, 0.25, 0.5]) {
      const usd = saleForMarginalDrop(d, X, Y, null, P);
      expect(cpmmSale(usd / P, X, Y, null).marginal_price_change).toBeCloseTo(-d, 9);
    }
  });
  it("selects the transfer-fee config active in the current epoch", () => {
    const mint = { decimals: 6, extensions: [{ extension: "transferFeeConfig", state: {
      newerTransferFee: { epoch: 1002, maximumFee: "5000000", transferFeeBasisPoints: 250 },
      olderTransferFee: { epoch: 900, maximumFee: "1000000000000000", transferFeeBasisPoints: 100 } } }] };
    expect(transferFee(mint, 1000)?.bps).toBe(100);
    expect(transferFee(mint, 1002)?.bps).toBe(250);
    expect(transferFee(mint, 1002)?.max_fee_tokens).toBe(5);
    expect(transferFee({ decimals: 6, extensions: [] }, 1000)).toBeNull();
  });
});

/**
 * C8 M1 review, D1/D2: malformed upstream values are treated as missing/unparseable, never crash.
 * Mirrors tests/test_malformed_inputs.py; the shared golden cases check Python<->TS parity end to end. SYNTHETIC data.
 */
describe("malformed inputs (D1/D2)", () => {
  const U64_MAX = 18446744073709551615n;
  const feeMint = (decimals: unknown = 6, fee: Record<string, unknown> = {}) => {
    const cfg = { epoch: 900, maximumFee: 5000, transferFeeBasisPoints: 100, ...fee };
    return { decimals, extensions: [{ extension: "transferFeeConfig", state: { newerTransferFee: cfg, olderTransferFee: cfg } }] };
  };
  const golden = (n: string) => JSON.parse(readFileSync(path.join(__dirname, "..", "golden", `${n}.json`), "utf8"));

  it.each([
    ["decimals -1", feeMint(-1)], ["decimals -3", feeMint(-3)], ["decimals 256", feeMint(256)], ["decimals 40 digits", feeMint("9".repeat(40))],
    ["decimals 1e25", feeMint(1e25)], ["decimals [6]", feeMint([6])], ["maximumFee -1", feeMint(6, { maximumFee: -1 })],
    ["bps -1", feeMint(6, { transferFeeBasisPoints: -1 })], ["bps 10001", feeMint(6, { transferFeeBasisPoints: 10_001 })],
    ["epoch -1", feeMint(6, { epoch: -1 })], ["maximumFee '1e3'", feeMint(6, { maximumFee: "1e3" })],
  ])("out-of-range fee field (%s) is unparseable, not a RangeError", (_, mint) => {
    let err: unknown = null;
    try { transferFee(mint, 1000); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(RangeError);
    expect((err as Error).message).toMatch(/maximumFee|epoch/);
  });

  it("still accepts boundary fee values", () => {
    const f = transferFee(feeMint(6, { maximumFee: U64_MAX.toString(), transferFeeBasisPoints: 10_000 }), 1000)!;
    expect(f.bps).toBe(10_000);
    expect(f.max_fee_tokens).toBeCloseTo(Number(U64_MAX) / 1e6, 0);
    expect(transferFee(feeMint(0), 1000)!.max_fee_tokens).toBe(5000);
    expect(transferFee(feeMint(255), 1000)!.max_fee_tokens).toBeCloseTo(5000 / 10 ** 255, 300);
    expect(transferFee(feeMint(null), 1000)!.max_fee_tokens).toBe(5000);
    // M1.5 B1 (WS3) replaces the M1 rule that accepted this: a JSON-number u64::MAX (read by JavaScript as 2^64) is
    // rejected, never rounded; the exact decimal text above is the accepted form.
    expect(() => transferFee(feeMint(6, { maximumFee: Number(U64_MAX) }), 1000)).toThrow(/maximumFee/);
  });

  it("num, toInt and own are type-strict", () => {
    expect([[1], {}, true, Infinity, "0x10", "1_000", " 5", "NaN", "Infinity", ""].map(num)).toEqual(Array(10).fill(null));
    expect(["1e3", "1.", ".5", "-2.5", 7, 2.0].map(num)).toEqual([1000, 1, 0.5, -2.5, 7, 2]);
    expect([2.5, [5], "9".repeat(21), " 5", "+5", true, null, NaN].map(toInt)).toEqual(Array(8).fill(null));
    expect([2.0, "-0", "007", U64_MAX.toString()].map(toInt)).toEqual([2n, 0n, 7n, U64_MAX]);
    const table: Record<string, string> = { a: "x" };
    expect([own(table, "constructor"), own(table, "__proto__"), own(table, ["a"]), own(table, "a")]).toEqual([undefined, undefined, undefined, "x"]);
  });

  // A1 (C8 M1 audit): mirrors TRAILING_NEWLINE_CASES in tests/test_malformed_inputs.py; both engines must reject them.
  it.each([
    ["num", "5\n"], ["num", "1e3\n"], ["toInt", "5\n"], ["toInt", "18446744073709551615\n"], ["ts", "2026-12-01T11:30:00Z\n"],
  ] as const)("trailing newline is rejected: %s(%j)", (fn, value) => {
    const f = { num, toInt, ts }[fn] as (x: unknown) => unknown;
    expect(f(value)).toBeNull();
    expect(f(value.replace(/\n$/, ""))).not.toBeNull(); // the same value without the newline is valid
  });

  it("timestamps require ISO-8601 with a timezone and a real calendar date", () => {
    expect(ts("2026-12-01T11:30:00Z")).toBe(ts("2026-12-01T11:30:00+00:00"));
    expect(ts("2026-12-01T11:30:00.000Z")).toBe(ts("2026-12-01T11:30:00Z"));
    for (const bad of ["2026-02-30T00:00:00Z", "2026-12-01T11:30:00", "-5", "0000-01-01T00:00:00Z", "2026-12-01T24:00:00Z", 5, ["x"]])
      expect(ts(bad), String(bad)).toBeNull();
  });

  it("an unparseable fee marks the fee unavailable and caps Exit Door confidence at low", () => {
    const g = golden("malformed_fee_bounds");
    const p = computeProfile(structuredClone(g.bundle));
    expect(p.metrics.transfer_fee.status).toBe("unavailable");
    expect(p.exit_door.status === "ok" && p.exit_door.scenarios.baseline.confidence).toBe("low");
    const valid = structuredClone(g.bundle);
    valid.rpc.mint.decimals = 6; // same bundle, valid decimals: the cap is what lowers confidence
    const pv = computeProfile(valid);
    expect(pv.exit_door.status === "ok" && pv.exit_door.scenarios.baseline.confidence).toBe("high");
  });

  it("non-string and prototype-named keys never crash or match inherited members", () => {
    const p = computeProfile(structuredClone(golden("malformed_keys").bundle));
    expect(p.pools.every((x) => typeof x.address === "string")).toBe(true);
    expect(p.pools.filter((x) => x.counter_symbol === null).map((x) => x.hard_quote)).toEqual([false]);
    expect(p.pools.map((x) => x.identity)).toEqual(expect.arrayContaining(["unsupported-program", "not-checked"]));
    expect((p.metrics.transfer_fee.inputs as { risk_extensions: string[] }).risk_extensions).toEqual(["permanentDelegate"]);
  });
});

/**
 * M1.5 B1 numeric parsers (WS1: TypeScript side, used by the data-gathering layer). The engine's own fee parsing and the
 * identical Python parsers follow in WS3; these limit cases will then be mirrored in tests/test_malformed_inputs.py.
 */
describe("B1 numeric parsers (M1.5 WS1)", () => {
  it("constants are the exact unsigned 64-bit and JavaScript safe-integer limits", () => {
    expect(U64_MAX).toBe(18446744073709551615n);
    expect(SAFE_INT_MAX).toBe(9007199254740991);
  });

  it("parseU64Str accepts only 1-20 digit TEXT up to U64_MAX, compared exactly", () => {
    expect(["0", "007", "1000000", "18446744073709551615"].map(parseU64Str)).toEqual([0n, 7n, 1000000n, U64_MAX]);
    const bad = ["18446744073709551616", "99999999999999999999", "184467440737095516150", "", "-1", "+5", " 5", "5\n", "1.5", "1e3", "0x10", "٥"];
    expect(bad.map(parseU64Str)).toEqual(bad.map(() => null));
    expect([5, 5n, null, undefined, true, ["5"], { v: "5" }].map(parseU64Str)).toEqual(Array(7).fill(null)); // numbers are never u64 input
  });

  it("parseSafeInt accepts whole JSON numbers and digit text within +/-SAFE_INT_MAX and the given range", () => {
    expect([0, 6, -7, 2.0, SAFE_INT_MAX, -SAFE_INT_MAX, "255", "-0", "007"].map((x) => parseSafeInt(x))).toEqual([0, 6, -7, 2, SAFE_INT_MAX, -SAFE_INT_MAX, 255, 0, 7]);
    const bad: unknown[] = [SAFE_INT_MAX + 1, 2 ** 53, 2 ** 64, -(2 ** 53), 2.5, NaN, Infinity, "9007199254740992", "9007199254740993", "1e3", " 5", "5\n", "+5", "", true, null, [5], 5n];
    expect(bad.map((x) => parseSafeInt(x))).toEqual(bad.map(() => null));
    expect([parseSafeInt(255, 0, 255), parseSafeInt(256, 0, 255), parseSafeInt(-1, 0, 255), parseSafeInt(10_000, 0, 10_000), parseSafeInt(10_001, 0, 10_000)])
      .toEqual([255, null, null, 10_000, null]);
  });

  it("byRank is exported unchanged: numeric rank, missing or invalid ranks last (rank 0 is a rank)", () => {
    expect([{ rank: "3" }, { rank: 0 }, { rank: "" }, {}, { rank: "x" }].map(byRank)).toEqual([3, 0, 1e9, 1e9, 1e9]);
  });
});
