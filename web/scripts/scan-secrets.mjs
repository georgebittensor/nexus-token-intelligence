#!/usr/bin/env node
/**
 * Credential exposure scan (prints paths and counts only; never prints secret values).
 *  1. Byte-compares every file in the repository (incl. git-ignored caches, ledgers and .next build
 *     output; excl. node_modules/.venv/.git objects) against the real CoinGecko key, if available.
 *  2. Asserts browser-delivered chunks (.next/static) contain no auth header name, upstream API host,
 *     key env-var name, or key-file name.
 * Exit code 1 on any finding.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const WEB = path.join(ROOT, "web");
const SKIP = new Set(["node_modules", ".venv", ".git", ".pytest_cache", "__pycache__"]);

function loadKey() {
  if (process.env.COINGECKO_API_KEY) return process.env.COINGECKO_API_KEY.trim();
  const f = process.env.NEXUS_CG_KEY_FILE || path.join(os.homedir(), ".config", "nexus-solscan", "coingecko.key");
  try { return readFileSync(f, "utf8").trim(); } catch { return null; }
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = path.join(dir, name);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) yield* walk(p);
    else if (st.isFile() && st.size < 50 * 1024 * 1024) yield p;
  }
}

let findings = 0;
const key = loadKey();
let scanned = 0;
if (key && key.length >= 16) {
  const needle = Buffer.from(key);
  for (const f of walk(ROOT)) {
    scanned++;
    if (readFileSync(f).includes(needle)) { findings++; console.log(`KEY FOUND in ${path.relative(ROOT, f)}`); }
  }
  console.log(`key byte-scan: ${scanned} files scanned, ${findings} containing the key`);
} else {
  console.log("key byte-scan: skipped (no local key available)");
}

const staticDir = path.join(WEB, ".next", "static");
if (existsSync(staticDir)) {
  const banned = ["x-cg-pro-api-key", "pro-api.coingecko.com", "COINGECKO_API_KEY", "coingecko.key", "NEXUS_CG_KEY_FILE"];
  let files = 0, hits = 0;
  for (const f of walk(staticDir)) {
    files++;
    const s = readFileSync(f, "utf8");
    for (const b of banned) if (s.includes(b)) { hits++; console.log(`CLIENT BUNDLE contains "${b}": ${path.relative(ROOT, f)}`); }
  }
  findings += hits;
  console.log(`client bundle scan: ${files} files, ${hits} banned strings`);
} else {
  console.log("client bundle scan: skipped (.next/static not built)");
}
process.exit(findings ? 1 : 0);
