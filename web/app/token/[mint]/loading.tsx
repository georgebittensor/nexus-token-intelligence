export default function Loading() {
  return (
    <div className="mt-6 animate-pulse" role="status" aria-live="polite">
      <span className="sr-only">Loading token profile: fetching market data and verifying on-chain accounts…</span>
      <div className="flex items-center gap-4"><div className="h-12 w-12 rounded-full bg-panel-2" /><div className="space-y-2"><div className="h-6 w-56 rounded bg-panel-2" /><div className="h-3 w-80 rounded bg-panel-2" /></div></div>
      <div className="mt-6 h-20 rounded-xl bg-panel" />
      <p className="mt-4 font-mono text-xs text-faint">Fetching CoinGecko on-chain data and reading Solana accounts (pool states, vaults, holder balances)… this can take ~10–20 s on a cold cache.</p>
      <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-40 rounded-xl bg-panel" />)}</div>
    </div>
  );
}
