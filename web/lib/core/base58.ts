/** Base58 (Bitcoin alphabet) helpers and Solana address validation. Pure; safe on client and server. */
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const INDEX: Record<string, number> = Object.fromEntries([...ALPHABET].map((c, i) => [c, i]));

export function b58decode(s: string): Uint8Array | null {
  let n = 0n;
  for (const ch of s) {
    const v = INDEX[ch];
    if (v === undefined) return null;
    n = n * 58n + BigInt(v);
  }
  const bytes: number[] = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  let pad = 0;
  while (pad < s.length && s[pad] === "1") pad++;
  return Uint8Array.from([...new Array(pad).fill(0), ...bytes]);
}

export function b58encode(b: Uint8Array): string {
  let n = 0n;
  for (const x of b) n = (n << 8n) + BigInt(x);
  let s = "";
  while (n > 0n) { s = ALPHABET[Number(n % 58n)] + s; n /= 58n; }
  let pad = 0;
  while (pad < b.length && b[pad] === 0) pad++;
  return "1".repeat(pad) + s;
}

/** True iff `s` is a syntactically valid Solana public key (base58, decodes to exactly 32 bytes). */
export function isSolanaAddress(s: unknown): boolean {
  if (typeof s !== "string") return false;
  if (s.length < 32 || s.length > 44) return false;
  const d = b58decode(s as string);
  return d !== null && d.length === 32;
}
