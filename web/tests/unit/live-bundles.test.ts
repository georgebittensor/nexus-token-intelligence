/**
 * Optional: recompute TypeScript profiles from locally saved LIVE bundles (no network), for the
 * Python parity script (tests/golden/live_parity.py). Runs only when LIVE_BUNDLES_DIR is set.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeProfile } from "@/lib/core/engine";

const dir = process.env.LIVE_BUNDLES_DIR;
describe.skipIf(!dir)("recompute TS profiles from live bundles", () => {
  it("writes <mint>.profile.json next to each bundle", () => {
    const files = readdirSync(dir!).filter((f) => f.endsWith(".bundle.json"));
    expect(files.length).toBeGreaterThan(0);
    // CoinGecko ToS 6.1: refuse bundles older than 24 h (or undated) instead of reusing them.
    const expired = files.filter((f) => {
      const t = Date.parse(JSON.parse(readFileSync(path.join(dir!, f), "utf8")).assembled_at ?? "");
      return Number.isNaN(t) || Date.now() - t > 24 * 3600 * 1000 || Date.now() < t;
    });
    expect(expired, `bundles older than 24 h must be refreshed or deleted, not reused: ${expired.length}`).toEqual([]);
    for (const f of files) {
      const b = JSON.parse(readFileSync(path.join(dir!, f), "utf8"));
      writeFileSync(path.join(dir!, f.replace(".bundle.json", ".profile.json")), JSON.stringify(computeProfile(b)));
    }
  });
});
