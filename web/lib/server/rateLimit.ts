import "server-only";

/** Per-client token bucket (in-memory, per instance). Protects the shared upstream quota. */
const buckets = new Map<string, { tokens: number; at: number }>();

export function allow(clientId: string, { capacity = 20, refillPerSec = 20 / 60 } = {}, now = Date.now()): boolean {
  const b = buckets.get(clientId) ?? { tokens: capacity, at: now };
  b.tokens = Math.min(capacity, b.tokens + ((now - b.at) / 1000) * refillPerSec);
  b.at = now;
  if (b.tokens < 1) { buckets.set(clientId, b); return false; }
  b.tokens -= 1;
  buckets.set(clientId, b);
  if (buckets.size > 10_000) buckets.delete(buckets.keys().next().value as string);
  return true;
}

/**
 * Client identity for rate limiting. X-Forwarded-For is client-controllable except for the entries
 * appended by proxies WE trust, so the client IP is the entry `NEXUS_TRUSTED_PROXY_HOPS` positions
 * from the right. With 0 (default) forwarding headers are ignored and every request shares one
 * bucket: fail-safe for the shared quota if the host's proxy layout is unknown.
 */
export function clientIdFrom(headers: Headers, env: NodeJS.ProcessEnv = process.env): string {
  const hops = Number(env.NEXUS_TRUSTED_PROXY_HOPS || 0);
  if (!Number.isInteger(hops) || hops <= 0) return "shared";
  const parts = (headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const ip = parts.length >= hops ? parts[parts.length - hops] : null;
  return (ip || "unknown").slice(0, 64);
}
