"""Research memo (Markdown and self-contained HTML). Every figure in the body is cited as [E<n>].

The memo reports evidence and rule-based flags only. It contains no buy/sell/hold recommendation, no price target and
no invented score: the overall summary is the list of triggered rules and the evidence coverage of the run.
"""

from __future__ import annotations

import html
import re

from . import AGENT_NAME, AGENT_VERSION, METHOD_VERSION
from .evidence import SOURCE_AGENT, DERIVED
from .verify import verify_text

ATTRIBUTION = ("Powered by CoinGecko · Data provided by CoinGecko (https://www.coingecko.com/en/api) · On-chain data provided by GeckoTerminal "
               "(https://www.geckoterminal.com) · On-chain verification via Solana JSON-RPC.")
DISCLAIMER = ("Independent research tool; not affiliated with or endorsed by CoinGecko, GeckoTerminal or the Solana Foundation. "
              "Informational only. Not financial advice and not a recommendation to buy, sell or hold any asset.")
SEVERITY_ORDER = {"high": 0, "medium": 1, "review": 2, "info": 3}
BODY_END = "## Gaps and limitations"


def _sig(v: float, n: int = 4) -> str:
    if v == 0:
        return "0"
    s = f"{v:.{n}g}"
    if "e" in s:
        s = f"{v:.{max(n, 2)}f}".rstrip("0").rstrip(".")
    return s


def fmt(e) -> str:
    """Display an evidence value with its citation; None -> 'unavailable' (never 0)."""
    if e is None:
        return "unavailable"
    v, u, cid = e.value, e.unit, f"[{e.id}]"
    if v is None:
        return f"unavailable {cid}"
    if isinstance(v, bool) or isinstance(v, str):
        return f"`{v}` {cid}"
    if u == "USD":
        a = abs(v)
        if a >= 1e9:
            s = f"${v / 1e9:.2f}B"
        elif a >= 1e6:
            s = f"${v / 1e6:.2f}M"
        elif a >= 1e4:
            s = f"${v / 1e3:.1f}K"
        elif a >= 1:
            s = f"${v:,.2f}"
        else:
            s = f"${_sig(v, 4)}"
        return f"{s} {cid}"
    if u == "fraction":
        return f"{v * 100:.2f}% {cid}"
    if u == "ratio":
        return f"{v:.2f}x {cid}"
    if u == "tokens":
        a = abs(v)
        s = f"{v / 1e9:.3f}B" if a >= 1e9 else f"{v / 1e6:.3f}M" if a >= 1e6 else _sig(v, 6)
        return f"{s} tokens {cid}"
    if isinstance(v, int):
        return f"{v:,} {u} {cid}".replace("  ", " ")
    return f"{_sig(v, 4)} {u} {cid}"


def render_markdown(r) -> str:
    L = r.ledger
    g = L.get
    t = r.token
    title = f"{t.get('name') or 'Unknown token'} ({t.get('symbol') or '?'})" if t else (r.mint or "invalid input")
    out = [f"# Due diligence memo: {title}", ""]
    if r.synthetic:
        out += ["> **SYNTHETIC DEMONSTRATION DATA. Not live market data.** Produced by the offline profile to show how the agent works.", ""]
    out += [f"> {ATTRIBUTION}", ">", f"> {DISCLAIMER}", ""]
    out += [f"- Mint: `{r.mint or '-'}`", f"- Run: `{r.run_id}` · profile `{r.profile}` · generated `{r.finished_at}`",
            f"- Agent: {AGENT_NAME} `{AGENT_VERSION}` · method `{METHOD_VERSION}`", ""]
    if r.status == "stopped":
        out += ["## Result", "", f"The agent stopped: {r.stop_reason}.", ""]
    # run statistics as evidence so they are citable
    pc = L.add("run.checks_planned", r.coverage["planned_checks"], "steps", SOURCE_AGENT, "agent run", r.finished_at, status=DERIVED)
    cc = L.add("run.checks_completed", r.coverage["completed_checks"], "steps", SOURCE_AGENT, "agent run", r.finished_at, status=DERIVED)
    ct = L.add("run.contradictions", r.coverage["contradictions"], "checks", SOURCE_AGENT, "agent run", r.finished_at, status=DERIVED)
    un = L.add("run.unavailable_items", sum(1 for e in L.items() if e.status == "unavailable"), "items", SOURCE_AGENT, "agent run", r.finished_at, status=DERIVED)
    if r.status != "stopped":
        out += ["## Summary", "",
                "Rule-based findings only. This memo makes no buy, sell or hold recommendation.", ""]
        for f in sorted(r.flags, key=lambda f: SEVERITY_ORDER.get(f.severity, 9)):
            refs = " ".join(f"[{i}]" for i in f.evidence)
            out.append(f"- **{f.severity.upper()}** {f.text} {refs}".rstrip())
        out += ["", f"Evidence coverage: {fmt(cc)} of {fmt(pc)} planned (data steps and cross-checks) completed; {fmt(ct)} with contradictions; {fmt(un)} unavailable.", ""]

        out += ["## Token and authorities (on-chain)", "",
                f"- Token program: {fmt(g('onchain.token_program'))}",
                f"- Mint authority: {fmt(g('onchain.mint_authority'))}" if (g('onchain.mint_authority') and g('onchain.mint_authority').value != 'none') else f"- Mint authority: revoked {('[' + g('onchain.mint_authority').id + ']') if g('onchain.mint_authority') else ''}",
                f"- Freeze authority: {fmt(g('onchain.freeze_authority'))}" if (g('onchain.freeze_authority') and g('onchain.freeze_authority').value != 'none') else f"- Freeze authority: revoked {('[' + g('onchain.freeze_authority').id + ']') if g('onchain.freeze_authority') else ''}",
                f"- Total supply: {fmt(g('onchain.total_supply'))}",
                f"- Decimals: {fmt(g('onchain.decimals'))}"]
        if g("onchain.token2022_extensions"):
            out.append(f"- Token-2022 extensions: {fmt(g('onchain.token2022_extensions'))}")
        e = g("onchain.total_supply")
        if e and e.slot is not None:
            out.append(f"- Read at slot {e.slot:,} [{e.id}] (finalized)")
        out.append("")

        out += ["## Market (CoinGecko)", "",
                f"- On-chain DEX price: {fmt(g('cg.price_usd'))}",
                f"- CoinGecko aggregated price: {fmt(g('cg_agg.price_usd'))}",
                f"- FDV: {fmt(g('cg.fdv_usd'))}",
                f"- Market cap: {fmt(g('cg.market_cap_usd'))}",
                f"- 24h DEX volume: {fmt(g('cg.volume_24h_usd'))}"]
        if g("cg_agg.categories") and g("cg_agg.categories").value:
            out.append(f"- Categories: {fmt(g('cg_agg.categories'))}")
        if g("cg.gt_score") and g("cg.gt_score").value is not None:
            out.append(f"- GeckoTerminal score (reported): {fmt(g('cg.gt_score'))}")
        out.append("")

        out += ["## Liquidity and trading", "",
                f"- Pools on the first page: {fmt(g('cg.pool_count_page1'))}",
                f"- Total reserves in those pools: {fmt(g('cg.pools_reserve_sum_usd'))}",
                f"- Largest pool share of reserves: {fmt(g('derived.largest_pool_share'))}",
                f"- Reserves / FDV: {fmt(g('derived.reserves_to_fdv'))}",
                f"- 24h volume / reserves: {fmt(g('derived.turnover_24h'))}",
                f"- Pool accounts verified on-chain: {fmt(g('onchain.pools_identity_verified'))} of {fmt(g('onchain.pools_checked'))} checked", ""]
        for i, word in ((1, "Largest"), (2, "Second-largest"), (3, "Third-largest")):
            e = g(f"pool{i}.reserve_usd")
            if e:
                out.append(f"- {word} pool reserves: {fmt(e)}")
        out.append("")

        out += ["## Price history (largest pool, daily)", "",
                f"- Candles: {fmt(g('history.candles'))}",
                f"- Last close: {fmt(g('history.last_close_usd'))}",
                f"- Change over the window: {fmt(g('history.change'))}",
                f"- Maximum drawdown: {fmt(g('history.max_drawdown'))}",
                f"- Annualised volatility: {fmt(g('history.volatility_annualised'))}",
                f"- Last candle age: {fmt(g('history.last_candle_age_days'))}", ""]

        out += ["## Holders", "",
                f"- Holder count (reported): {fmt(g('cg.holder_count'))}",
                f"- Top-10 share, token-info summary: {fmt(g('cg.top10_share_info'))}",
                f"- Top-10 share, top-holders list: {fmt(g('cg.top10_share_top_holders'))}",
                f"- Largest single holder: {fmt(g('cg.top1_share'))}",
                "- Holder figures can include pools, exchanges and programs; they are not a count of independent people.", ""]

        out += ["## Cross-source validation", "", "| Check | Result | Evidence |", "|---|---|---|"]
        for c in r.checks:
            out.append(f"| {c.name} | {c.result} | {' '.join('[' + i + ']' for i in c.evidence)} |")
        out.append("")

    out += [BODY_END, ""]
    out += [f"- {x}" for x in r.gaps] or ["- None recorded."]
    out += ["- Unavailable values are shown as unavailable and are never treated as zero.",
            "- Snapshot only: re-run for current data. Pool reserves are as reported by CoinGecko; this agent verifies pool account ownership on-chain, not reserves.", ""]
    out += ["## Agent trace", "", "| # | Action | Decision | Reason |", "|---|---|---|---|"]
    for s in r.trace:
        out.append(f"| {s['step']} | {s['action']} | {s['decision']} | {str(s['reason']).replace('|', '/')} |")
    out += ["", "## Evidence", "", "Endpoints show the mint as `{mint}`; the full mint is at the top of this memo.", "", "| ID | Metric | Value | Unit | Source | Endpoint / account | Retrieved | Slot | Status | Limitations |",
            "|---|---|---|---|---|---|---|---|---|---|"]
    for e in L.items():
        val = "unavailable" if e.value is None else (f"`{e.value}`" if isinstance(e.value, str) and len(e.value) >= 32 else e.value)
        ep = e.endpoint.replace(r.mint, "{mint}") if r.mint else e.endpoint
        out.append(f"| <a id=\"{e.id}\"></a>{e.id} | {e.metric} | {val} | {e.unit} | {e.source} | `{ep}` | {e.retrieved_at or '-'} | {e.slot if e.slot is not None else '-'} | {e.status} | {'; '.join(e.limitations).replace('|', '/')} |")
    out += ["", "---", f"Generated by {AGENT_NAME} (MIT). {ATTRIBUTION}"]
    return "\n".join(out)


def self_verify(md: str, evidence: list[dict]) -> dict:
    """Strict check of the memo body (everything before the gaps section): every number must be cited and match."""
    body = md.split(BODY_END)[0]
    # The header lines (run id, timestamps, versions) are identifiers, not figures.
    body = "\n".join(l for l in body.splitlines() if not l.startswith(("- Mint:", "- Run:", "- Agent:", "> ", "# ")))
    return verify_text(body, evidence, strict=True)


_INLINE = [(re.compile(r"`([^`]+)`"), r"<code>\1</code>"), (re.compile(r"\*\*([^*]+)\*\*"), r"<strong>\1</strong>"),
           (re.compile(r"\[(E\d+)\]"), r'<a class="ev" href="#\1">\1</a>'),
           (re.compile(r"(https://[^\s)<]+)"), r'<a href="\1" rel="noopener">\1</a>')]


def _inline(s: str) -> str:
    anchors = re.findall(r'<a id="E\d+"></a>', s)
    s = html.escape(re.sub(r'<a id="E\d+"></a>', "\x00", s), quote=False)
    for rx, rep in _INLINE:
        s = rx.sub(rep, s)
    for a in anchors:
        s = s.replace("\x00", a, 1)
    return s


def render_html(md: str, title: str) -> str:
    body, in_table, in_list = [], False, False
    for line in md.splitlines():
        if line.startswith("|"):
            cells = [c.strip() for c in line.strip("|").split("|")]
            if all(set(c) <= {"-"} for c in cells):
                continue
            if not in_table:
                body.append("<table>"); in_table = True
                body.append("<tr>" + "".join(f"<th>{_inline(c)}</th>" for c in cells) + "</tr>")
                continue
            rid = re.match(r'<a id="(E\d+)"></a>', cells[0])
            body.append((f'<tr id="{rid.group(1)}">' if rid else "<tr>") + "".join(f"<td>{_inline(c)}</td>" for c in cells) + "</tr>")
            continue
        if in_table:
            body.append("</table>"); in_table = False
        if line.startswith("- ") or line.startswith("  - "):
            if not in_list:
                body.append("<ul>"); in_list = True
            body.append(f"<li>{_inline(line.lstrip()[2:])}</li>")
            continue
        if in_list:
            body.append("</ul>"); in_list = False
        if line.startswith("#"):
            n = len(line) - len(line.lstrip("#"))
            body.append(f"<h{n}>{_inline(line[n:].strip())}</h{n}>")
        elif line.startswith(">"):
            body.append(f"<blockquote>{_inline(line[1:].strip())}</blockquote>" if line[1:].strip() else "")
        elif line.strip() == "---":
            body.append("<hr>")
        elif line.strip():
            body.append(f"<p>{_inline(line)}</p>")
    if in_table:
        body.append("</table>")
    if in_list:
        body.append("</ul>")
    css = ("body{font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;max-width:1280px;margin:2rem auto;padding:0 1rem;color:#e6edf3;background:#0d1117}"
           "a{color:#58a6ff}code{font-size:12px;background:#161b22;padding:1px 4px;border-radius:4px;overflow-wrap:anywhere}"
           "table{border-collapse:collapse;width:100%;font-size:12.5px;margin:1rem 0}td,th{border:1px solid #30363d;padding:4px 6px;vertical-align:top;text-align:left}"
           "th{background:#161b22}tr:target{background:#3b2f00}blockquote{border-left:3px solid #d29922;margin:.4rem 0;padding:.2rem .8rem;color:#c9d1d9}"
           "a.ev{font-size:11px;background:#1f6feb33;padding:0 3px;border-radius:3px;text-decoration:none}h1{font-size:1.6rem}h2{border-bottom:1px solid #30363d;padding-bottom:.2rem}")
    return (f"<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
            f"<title>{html.escape(title)}</title><style>{css}</style></head><body>{''.join(body)}</body></html>")
