/**
 * M1.5 WS4 permanent display-pipeline regressions for the WS2 audit findings (written first; red against the WS2 code):
 *   D-2  non-finite or unrepresentable chart values (NaN, ±Infinity, overflow, coercible non-numbers) reach the chart;
 *   D-3  malformed holder ranks show as NaN and produce duplicate React keys in the holder ladder.
 * The rule (approved S6): the display builders use the ENGINE helpers, so a chart row or holder field is used exactly
 * when the engine would use it. fetchBundle is mocked; data is SYNTHETIC; no network.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bundle } from "@/lib/core/types";

let nextBundle: () => Bundle;
vi.mock("@/lib/server/bundle", () => ({ fetchBundle: async () => nextBundle() }));

const GOLDEN = path.join(__dirname, "..", "golden");
const golden = (n: string): Bundle => JSON.parse(readFileSync(path.join(GOLDEN, `${n}.json`), "utf8")).bundle;
const MINT = "Db9nfL9jn693nQYyfFLowxUUwgguPAUQdTrRBtAYqX4t"; // synthetic golden mint
type Row = unknown[];
const daily = (b: Bundle) => (b.cg.ohlcv_day.data as { data: { attributes: { ohlcv_list: unknown[] } } }).data.attributes;
const holdersOf = (b: Bundle) => (b.cg.top_holders.data as { data: { attributes: { holders: Record<string, unknown>[] } } }).data.attributes.holders;
async function view(b: Bundle) {
  nextBundle = () => b;
  (await import("@/lib/server/cache")).clearMemory();
  return (await import("@/lib/server/profileService")).getProfileView(MINT);
}
/** The PriceChart formats every x value with new Date(t * 1000).toISOString(); this must never throw. */
const renderableTime = (t: number) => Number.isFinite(t) && Number.isFinite(new Date(t * 1000).getTime());

beforeEach(async () => { (await import("@/lib/server/cache")).clearMemory(); });

describe("D-2: chart series contain only values the engine accepts (finite, representable)", () => {
  const T0 = 1764460800; // 2025-11-30T00:00:00Z
  const base = (): Row[] => [[T0, 1, 1, 1, 2, 1], [T0 + 86400, 1, 1, 1, 3, 1]];
  it.each([
    ["NaN close", NaN], ["+Infinity close", Infinity], ["-Infinity close", -Infinity], ["overflow text '1e400'", "1e400"],
    ["text 'Infinity'", "Infinity"], ["text 'NaN'", "NaN"], ["zero", 0], ["negative", -1], ["empty text", ""], ["array [5]", [5]],
    ["boolean true", true], ["hex text '0x10'", "0x10"], ["null", null],
  ])("a row with a malformed close (%s) is skipped; the valid rows are kept unchanged", async (_, close) => {
    const b = golden("cpmm_verified");
    daily(b).ohlcv_list = [...base(), [T0 + 2 * 86400, 1, 1, 1, close, 1]];
    const v = await view(b);
    expect(v.chart).toEqual([{ t: T0, close: 2 }, { t: T0 + 86400, close: 3 }]);
  });
  it.each([
    ["NaN time", NaN], ["+Infinity time", Infinity], ["-Infinity time", -Infinity], ["overflow text '1e400'", "1e400"],
    ["empty text (Number('') is 0)", ""], ["array [t] (Number([t]) coerces)", [T0 + 2 * 86400]], ["boolean true (Number(true) is 1)", true],
    ["hex text '0x10'", "0x10"], ["padded text ' 5'", " 5"],
    ["finite but beyond the Date range (1e300)", 1e300], ["finite but beyond the Date range (-1e300)", -1e300], ["just beyond the Date range", 8.64e12 + 1],
  ])("a row with a malformed time (%s) is skipped; the valid rows are kept unchanged", async (_, t) => {
    const b = golden("cpmm_verified");
    daily(b).ohlcv_list = [...base(), [t, 1, 1, 1, 5, 1]];
    const v = await view(b);
    expect(v.chart).toEqual([{ t: T0, close: 2 }, { t: T0 + 86400, close: 3 }]);
  });
  it("every chart point is finite, positive and renderable, whatever the rows contain (the M1 display rules otherwise hold)", async () => {
    const b = golden("cpmm_verified");
    const bad = [NaN, Infinity, -Infinity, "1e400", "", [1], true, null, 1e300, -1e300, "x", -5, 0];
    daily(b).ohlcv_list = [...base(), ...bad.flatMap((x, i) => [[x, 1, 1, 1, 7, 1], [T0 + (i + 3) * 86400, 1, 1, 1, x, 1]]), null, 5, "row", [T0]];
    const v = await view(b);
    for (const p of v.chart) expect(renderableTime(p.t) && Number.isFinite(p.close) && p.close > 0, JSON.stringify(p)).toBe(true);
    expect(v.chart.map((p) => p.t)).toEqual([...v.chart.map((p) => p.t)].sort((x, y) => x - y));
    expect(v.chart).toEqual(expect.arrayContaining([{ t: T0, close: 2 }, { t: T0 + 86400, close: 3 }])); // -5 and 0 are valid engine times
  });
});

/** Keys of every keyed element in a rendered tree (to detect duplicate React keys among siblings). */
function siblingKeyLists(node: ReactNode, out: (string | null)[][] = []): (string | null)[][] {
  if (Array.isArray(node)) {
    const els = node.filter(isValidElement) as ReactElement[];
    if (els.some((e) => e.key !== null)) out.push(els.map((e) => e.key)); // keyed (dynamic) lists only; static children need no keys
    for (const n of node) siblingKeyLists(n, out);
  } else if (isValidElement(node)) siblingKeyLists((node.props as { children?: ReactNode }).children, out);
  return out;
}

describe("D-3: malformed holder ranks never show as NaN or produce duplicate React keys", () => {
  const BAD_RANKS: [string, unknown][] = [["text 'abc'", "abc"], ["NaN", NaN], ["+Infinity", Infinity], ["-Infinity", -Infinity],
    ["overflow text '1e400'", "1e400"], ["null", null], ["array [1]", [1]], ["boolean true", true], ["empty text", ""], ["missing", undefined]];
  it.each(BAD_RANKS)("a holder with a malformed rank (%s) gets rank null and is ranked LAST, like the engine", async (_, rank) => {
    const b = golden("cpmm_verified");
    const hs = holdersOf(b);
    hs[0] = { ...hs[0], rank };
    const v = await view(b);
    expect(v.holders).toHaveLength(12); // the golden has 12 holders, all shown
    expect(v.holders.every((h) => h.rank === null || Number.isFinite(h.rank))).toBe(true);
    const last = v.holders.at(-1)!;
    expect([last.rank, last.owner.slice(0, 4)]).toEqual([null, String(hs[0].address).slice(0, 4)]);
    expect(v.holders.slice(0, 11).map((h) => h.rank)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });
  it("duplicate and malformed ranks render with unique keys, and the rank text is never 'NaN'", async () => {
    const b = golden("cpmm_verified");
    const hs = holdersOf(b);
    hs[1] = { ...hs[1], rank: hs[0].rank };           // a duplicate valid rank
    hs[2] = { ...hs[2], rank: "abc" };                 // two malformed ranks
    hs[3] = { ...hs[3], rank: Infinity };
    const v = await view(b);
    const { HolderLadder } = await import("@/components/Panels");
    const tree = HolderLadder({ holders: v.holders, profile: v.profile });
    const lists = siblingKeyLists(tree);
    expect(lists.some((k) => k.length === 12)).toBe(true); // the holder list itself was inspected
    for (const keys of lists) expect(new Set(keys).size, JSON.stringify(keys)).toBe(keys.length);
    const html = renderToStaticMarkup(tree).replaceAll("<!-- -->", ""); // React separates adjacent text nodes with comments
    expect(html).not.toContain("NaN");
    expect((html.match(/>#—</g) ?? []).length).toBe(2); // the two malformed ranks show the missing-value dash
  });
  it.each([["empty text (Number('') is 0)", ""], ["array [5]", [5]], ["boolean true", true], ["+Infinity", Infinity], ["overflow text '1e400'", "1e400"], ["NaN", NaN]])(
    "a malformed percentage (%s) is shown as missing, never as a number", async (_, pct) => {
      const b = golden("cpmm_verified");
      const hs = holdersOf(b);
      hs[0] = { ...hs[0], percentage: pct };
      const v = await view(b);
      const row = v.holders.find((h) => h.owner.startsWith(String(hs[0].address).slice(0, 4)));
      expect(row?.pct).toBeNull();
    });
  it("valid holder rows are unchanged (ranks, order and percentages of the golden)", async () => {
    const v = await view(golden("cpmm_verified"));
    expect(v.holders.map((h) => h.rank)).toEqual(v.holders.map((_, i) => i + 1));
    expect(v.holders.every((h) => h.pct === null || Number.isFinite(h.pct))).toBe(true);
  });
});
