"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { isSolanaAddress } from "@/lib/core/base58";

export function SearchBox({ autoFocus = false }: { autoFocus?: boolean }) {
  const router = useRouter();
  const id = useId();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const v = value.trim();
    if (!v) return setError("Paste a Solana token mint address.");
    if (!isSolanaAddress(v)) return setError("That is not a valid Solana address (base58, 32 bytes). Check for missing or extra characters.");
    setError(null);
    start(() => router.push(`/token/${v}`));
  }

  return (
    <form onSubmit={submit} role="search" aria-label="Analyze a Solana token" className="w-full">
      <label htmlFor={id} className="sr-only">Solana token mint address</label>
      <div className={`flex items-stretch overflow-hidden rounded-xl border bg-panel ${error ? "border-red/60" : "border-line-strong focus-within:border-cyan/70"}`}>
        <span aria-hidden="true" className="hidden select-none items-center pl-4 font-mono text-xs text-faint sm:flex">MINT</span>
        <input
          id={id}
          autoFocus={autoFocus}
          value={value}
          onChange={(e) => { setValue(e.target.value); if (error) setError(null); }}
          placeholder="Paste a Solana token mint address…"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-err` : undefined}
          className="min-w-0 flex-1 bg-transparent px-4 py-3.5 font-mono text-sm text-text placeholder:text-faint focus:outline-none focus-visible:outline-none"
        />
        <button type="submit" disabled={pending} className="m-1.5 rounded-lg bg-cyan px-4 text-sm font-semibold text-ink transition hover:bg-cyan/90 disabled:opacity-60">
          {pending ? "Opening…" : "Analyze"}
        </button>
      </div>
      {error && <p id={`${id}-err`} role="alert" className="mt-2 text-sm text-red">{error}</p>}
    </form>
  );
}
