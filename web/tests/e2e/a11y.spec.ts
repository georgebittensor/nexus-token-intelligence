/**
 * Automated accessibility checks (axe-core, WCAG 2.0/2.1/2.2 levels A and AA) on the key pages, rendered
 * from SYNTHETIC fixtures (offline). Gate: zero "serious" or "critical" violations. Moderate/minor findings
 * are attached to the test report, not hidden. Automated checks cover only part of WCAG; manual review is
 * still required (keyboard flow, screen-reader wording, chart comprehension).
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { blockExternal, fx } from "./helpers";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const PAGES: [string, string][] = [
  ["home", "/"],
  ["methodology", "/methodology"],
  ["token profile (verified pools)", `/token/${fx("cpmm_verified")}`],
  ["token profile (reserve conflict)", `/token/${fx("reserve_conflict")}`],
  ["token profile (missing data)", `/token/${fx("missing_data")}`],
  ["invalid address", "/token/not-a-valid-address"],
  ["provider unavailable", `/token/${fx("cg_failure")}`],
  // M1.5 WS5: two more states, from new SYNTHETIC fixtures
  ["token profile (partially failed)", `/token/${fx("partial_failure")}`],
  ["token profile (stale snapshot)", `/token/${fx("stale_snapshot")}`],
];

/** The state each WS5 page must actually show, so the axe check can never pass on an error page instead. */
const EXPECT: Record<string, RegExp> = {
  "token profile (partially failed)": /Some data could not be retrieved or validated/,
  "token profile (stale snapshot)": /Upstream unavailable: showing an older snapshot \(2\.0 h old\)/,
};

test("a11y covers the 9 approved pages (M1.5 WS5)", () => {
  expect(PAGES.map(([n]) => n)).toHaveLength(9);
});

for (const [name, url] of PAGES) {
  test(`a11y: ${name}`, async ({ page }, info) => {
    await blockExternal(page);
    const res = await page.goto(url);
    await page.waitForLoadState("networkidle");
    if (EXPECT[name]) {
      expect(res?.status(), `${name}: page status`).toBe(200);
      await expect(page.locator("main"), `${name}: expected state shown`).toContainText(EXPECT[name]);
    }
    const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    const other = results.violations.filter((v) => !blocking.includes(v));
    await info.attach("axe-summary", {
      contentType: "application/json",
      body: JSON.stringify(results.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, help: v.help })), null, 1),
    });
    const describe = (vs: typeof blocking) => vs.map((v) => `${v.impact} ${v.id} (${v.nodes.length}): ${v.help} -> ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
    if (other.length) console.log(`[a11y ${name}] non-blocking:`, describe(other));
    expect(describe(blocking), `serious/critical axe violations on ${name}`).toEqual([]);
  });
}
