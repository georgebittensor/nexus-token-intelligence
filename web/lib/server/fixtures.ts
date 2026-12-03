import "server-only";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { b58encode } from "@/lib/core/base58";
import {
  applicabilityFrom, causeOf, cgPayloadEntry, COMPONENT_IDS, finalizeComponents, skippedEntryFor,
  type ComponentEntry, type FailureCause, type Registry, type RegistryComponentId,
} from "@/lib/core/components";
import { ts } from "@/lib/core/engine";
import type { Bundle } from "@/lib/core/types";

/**
 * SYNTHETIC fixture bundles for offline browser tests (NEXUS_DATA_MODE=fixture). They are the
 * Python-generated golden vectors re-addressed to per-case synthetic mints, plus failure cases and (M1.5 WS5) a partially
 * failed profile and a stale snapshot for the accessibility checks.
 * The UI shows a persistent "synthetic fixture data" banner in this mode.
 */
const GOLDEN_MINT = "Db9nfL9jn693nQYyfFLowxUUwgguPAUQdTrRBtAYqX4t";
const CASES = ["cpmm_verified", "reserve_conflict", "soft_and_implausible", "token2022_fee", "missing_data", "not_comparable", "hourly_fallback", "cg_failure", "rpc_rate_limited", "privacy_sentinel", "partial_failure", "stale_snapshot"] as const;

export const fixtureMint = (c: string) => b58encode(new Uint8Array(createHash("sha256").update(`nexus-solscan-fixture-${c}`).digest()));
export const FIXTURES: Record<string, string> = Object.fromEntries(CASES.map((c) => [fixtureMint(c), c]));

function golden(name: string): Bundle {
  const f = path.join(process.cwd(), "tests", "golden", `${name}.json`);
  return JSON.parse(readFileSync(f, "utf8")).bundle as Bundle;
}

type Recorded = Omit<ComponentEntry, "required">;
const isRecord = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

/** rpc:mint state from a stored mint record (same S4.1 rules fetchBundle applies to the RPC result). */
function mintRecordEntry(m: unknown): Recorded {
  if (!isRecord(m)) return { state: "malformed" };
  if (m.exists === false) return { state: "ok", detail: "no_mint_account" };
  const ext = m.extensions;
  if (!Array.isArray(ext) || ext.some((e) => !isRecord(e))) return { state: "partial", detail: "extensions_undetermined" };
  return { state: "ok" };
}

/**
 * The registry each fixture carries (decision 2), matching its simulated situation: CoinGecko states from each
 * entry (error status -> S2 cause, otherwise the S4.1 payload rules), RPC states from the stored records and errors
 * (rpcCause gives the simulated cause of the fixture's RPC errors). Then the same skip/finalise rules as fetchBundle.
 */
function fixtureRegistry(b: Bundle, rpcCause: FailureCause): Registry {
  const reg: Partial<Record<RegistryComponentId, Recorded>> = {};
  for (const [name, e] of Object.entries(b.cg)) {
    const id = `cg:${name}` as RegistryComponentId;
    if (!(COMPONENT_IDS as readonly string[]).includes(id)) continue;
    reg[id] = e.error !== undefined ? { state: "unavailable", cause: causeOf(e.status) } : cgPayloadEntry(name, e.data);
  }
  const r = b.rpc as Record<string, unknown>;
  const down: Recorded = { state: "unavailable", cause: rpcCause };
  if (r.mint_error !== undefined) reg["rpc:mint"] = down; else if (r.mint !== undefined) reg["rpc:mint"] = mintRecordEntry(r.mint);
  if (r.epoch_error !== undefined) reg["rpc:epoch"] = down; else if (r.epoch !== undefined) reg["rpc:epoch"] = { state: typeof r.epoch === "number" ? "ok" : "malformed" };
  if (r.pools_error !== undefined) reg["rpc:pools"] = down;
  else if (isRecord(r.pools)) {
    const v = Object.values(r.pools);
    reg["rpc:pools"] = { state: "ok", counts: { total: v.length, ok: v.length, verified: v.filter((x) => isRecord(x) && isRecord(x.validation) && x.validation.status === "verified").length } };
  }
  if (r.holder_owner_programs_error !== undefined) reg["rpc:holder_owner_programs"] = down;
  else if (r.holder_owner_programs !== undefined) reg["rpc:holder_owner_programs"] = { state: "ok" };
  if (r.holders_error !== undefined) reg["rpc:holders"] = isRecord(r.holders) && Object.keys(r.holders).length ? { state: "partial", cause: rpcCause } : down;
  else if (isRecord(r.holders)) { const n = Object.keys(r.holders).length; reg["rpc:holders"] = { state: "ok", counts: { total: n, ok: n } }; }
  const app = applicabilityFrom(b, reg, ts(b.assembled_at) ?? undefined);
  for (const id of COMPONENT_IDS) if (!reg[id]) reg[id] = skippedEntryFor(id, app);
  return finalizeComponents(reg, app);
}

/** SYNTHETIC wallets for the privacy sentinel fixture (same derivation as tests/e2e/privacy.spec.ts). */
const sentinelWallet = (i: number) => b58encode(new Uint8Array(createHash("sha256").update(`nexus-solscan-privacy-wallet-${i}`).digest()));
const SENTINEL_PHRASE = "UPSTREAM-SENTINEL-PHRASE";

/**
 * privacy_sentinel: cpmm_verified with full synthetic non-pool wallet addresses in the holder list, the balance records
 * and the internal incomplete-holder list, plus sentinel text in upstream error messages. Used to prove that none of it
 * reaches public output (S7 P4, P5).
 */
function privacySentinel(): Bundle {
  const b = golden("cpmm_verified");
  const W = [1, 2, 3, 4, 5].map(sentinelWallet);
  const holders = (b.cg.top_holders.data as { data: { attributes: { holders: { address: string }[] } } }).data.attributes.holders;
  const poolAddrs = new Set(((b.cg.pools.data as { data: { attributes: { address: string } }[] }).data).map((p) => p.attributes.address));
  const programs = (b.rpc.holder_owner_programs ?? {}) as Record<string, string | null>;
  const balances = (b.rpc.holders ?? {}) as Record<string, unknown>;
  let next = 0;
  for (const h of holders) {
    if (poolAddrs.has(h.address) || next >= W.length) continue;
    const w = W[next++], old = h.address;
    if (old in programs) { programs[w] = programs[old]; delete programs[old]; }
    if (old in balances) { balances[w] = balances[old]; delete balances[old]; }
    h.address = w;
  }
  const r = b.rpc as Record<string, unknown>;
  r.holders_incomplete = [{ owner: W[4], rank: 5, reason: `rpc error: solana-rpc 400: ${SENTINEL_PHRASE} ${W[4]}` }];
  r.holders_error = `8/10 owners verified; ${SENTINEL_PHRASE} ${W[4]}`;
  b.cg.info = { endpoint: "info", status: 404, error: `coingecko 404: ${SENTINEL_PHRASE} ${W[1]}`, data: null };
  return b;
}

/**
 * partial_failure (M1.5 WS5): cpmm_verified where some components failed and one is partial, so the profile is incomplete
 * but still renders: token info not found (404, required), pool composition timed out (504), and 2 of 3 holder balances
 * verified before a transient RPC error.
 */
function partialFailure(): Bundle {
  const b = golden("cpmm_verified");
  b.cg.info = { endpoint: "info", status: 404, error: "coingecko 404: HTTP 404 (synthetic)", data: null };
  b.cg.pools_multi = { endpoint: "multi", status: 504, error: "coingecko 504: HTTP 504 (synthetic)", data: null };
  const r = b.rpc as Record<string, unknown>;
  const holders = r.holders as Record<string, unknown>;
  delete holders[Object.keys(holders)[2]];
  r.holders_error = "2/3 owners verified before: solana-rpc 503 (synthetic)";
  return b;
}

/** Age at which the stale_snapshot fixture is shown (M1.5 WS5): a 2 h old snapshot, well inside the 24 h limit. */
const STALE_FIXTURE_AGE_S = 7200;

/**
 * Stale-snapshot metadata for a fixture bundle, or null. Only stale_snapshot is stale: it stands for the live case where
 * upstream is down and an older cached bundle (here cpmm_verified data) is served with an explicit stale flag.
 */
export function fixtureStale(b: Bundle): { ageS: number } | null {
  return b.fixture === "stale_snapshot" ? { ageS: STALE_FIXTURE_AGE_S } : null;
}

/** Simulated cause of each fixture's RPC errors (both failure fixtures simulate HTTP 429). */
const RPC_CAUSE: Partial<Record<string, FailureCause>> = { missing_data: "rate-limited", rpc_rate_limited: "rate-limited", privacy_sentinel: "transient", partial_failure: "transient" };

export function fixtureBundle(mint: string): Bundle | null {
  const c = FIXTURES[mint];
  if (!c) return null;
  let b: Bundle;
  if (c === "cg_failure") {
    b = golden("cpmm_verified");
    for (const k of Object.keys(b.cg)) b.cg[k] = { endpoint: k, status: 503, error: "coingecko 503: HTTP 503 (synthetic failure)", data: null };
  } else if (c === "rpc_rate_limited") {
    b = golden("cpmm_verified");
    b.rpc = { mint_error: "solana-rpc rate-limited: RPC HTTP 429 (synthetic)", pools_error: "solana-rpc rate-limited: RPC HTTP 429 (synthetic)",
      holders_error: "0/10 owners verified before: solana-rpc rate-limited: RPC HTTP 429 (synthetic)" };
  } else if (c === "privacy_sentinel") b = privacySentinel();
  else if (c === "partial_failure") b = partialFailure();
  else if (c === "stale_snapshot") b = golden("cpmm_verified");
  else b = golden(c);
  const s = JSON.stringify(b).split(GOLDEN_MINT).join(mint);
  const out = { ...(JSON.parse(s) as Bundle), fixture: c };
  out.fetch_meta = { transient_failures: [], components: fixtureRegistry(out, RPC_CAUSE[c] ?? "transient") };
  out.fetch_meta.transient_failures = COMPONENT_IDS.filter((id) => ["rate-limited", "transient"].includes(out.fetch_meta!.components![id]?.cause ?? ""));
  return out;
}
