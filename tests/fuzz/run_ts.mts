// Differential fuzz runner, TypeScript side (M1.5 WS4). Reads JSONL bundles and writes JSONL {ok: profile} | {crash}.
// Offline: pure engine computation (engine.ts has only type imports, so Node 22 loads it directly), no network.
import { readFileSync, writeFileSync } from "node:fs";

const { computeProfile } = await import(new URL("../../web/lib/core/engine.ts", import.meta.url).href);
const [inp, out] = process.argv.slice(2);
const res: string[] = [];
for (const l of readFileSync(inp, "utf8").split("\n").filter(Boolean)) {
  const b = JSON.parse(l); // standard JSON.parse, as CoinGecko responses are parsed in the web app
  try {
    res.push(JSON.stringify({ ok: JSON.parse(JSON.stringify(computeProfile(b))) }));
  } catch (e) {
    const err = e as Error;
    res.push(JSON.stringify({ crash: `${err?.name}: ${String(err?.message).slice(0, 120)}` }));
  }
}
writeFileSync(out, res.join("\n") + "\n");
