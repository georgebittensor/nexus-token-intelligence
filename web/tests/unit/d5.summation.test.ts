/**
 * M1.5 D-5: one deterministic, correctly rounded summation algorithm in both engines (exactSum / exact_sum).
 * Mirrors tests/test_d5_summation.py; the cases (tests/fixtures/d5_sum_cases.json) and the D-5 corpus entry
 * (tests/fuzz/corpus_d5/engine) are shared, and their expected values are CPython math.fsum. SYNTHETIC data.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as engine from "@/lib/core/engine";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const ROOT = path.join(__dirname, "..", "..", "..");
const CASES: Any[] = JSON.parse(readFileSync(path.join(ROOT, "tests", "fixtures", "d5_sum_cases.json"), "utf8")).cases;
const D5_DIR = path.join(ROOT, "tests", "fuzz", "corpus_d5", "engine");
const dec = (v: number | string) => (v === "NaN" ? NaN : v === "Infinity" ? Infinity : v === "-Infinity" ? -Infinity : (v as number));
const bits = (v: number) => { const d = new DataView(new ArrayBuffer(8)); d.setFloat64(0, v); return d.getBigUint64(0).toString(16); };
const exactSum = (xs: number[]): number => {
  const f = (engine as Any).exactSum;
  expect(typeof f, "engine.exactSum is exported (M1.5 D-5)").toBe("function");
  return f(xs);
};

describe("exactSum shared cases (M1.5 D-5)", () => {
  it.each(CASES.map((c) => [c.name, c]))("%s", (_, c) => {
    const got = exactSum(c.terms.map(dec));
    const want = dec(c.sum);
    expect(Number.isNaN(want) ? Number.isNaN(got) : bits(got) === bits(want), `${got} vs ${want}`).toBe(true);
  });

  it("is independent of term order", () => {
    let seed = 1845958007;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (const c of CASES) {
      const xs: number[] = c.terms.map(dec);
      if (!xs.every(Number.isFinite)) continue;
      const want = bits(exactSum(xs));
      for (let k = 0; k < 3; k++) {
        for (let i = xs.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [xs[i], xs[j]] = [xs[j], xs[i]]; }
        expect(bits(exactSum(xs)), c.name).toBe(want);
      }
    }
  });
});

describe("extreme cancellation, fuzz random seed 1845958007 (M1.5 D-5)", () => {
  const entry = JSON.parse(readFileSync(path.join(D5_DIR, readdirSync(D5_DIR).filter((f) => f.endsWith(".json"))[0]), "utf8"));
  it("matches the correctly rounded sum bit for bit (the same values the Python engine must produce)", () => {
    const b = JSON.parse(readFileSync(path.join(__dirname, "..", "golden", `${entry.base}.json`), "utf8")).bundle;
    for (const [p, v] of entry.set as [(string | number)[], unknown][]) {
      let cur: Any = b;
      for (const k of p.slice(0, -1)) cur = cur[k];
      cur[p[p.length - 1]] = v;
    }
    const prof: Any = JSON.parse(JSON.stringify(engine.computeProfile(b)));
    for (const [p, want] of Object.entries(entry.expect as Record<string, number>)) {
      const got = p.split(".").reduce((o: Any, k) => o[k], prof);
      expect(bits(got), `${p}: ${got} vs ${want}`).toBe(bits(want));
    }
  });
});
