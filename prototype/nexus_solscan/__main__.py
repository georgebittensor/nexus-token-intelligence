"""Command-line entry point.

    python -m nexus_solscan profile <MINT>         # one token -> JSON profile on stdout
    python -m nexus_solscan discover               # deterministic long-tail selection
    python -m nexus_solscan poc                    # full Phase C6 run -> results/
    python -m nexus_solscan probe                  # one-off live capability probe -> results/api_probe.json
    python -m nexus_solscan replay                 # recompute from local bundles, verify fingerprints
    python -m nexus_solscan budget                 # show request ledger summary
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .credentials import CredentialError, load_api_key, redact

BENCHMARK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"  # BONK: established Solana token, listed since 2022
ROOT = Path(__file__).resolve().parents[2]
RESULTS = ROOT / "results"


def _safe_print(text: str) -> None:
    try:
        key = load_api_key()
    except CredentialError:
        key = None
    print(redact(text, key))


def _bundle_dir():
    from .session import CACHE_DIR
    d = CACHE_DIR / "bundles"
    d.mkdir(parents=True, exist_ok=True)
    return d


def cmd_profile(args) -> int:
    from .profile import compute_profile, fetch_bundle
    from .session import make_session
    s = make_session()
    b = fetch_bundle(s, args.mint)
    (_bundle_dir() / f"{b['mint']}.json").write_text(json.dumps(b))
    _safe_print(json.dumps(compute_profile(b), indent=1, default=str))
    _safe_print(f"# CoinGecko attempts used: {s.budget.used}/{s.budget.limit}")
    return 0


def cmd_discover(args) -> int:
    from .discovery import discover
    from .session import make_session
    s = make_session()
    sel = discover(s.cg)
    RESULTS.mkdir(exist_ok=True)
    (RESULTS / "selection.json").write_text(json.dumps(sel, indent=1))
    _safe_print(json.dumps(sel, indent=1))
    return 0


SUPPLEMENTARY = {  # tokenized equities drawn by the first (pre-exclusion) selection pass
    "MUxEsUKSMACyw5fZf68wxf5FLnZVhtU9CwH8uNNGay1": "MU (Backpack Securities)",
    "Xs6B6zawENwAbWVi7w92rjazLuAr5Az59qgWKcNb45x": "BRK.Bx (xStock)",
}


def _write_outputs(profiles, selection, budget_summary, supplementary=None):
    from .report import render_report
    RESULTS.mkdir(exist_ok=True)
    (RESULTS / "profiles.json").write_text(json.dumps(profiles + (supplementary or []), indent=1, default=str))
    (RESULTS / "RESULTS.md").write_text(render_report(profiles, selection, BENCHMARK, budget_summary, supplementary))


def cmd_poc(args) -> int:
    from .profile import compute_profile, fetch_bundle
    from .session import make_session
    s = make_session()
    sel_path = RESULTS / "selection.json"
    if not sel_path.exists():
        _safe_print("results/selection.json missing; run `discover` first")
        return 2
    selection = json.loads(sel_path.read_text())
    mints = [c["mint"] for c in selection if c.get("mint")] + [BENCHMARK] + list(SUPPLEMENTARY)
    profiles = []
    for m in mints:
        b = fetch_bundle(s, m)
        (_bundle_dir() / f"{m}.json").write_text(json.dumps(b))
        p = compute_profile(b)
        profiles.append(p)
        _safe_print(f"{p['token']['symbol']:>8}  fingerprint={p['fingerprint']}  errors={list(p['errors'])}  rpc_calls={s.rpc.calls}")
    main_p = [p for p in profiles if p["token"]["mint"] not in SUPPLEMENTARY]
    supp_p = [p for p in profiles if p["token"]["mint"] in SUPPLEMENTARY]
    _write_outputs(main_p, selection, s.budget.summary(), supp_p)
    _safe_print(f"wrote results/RESULTS.md and results/profiles.json; CoinGecko attempts used {s.budget.used}/{s.budget.limit}")
    return 0


def cmd_replay(args) -> int:
    """Recompute every profile from stored bundles (no network) and compare fingerprints."""
    from .profile import compute_profile
    saved = {p["token"]["mint"]: p["fingerprint"] for p in json.loads((RESULTS / "profiles.json").read_text())}
    ok = True
    for mint, fp in saved.items():
        f = _bundle_dir() / f"{mint}.json"
        if not f.exists():
            _safe_print(f"{mint}: bundle missing")
            ok = False
            continue
        b = json.loads(f.read_text())
        fps = {compute_profile(b)["fingerprint"] for _ in range(3)}
        same = fps == {fp}
        ok &= same
        _safe_print(f"{mint}: saved={fp} recomputed={sorted(fps)} {'IDENTICAL' if same else 'MISMATCH'}")
    return 0 if ok else 1


def cmd_probe(args) -> int:
    """Probe additional endpoints once (Task 2). Uses the first selected token as the sample."""
    from .probe import run_probes
    from .session import make_session
    s = make_session()
    selection = json.loads((RESULTS / "selection.json").read_text())
    mints = [c["mint"] for c in selection if c.get("mint")] + [BENCHMARK]
    sample = args.sample or mints[1]
    bundle = json.loads((_bundle_dir() / f"{sample}.json").read_text())
    pools = [p["attributes"]["address"] for p in bundle["cg"]["pools"]["data"]["data"][:10]]
    recs = run_probes(s, sample, mints, pools)
    (RESULTS / "api_probe.json").write_text(json.dumps({"sample_mint": sample, "probes": recs,
                                                         "ledger": s.budget.summary()}, indent=1))
    for r in recs:
        _safe_print(f"{r.get('endpoint_name'):<34} HTTP {r.get('http_status')}  available={r.get('available')}  {r.get('error', '')}")
    _safe_print(f"CoinGecko attempts used: {s.budget.used}/{s.budget.limit}")
    return 0


def cmd_budget(args) -> int:
    from .budget import RequestBudget
    from .session import DEFAULT_BUDGET, LEDGER
    _safe_print(json.dumps(RequestBudget(DEFAULT_BUDGET, LEDGER).summary(), indent=1))
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="nexus_solscan", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("profile")
    p.add_argument("mint")
    p.set_defaults(fn=cmd_profile)
    for name, fn in (("discover", cmd_discover), ("poc", cmd_poc), ("replay", cmd_replay), ("budget", cmd_budget)):
        sub.add_parser(name).set_defaults(fn=fn)
    pr = sub.add_parser("probe")
    pr.add_argument("--sample", default=None)
    pr.set_defaults(fn=cmd_probe)
    args = ap.parse_args(argv)
    try:
        return args.fn(args)
    except CredentialError as e:
        print(f"credential error: {e}", file=sys.stderr)
        return 3


if __name__ == "__main__":
    sys.exit(main())
