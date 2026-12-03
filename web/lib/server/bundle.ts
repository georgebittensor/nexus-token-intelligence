import "server-only";
import {
  applicabilityFrom, cgPayloadEntry, COMPONENT_IDS, eligibleFallbackPool, finalizeComponents, itemsState, poolAddressOf, poolEntries,
  PROGRAM_CHECK_N, rankedHolderRecords, selectBalanceHolders, skippedEntryFor, validPoolAddress,
  type ComponentEntry, type CountName, type FailureCause, type RegistryComponentId,
} from "@/lib/core/components";
import { decodePool, isKnownLayout, validateDecoded } from "@/lib/core/poolState";
import { formatUnits } from "@/lib/core/units";
import { arr, num, obj, parseSafeInt, parseU64Str, text, U64_MAX, volReturns } from "@/lib/core/engine";
import type { Bundle } from "@/lib/core/types";
import { cgGet, type EndpointName } from "./coingecko";
import { UpstreamError } from "./errors";
import { assertAddresses, rpc } from "./solana";
import { redactDiagnostic } from "./credentials";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const SPL = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");
/** Stored diagnostic text. Redacted (key -> [REDACTED], base58 address runs -> [address]) before it is kept (M1.5 P4). */
const msg = (e: unknown) => (e instanceof UpstreamError ? `${e.source} ${e.status}: ${redactDiagnostic(e.message)}`
  : `internal ${(e as Error)?.name ?? "error"}: ${redactDiagnostic(String((e as Error)?.message ?? e)).slice(0, 140)}`);

export { formatUnits }; // moved to lib/core/units.ts (shared with pool-state validation); re-exported for compatibility

const isRecord = (x: unknown): boolean => x !== null && typeof x === "object" && !Array.isArray(x);

/**
 * Strictly parse one owner's token accounts (M1.5 B3). Every amount must be unsigned 64-bit decimal TEXT and every
 * decimals value 0-255, identical across accounts and equal to the mint's decimals when known. Any violation means NO
 * balance for this owner (never a partial sum), so an incomplete balance can never be counted as verified.
 */
function parseOwnerAccounts(res: Any, mintDecimals: number | null): { count: number; raw: bigint; decimals: number } | { error: string } {
  const accounts = obj(res?.result).value;
  if (!Array.isArray(accounts)) return { error: "token account list missing" };
  let raw = 0n, dec: number | null = null;
  for (const a of accounts) {
    const ta = obj(obj(obj(obj(obj(a).account).data).parsed).info).tokenAmount;
    const amount = parseU64Str(obj(ta).amount), d = parseSafeInt(obj(ta).decimals, 0, 255);
    if (amount === null) return { error: "amount is not an unsigned 64-bit decimal string" };
    if (d === null) return { error: "decimals out of range" };
    if (dec !== null && d !== dec) return { error: "inconsistent decimals across token accounts" };
    dec = d;
    raw += amount;
  }
  if (dec !== null && mintDecimals !== null && dec !== mintDecimals) return { error: "decimals differ from the mint" };
  if (raw > U64_MAX) return { error: "total exceeds the unsigned 64-bit maximum" };
  return { count: accounts.length, raw, decimals: dec ?? mintDecimals ?? 0 };
}

/** A component state before finalisation (the required flag is computed from the S4.2 matrix at the end). */
type Recorded = Omit<ComponentEntry, "required">;
const TOKEN_PROGRAMS = new Set([SPL, T22]);

/** S4.1 rpc:mint state from the getAccountInfo result (the stored mint record keeps its M1 format). */
function mintEntry(result: Any): Recorded {
  if (!isRecord(result) || !("value" in result)) return { state: "malformed" };
  const v = result.value;
  if (v === null) return { state: "ok", detail: "no_mint_account" };
  if (!isRecord(v)) return { state: "malformed" };
  if (!TOKEN_PROGRAMS.has(v.owner)) return { state: "ok" }; // not a token-program account: positively not a mint
  const parsed = obj(v.data).parsed;
  if (!isRecord(parsed) || !isRecord(obj(parsed).info)) return { state: "malformed" };
  if (obj(parsed).type !== "mint") return { state: "ok" };
  const ext = obj(obj(parsed).info).extensions;
  if (ext === undefined) return { state: "ok" };
  if (!Array.isArray(ext) || ext.some((e) => !isRecord(e))) return { state: "partial", detail: "extensions_undetermined" };
  return { state: "ok" };
}

/**
 * Fetch every input for one token in two parallel stages. Never throws for upstream or internal component failures:
 * each component records its own state in the M1.5 registry (fetch_meta.components) so the profile degrades instead of
 * failing.
 *   Stage A: CoinGecko token/info/pools/top_holders/ohlcv + RPC mint & epoch
 *   Stage B: CoinGecko pools_multi (+ OHLCV fallbacks) + RPC pool-state verification + holder checks
 * Pool reads in stage B run concurrently with pools_multi so their timestamps are comparable.
 * Every stage task runs under Promise.allSettled: an unexpected internal error marks ONLY that task's components
 * failed_internal. Components that were not attempted are recorded as skipped (S4.2), then the registry is finalised.
 */
export async function fetchBundle(mint: string): Promise<Bundle> {
  const b: Bundle = { schema: 2, mint, cg: {}, rpc: {} };
  const reg: Partial<Record<RegistryComponentId, Recorded>> = {};
  const record = (id: RegistryComponentId, e: Recorded) => { reg[id] = e; };
  /** Upstream failure: unavailable with its S2 cause. Anything else is an internal failure. */
  const failed = (id: RegistryComponentId, e: unknown) =>
    record(id, e instanceof UpstreamError ? { state: "unavailable", cause: e.failureCause } : { state: "failed_internal", detail: "internal_error" });
  const settle = async (tasks: [RegistryComponentId[], () => Promise<void>][]) => {
    const rs = await Promise.allSettled(tasks.map(([, f]) => f()));
    rs.forEach((r, i) => {
      if (r.status === "rejected") for (const id of tasks[i][0]) if (!reg[id]) record(id, { state: "failed_internal", detail: "internal_error" });
    });
  };

  const grab = async (name: EndpointName, args: { address?: string; addresses?: string[] }) => {
    const id = `cg:${name}` as RegistryComponentId;
    try {
      const r = await cgGet(name, args);
      b.cg[name] = { endpoint: r.endpoint, status: r.status, fetched_at: r.fetched_at, data: r.data, from_cache: r.from_cache };
      record(id, cgPayloadEntry(name, r.data));
    } catch (e) {
      b.cg[name] = { endpoint: e instanceof UpstreamError ? e.endpoint : name, status: e instanceof UpstreamError ? e.status : "error", error: msg(e), data: null };
      failed(id, e);
    }
  };

  const readMint = async () => {
    try {
      const { result, fetched_at } = await rpc<Any>("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }]);
      const v = result?.value;
      const parsed = v?.data?.parsed;
      b.rpc.mint = v ? {
        address: mint, exists: true, program_id: v.owner, program: v.owner === SPL ? "spl-token" : v.owner === T22 ? "spl-token-2022" : "other",
        is_token_mint: parsed?.type === "mint", mint_authority: parsed?.info?.mintAuthority ?? null, freeze_authority: parsed?.info?.freezeAuthority ?? null,
        supply_raw: parsed?.info?.supply ?? null, decimals: parsed?.info?.decimals ?? null, extensions: parsed?.info?.extensions ?? [],
        slot: result?.context?.slot ?? null, fetched_at,
      } : { address: mint, exists: false, is_token_mint: false, slot: result?.context?.slot ?? null, fetched_at };
      record("rpc:mint", mintEntry(result));
    } catch (e) { b.rpc.mint_error = msg(e); failed("rpc:mint", e); }
  };
  const readEpoch = async () => {
    try {
      const { result } = await rpc<Any>("getEpochInfo", [], { ttlS: 600 });
      b.rpc.epoch = result?.epoch ?? null;
      record("rpc:epoch", parseSafeInt(result?.epoch, 0) !== null ? { state: "ok" } : { state: "malformed" });
    } catch (e) { b.rpc.epoch_error = msg(e); failed("rpc:epoch", e); }
  };

  // ---------------- Stage A
  await settle([
    [["cg:token"], () => grab("token", { address: mint })], [["cg:info"], () => grab("info", { address: mint })],
    [["cg:pools"], () => grab("pools", { address: mint })], [["cg:top_holders"], () => grab("top_holders", { address: mint })],
    [["cg:ohlcv_day"], () => grab("ohlcv_day", { address: mint })], [["rpc:mint"], readMint], [["rpc:epoch"], readEpoch],
  ]);

  // Pool list (M1.5 N1, I1): non-list values and non-object entries are dropped; a pool address is used only if it is a
  // valid Solana address (isSolanaAddress). Invalid ones are never sent in any batch and never invalidate valid entries.
  const validAddr = (a: string | null): a is string => validPoolAddress(a);
  const allPoolAddrs = new Set(poolEntries(b).map(poolAddressOf).filter(validAddr));
  const poolAddrs = [...allPoolAddrs].slice(0, 20);
  // Holders, ranked EXACTLY like the engine (byRank: numeric rank, missing or invalid ranks last; M1.5 N1, N6).
  // Owner programs are checked for the top PROGRAM_CHECK_N valid addresses so that pool/AMM accounts ranked below 10
  // are still recognised once higher-ranked pool accounts are excluded (C8 M1, R5).
  const rankedHolders = rankedHolderRecords(b);
  const addrOf = (h: Any) => text(h.address); // the address as the engine sees it: a string, or null
  const programCandidates = rankedHolders.map(addrOf).filter(validAddr).slice(0, PROGRAM_CHECK_N);

  const verifyPools = async () => {
    if (!poolAddrs.length) return;
    let result: Any, fetched_at: string;
    try {
      assertAddresses(poolAddrs);
      ({ result, fetched_at } = await rpc<Any>("getMultipleAccounts", [poolAddrs, { encoding: "base64", commitment: "confirmed" }], { ttlS: 30 }));
    } catch (e) { b.rpc.pools_error = msg(e); failed("rpc:pools", e); return; }
    const values = arr(obj(result).value);
    // Each pool is decoded on its own: one undecodable pool never affects the others (S1, N4).
    const decoded = poolAddrs.map((a, i) => {
      const v = values[i];
      const owner = isRecord(v) ? (text(v.owner) ?? null) : null;
      let d: ReturnType<typeof decodePool> = null;
      try { d = isRecord(v) ? decodePool(owner, arr(v.data)[0]) : null; } catch { d = null; }
      return { a, owner, d, undecodable: !d && isRecord(v) && isKnownLayout(owner) };
    });
    const vaults = [...new Set(decoded.flatMap((x) => (x.d ? [x.d.vault_a, x.d.vault_b] : [])))];
    const vacc: Record<string, Any> = Object.create(null);
    if (vaults.length) {
      try {
        const r = await rpc<Any>("getMultipleAccounts", [vaults, { encoding: "jsonParsed", commitment: "confirmed" }], { ttlS: 30 });
        const vv = arr(obj(r.result).value);
        vaults.forEach((v, i) => { vacc[v] = vv[i] ?? null; });
      } catch (e) { b.rpc.pools_error = msg(e); failed("rpc:pools", e); return; }
    }
    /** Per-pool outcome counts for the rpc:pools component (S1). */
    const tally = { total: 0, ok: 0, verified: 0, undecodable: 0, badVault: 0 };
    const pools: Record<string, Any> = {};
    for (const x of decoded) {
      let validation: Any = null;
      if (x.d) {
        try { validation = validateDecoded(x.d, mint, vacc); } catch { validation = { status: "unverified", reason: "vault balance malformed", code: "vault_balance_malformed" }; }
      }
      tally.total++;
      if (x.undecodable) tally.undecodable++;
      else if (validation?.code === "vault_balance_malformed") tally.badVault++;
      else tally.ok++;
      if (validation?.status === "verified") tally.verified++;
      pools[x.a] = { owner_program: x.owner, validation };
    }
    b.rpc.pools = pools;
    b.rpc.pools_read = { fetched_at: fetched_at!, slot: obj(obj(result).context).slot ?? null };
    const counts = { total: tally.total, ok: tally.ok, verified: tally.verified };
    if (!Array.isArray(obj(result).value)) record("rpc:pools", { state: "malformed", counts });
    else if (tally.ok === tally.total) record("rpc:pools", { state: "ok", counts });
    else record("rpc:pools", {
      state: tally.ok > 0 ? "partial" : "malformed", counts,
      detail: tally.undecodable > 0 ? "pool_undecodable" : "vault_balance_malformed",
    });
  };

  const verifyHolders = async () => {
    if (!rankedHolders.length) return;
    let programs: Record<string, string | null> | null = null;
    if (programCandidates.length) {
      try {
        assertAddresses(programCandidates);
        const { result } = await rpc<Any>("getMultipleAccounts", [programCandidates, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }], { ttlS: 600 });
        programs = Object.fromEntries(programCandidates.map((o, i) => [o, result?.value?.[i]?.owner ?? null]));
        b.rpc.holder_owner_programs = programs;
        record("rpc:holder_owner_programs", Array.isArray(result?.value) ? { state: "ok" } : { state: "malformed" });
      } catch (e) { b.rpc.holder_owner_programs_error = msg(e); failed("rpc:holder_owner_programs", e); }
    }
    // The engine's ex-pool top 10 (same pool/AMM rules as its top-10 metric), so balances are verified for exactly the
    // owners it uses. A holder without a valid address keeps its slot (the engine counts it) but cannot be checked; it is
    // reported as incomplete instead of blocking the other owners (M1.5 item 2).
    const selected = selectBalanceHolders(rankedHolders, allPoolAddrs, programs);
    if (!selected.length) return; // nothing to check: skipped (not_needed)
    const incomplete: { owner: string | null; rank: number | null; reason: string }[] = [];
    for (const h of selected) if (!validAddr(addrOf(h))) incomplete.push({ owner: addrOf(h), rank: num(h.rank), reason: "invalid address" });
    const invalidAddress = incomplete.length;
    const owners = selected.map(addrOf).filter(validAddr);
    const rankOf = new Map(selected.map((h) => [addrOf(h), num(h.rank)]));
    const report = (failedN: number, firstErr: unknown) => {
      if (!incomplete.length) return;
      b.rpc.holders_incomplete = incomplete;
      const malformed = incomplete.length - failedN;
      const parts = [...(failedN ? [msg(firstErr)] : []), ...(malformed ? [`${malformed} with malformed data or an invalid address`] : [])];
      b.rpc.holders_error = `${selected.length - incomplete.length}/${selected.length} owners verified; ${parts.join("; ")}`;
    };
    const holdersEntry = (ok: number, causes: FailureCause[], internal: number, malformedAccount: number): Recorded => {
      const counts: Partial<Record<CountName, number>> = { total: selected.length, ok };
      if (invalidAddress) counts.invalid_address = invalidAddress;
      if (causes.length + internal) counts.rpc_error = causes.length + internal;
      if (malformedAccount) counts.malformed_account = malformedAccount;
      if (ok === 0 && causes.length === 0 && internal > 0) return { state: "failed_internal", detail: "internal_error", counts };
      const st = itemsState({ ok, failedCauses: causes, invalid: invalidAddress + malformedAccount + internal });
      const detail = st.state === "malformed" ? (malformedAccount ? "malformed_account" : "invalid_address") : undefined;
      return { ...st, ...(detail ? { detail } : {}), counts } as Recorded;
    };
    if (!owners.length) { report(0, null); record("rpc:holders", holdersEntry(0, [], 0, 0)); return; }
    try { assertAddresses(owners); } catch (e) {
      b.rpc.holders_error = msg(e);
      record("rpc:holders", { state: "failed_internal", detail: "internal_error" });
      return;
    }
    const mintDecimals = parseSafeInt(obj(b.rpc.mint).decimals, 0, 255);
    const balances: Record<string, Any> = {};
    const results = await Promise.allSettled(owners.map((o) =>
      rpc<Any>("getTokenAccountsByOwner", [o, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }], { ttlS: 300 })));
    let failedN = 0, firstErr: unknown = null, internal = 0, malformedAccount = 0;
    const causes: FailureCause[] = [];
    results.forEach((r, i) => {
      const owner = owners[i], rank = rankOf.get(owner) ?? null;
      if (r.status === "rejected") {
        failedN++; firstErr ??= r.reason;
        if (r.reason instanceof UpstreamError) causes.push(r.reason.failureCause); else internal++;
        incomplete.push({ owner, rank, reason: `rpc error: ${msg(r.reason)}` });
        return;
      }
      const parsed = parseOwnerAccounts(r.value, mintDecimals);
      if ("error" in parsed) { malformedAccount++; incomplete.push({ owner, rank, reason: `malformed token account data: ${parsed.error}` }); return; }
      balances[owner] = { token_accounts: parsed.count, amount_ui: formatUnits(parsed.raw, parsed.decimals), fetched_at: r.value.fetched_at, slot: r.value.result?.context?.slot ?? null };
    });
    b.rpc.holders = balances;
    report(failedN, firstErr);
    record("rpc:holders", holdersEntry(Object.keys(balances).length, causes, internal, malformedAccount));
  };

  const nowS = Date.now() / 1000;
  const volatilityFallbacks = async () => {
    const rows = (b.cg.ohlcv_day?.data as Any)?.data?.attributes?.ohlcv_list ?? [];
    if (volReturns(rows, nowS, 86400).rets.length >= 20 || !poolAddrs.length) return;
    // Fallback series must come from a pool that actually prices THIS token against a hard quote:
    // the largest plausible (TVL <= 2x FDV) pool paired with SOL/USDC/USDT/LST. Soft-quote pools can
    // belong to other tokens (e.g. launchpad pools quoted in this token) and are never used.
    const largest = eligibleFallbackPool(b);
    if (largest) await grab("pool_ohlcv_day", { address: poolAddressOf(largest)! });
    const prow = (b.cg.pool_ohlcv_day?.data as Any)?.data?.attributes?.ohlcv_list ?? [];
    if (Math.max(volReturns(rows, nowS, 86400).rets.length, volReturns(prow, nowS, 86400).rets.length) < 7) await grab("ohlcv_hour", { address: mint });
  };

  // ---------------- Stage B
  await settle([
    [["cg:pools_multi"], () => (poolAddrs.length ? grab("pools_multi", { addresses: poolAddrs }) : Promise.resolve())],
    [["rpc:pools"], verifyPools], [["rpc:holder_owner_programs", "rpc:holders"], verifyHolders],
    [["cg:pool_ohlcv_day", "cg:ohlcv_hour"], volatilityFallbacks],
  ]);

  // Components not attempted are skipped (not_needed / dependency_unavailable); the matrix then decides `required`.
  const app = applicabilityFrom(b, reg, nowS);
  for (const id of COMPONENT_IDS) if (!reg[id]) reg[id] = skippedEntryFor(id, app);
  const components = finalizeComponents(reg, app);
  // transient_failures is DERIVED from the registry (retryable causes), so the two can never disagree.
  const transient = COMPONENT_IDS.filter((id) => components[id]?.cause === "rate-limited" || components[id]?.cause === "transient");
  b.fetch_meta = { transient_failures: transient, components };
  b.assembled_at = nowIso();
  return b;
}
