import type { Metric } from "@/lib/core/types";
import { age, DASH, pct, utc } from "@/lib/format";
import { Badge, ConfidenceBadge } from "./ui";

export function formatMetric(m: Metric): string {
  const v = m.value;
  if (v === null || v === undefined) return DASH;
  if (typeof v === "string") return v;
  switch (m.key) {
    case "liquidity_to_fdv": return pct(v, 2);
    case "turnover": return `${v.toFixed(2)}× / day`;
    case "largest_pool_share": return pct(v, 1);
    case "top10_holder_share": return `${v.toFixed(2)}%`;
    case "volatility": return `${pct(v, 0)} ann.`;
    case "transfer_fee": return v === 0 ? "none" : `${(v / 100).toFixed(2)}%`;
    case "data_completeness": return pct(v, 0);
    case "data_freshness": return age(v);
    default: return String(v);
  }
}

const KIND: Record<string, "observed" | "derived"> = {
  mint_authority: "observed", freeze_authority: "observed", transfer_fee: "observed",
};

function renderInput(v: unknown): string {
  if (v === null || v === undefined) return "unavailable";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : v.toPrecision(6);
  if (typeof v === "string" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.length ? `${v.length} item(s)` : "none";
  return "object";
}

export function MetricCard({ m, highlight }: { m: Metric; highlight?: "good" | "warn" | "bad" }) {
  const tone = highlight === "bad" ? "border-red/40" : highlight === "warn" ? "border-amber/40" : "border-line";
  const inputs = Object.entries(m.inputs ?? {}).filter(([k]) => !["verification", "excluded", "ages_s", "fee", "risk_extensions"].includes(k));
  return (
    <article className={`flex flex-col rounded-xl border ${tone} bg-panel-2/60 p-4`} aria-label={m.name}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-[13px] font-medium leading-snug text-muted">{m.name}</h3>
        <Badge tone="muted" title={KIND[m.key] === "observed" ? "Directly observed on-chain" : "Calculated from observed inputs"}>
          {KIND[m.key] ?? "derived"}
        </Badge>
      </div>
      <p className={`num mt-2 text-2xl font-semibold ${m.value === null ? "text-faint" : "text-text"}`}>{formatMetric(m)}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <ConfidenceBadge c={m.confidence} />
        {m.status !== "ok" && <Badge tone={m.status === "unavailable" ? "muted" : "amber"}>{m.status}</Badge>}
      </div>
      <p className="mt-3 text-[13px] leading-relaxed text-muted">{m.interpretation}</p>
      <details className="group mt-3 border-t border-line pt-2 text-xs text-muted">
        <summary className="flex items-center gap-1 text-cyan hover:underline">
          <span className="transition group-open:rotate-90" aria-hidden="true">›</span> How this is computed
        </summary>
        <dl className="mt-2 space-y-2">
          <div><dt className="text-faint">Formula</dt><dd className="font-mono text-[11px] text-text/90">{m.formula}</dd></div>
          {inputs.length > 0 && (
            <div>
              <dt className="text-faint">Inputs</dt>
              <dd><ul className="mt-0.5 space-y-0.5 font-mono text-[11px]">{inputs.map(([k, v]) => <li key={k}><span className="text-faint">{k}:</span> {renderInput(v)}</li>)}</ul></dd>
            </div>
          )}
          <div><dt className="text-faint">Unit</dt><dd>{m.unit}</dd></div>
          {m.sources.length > 0 && <div><dt className="text-faint">Sources</dt><dd className="break-all font-mono text-[11px]">{m.sources.map((s) => s.split("?")[0]).join(" · ")}</dd></div>}
          {m.retrieved_at.length > 0 && <div><dt className="text-faint">Retrieved</dt><dd>{[...new Set(m.retrieved_at)].map(utc).join(" · ")}</dd></div>}
          {m.limitations.length > 0 && <div><dt className="text-faint">Limitations</dt><dd><ul className="list-disc space-y-0.5 pl-4">{m.limitations.map((l) => <li key={l}>{l}</li>)}</ul></dd></div>}
          {m.assumptions.length > 0 && <div><dt className="text-faint">Assumptions</dt><dd><ul className="list-disc pl-4">{m.assumptions.map((l) => <li key={l}>{l}</li>)}</ul></dd></div>}
        </dl>
      </details>
    </article>
  );
}
