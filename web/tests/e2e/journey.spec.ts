import { expect } from "@playwright/test";
import { FAKE_E2E_KEY } from "../../playwright.config";
import { blockExternal, fx, test } from "./helpers";

test.describe("user journey (synthetic fixtures, offline)", () => {
  test("homepage: purpose, fixture banner, search validation and navigation", async ({ page }) => {
    const external = await blockExternal(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("See beyond market cap.");
    await expect(page.getByText(/FIXTURE MODE/)).toBeVisible();
    await expect(page.getByText(/independent, open-source research project/i)).toBeVisible();
    const box = page.getByRole("searchbox").or(page.getByLabel("Solana token mint address"));
    await box.fill("not-a-real-address");
    await page.getByRole("button", { name: "Analyze" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "not a valid Solana address" })).toBeVisible();
    await box.fill(fx("cpmm_verified"));
    await page.getByRole("button", { name: "Analyze" }).click();
    await expect(page).toHaveURL(new RegExp(`/token/${fx("cpmm_verified")}$`));
    await expect(page.getByRole("heading", { name: /Fragility indicators/ })).toBeVisible();
    expect(external).toEqual([]);
  });

  test("invalid mint URL is rejected without any data request", async ({ page }) => {
    await page.goto("/token/0OIl-not-base58");
    await expect(page.getByText("Invalid address")).toBeVisible();
    const api = await page.request.get("/api/profile/0OIl-not-base58");
    expect(api.status()).toBe(400);
  });

  test("token profile: indicators, chart, Exit Door interaction, Reality Check", async ({ page }) => {
    const external = await blockExternal(page);
    await page.goto(`/token/${fx("cpmm_verified")}`);
    await expect(page.getByText("synthetic fixture: cpmm_verified")).toBeVisible();
    for (const name of ["Exit liquidity / FDV", "24h turnover", "Largest-pool concentration", "Top-10 holder concentration (ex-pools)", "Mint authority", "Freeze authority"])
      await expect(page.getByRole("article", { name })).toBeVisible();
    await expect(page.getByRole("img", { name: /Price history/ })).toBeVisible();

    const exit = page.locator("#exit-door");
    await expect(exit.getByRole("heading", { name: "Current modelled liquidity" })).toBeVisible();
    await expect(exit.getByRole("heading", { name: "Proportional 50% liquidity withdrawal" })).toBeVisible();
    await expect(exit.getByRole("heading", { name: /Largest eligible pool removed/ })).toBeVisible();
    await expect(exit.getByText("Model, not a quote")).toBeVisible();
    const proceeds = exit.getByText("Modelled proceeds").first().locator("xpath=following-sibling::dd");
    const before = await proceeds.textContent();
    const amount = exit.getByLabel("Exact amount");
    await amount.fill("100000");
    await amount.press("Enter");
    await expect(proceeds).not.toHaveText(before ?? "");
    await expect(exit.locator("svg.recharts-surface").first()).toBeVisible();

    const rc = page.locator("#reality-check");
    await expect(rc.getByText("vaults verified").first()).toBeVisible();
    await expect(rc.getByText("consistent").first()).toBeVisible();
    await expect(rc.getByRole("link", { name: /GeckoTerminal/ }).first()).toHaveAttribute("href", /geckoterminal\.com\/solana\/pools\//);
    await expect(page.getByText(/Powered by/).first()).toBeVisible(); // attribution (API ToS 4.3)
    expect(external).toEqual([]);
  });

  test("Reality Check flags a reserve inconsistency without accusing anyone", async ({ page }) => {
    await page.goto(`/token/${fx("reserve_conflict")}`);
    const rc = page.locator("#reality-check");
    await expect(rc.getByText("Reported reserve inconsistent with on-chain vaults")).toBeVisible();
    await expect(rc.getByText("A discrepancy alone does not establish its cause.")).toBeVisible();
    await expect(rc.getByText("inconsistent", { exact: true })).toBeVisible();
    await expect(page.getByText(/fraud|scam|rug/i)).toHaveCount(0);
  });

  test("soft-quote / implausible pools are excluded and explained", async ({ page }) => {
    await page.goto(`/token/${fx("soft_and_implausible")}`);
    await expect(page.getByText("Implausible reported value excluded:")).toBeVisible();
  });

  test("missing data is shown as unavailable, never as zero", async ({ page }) => {
    await page.goto(`/token/${fx("missing_data")}`);
    const holders = page.getByRole("article", { name: "Top-10 holder concentration (ex-pools)" });
    await expect(holders.getByText("—")).toBeVisible();
    await expect(holders.getByText("unavailable").first()).toBeVisible();
    await expect(page.getByRole("article", { name: "Historical return volatility" }).getByText("—")).toBeVisible();
    await expect(page.locator("#quality")).toContainText("upstream_unavailable"); // WS2: fixed public code, no upstream text
  });

  test("CoinGecko failure: provider-unavailable state, no numbers", async ({ page }) => {
    await page.goto(`/token/${fx("cg_failure")}`);
    await expect(page.getByText("Data provider unavailable")).toBeVisible();
    await expect(page.getByText(/no recent snapshot exists/)).toBeVisible();
    expect((await page.request.get(`/api/profile/${fx("cg_failure")}`)).status()).toBe(503);
  });

  test("Solana RPC rate limit: profile still renders with on-chain parts unavailable", async ({ page }) => {
    await page.goto(`/token/${fx("rpc_rate_limited")}`);
    await expect(page.getByRole("heading", { name: /Fragility indicators/ })).toBeVisible();
    await expect(page.locator("#quality")).toContainText("rate_limited"); // WS2: fixed public code, no upstream text
    await expect(page.getByRole("article", { name: "Mint authority" })).toContainText("revoked"); // CoinGecko fallback, low confidence
    await expect(page.getByRole("article", { name: "Mint authority" })).toContainText("low confidence");
  });

  test("Token-2022 transfer fee is detected and applied in Exit Door", async ({ page }) => {
    await page.goto(`/token/${fx("token2022_fee")}`);
    await expect(page.getByRole("article", { name: "Token-2022 transfer fee" })).toContainText("1.00%");
    await expect(page.locator("#exit-door")).toContainText("Token-2022 transfer fee 1.00% applied before the pool");
    await expect(page.locator("#program")).toContainText("permanentDelegate");
  });

  test("methodology page explains formulas, scope and disclaimer", async ({ page }) => {
    await page.goto("/methodology");
    await expect(page.getByRole("heading", { name: "Exit Door model" })).toBeVisible();
    await expect(page.getByRole("heading", { name: /Reality Check/ })).toBeVisible();
    await expect(page.locator("main").getByText(/not financial, investment, legal or tax advice/)).toBeVisible();
    await expect(page.getByText("Meteora DLMM").first()).toBeVisible();
  });

  test("credential isolation: the server key never reaches HTML, JS, API or reports", async ({ page }) => {
    const bodies: string[] = [];
    page.on("response", async (r) => { try { bodies.push(await r.text()); } catch { /* binary */ } });
    await page.goto(`/token/${fx("cpmm_verified")}`);
    await page.waitForLoadState("networkidle");
    for (const u of [`/api/profile/${fx("cpmm_verified")}`, `/api/report/${fx("cpmm_verified")}?format=md`, `/api/report/${fx("cpmm_verified")}?format=json`, "/", "/methodology"]) {
      const r = await page.request.get(u);
      expect(r.status(), `${u} must be served (an error body would make this check vacuous)`).toBe(200);
      bodies.push(await r.text());
    }
    const all = bodies.join("\n");
    expect(all).not.toContain(FAKE_E2E_KEY);
    expect(all).not.toContain("x-cg-pro-api-key");
    const res = await page.request.get("/");
    expect(res.headers()["content-security-policy"]).toContain("connect-src 'self'");
    expect(res.headers()["x-powered-by"]).toBeUndefined();
  });

  test("report downloads carry attribution and correct headers", async ({ page }) => {
    const md = await page.request.get(`/api/report/${fx("cpmm_verified")}?format=md`);
    const text = await md.text();
    // Status first, so a 429/5xx error body is reported as itself rather than as a missing header.
    expect(md.status(), `Markdown report status; body: ${text.slice(0, 200)}`).toBe(200);
    expect(md.headers()["content-type"]).toBe("text/markdown; charset=utf-8");
    expect(md.headers()["content-disposition"]).toMatch(/attachment; filename="nexus-token-intelligence_SYN_/);
    expect(text).toContain("Powered by CoinGecko");
    expect(text).toContain("Data provided by CoinGecko (https://www.coingecko.com/en/api)");
    expect(text).toContain("On-chain data provided by GeckoTerminal");
    const json = await page.request.get(`/api/report/${fx("cpmm_verified")}?format=json`);
    expect(json.status()).toBe(200);
    expect(json.headers()["content-type"]).toBe("application/json; charset=utf-8");
    expect(json.headers()["content-disposition"]).toMatch(/attachment; filename="nexus-token-intelligence_SYN_\w+\.json"$/);
    expect((await page.request.get(`/api/report/${fx("cpmm_verified")}?format=pdf`)).status()).toBe(400);
  });
});
