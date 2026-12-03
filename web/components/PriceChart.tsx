"use client";

import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { price } from "@/lib/format";

export function PriceChart({ data, source }: { data: { t: number; close: number }[]; source: string | null }) {
  if (data.length < 2) return <p className="text-sm text-muted">Price history unavailable (fewer than two candles returned).</p>;
  const first = data[0].close, last = data[data.length - 1].close;
  const up = last >= first;
  const day = (t: number) => new Date(t * 1000).toISOString().slice(5, 10);
  return (
    <figure>
      <div className="h-56 w-full" role="img" aria-label={`Price history: ${data.length} candles, from ${price(first)} to ${price(last)}`}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="pc" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={up ? "#34d399" : "#f87171"} stopOpacity={0.35} />
                <stop offset="100%" stopColor={up ? "#34d399" : "#f87171"} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#1d2a42" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="t" tickFormatter={day} stroke="#8594b0" fontSize={11} minTickGap={28} />
            <YAxis dataKey="close" tickFormatter={(v) => price(v)} stroke="#8594b0" fontSize={11} width={72} domain={["auto", "auto"]} scale="log" allowDataOverflow />
            <Tooltip contentStyle={{ background: "#0c1322", border: "1px solid #2a3a58", borderRadius: 8, fontSize: 12 }}
              labelFormatter={(t) => new Date(Number(t) * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC"} formatter={(v) => [price(Number(v)), "Close"]} />
            <Area type="monotone" dataKey="close" stroke={up ? "#34d399" : "#f87171"} fill="url(#pc)" strokeWidth={1.8} isAnimationActive={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="mt-2 text-[11px] text-faint">Close prices (USD, log scale) from {source ?? "CoinGecko OHLCV"}. Observed data; past prices do not predict future prices.</figcaption>
    </figure>
  );
}
