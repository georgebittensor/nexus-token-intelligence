/** Display formatting (client-safe). Unavailable values are rendered as "—", never as 0. */
export const DASH = "—";

export function usd(x: number | null | undefined, opts: { precise?: boolean } = {}): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return DASH;
  const a = Math.abs(x), s = x < 0 ? "-" : "";
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e4 && !opts.precise) return `${s}$${(a / 1e3).toFixed(1)}k`;
  if (a >= 1) return `${s}$${a.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  if (a === 0) return "$0";
  if (a < 0.01 && !opts.precise) return `${s}<$0.01`;
  return `${s}$${a.toPrecision(4)}`;
}

export function price(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return DASH;
  if (x >= 1) return `$${x.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
  return `$${x.toPrecision(4)}`;
}

export function pct(x: number | null | undefined, digits = 1): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return DASH;
  return `${(x * 100).toFixed(digits)}%`;
}

export function signedPct(x: number | null | undefined, digits = 1): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return DASH;
  return `${x > 0 ? "+" : ""}${(x * 100).toFixed(digits)}%`;
}

export function compact(x: number | null | undefined, digits = 2): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return DASH;
  return Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: digits }).format(x);
}

export function shortAddr(a: string | null | undefined): string {
  return a && a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : (a ?? DASH);
}

export function age(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return DASH;
  if (seconds < 90) return `${Math.round(seconds)}s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172800) return `${(seconds / 3600).toFixed(1)} h`;
  return `${(seconds / 86400).toFixed(1)} d`;
}

export function utc(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? DASH : d.toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

export const explorer = (addr: string) => `https://explorer.solana.com/address/${addr}`;
export const geckoterminalPool = (addr: string) => `https://www.geckoterminal.com/solana/pools/${addr}`;
