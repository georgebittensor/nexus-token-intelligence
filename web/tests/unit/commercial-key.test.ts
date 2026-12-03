import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultKeyFile, loadApiKey } from "@/lib/server/credentials";

// All keys here are FAKE test strings, never real credentials.
const HACK = "fake-hackathon-key-0123456789abcdef";
const COMM = "fake-commercial-key-0123456789abcdef";
let home: string;
const put = (f: string, v: string, mode = 0o600) => { writeFileSync(f, v + "\n"); chmodSync(f, mode); return f; };

beforeAll(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "nexus-commercial-key-"));
  mkdirSync(path.join(home, ".config", "nexus-solscan"), { recursive: true });
  put(path.join(home, ".config", "nexus-solscan", "coingecko.key"), HACK);
  mkdirSync(path.join(home, "commercial"));
  put(path.join(home, "commercial", "coingecko.key"), COMM);
  put(path.join(home, "commercial", "copy-of-hackathon.key"), HACK);
  put(path.join(home, "commercial", "world-readable.key"), COMM, 0o644);
  symlinkSync(path.join(home, ".config", "nexus-solscan", "coingecko.key"), path.join(home, "commercial", "link.key"));
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

const env = (extra: Record<string, string>) => ({ HOME: home, ...extra }) as unknown as NodeJS.ProcessEnv;
const reveal = (e: NodeJS.ProcessEnv) => loadApiKey(e)?.reveal() ?? null;

describe("commercial mode never uses the hackathon key", () => {
  it("non-commercial behaviour is unchanged: falls back to the default (hackathon) file", () => {
    expect(defaultKeyFile(env({}))).toBe(path.join(home, ".config", "nexus-solscan", "coingecko.key"));
    expect(reveal(env({}))).toBe(HACK);
    expect(reveal(env({ COINGECKO_API_KEY: COMM }))).toBe(COMM);
  });
  it("accepts an explicit, distinct, mode-600 commercial key file", () => {
    expect(reveal(env({ NEXUS_COMMERCIAL: "1", NEXUS_CG_KEY_FILE: path.join(home, "commercial", "coingecko.key") }))).toBe(COMM);
  });
  it("refuses a missing NEXUS_CG_KEY_FILE instead of falling back to the default file", () => {
    expect(reveal(env({ NEXUS_COMMERCIAL: "1" }))).toBeNull();
  });
  it("refuses the COINGECKO_API_KEY variable", () => {
    expect(reveal(env({ NEXUS_COMMERCIAL: "1", COINGECKO_API_KEY: COMM, NEXUS_CG_KEY_FILE: path.join(home, "commercial", "coingecko.key") }))).toBeNull();
  });
  it("refuses the default file, a copy of it, and a symlink to it", () => {
    for (const f of [path.join(home, ".config", "nexus-solscan", "coingecko.key"), path.join(home, "commercial", "copy-of-hackathon.key"), path.join(home, "commercial", "link.key")])
      expect(reveal(env({ NEXUS_COMMERCIAL: "1", NEXUS_CG_KEY_FILE: f })), f).toBeNull();
  });
  it("refuses a key file readable by others", () => {
    expect(reveal(env({ NEXUS_COMMERCIAL: "1", NEXUS_CG_KEY_FILE: path.join(home, "commercial", "world-readable.key") }))).toBeNull();
  });
});
