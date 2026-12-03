import { createHash } from "node:crypto";
import type { Page } from "@playwright/test";
import { b58encode } from "../../lib/core/base58";

/** Synthetic fixture mints (same derivation as lib/server/fixtures.ts). */
export const fx = (c: string) => b58encode(new Uint8Array(createHash("sha256").update(`nexus-solscan-fixture-${c}`).digest()));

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
