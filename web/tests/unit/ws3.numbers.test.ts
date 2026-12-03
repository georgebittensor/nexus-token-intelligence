/**
 * M1.5 WS3: B1 numeric parsing inside the TypeScript engine (fee fields and display integers).
 * The limit cases are shared with tests/test_malformed_inputs.py via tests/fixtures/b1_cases.json: each language parses
 * that file with its own JSON reader, so a JSON number above 2^53 arrives rounded here and exactly in Python, as real
 * upstream data would. The malformed_numbers golden checks Python <-> TypeScript parity end to end. SYNTHETIC data.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as engine from "@/lib/core/engine";
import { computeProfile } from "@/lib/core/engine";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const ROOT = path.join(__dirname, "..", "..", "..");
const B1 = JSON.parse(readFileSync(path.join(ROOT, "tests", "fixtures", "b1_cases.json"), "utf8"));
const golden = (n: string) => JSON.parse(readFileSync(path.join(__dirname, "..", "golden", `${n}.json`), "utf8"));
const intField = (x: unknown): unknown => {
  const f = (engine as Any).intField;
  expect(typeof f, "engine.intField is exported (M1.5 B1)").toBe("function");
  return f(x);
};

describe("B1 shared limit cases (M1.5 WS3)", () => {
  it.each(B1.parse_u64_str as [unknown, string | null][])("parseU64Str(%j) -> %j", (value, expected) => {
    expect(engine.parseU64Str(value)).toBe(expected === null ? null : BigInt(expected));
  });
  it.each(B1.parse_safe_int as [unknown, number | null, number | null, number | null][])("parseSafeInt(%j, %j, %j) -> %j", (value, lo, hi, expected) => {
    expect(lo === null ? engine.parseSafeInt(value) : engine.parseSafeInt(value, lo, hi as number)).toBe(expected);
  });
  it.each(B1.int_field as [unknown, number | null][])("intField(%j) -> %j", (value, expected) => {
    expect(intField(value)).toBe(expected);
  });
  it("intField rejects values JSON cannot carry and bigint input", () => {
    for (const v of [NaN, Infinity, -Infinity, 2 ** 60, -(2 ** 53), 5n, undefined]) expect(intField(v), String(v)).toBeNull();
  });
});

describe("fee fields follow B1 end to end (M1.5 WS3)", () => {
  const d = B1.fee.defaults;
  const bundleFor = (c: Any) => {
    const b = golden("cpmm_verified").bundle;
    Object.assign(b.rpc.mint, {
      program: "spl-token-2022", decimals: "decimals" in c ? c.decimals : d.decimals,
      extensions: [{ extension: "transferFeeConfig", state: { newerTransferFee: { ...d.newer, ...c.newer }, olderTransferFee: { ...d.older, ...c.older } } }],
    });
    b.rpc.epoch = "epoch" in c ? c.epoch : d.epoch;
    return b;
  };
  it.each((B1.fee.cases as Any[]).map((c) => [c.name, c]))("%s", (_, c) => {
    const m: Any = computeProfile(bundleFor(c)).metrics.transfer_fee;
    const e = c.expect;
    expect(m.status, m.interpretation).toBe(e.status);
    if (e.status === "ok") {
      const fee = m.inputs.fee;
      expect([m.value, fee.bps, fee.epoch_known, fee.pending_change, m.confidence]).toEqual([e.bps, e.bps, e.epoch_known, e.pending_change, e.confidence]);
      expect(Math.abs(fee.max_fee_tokens - e.max_fee_tokens)).toBeLessThanOrEqual(1e-12 * Math.abs(e.max_fee_tokens));
    } else {
      expect(m.interpretation).toBe("Unavailable: transferFeeConfig present but unparseable");
    }
  });
});

describe("malformed_numbers golden (M1.5 WS3)", () => {
  const profile = () => JSON.parse(JSON.stringify(computeProfile(golden("malformed_numbers").bundle)));
  const ints = (x: unknown, at = "profile", out: [string, number][] = []): [string, number][] => {
    if (typeof x === "number" && Number.isInteger(x)) out.push([at, x]);
    else if (Array.isArray(x)) x.forEach((v, i) => ints(v, `${at}[${i}]`, out));
    else if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) ints(v, `${at}.${k}`, out);
    return out;
  };

  it("display integers are safe integers or null", () => {
    const p = profile();
    expect(ints(p).filter(([, v]) => !Number.isSafeInteger(v))).toEqual([]);
    expect([p.metrics.mint_authority.inputs.slot, p.metrics.freeze_authority.inputs.slot]).toEqual([null, null]);
    const onchain = p.pools.find((x: Any) => x.onchain).onchain;
    expect([onchain.slot, onchain.token_decimals]).toEqual([476414805, 6]);
    expect(p.metrics.top10_holder_share.inputs.verification.map((v: Any) => [v.rank, v.token_accounts])).toEqual([[1, null], [null, null], [4, 3]]);
  });

  it("the fee uses the exact u64 text and rejects the unsafe JSON numbers", () => {
    const m = profile().metrics.transfer_fee;
    const fee = m.inputs.fee;
    expect([m.status, fee.bps, fee.epoch_known, fee.pending_change, m.confidence]).toEqual(["ok", 250, false, true, "medium"]);
    expect(fee.max_fee_tokens).toBeCloseTo(18446744073709.551615, 0);
  });
});

/** D-4 (found by the WS3 tests): mirrors tests/test_malformed_inputs.py. TypeScript already behaved this way; Python crashed. */
describe("D-4: a 100% fee lets the fee cap bind (M1.5 WS3)", () => {
  const fee = (bps: number, max: number) => ({ bps, max_fee_tokens: max, epoch_known: true, pending_change: false, authority_set: false });
  it("sale for a marginal drop at 10,000 bps is net + cap; 0/0 is NaN; below 100% the formula is unchanged", () => {
    const net = 1000 * (1 / Math.sqrt(1 - 0.1) - 1);
    expect(engine.saleForMarginalDrop(0.1, 1000, 50, fee(10_000, 5), 2)).toBeCloseTo((net + 5) * 2, 9);
    expect(Number.isNaN(engine.saleForMarginalDrop(0.1, 0, 50, fee(10_000, 5), 2))).toBe(true);
    expect(engine.saleForMarginalDrop(0.1, 1000, 50, fee(9_999, 1e12), 2)).toBeCloseTo((net / 0.0001) * 2, 6);
  });
  it("a 100% fee profile computes and caps the fee", () => {
    const b = golden("cpmm_verified").bundle;
    const d = B1.fee.defaults;
    Object.assign(b.rpc.mint, { program: "spl-token-2022", decimals: 6, extensions: [{ extension: "transferFeeConfig", state: {
      newerTransferFee: { ...d.newer, transferFeeBasisPoints: 10_000 }, olderTransferFee: d.older } }] });
    b.rpc.epoch = d.epoch;
    const p: Any = computeProfile(b);
    expect([p.metrics.transfer_fee.value, p.exit_door.status]).toEqual([10_000, "ok"]);
    expect(Number.isFinite(p.exit_door.scenarios.baseline.depth_usd["-10%"])).toBe(true);
  });
});
