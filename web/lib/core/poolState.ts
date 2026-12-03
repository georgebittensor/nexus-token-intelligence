/**
 * Pool-state decoding (port of prototype/nexus_solscan/pool_state.py). SELF-VALIDATING:
 * decoded vaults must be token accounts of the decoded mints and the pool must reference the
 * analysed mint, so a wrong layout offset can never produce a false "verified".
 */
import { b58encode } from "./base58";
import { obj, own, parseSafeInt, parseU64Str } from "./engine";
import { formatUnits } from "./units";

type Offsets = { mint_a: number; mint_b: number; vault_a: number; vault_b: number };
export const LAYOUTS: Record<string, [string, "cpmm" | "concentrated", Offsets, number]> = {
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: ["PumpSwap AMM", "cpmm", { mint_a: 43, mint_b: 75, vault_a: 139, vault_b: 171 }, 203],
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: ["Orca Whirlpool", "concentrated", { mint_a: 101, vault_a: 133, mint_b: 181, vault_b: 213 }, 245],
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: ["Raydium CLMM", "concentrated", { mint_a: 73, mint_b: 105, vault_a: 137, vault_b: 169 }, 201],
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: ["Raydium CPMM", "cpmm", { vault_a: 72, vault_b: 104, mint_a: 168, mint_b: 200 }, 232],
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": ["Raydium AMM v4", "cpmm", { vault_a: 336, vault_b: 368, mint_a: 400, mint_b: 432 }, 464],
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: ["Meteora DLMM", "concentrated", { mint_a: 88, mint_b: 120, vault_a: 152, vault_b: 184 }, 216],
};

export interface Decoded { program: string; design: string; mint_a: string; mint_b: string; vault_a: string; vault_b: string }

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** True iff `programId` is one of the supported pool programs (own-key lookup: "constructor" etc. never match). */
export function isKnownLayout(programId: unknown): boolean {
  return own(LAYOUTS, programId) !== undefined;
}

export function decodePool(programId: string | null | undefined, dataB64: string | null | undefined): Decoded | null {
  const layout = own(LAYOUTS, programId);
  if (!layout || typeof dataB64 !== "string" || !dataB64) return null;
  const [name, design, off, minLen] = layout;
  let raw: Uint8Array;
  try { raw = fromBase64(dataB64); } catch { return null; } // invalid base64: undecodable (the caller counts it)
  if (raw.length < minLen) return null;
  const pk = (o: number) => b58encode(raw.slice(o, o + 32));
  return { program: name, design, mint_a: pk(off.mint_a), mint_b: pk(off.mint_b), vault_a: pk(off.vault_a), vault_b: pk(off.vault_b) };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ParsedAccount = any;

const PLAIN_UI = /^[0-9]+(\.[0-9]+)?$/;

/**
 * Identity evidence (unchanged from M1): the pool references the analysed mint and both vaults are token accounts of the
 * decoded mints. Amount evidence (M1.5 S1): raw amount = u64 decimal text, decimals 0..255, display amount = plain
 * non-negative decimal; otherwise ONLY this pool is "unverified" (vault balance malformed). A display amount that differs
 * from raw/decimals (e.g. a scaled-UI token) is recorded as an observation and does not fail verification.
 */
export function validateDecoded(d: Decoded, mint: string, vaults: Record<string, ParsedAccount | null>) {
  if (mint !== d.mint_a && mint !== d.mint_b)
    return { status: "unverified", reason: "pool state does not reference the analysed mint (layout or identity mismatch)" };
  for (const side of ["a", "b"] as const) {
    const acct = vaults[side === "a" ? d.vault_a : d.vault_b];
    const info = obj(obj(obj(acct).data).parsed).info;
    if (!info || typeof info !== "object" || info.mint !== (side === "a" ? d.mint_a : d.mint_b))
      return { status: "unverified", reason: `vault_${side} is not a token account of mint_${side}` };
  }
  const side = d.mint_a === mint ? "a" : "b";
  const observations = new Set<string>();
  const amt = (s: "a" | "b") => {
    const ta = obj(obj(obj(obj(vaults[s === "a" ? d.vault_a : d.vault_b]).data).parsed).info).tokenAmount;
    const t = obj(ta);
    const raw = parseU64Str(t.amount), dec = parseSafeInt(t.decimals, 0, 255), ui = t.uiAmountString;
    if (raw === null || dec === null || typeof ui !== "string" || !PLAIN_UI.test(ui)) return null;
    if (formatUnits(raw, dec) !== ui) observations.add("display_amount_differs");
    return { raw: t.amount as string, decimals: dec, ui };
  };
  const tokenAmount = amt(side), counterAmount = amt(side === "a" ? "b" : "a");
  if (!tokenAmount || !counterAmount) return { status: "unverified", reason: "vault balance malformed", code: "vault_balance_malformed" };
  return {
    status: "verified", reason: "pool state references both vaults; vault mints match", token_side: side,
    token_vault: side === "a" ? d.vault_a : d.vault_b, counter_vault: side === "a" ? d.vault_b : d.vault_a,
    counter_mint: side === "a" ? d.mint_b : d.mint_a, token_amount: tokenAmount, counter_amount: counterAmount,
    ...(observations.size ? { observations: [...observations] } : {}),
  };
}
