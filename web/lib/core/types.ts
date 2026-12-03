/** Shared, framework-free types for the analytical engine (safe for client and server). */
import type { Registry } from "./components";

export type Status = "ok" | "partial" | "unavailable";
export type Confidence = "high" | "medium" | "low" | "none";

export interface Metric {
  key: string;
  name: string;
  formula: string;
  unit: string;
  value: number | string | null;
  status: Status;
  inputs: Record<string, unknown>;
  sources: string[];
  retrieved_at: string[];
  confidence: Confidence;
  interpretation: string;
  limitations: string[];
  assumptions: string[];
}

export interface CgEntry {
  endpoint?: string;
  status?: number | string;
  fetched_at?: string;
  data: unknown;
  error?: string;
  from_cache?: boolean;
}

/** Evidence bundle (schema 2), shared with the Python reference engine. */
export interface Bundle {
  schema: 2;
  mint: string;
  assembled_at?: string;
  cg: Record<string, CgEntry>;
  rpc: Record<string, unknown>;
  fixture?: string;
  /** Fetch-layer metadata. Not read by either analytical engine (no effect on results or parity). */
  fetch_meta?: {
    transient_failures: string[];
    /** M1.5 component registry (finalised; see lib/core/components.ts). Absent in legacy bundles: completeness "unknown". */
    components?: Registry;
  };
}

export interface Fee {
  bps: number;
  max_fee_tokens: number;
  epoch_known: boolean;
  pending_change: boolean;
  authority_set: boolean;
}

export interface OnchainPool {
  token_vault: string | null;
  counter_vault: string | null;
  token_amount: number;
  counter_amount: number;
  token_decimals: number | null;
  slot: number | null;
  observed_at: string | null;
  token_side_usd?: number;
  counter_side_usd?: number;
  value_usd?: number;
}

export interface Reconciliation {
  time_gap_s: number | null;
  comparable: boolean;
  reported_usd?: number;
  onchain_usd?: number;
  diff_usd?: number;
  rel_diff?: number;
  status?: "consistent" | "minor-difference" | "conflict" | "not-comparable";
  token_balance_diff?: { coingecko: number; onchain: number; abs_diff: number };
  counter_balance_diff?: { coingecko: number; onchain: number; abs_diff: number };
}

export interface PoolRow {
  address: string;
  name: string | null;
  dex: string | null;
  dex_name: string | null;
  program: string | null;
  design: "cpmm" | "concentrated" | "unknown";
  tvl_usd: number | null;
  volume_24h_usd: number | null;
  counter_asset: string;
  counter_symbol: string | null;
  hard_quote: boolean;
  token_is_base: boolean;
  token_price_usd: number | null;
  counter_price_usd: number | null;
  composition: { token: number | null; counter: number | null } | null;
  identity: string;
  identity_reason: string | null;
  onchain: OnchainPool | null;
  reconciliation: Reconciliation | null;
  exit_usd: number | null;
  exit_basis: string;
  effective_tvl_usd: number | null;
  implausible: boolean;
  core: boolean;
}

export interface SaleResult {
  tokens_sold: number;
  transfer_fee_tokens: number;
  tokens_into_pool: number;
  proceeds_usd: number;
  avg_execution_price_ratio: number | null;
  marginal_price_change: number;
}

export interface Scenario {
  label: string;
  Y_usd: number;
  X_tokens: number;
  cpmm_share: number | null;
  measured_share: number | null;
  confidence: "high" | "medium" | "low" | "unavailable";
  depth_usd: Record<string, number | null>;
}

export type ExitDoorModel =
  | { status: "unavailable"; reason: string; assumptions: string[]; holder_exit?: unknown[] }
  | {
      status: "ok";
      price_usd: number;
      transfer_fee: Fee | null;
      scenarios: Record<string, Scenario>;
      assumptions: string[];
      pools_used: { address: string; name: string | null; design: string; exit_usd: number; basis: string }[];
      largest_pool: string;
      holder_exit?: (SaleResult & { top_n: number; mark_value_usd: number })[];
    };

export interface Profile {
  methodology_version: string;
  as_of: string | null;
  token: {
    mint: string | null;
    name: string | null;
    symbol: string | null;
    price_usd: number | null;
    fdv_usd: number | null;
    market_cap_usd: number | null;
    volume_24h_usd: number | null;
    holder_count: number | null;
    decimals: number | null;
    image_url: string | null;
  };
  pools: Pick<PoolRow, "address" | "name" | "dex_name" | "program" | "design" | "tvl_usd" | "effective_tvl_usd" | "volume_24h_usd" |
    "counter_symbol" | "hard_quote" | "core" | "implausible" | "identity" | "exit_usd" | "exit_basis" | "onchain" | "reconciliation" |
    "token_price_usd" | "counter_price_usd">[];
  metrics: Record<string, Metric>;
  exit_door: ExitDoorModel;
  errors: Record<string, string>;
  attribution: string;
}
