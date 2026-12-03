"""CLI.

  python3 -m nexus_agent run <MINT> --profile offline|competition|commercial [--out DIR] [--budget N] [--json]
  python3 -m nexus_agent verify --run DIR/run.json --text FILE
  python3 -m nexus_agent mcp --profile offline|competition|commercial
  python3 -m nexus_agent plan-check --profile competition

Run from the ``prototype/`` directory (or with ``PYTHONPATH=prototype``). The API key is read from the profile's key
file only and is never printed.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from nexus_solscan.credentials import CredentialError

from .profiles import get_profile, load_profile_key
from .synthetic import SYN_MINT


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="nexus_agent", description="NEXUS evidence-linked token due diligence agent")
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="run due diligence on a mint")
    r.add_argument("mint", help=f"Solana token mint (offline demo mint: {SYN_MINT})")
    r.add_argument("--profile", required=True, choices=["offline", "competition", "commercial"])
    r.add_argument("--out", type=Path, default=None)
    r.add_argument("--budget", type=int, default=12, help="max CoinGecko attempts for this run (default 12)")
    r.add_argument("--json", action="store_true", help="print the run JSON instead of the summary")
    v = sub.add_parser("verify", help="check the numbers in a text against a run's evidence")
    v.add_argument("--run", type=Path, required=True)
    v.add_argument("--text", type=Path, required=True)
    m = sub.add_parser("mcp", help="serve the agent over MCP (stdio)")
    m.add_argument("--profile", required=True, choices=["offline", "competition", "commercial"])
    pc = sub.add_parser("plan-check", help="one /key request: plan label, rate limit and monthly credits")
    pc.add_argument("--profile", required=True, choices=["competition"])
    a = ap.parse_args(argv)

    try:
        if a.cmd == "run":
            from .runner import run_once
            out = run_once(a.mint, get_profile(a.profile), out_dir=a.out, per_run_budget=a.budget)
            run = out["run"]
            if a.json:
                print(json.dumps(run, indent=1, default=str))
                return 0
            print(f"run {run['run_id']} · profile {run['profile']}{' · SYNTHETIC DATA' if run['synthetic'] else ''} · status {run['status']}")
            if run["stop_reason"]:
                print(f"stopped: {run['stop_reason']}")
            for f in run["flags"]:
                print(f"  [{f['severity'].upper()}] {f['text']} {' '.join(f['evidence'])}")
            c = run["coverage"]
            print(f"checks {c['completed_checks']}/{c['planned_checks']} · contradictions {c['contradictions']} · unavailable {c['unavailable_items']} · evidence items {len(run['evidence'])}")
            print(f"memo grounded (every number cited and matched): {out['verification']['grounded']} ({out['verification']['numbers_checked']} numbers)")
            cg = run["requests"]["coingecko"]
            print(f"requests: CoinGecko {cg.get('used', 0)} in ledger (this run budget {a.budget}) · Solana RPC {run['requests']['solana_rpc']}")
            for k, p in out["paths"].items():
                print(f"  {k}: {p}")
            return 0 if out["verification"]["grounded"] else 2
        if a.cmd == "verify":
            from .verify import verify_text
            run = json.loads(a.run.read_text(encoding="utf-8"))
            print(json.dumps(verify_text(a.text.read_text(encoding="utf-8"), run["evidence"]), indent=1))
            return 0
        if a.cmd == "mcp":
            from .mcp_server import serve
            serve(a.profile)
            return 0
        if a.cmd == "plan-check":
            from nexus_solscan.budget import RequestBudget
            from nexus_solscan.coingecko import CoinGeckoClient
            from .runner import ledger_path
            prof = get_profile(a.profile)
            lp = ledger_path(prof)
            b = RequestBudget(RequestBudget(0, lp).used + 1, lp)
            res = CoinGeckoClient(load_profile_key(prof), b).key_usage()
            d = res.data if isinstance(res.data, dict) else {}
            print(json.dumps({k: d.get(k) for k in ("plan", "rate_limit_request_per_minute", "monthly_call_credit",
                                                     "current_total_monthly_calls", "current_remaining_monthly_calls")}, indent=1))
            return 0
    except CredentialError as e:
        print(f"credential error: {e}", file=sys.stderr)
        return 3
    return 1


if __name__ == "__main__":
    sys.exit(main())
