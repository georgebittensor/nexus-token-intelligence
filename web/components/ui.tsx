import type { ReactNode } from "react";

export function Panel({ children, className = "", id, labelledBy }: { children: ReactNode; className?: string; id?: string; labelledBy?: string }) {
  return (
    <section id={id} aria-labelledby={labelledBy} className={`scroll-mt-24 rounded-xl border border-line bg-panel/80 p-5 ${className}`}>
      {children}
    </section>
  );
}

export function SectionHeading({ id, kicker, title, children }: { id: string; kicker: string; title: string; children?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-cyan">{kicker}</p>
        <h2 id={id} className="mt-1 text-lg font-semibold text-text">{title}</h2>
      </div>
      {children}
    </div>
  );
}

const TONES = {
  emerald: "border-emerald/40 bg-emerald/10 text-emerald",
  cyan: "border-cyan/40 bg-cyan/10 text-cyan",
  amber: "border-amber/40 bg-amber/10 text-amber",
  red: "border-red/40 bg-red/10 text-red",
  muted: "border-line-strong bg-panel-2 text-muted",
} as const;
export type Tone = keyof typeof TONES;

export function Badge({ tone = "muted", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return <span title={title} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 font-mono text-[11px] leading-4 ${TONES[tone]}`}>{children}</span>;
}

export function confidenceTone(c: string | null | undefined): Tone {
  return c === "high" ? "emerald" : c === "medium" ? "cyan" : c === "low" ? "amber" : "muted";
}

export function ConfidenceBadge({ c }: { c: string | null | undefined }) {
  const label = !c || c === "none" ? "unavailable" : `${c} confidence`;
  return <Badge tone={confidenceTone(c)} title="How strongly the available evidence supports this value">{label}</Badge>;
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] uppercase tracking-wider text-faint">{label}</dt>
      <dd className="num mt-1 truncate text-base font-semibold text-text" title={hint}>{value}</dd>
    </div>
  );
}

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-cyan underline decoration-cyan/30 underline-offset-2 hover:decoration-cyan">
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
