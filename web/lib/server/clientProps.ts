import "server-only";
import { BENCHMARKS } from "@/lib/examples";
import type { ProfileView } from "./profileService";

/**
 * D3: the ONLY builder of props that are serialised to client components (S7 P5 A). Pure. It takes the public view and
 * returns exactly what the M1 page passed inline: PriceChart {data, source}, ExitDoor {model, symbol, venues} and
 * BenchmarkLens {profile, benchmarks}. Holder rows, the bundle and holders_incomplete are never included.
 */
export function buildClientProps(view: ProfileView) {
  const p = view.profile;
  return {
    priceChart: { data: view.chart, source: view.chartSource },
    exitDoor: { model: p.exit_door, symbol: p.token.symbol ?? "tokens", venues: Object.fromEntries(p.pools.map((x) => [x.address, x.program ?? x.dex_name])) },
    benchmarkLens: { profile: p, benchmarks: BENCHMARKS },
  };
}
export type ClientProps = ReturnType<typeof buildClientProps>;
