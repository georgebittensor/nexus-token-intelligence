import "server-only";
import { readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Server-only CoinGecko key loading.
 * Order: COINGECKO_API_KEY env (deployment) -> key file (local dev; NEXUS_CG_KEY_FILE or
 * ~/.config/nexus-solscan/coingecko.key, must be mode 600). Never NEXT_PUBLIC_*.
 * The value is wrapped so that String()/JSON/console/inspect never reveal it.
 */
const INSPECT = Symbol.for("nodejs.util.inspect.custom");

export class ApiKey {
  readonly #v: string;
  constructor(v: string) { this.#v = v; }
  reveal(): string { return this.#v; }
  toString() { return "[REDACTED]"; }
  toJSON() { return "[REDACTED]"; }
  [INSPECT]() { return "ApiKey([REDACTED])"; }
}

let cached: ApiKey | null | undefined;
export function resetKeyCacheForTests() { cached = undefined; }

export function loadApiKey(env: NodeJS.ProcessEnv = process.env): ApiKey | null {
  if (cached !== undefined && env === process.env) return cached;
  let key: ApiKey | null = null;
  const fromEnv = env.COINGECKO_API_KEY?.trim();
  if (fromEnv) key = validate(fromEnv);
  else {
    const file = env.NEXUS_CG_KEY_FILE || path.join(os.homedir(), ".config", "nexus-solscan", "coingecko.key");
    try {
      const st = statSync(/*turbopackIgnore: true*/ file);
      if ((st.mode & 0o077) === 0) key = validate(readFileSync(/*turbopackIgnore: true*/ file, "utf8").trim());
    } catch {
      key = null; // no file: app runs in "no key" mode and reports data as unavailable
    }
  }
  if (env === process.env) cached = key;
  return key;
}

function validate(v: string): ApiKey | null {
  return v.length >= 16 && !/\s/.test(v) ? new ApiKey(v) : null;
}

/** Remove the key from any string before it can reach logs or clients. */
export function redact(text: string, key: ApiKey | null = loadApiKey()): string {
  return key ? text.split(key.reveal()).join("[REDACTED]") : text;
}

const B58_RUN = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/g;
/**
 * Diagnostic text that may be stored, logged or shown (M1.5 P4): the key is removed first, then every base58 run of
 * 32-44 characters (a possible wallet, pool or mint address) becomes "[address]".
 */
export function redactDiagnostic(text: string, key: ApiKey | null = loadApiKey()): string {
  return redact(text, key).replace(B58_RUN, "[address]");
}

/** Refuse to run with TLS verification disabled. */
export function assertTlsVerification(env: NodeJS.ProcessEnv = process.env) {
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Error("TLS certificate verification is disabled; refusing to call upstream APIs");
}
