"use client";

export default function TokenError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  // Error details are deliberately not rendered: server errors are sanitised and logged server-side only.
  return (
    <div className="mx-auto mt-16 max-w-xl text-center" role="alert">
      <p className="font-mono text-xs uppercase tracking-[0.2em] text-red">Something went wrong</p>
      <p className="mt-4 text-muted">The profile could not be built. No partial or estimated numbers are shown in place of missing data.</p>
      <button onClick={reset} className="mt-6 rounded-lg bg-cyan px-4 py-2 text-sm font-semibold text-ink">Try again</button>
    </div>
  );
}
