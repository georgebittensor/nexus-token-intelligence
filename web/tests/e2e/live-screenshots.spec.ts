/**
 * Captures genuine screenshots of the locally running app with LIVE data.
 * Run only when LIVE_BASE_URL is set (e.g. http://localhost:3000). Not part of the offline suite.
 * Screenshots contain page content only (no browser chrome, terminals, env or devtools).
 */
import path from "node:path";
import { devices, expect, test } from "@playwright/test";

const OUT = path.resolve(__dirname, "..", "..", "..", "docs", "screenshots");
const T = {
  USELESS: "Dz9mQ9NzkBcCsuGPFJ3r1bS4wgqKMHBPiVuniW8Mbonk",
  XTEN: "82B14d4Wt3UpA7nFf5weMcUCNHkwDFt1Dhz1SZS95mYp",
  STONK: "6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx",
  SI: "DEW9dSN6QpWyNthphCpMmAbZP1Q4cEKR9xQXAri98WDP",
  CLAUDIA: "2j5SaS7xy776qCBpyPQbZjyQSAtKiFgrwjfErthnW2ZM",
};

test.describe.configure({ mode: "serial" });

test("01 home", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.screenshot({ path: `${OUT}/01-home.png` });
});

test("02 profile overview + indicators (USELESS)", async ({ page }) => {
  await page.goto(`/token/${T.USELESS}`);
  await expect(page.getByRole("heading", { name: /Fragility indicators/ })).toBeVisible();
  await page.screenshot({ path: `${OUT}/02-profile-useless.png`, fullPage: false });
  await page.locator("#indicators").screenshot({ path: `${OUT}/03-indicators-useless.png` });
});

test("04 Exit Door interactive (USELESS, $100k)", async ({ page }) => {
  await page.goto(`/token/${T.USELESS}#exit-door`);
  const exit = page.locator("#exit-door");
  const amount = exit.getByLabel("Exact amount");
  await amount.fill("100000");
  await amount.press("Enter");
  await expect(exit.locator("svg.recharts-surface").first()).toBeVisible();
  await exit.screenshot({ path: `${OUT}/04-exit-door-useless.png` });
});

test("05 Reality Check (XTEN)", async ({ page }) => {
  await page.goto(`/token/${T.XTEN}#reality-check`);
  const rc = page.locator("#reality-check");
  await expect(rc.getByText("vaults verified").first()).toBeVisible();
  await rc.screenshot({ path: `${OUT}/05-reality-check-xten.png` });
});

test("06 Reality Check (STONK)", async ({ page }) => {
  await page.goto(`/token/${T.STONK}#reality-check`);
  const rc = page.locator("#reality-check");
  await expect(rc.getByText("vaults verified").first()).toBeVisible();
  await rc.screenshot({ path: `${OUT}/06-reality-check-stonk.png` });
});

test("07 Token-2022 transfer fee (SI)", async ({ page }) => {
  await page.goto(`/token/${T.SI}#program`);
  await page.locator("#program").screenshot({ path: `${OUT}/07-token-program-si.png` });
});

test("08 Benchmark lens (CLAUDIA vs BONK, JUP)", async ({ page }) => {
  await page.goto(`/token/${T.CLAUDIA}#benchmarks`);
  const b = page.locator("#benchmarks");
  await expect(b.getByText("loading…")).toHaveCount(0, { timeout: 150_000 });
  await b.screenshot({ path: `${OUT}/08-benchmarks-claudia.png` });
});

test("09 methodology", async ({ page }) => {
  await page.goto("/methodology");
  await page.screenshot({ path: `${OUT}/09-methodology.png` });
});

test("10 mobile profile", async ({ browser }) => {
  const ctx = await browser.newContext({ ...devices["Pixel 7"] });
  const page = await ctx.newPage();
  await page.goto(`/token/${T.USELESS}#exit-door`);
  await expect(page.locator("#exit-door")).toBeVisible();
  await page.screenshot({ path: `${OUT}/10-mobile-exit-door.png` });
  await ctx.close();
});
