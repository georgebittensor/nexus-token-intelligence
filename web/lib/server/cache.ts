import "server-only";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * TTL cache (memory, plus an optional file layer for local development via NEXUS_CACHE_DIR).
 * CoinGecko ToS 6.1: cached data must be refreshed at least every 24h, so TTLs are capped at 24h
 * and entries older than 24h are never served. Expired entries are only ever returned through
 * getStale(), which callers must label explicitly as stale.
 */
const MAX_AGE_S = 24 * 3600;
interface Entry<T> { value: T; storedAt: number; ttl: number }
const mem = new Map<string, Entry<unknown>>();

export function cacheKey(ns: string, parts: unknown): string {
  return createHash("sha256").update(ns + "|" + JSON.stringify(parts)).digest("hex");
}

function file(key: string) {
  const dir = process.env.NEXUS_CACHE_DIR;
  return dir ? path.join(dir, key.slice(0, 2), `${key}.json`) : null;
}

function read<T>(key: string): Entry<T> | null {
  const m = mem.get(key) as Entry<T> | undefined;
  if (m) return m;
  const f = file(key);
  if (f && existsSync(/*turbopackIgnore: true*/ f)) {
    try {
      const e = JSON.parse(readFileSync(/*turbopackIgnore: true*/ f, "utf8")) as Entry<T>;
      mem.set(key, e);
      return e;
    } catch { return null; }
  }
  return null;
}

export function getFresh<T>(key: string, now = Date.now()): T | null {
  const e = read<T>(key);
  return e && now - e.storedAt <= e.ttl * 1000 ? e.value : null;
}

/** Expired-but-younger-than-24h entry, with its age; callers MUST surface the staleness. */
export function getStale<T>(key: string, now = Date.now()): { value: T; ageS: number } | null {
  const e = read<T>(key);
  if (!e) return null;
  const ageS = (now - e.storedAt) / 1000;
  return ageS <= MAX_AGE_S ? { value: e.value, ageS } : null;
}

export function put<T>(key: string, value: T, ttlS: number, now = Date.now()) {
  const e: Entry<T> = { value, storedAt: now, ttl: Math.min(ttlS, MAX_AGE_S) };
  mem.set(key, e);
  if (mem.size > 2000) mem.delete(mem.keys().next().value as string);
  const f = file(key);
  if (f) {
    mkdirSync(/*turbopackIgnore: true*/ path.dirname(f), { recursive: true });
    writeFileSync(/*turbopackIgnore: true*/ f + ".tmp", JSON.stringify(e));
    renameSync(/*turbopackIgnore: true*/ f + ".tmp", f);
  }
}

export function clearMemory() { mem.clear(); }

/** Deduplicate concurrent identical work (one upstream call per key at a time). */
const inflight = new Map<string, Promise<unknown>>();
export function dedupe<T>(key: string, work: () => Promise<T>): Promise<T> {
  const p = inflight.get(key) as Promise<T> | undefined;
  if (p) return p;
  const q = work().finally(() => inflight.delete(key));
  inflight.set(key, q);
  return q;
}
