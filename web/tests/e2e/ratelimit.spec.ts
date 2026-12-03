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
