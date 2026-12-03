/**
 * M1.5 WS2: completeness notices and wallet-privacy rules (S7 P5) in the rendered app, on SYNTHETIC fixtures (offline).
 * The "privacy_sentinel" fixture puts full synthetic non-pool wallet addresses into the holder list, the balance records and
 * the internal incomplete-holder list, and sentinel text into upstream error messages.
 */
import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { b58encode } from "../../lib/core/base58";
import { blockExternal, fx } from "./helpers";

const wallet = (i: number) => b58encode(new Uint8Array(createHash("sha256").update(`nexus-solscan-privacy-wallet-${i}`).digest()));
const WALLETS = [1, 2, 3, 4, 5].map(wallet);
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const PHRASE = "UPSTREAM-SENTINEL-PHRASE";
// Own rate-limit bucket (TEST-NET-2 documentation address) so this spec never drains the bucket shared by other specs.
test.use({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.42" } });

test.describe("completeness notices", () => {
  test("an incomplete profile shows the completeness notice; a complete one does not", async ({ page }) => {
    await blockExternal(page);
    await page.goto(`/token/${fx("missing_data")}`);
    await expect(page.getByRole("status", { name: "Data completeness" })).toContainText("Some data could not be retrieved or validated");
    await page.goto(`/token/${fx("cpmm_verified")}`);
    await expect(page.getByRole("heading", { name: /Fragility indicators/ })).toBeVisible();
    await expect(page.getByRole("status", { name: "Data completeness" })).toHaveCount(0);
  });
});

test.describe("wallet privacy in public output (P5)", () => {
  test("page HTML: no full wallet anywhere; shortened owners only as holder-ladder text; never in an attribute", async ({ page }) => {
    const external = await blockExternal(page);
    const res = await page.goto(`/token/${fx("privacy_sentinel")}`);
    const html = (await res?.text()) ?? "";
    expect(html.length).toBeGreaterThan(1000);
    for (const w of WALLETS) expect(html.includes(w), `full wallet ${w.slice(0, 6)} in HTML`).toBe(false);
    expect(html).not.toContain(PHRASE);
    for (const w of WALLETS) {
      const s = short(w);
      expect(new RegExp(`\\s[\\w:-]+="[^"]*${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^"]*"`).test(html), `shortened ${s} in an attribute`).toBe(false);
      const visible = page.getByText(s, { exact: true });
      const inLadder = page.locator("#holders").getByText(s, { exact: true });
      expect(await visible.count(), `${s} rendered outside #holders`).toBe(await inLadder.count());
    }
    expect(await page.locator("#holders").getByText(short(WALLETS[0]), { exact: true }).count()).toBeGreaterThan(0);
    await expect(page.locator("#holders").getByText(short(WALLETS[0]), { exact: true }).first()).toHaveAttribute("title", "address shortened");
    expect(external).toEqual([]);
  });

  test("API JSON and the Markdown report: no full wallet, no upstream text; Markdown has no owners at all", async ({ request }) => {
    const apiRes = await request.get(`/api/profile/${fx("privacy_sentinel")}`);
    const mdRes = await request.get(`/api/report/${fx("privacy_sentinel")}?format=md`);
    expect([apiRes.status(), mdRes.status()]).toEqual([200, 200]); // the sentinel profile must actually be served
    const api = await apiRes.text(), md = await mdRes.text();
    expect(api).toContain('"profile"');
    for (const w of WALLETS) {
      expect(api).not.toContain(w);
      expect(md).not.toContain(w);
      expect(md).not.toContain(short(w));
    }
    expect(api).not.toContain(PHRASE);
    expect(md).not.toContain(PHRASE);
    expect(api).not.toContain("holders_incomplete");
  });
});
