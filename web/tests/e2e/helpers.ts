import { createHash } from "node:crypto";
import { test as base, type Page } from "@playwright/test";
import { b58encode } from "../../lib/core/base58";

/** Synthetic fixture mints (same derivation as lib/server/fixtures.ts). */
export const fx = (c: string) => b58encode(new Uint8Array(createHash("sha256").update(`nexus-solscan-fixture-${c}`).digest()));

/**
 * A stable client address for one test, in the IPv6 documentation range 2001:db8::/32 (RFC 3849), never a real host.
 * The production rate limiter (lib/server/rateLimit.ts) is per client: 20 requests, refilled at 20 per minute.
 * Without a forwarding header, `next start` sets X-Forwarded-For to the socket address (e.g. ::1), so with
 * NEXUS_TRUSTED_PROXY_HOPS=1 every test would share ONE bucket. Each token page alone spends 2 requests on its
 * benchmark fetches, so whether a later test got a 429 depended on how many tests ran before it, and how fast.
 */
export const testClientIp = (testId: string) => {
  const h = createHash("sha256").update(`nexus-e2e-client-${testId}`).digest("hex");
  return `2001:db8:${h.slice(0, 4)}:${h.slice(4, 8)}:${h.slice(8, 12)}:${h.slice(12, 16)}:${h.slice(16, 20)}:${h.slice(20, 24)}`;
};

/**
 * `test` with its own rate-limit bucket per test: page navigations, the page's own fetches, page.request and the
 * `request` fixture all carry this test's address. The rate limiter itself is unchanged; a spec that sets its own
 * X-Forwarded-For (test.use or per request) keeps it.
 */
export const test = base.extend({
  extraHTTPHeaders: async ({ extraHTTPHeaders }, provide, testInfo) => { // `provide` is Playwright's fixture callback, not a React hook
    await provide({ "x-forwarded-for": testClientIp(testInfo.testId), ...extraHTTPHeaders });
  },
});

/** Abort every request that leaves localhost and record it: the offline suite must make none. */
export async function blockExternal(page: Page): Promise<string[]> {
  const external: string[] = [];
  await page.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === "localhost" || u.hostname === "127.0.0.1") return route.continue();
    external.push(u.hostname);
    return route.abort();
  });
  return external;
}
