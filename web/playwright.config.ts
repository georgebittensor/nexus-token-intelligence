import { defineConfig, devices } from "@playwright/test";

/**
 * Browser smoke tests run OFFLINE against the production build in fixture mode (synthetic data).
 * A fake key is injected so tests can assert it never reaches the browser.
 * Live screenshots use a separate spec (tests/e2e/live-screenshots.spec.ts) gated by LIVE_BASE_URL.
 */
export const FAKE_E2E_KEY = "e2e-fake-key-NOT-REAL-0123456789";
const live = !!process.env.LIVE_BASE_URL;

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: live ? /\/live-[^/]*\.spec\.ts$/ : /\/(?!live-)[^/]*\.spec\.ts$/, // anchored to the FILE name
  timeout: live ? 180_000 : 30_000,
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: process.env.LIVE_BASE_URL ?? "http://localhost:3100", trace: "off" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    ...(live ? [] : [{ name: "mobile", use: { ...devices["Pixel 7"] }, testMatch: /mobile\.spec\.ts/ }]),
  ],
  webServer: live ? undefined : {
    command: "npx next start -p 3100",
    url: "http://localhost:3100",
    reuseExistingServer: false,
    timeout: 60_000,
    env: { NEXUS_DATA_MODE: "fixture", NEXUS_TRUSTED_PROXY_HOPS: "1", COINGECKO_API_KEY: FAKE_E2E_KEY, NEXT_TELEMETRY_DISABLED: "1", SOLANA_RPC_URL: "https://rpc.invalid.example" },
  },
});
