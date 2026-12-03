/**
 * M1.5 WS2 regression tests (pure): S4.2 required matrix incl. D1-A and D2-A, S4.3 finalisation (B5), completeness,
 * cause precedence, the S7 public error mapping table, legacy key map and the component-metadata sanitiser.
 * Written first and run RED against the WS1 code (the modules did not exist).
 */
import { describe, expect, it } from "vitest";

const C = () => import("@/lib/core/components");
const P = () => import("@/lib/core/publicView");
type App = Record<string, unknown>;
const base = { pools: "usable", holders: "usable", programCandidates: 5, selectedHolders: 10, mintFee: "absent", dailyReturns: 39, poolReturns: 0, eligiblePool: true } as const;
const app = (o: Partial<Record<keyof typeof base, unknown>> = {}) => ({ ...base, ...o }) as unknown as App;
const ALWAYS = ["cg:token", "cg:info", "cg:pools", "cg:top_holders", "cg:ohlcv_day", "rpc:mint"];

describe("S4.2 required-component matrix", () => {
  it("always-required components", async () => {
    const { requiredComponents } = await C();
    const r = requiredComponents(app({ pools: "empty", holders: "empty", mintFee: "absent" }) as never);
    expect([...r].sort()).toEqual([...ALWAYS].sort());
  });
  it("pool dependents follow cg:pools: usable -> required; empty -> not_needed; unusable -> dependency_unavailable", async () => {
    const { requiredComponents, skippedEntryFor } = await C();
    expect(requiredComponents(app() as never).has("cg:pools_multi")).toBe(true);
    expect(requiredComponents(app() as never).has("rpc:pools")).toBe(true);
    for (const id of ["cg:pools_multi", "rpc:pools", "cg:pool_ohlcv_day", "cg:ohlcv_hour"] as const) {
      expect(requiredComponents(app({ pools: "empty", dailyReturns: 0 }) as never).has(id)).toBe(false);
      expect(skippedEntryFor(id, app({ pools: "empty" }) as never)).toEqual({ state: "skipped", required: false, detail: "not_needed" });
      expect(skippedEntryFor(id, app({ pools: "unusable" }) as never)).toEqual({ state: "skipped", required: false, detail: "dependency_unavailable" });
    }
  });
  it("D1-A: hourly fallback only with usable pools and fewer than 7 returns; an empty daily series still triggers it", async () => {
    const { requiredComponents } = await C();
    const h = (o: object) => requiredComponents(app(o) as never).has("cg:ohlcv_hour");
    expect(h({ dailyReturns: 0, poolReturns: 0 })).toBe(true);            // empty daily, valid pools
    expect(h({ dailyReturns: 6, poolReturns: 3 })).toBe(true);
    expect(h({ dailyReturns: 0, poolReturns: 7 })).toBe(false);           // pool series is enough
    expect(h({ dailyReturns: 7 })).toBe(false);
    expect(h({ pools: "empty", dailyReturns: 0 })).toBe(false);           // M1: no pools, no hourly
    expect(h({ pools: "unusable", dailyReturns: 0 })).toBe(false);
  });
  it("pool fallback: fewer than 20 daily returns, usable pools and an eligible hard-quote pool", async () => {
    const { requiredComponents } = await C();
    const p = (o: object) => requiredComponents(app(o) as never).has("cg:pool_ohlcv_day");
    expect([p({ dailyReturns: 19 }), p({ dailyReturns: 20 }), p({ dailyReturns: 0, eligiblePool: false }), p({ dailyReturns: 0, pools: "unusable" })])
      .toEqual([true, false, false, false]);
  });
  it("holder dependents follow cg:top_holders", async () => {
    const { requiredComponents, skippedEntryFor } = await C();
    const r = (o: object) => requiredComponents(app(o) as never);
    expect([r({}).has("rpc:holder_owner_programs"), r({}).has("rpc:holders")]).toEqual([true, true]);
    expect([r({ programCandidates: 0 }).has("rpc:holder_owner_programs"), r({ programCandidates: 0 }).has("rpc:holders")]).toEqual([false, true]);
    expect(r({ holders: "empty" }).has("rpc:holders")).toBe(false);
    expect(skippedEntryFor("rpc:holders", app({ holders: "unusable" }) as never)).toMatchObject({ detail: "dependency_unavailable" });
    expect(skippedEntryFor("rpc:holders", app({ holders: "empty" }) as never)).toMatchObject({ detail: "not_needed" });
  });
  it.each([["present", true], ["absent", false], ["undetermined", true]] as const)(
    "D2-A: rpc:epoch with mint fee configuration %s -> required %s", async (fee, req) => {
      const { requiredComponents } = await C();
      expect(requiredComponents(app({ mintFee: fee }) as never).has("rpc:epoch")).toBe(req);
    });
});

describe("S4.3 finalisation, completeness and B5", () => {
  const okAll = () => Object.fromEntries(ALWAYS.map((id) => [id, { state: "ok" }]));
  const a0 = () => app({ pools: "empty", holders: "empty", mintFee: "absent" });
  it("B5: a REQUIRED component that ends up skipped becomes failed_internal and the profile is incomplete", async () => {
    const { finalizeComponents, completenessOf } = await C();
    const f = finalizeComponents({ ...okAll(), "cg:info": { state: "skipped", detail: "not_needed" } } as never, a0() as never);
    expect(f["cg:info"]).toMatchObject({ state: "failed_internal", required: true, detail: "required_component_skipped" });
    expect(completenessOf(f)).toBe("incomplete");
  });
  it("B5: a NOT-required skipped component keeps the profile complete", async () => {
    const { finalizeComponents, completenessOf } = await C();
    const f = finalizeComponents({ ...okAll(), "cg:pools_multi": { state: "skipped", detail: "not_needed" } } as never, a0() as never);
    expect(f["cg:pools_multi"]).toMatchObject({ state: "skipped", required: false });
    expect(completenessOf(f)).toBe("complete");
  });
  it("missing required entries are inserted as failed_internal / no_state_recorded (never silently dropped)", async () => {
    const { finalizeComponents, completenessOf } = await C();
    const reg: Record<string, unknown> = okAll(); delete reg["rpc:mint"];
    const f = finalizeComponents(reg as never, a0() as never);
    expect(f["rpc:mint"]).toEqual({ state: "failed_internal", required: true, detail: "no_state_recorded" });
    expect(completenessOf(f)).toBe("incomplete");
  });
  it("pending and unknown states become failed_internal; the matrix overrides stored required flags; unknown ids are dropped", async () => {
    const { finalizeComponents } = await C();
    const f = finalizeComponents({ ...okAll(), "cg:token": { state: "pending" }, "cg:info": { state: "weird" }, "cg:ohlcv_day": { state: "ok", required: false },
      "cg:pools_multi": { state: "ok", required: true }, "other": { state: "ok" }, "cg:evil": { state: "ok" } } as never, a0() as never);
    expect(f["cg:token"]).toMatchObject({ state: "failed_internal", detail: "no_state_recorded" });
    expect(f["cg:info"]).toMatchObject({ state: "failed_internal" });
    expect(f["cg:ohlcv_day"]).toMatchObject({ required: true });
    expect(f["cg:pools_multi"]).toMatchObject({ required: false });
    expect(Object.keys(f)).not.toContain("other");
    expect(Object.keys(f)).not.toContain("cg:evil");
  });
  it("an empty registry is never complete; no registry is 'unknown'; a partial registry missing always-required ids is incomplete", async () => {
    const { finalizeComponents, completenessOf } = await C();
    expect(completenessOf(finalizeComponents({} as never, a0() as never))).toBe("incomplete");
    expect([completenessOf(undefined), completenessOf(null)]).toEqual(["unknown", "unknown"]);
    expect(completenessOf({ "rpc:holders": { state: "ok", required: true } } as never)).toBe("incomplete");
  });
  it("complete only when every required component is ok (an ok 'no_mint_account' mint counts as ok)", async () => {
    const { finalizeComponents, completenessOf } = await C();
    const reg = { ...okAll(), "rpc:mint": { state: "ok", detail: "no_mint_account" }, "rpc:epoch": { state: "unavailable", cause: "transient" } };
    expect(completenessOf(finalizeComponents(reg as never, a0() as never))).toBe("complete"); // epoch not required (fee absent)
    expect(completenessOf(finalizeComponents(reg as never, app({ pools: "empty", holders: "empty", mintFee: "undetermined" }) as never))).toBe("incomplete");
  });
});

describe("cause precedence and item-state derivation", () => {
  it("rate-limited > transient > auth-config > budget > invalid-request > not-found", async () => {
    const { pickCause } = await C();
    expect(pickCause(["not-found", "transient", "invalid-request"])).toBe("transient");
    expect(pickCause(["budget", "auth-config"])).toBe("auth-config");
    expect(pickCause(["not-found", "rate-limited"])).toBe("rate-limited");
    expect(pickCause([])).toBeUndefined();
  });
  it("partial / unavailable / malformed from item outcomes; malformed items never set a cause", async () => {
    const { itemsState } = await C();
    expect(itemsState({ ok: 3, failedCauses: ["rate-limited"], invalid: 1 })).toEqual({ state: "partial", cause: "rate-limited" });
    expect(itemsState({ ok: 3, failedCauses: [], invalid: 2 })).toEqual({ state: "partial" });
    expect(itemsState({ ok: 0, failedCauses: ["not-found", "transient"], invalid: 2 })).toEqual({ state: "unavailable", cause: "transient" });
    expect(itemsState({ ok: 0, failedCauses: [], invalid: 2 })).toEqual({ state: "malformed" });
    expect(itemsState({ ok: 4, failedCauses: [], invalid: 0 })).toEqual({ state: "ok" });
  });
});

describe("S7 public error mapping (exactly the table)", () => {
  const causes = ["rate-limited", "transient", "not-found", "invalid-request", "auth-config", "budget", undefined, "bogus"] as const;
  it("omitted for ok and for not-required skipped", async () => {
    const { publicErrorFor } = await P();
    expect(publicErrorFor({ state: "ok", required: true } as never)).toBeNull();
    expect(publicErrorFor({ state: "skipped", required: false } as never)).toBeNull();
  });
  it.each([
    ["failed_internal", "internal_error"], ["malformed", "malformed_response"], ["partial", "partial_data"],
    ["pending", "internal_error"], ["no-such-state", "internal_error"],
  ])("state %s maps to %s for EVERY cause value (and no cause)", async (state, code) => {
    const { publicErrorFor } = await P();
    for (const cause of causes) expect(publicErrorFor({ state, cause, required: true } as never)?.code, String(cause)).toBe(code);
  });
  it("a required 'skipped' entry (defensive) maps to internal_error", async () => {
    const { publicErrorFor } = await P();
    expect(publicErrorFor({ state: "skipped", required: true } as never)?.code).toBe("internal_error");
  });
  it.each([
    ["rate-limited", "rate_limited"], ["transient", "upstream_unavailable"], ["not-found", "not_found"], ["invalid-request", "invalid_request"],
    ["auth-config", "provider_access"], ["budget", "quota_exhausted"], [undefined, "unclassified"], ["bogus", "unclassified"],
  ])("unavailable with cause %s maps to %s", async (cause, code) => {
    const { publicErrorFor } = await P();
    expect(publicErrorFor({ state: "unavailable", cause, required: false } as never)?.code).toBe(code);
  });
  it("messages are the fixed texts; partial_data uses counts only when valid", async () => {
    const { publicErrorFor, PUBLIC_ERROR_MESSAGES } = await P();
    expect(publicErrorFor({ state: "unavailable", cause: "rate-limited" } as never)?.message).toBe(PUBLIC_ERROR_MESSAGES.rate_limited);
    expect(publicErrorFor({ state: "partial", counts: { ok: 9, total: 10 } } as never)?.message).toBe("9 of 10 items could be retrieved and validated.");
    for (const counts of [undefined, { ok: 11, total: 10 }, { ok: -1, total: 3 }, { ok: 1.5, total: 3 }, { ok: "9", total: 10 }])
      expect(publicErrorFor({ state: "partial", counts } as never)?.message).toBe("Some items could not be retrieved or validated.");
    expect(Object.keys(PUBLIC_ERROR_MESSAGES).sort()).toEqual(["internal_error", "invalid_request", "malformed_response", "not_found", "partial_data",
      "provider_access", "quota_exhausted", "rate_limited", "unclassified", "upstream_unavailable"]);
  });
  it("with a registry: errors come only from the registry, in fixed order, and contain no input text", async () => {
    const { publicErrors } = await P();
    const bundle = { fetch_meta: { transient_failures: [], components: {
      "rpc:holders": { state: "partial", cause: "rate-limited", required: true, counts: { ok: 8, total: 10 } },
      "cg:token": { state: "ok", required: true }, "cg:info": { state: "unavailable", cause: "not-found", required: true },
      "rpc:epoch": { state: "unavailable", cause: "transient", required: false },
    } } } as never;
    const out = publicErrors(bundle, { info: "coingecko 404: SENTINEL upstream text 3SKuciWcKCoTAUY5U1LZzRx5SJiVTCfQ2hnwFzqVk6ow" });
    expect(Object.keys(out)).toEqual(["cg:info", "rpc:epoch", "rpc:holders"]);
    expect(out).toEqual({
      "cg:info": { code: "not_found", message: "This source has no data for this token." },
      "rpc:epoch": { code: "upstream_unavailable", message: "The data provider did not respond; this will be retried shortly." },
      "rpc:holders": { code: "partial_data", message: "8 of 10 items could be retrieved and validated." },
    });
    expect(JSON.stringify(out)).not.toMatch(/SENTINEL|3SKuci/);
  });
  it("legacy bundles (no registry): fixed key map, code 'unclassified', all unknown keys collapse into ONE 'other'", async () => {
    const { publicErrors } = await P();
    const out = publicErrors({} as never, { holders_error: "x", top_holders: "y SENTINEL", mint_error: "z", weird_error: "w", another_thing: "v" });
    expect(Object.keys(out)).toEqual(["cg:top_holders", "rpc:mint", "rpc:holders", "other"]);
    expect(Object.values(out).every((e) => e?.code === "unclassified")).toBe(true);
    expect(JSON.stringify(out)).not.toContain("SENTINEL");
  });
});

describe("P1 component-metadata sanitiser", () => {
  it("keeps only enumerated keys and values; drops free text, unknown ids/values, nested objects and bad counts", async () => {
    const { sanitizeComponents } = await P();
    const out = sanitizeComponents({
      "rpc:holders": { state: "partial", cause: "rate-limited", required: true, detail: "invalid_address", counts: { ok: 8, total: 10, invalid_address: 1, evil: 5, rpc_error: -1, malformed_account: 1.5 },
        message: "3SKuciWcKCoTAUY5U1LZzRx5SJiVTCfQ2hnwFzqVk6ow", extra: { a: 1 } },
      "cg:token": { state: "nonsense", cause: "made-up", required: "yes", detail: "free text here" },
      "other": { state: "ok" }, "evil:id": { state: "ok" },
    });
    expect(out).toEqual({
      "rpc:holders": { state: "partial", cause: "rate-limited", required: true, detail: "invalid_address", counts: { ok: 8, total: 10, invalid_address: 1 } },
      "cg:token": { state: "failed_internal", required: false },
    });
    expect(sanitizeComponents(undefined)).toBeUndefined();
    expect(sanitizeComponents("x")).toBeUndefined();
  });
});
