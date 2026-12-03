import "server-only";
import { readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Server-only CoinGecko key loading.
 * Order: COINGECKO_API_KEY env (deployment) -> key file (local dev; NEXUS_CG_KEY_FILE or
 * ~/.config/nexus-solscan/coingecko.key, must be mode 600). Never NEXT_PUBLIC_*.
 * Commercial mode (NEXUS_COMMERCIAL=1) takes only an explicit, non-default key file: see loadCommercialKey.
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

/** The default local key file (the hackathon development key). */
export const defaultKeyFile = (env: NodeJS.ProcessEnv = process.env) =>
  path.join(env.HOME || os.homedir(), ".config", "nexus-solscan", "coingecko.key");

/** A key from a mode-600 file, or null (missing file, readable by others, or invalid content). */
function readKeyFile(file: string): ApiKey | null {
  try {
    const st = statSync(/*turbopackIgnore: true*/ file);
    return (st.mode & 0o077) === 0 ? validate(readFileSync(/*turbopackIgnore: true*/ file, "utf8").trim()) : null;
  } catch {
    return null; // no file: app runs in "no key" mode and reports data as unavailable
  }
}

/** Commercial mode (NEXUS_COMMERCIAL=1, set by the out-of-repository commercial launcher). */
export const commercialMode = (env: NodeJS.ProcessEnv = process.env) => env.NEXUS_COMMERCIAL === "1";

/**
 * Commercial mode accepts ONLY an explicit NEXUS_CG_KEY_FILE that is neither the default (hackathon) key file nor a copy
 * of it. A COINGECKO_API_KEY variable is refused, and so is any fallback to the default file. Anything else gives
 * no-key mode (all CoinGecko data unavailable), so a commercial report can never be built with the hackathon key.
 */
function loadCommercialKey(env: NodeJS.ProcessEnv): ApiKey | null {
  const file = env.NEXUS_CG_KEY_FILE;
  if (!file || env.COINGECKO_API_KEY?.trim()) return null;
  const dflt = defaultKeyFile(env);
  if (path.resolve(file) === path.resolve(dflt)) return null;
  const key = readKeyFile(file);
  const hackathon = readKeyFile(dflt); // compared only, never used
  return key && !(hackathon && hackathon.reveal() === key.reveal()) ? key : null;
}

export function loadApiKey(env: NodeJS.ProcessEnv = process.env): ApiKey | null {
  if (cached !== undefined && env === process.env) return cached;
  let key: ApiKey | null = null;
  const fromEnv = env.COINGECKO_API_KEY?.trim();
  if (commercialMode(env)) key = loadCommercialKey(env);
  else if (fromEnv) key = validate(fromEnv);
  else key = readKeyFile(env.NEXUS_CG_KEY_FILE || defaultKeyFile(env));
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
