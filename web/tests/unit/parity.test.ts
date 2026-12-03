/**
 * Python <-> TypeScript parity on shared SYNTHETIC golden vectors produced by
 * prototype/nexus_solscan/engine_v2.py (tests/golden/build_golden.py).
 * Every numeric leaf must match within 1e-9 relative tolerance; every other leaf must be equal,
 * except free-text "interpretation" strings (number formatting differs between languages).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeProfile } from "@/lib/core/engine";

const DIR = path.join(__dirname, "..", "golden");
const files = readdirSync(DIR).filter((f) => f.endsWith(".json"));

function compare(a: unknown, b: unknown, at: string, diffs: string[]) {
  if (typeof a === "number" && typeof b === "number") {
    const tol = 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
    if (Math.abs(a - b) > tol) diffs.push(`${at}: ts=${a} py=${b}`);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) { diffs.push(`${at}: length ts=${a.length} py=${b.length}`); return; }
    a.forEach((x, i) => compare(x, b[i], `${at}[${i}]`, diffs));
    return;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      if (k === "interpretation") continue;
      compare((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`, diffs);
    }
    return;
  }
  if ((a ?? null) !== (b ?? null)) diffs.push(`${at}: ts=${JSON.stringify(a)} py=${JSON.stringify(b)}`);
}

describe("engine parity with Python reference (golden vectors)", () => {
  it("has golden vectors", () => expect(files.length).toBeGreaterThanOrEqual(7));
  for (const f of files) {
    it(f, () => {
      const g = JSON.parse(readFileSync(path.join(DIR, f), "utf8"));
      const ts = JSON.parse(JSON.stringify(computeProfile(g.bundle)));
      const diffs: string[] = [];
      compare(ts, g.expected, "profile", diffs);
      expect(diffs.slice(0, 15)).toEqual([]);
    });
  }
});

describe("parity comparator is not vacuous", () => {
  it("detects a perturbed number and a changed string", () => {
    const g = JSON.parse(readFileSync(path.join(DIR, files[0]), "utf8"));
    const ts = JSON.parse(JSON.stringify(computeProfile(g.bundle)));
    const tampered = JSON.parse(JSON.stringify(g.expected));
    tampered.metrics.liquidity_to_fdv.value *= 1 + 1e-6;
    tampered.metrics.mint_authority.formula += " ";
    const diffs: string[] = [];
    compare(ts, tampered, "profile", diffs);
    expect(diffs.length).toBe(2);
  });
});
