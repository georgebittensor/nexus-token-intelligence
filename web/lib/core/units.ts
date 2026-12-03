/** Exact token-unit formatting (pure). Shared by the data-gathering layer and pool-state validation. */

/**
 * Raw integer amount -> decimal string with `decimals` places, trailing zeros removed ("3500000", 6 -> "3.5").
 * Callers pass validated values (M1.5 B1); anything else is a programming error, never a silently wrong string.
 */
export function formatUnits(raw: bigint, decimals: number): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new RangeError(`decimals out of range: ${decimals}`);
  if (raw < 0n) throw new RangeError("negative token amount");
  const s = raw.toString().padStart(decimals + 1, "0");
  const i = s.slice(0, s.length - decimals), f = s.slice(s.length - decimals).replace(/0+$/, "");
  return f ? `${i}.${f}` : i;
}
