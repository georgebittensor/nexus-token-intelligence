import { expect, test } from "@playwright/test";
import { fx } from "./helpers";

test("per-client rate limit returns 429 with Retry-After (isolated client id)", async ({ request }) => {
  const headers = { "x-forwarded-for": "203.0.113.77" }; // TEST-NET-3 documentation address
  const statuses: number[] = [];
  for (let i = 0; i < 25; i++) statuses.push((await request.get(`/api/profile/${fx("cpmm_verified")}`, { headers })).status());
  expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
  expect(statuses.slice(20)).toContain(429);
  const r = await request.get(`/api/profile/${fx("cpmm_verified")}`, { headers });
  expect(r.status()).toBe(429);
  expect(r.headers()["retry-after"]).toBe("60");
  expect((await request.get(`/api/profile/${fx("cpmm_verified")}`, { headers: { "x-forwarded-for": "198.51.100.5" } })).status()).toBe(200);
});

test("report downloads share the client's bucket: a limited client gets a 429 error, never a file; other clients still download", async ({ request }) => {
  const limited = { "x-forwarded-for": "203.0.113.78" }; // TEST-NET-3 documentation address, used only here
  const report = (fmt: string, headers: Record<string, string>) => request.get(`/api/report/${fx("cpmm_verified")}?format=${fmt}`, { headers });
  const first = await report("md", limited);
  expect(first.status()).toBe(200);
  expect(first.headers()["content-disposition"]).toMatch(/^attachment; filename="nexus-token-intelligence_SYN_\w+\.md"$/);
  for (let i = 0; i < 25; i++) await request.get(`/api/profile/${fx("cpmm_verified")}`, { headers: limited });
  for (const fmt of ["md", "json"]) {
    const r = await report(fmt, limited);
    expect(r.status(), `${fmt} report after the bucket is empty`).toBe(429);
    expect(r.headers()["retry-after"]).toBe("60");
    expect(r.headers()["content-disposition"], "an error must not be offered as a download").toBeUndefined();
    expect(await r.json()).toEqual({ error: "rate limited" });
  }
  const other = await report("md", { "x-forwarded-for": "198.51.100.6" });
  expect(other.status()).toBe(200);
  expect(other.headers()["content-disposition"]).toMatch(/^attachment; filename="nexus-token-intelligence_SYN_\w+\.md"$/);
  expect(await other.text()).toContain("Powered by CoinGecko");
});
