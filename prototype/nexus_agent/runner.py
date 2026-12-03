"""Run the agent for one mint and persist the run (memo.md, memo.html, run.json, verification.json).

Live runs are written under ``<repo>/.cache/agent-runs/`` (git-ignored). They contain CoinGecko data and follow the
same 24-hour retention as the rest of ``.cache``. Offline runs contain only SYNTHETIC data.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from nexus_solscan.budget import RequestBudget

from .agent import build_agent
from .memo import render_html, render_markdown, self_verify
from .profiles import Profile, load_profile_key

REPO = Path(__file__).resolve().parents[2]
RUNS_DIR = REPO / ".cache" / "agent-runs"
LEDGERS = {
    "competition": REPO / ".cache" / "agent" / "competition_ledger.jsonl",
    "commercial": Path("~/.local/state/nexus-005-commercial/agent_ledger.jsonl"),
}
MAX_TOTAL = {"competition": 400, "commercial": 2000}


def ledger_path(profile: Profile, env: dict | None = None) -> Path | None:
    env = os.environ if env is None else env
    if not profile.live:
        return None
    p = LEDGERS[profile.name]
    if str(p).startswith("~/") and env.get("HOME"):
        p = Path(env["HOME"]) / str(p)[2:]
    return p


def run_once(mint: str, profile: Profile, *, out_dir: Path | None = None, per_run_budget: int = 12, env: dict | None = None,
             cg_transport=None, rpc_transport=None, rpc_url: str | None = None, save: bool = True,
             ledger: Path | None = None) -> dict:
    env = os.environ if env is None else env
    key = load_profile_key(profile, env=env)
    lp = ledger if ledger is not None else ledger_path(profile, env)
    used = RequestBudget(0, lp).used if lp else 0
    if profile.live and used >= MAX_TOTAL[profile.name]:
        raise RuntimeError(f"{profile.name} ledger already holds {used} attempts (cap {MAX_TOTAL[profile.name]}); raise the cap deliberately")
    agent = build_agent(profile, key, ledger_path=lp, budget=used + per_run_budget, cg_transport=cg_transport,
                        rpc_transport=rpc_transport, rpc_url=rpc_url or env.get("SOLANA_RPC_URL"))
    result = agent.run(mint)
    md = render_markdown(result)
    data = result.to_dict()
    verification = self_verify(md, data["evidence"])
    data["memo_verification"] = verification
    title = f"Due diligence memo {result.run_id}"
    out = {"run": data, "markdown": md, "html": render_html(md, title), "verification": verification, "paths": {}}
    if save:
        d = (out_dir or RUNS_DIR) / result.run_id
        d.mkdir(parents=True, exist_ok=True)
        (d / "memo.md").write_text(md, encoding="utf-8")
        (d / "memo.html").write_text(out["html"], encoding="utf-8")
        (d / "run.json").write_text(json.dumps(data, indent=1, default=str), encoding="utf-8")
        (d / "verification.json").write_text(json.dumps(verification, indent=1), encoding="utf-8")
        out["paths"] = {"dir": str(d), "memo_md": str(d / "memo.md"), "memo_html": str(d / "memo.html"), "run_json": str(d / "run.json")}
    return out
