import { expect, test } from "@playwright/test";
import { fx } from "./helpers";

test("mobile: profile and Exit Door fit the viewport without horizontal page scroll", async ({ page }) => {
  for (const url of ["/", `/token/${fx("cpmm_verified")}`, "/methodology"]) {
    await page.goto(url);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `horizontal overflow on ${url}`).toBeLessThanOrEqual(1);
  }
  await page.goto(`/token/${fx("cpmm_verified")}`);
  await expect(page.locator("#exit-door").getByLabel("Exact amount")).toBeVisible();
});
