"""NEXUS Due Diligence Agent (new feature, built from 2026-12-03). Offline only: SYNTHETIC data, fake keys, temp HOME.

Covers: input validation, credential-profile separation (no fallback), the commercial Basic allow-list, evidence
traceability (every memo figure cited and matched), unavailable-is-not-zero, cross-source contradictions, provider
failures, stale data, state-aware Token-2022 analysis, the claim verifier, the MCP server, and key non-disclosure.
"""

from __future__ import annotations

import io
import json
import os
import time
from pathlib import Path

import pytest

from nexus_agent.agent import build_agent
from nexus_agent.memo import render_markdown, self_verify
from nexus_agent.mcp_server import Server, serve
from nexus_agent.profiles import CredentialError, get_profile, load_profile_key
from nexus_agent.runner import run_once
from nexus_agent.synthetic import (SYN_MINT, SYN_POOLS, mint_account, syn, synthetic_cg_transport,
                                   synthetic_rpc_transport)
from nexus_agent.verify import verify_text
from nexus_solscan.solana_rpc import TOKEN_2022_PROGRAM

FAKE_HACK = "fake-hackathon-key-for-tests-0123456789"
FAKE_COMM = "fake-commercial-key-for-tests-9876543210"


def offline_run(mint=SYN_MINT, *, cg=None, rpc=None, profile="offline", seen=None, now=None):
    p = get_profile(profile, env={"HOME": "/nonexistent-home"})
    agent = build_agent(p, None, cg_transport=synthetic_cg_transport(cg, seen=seen, now=now), rpc_transport=synthetic_rpc_transport(rpc))
    r = agent.run(mint)
    md = render_markdown(r)
    return r, md, r.to_dict()


def metric(d, m):
    return next((e for e in d["evidence"] if e["metric"] == m), None)


# ----------------------------------------------------------------------------- input validation
@pytest.mark.parametrize("bad", ["", " ", "0" * 44, "not-a-mint", "O" * 32, "l" * 40, "а" * 40, "A" * 45, None, 123, ["x"]])
def test_malformed_inputs_stop_without_network(bad):
    seen: list = []
    r, md, d = offline_run(bad, seen=seen)
    assert r.status == "stopped" and "invalid input" in r.stop_reason
    assert seen == [] and r.rpc_requests == 0
    assert "The agent stopped" in md


def test_address_that_is_not_a_mint_stops():
    r, md, _ = offline_run(syn("random-account"))
    assert r.status == "stopped" and "no account" in r.stop_reason


def test_account_owned_by_another_program_is_not_a_mint():
    r, _, _ = offline_run(rpc={"getAccountInfo": {"owner": "11111111111111111111111111111111", "data": ["", "base64"], "lamports": 1}})
    assert r.status == "stopped" and r.stop_reason == "the address is not a token mint"


# ----------------------------------------------------------------------------- credential separation
@pytest.fixture()
def home(tmp_path):
    def put(path: Path, value: str, mode=0o600):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value + "\n")
        os.chmod(path, mode)
        return path
    put(tmp_path / ".config/nexus-solscan/coingecko.key", FAKE_HACK)
    put(tmp_path / ".config/nexus-005-commercial/coingecko.key", FAKE_COMM)
    return tmp_path, put


def test_profiles_load_only_their_own_key(home):
    h, _ = home
    env = {"HOME": str(h), "COINGECKO_PRO_API_KEY": "env-key-must-be-ignored-000000", "COINGECKO_API_KEY": "also-ignored-0000000000"}
    assert load_profile_key(get_profile("competition", env=env), env=env).reveal() == FAKE_HACK
    assert load_profile_key(get_profile("commercial", env=env), env=env).reveal() == FAKE_COMM
    assert load_profile_key(get_profile("offline", env=env), env=env) is None


def test_commercial_profile_never_falls_back_to_the_hackathon_key(home):
    h, put = home
    (h / ".config/nexus-005-commercial/coingecko.key").unlink()
    env = {"HOME": str(h), "COINGECKO_PRO_API_KEY": FAKE_HACK}
    with pytest.raises(CredentialError, match="not found"):
        load_profile_key(get_profile("commercial", env=env), env=env)


@pytest.mark.parametrize("variant", ["same_path", "copy", "symlink"])
def test_commercial_profile_refuses_the_hackathon_key(home, variant):
    h, put = home
    hack = h / ".config/nexus-solscan/coingecko.key"
    target = h / "comm.key"
    if variant == "same_path":
        target = hack
    elif variant == "copy":
        put(target, FAKE_HACK)
    else:
        target.symlink_to(hack)
    env = {"HOME": str(h), "NEXUS_AGENT_COMMERCIAL_KEY_FILE": str(target)}
    with pytest.raises(CredentialError):
        load_profile_key(get_profile("commercial", env=env), env=env)


def test_competition_profile_refuses_the_commercial_key(home):
    h, put = home
    env = {"HOME": str(h), "NEXUS_AGENT_COMPETITION_KEY_FILE": str(put(h / "x.key", FAKE_COMM))}
    with pytest.raises(CredentialError, match="commercial"):
        load_profile_key(get_profile("competition", env=env), env=env)


def test_key_file_readable_by_others_is_refused(home):
    h, put = home
    put(h / ".config/nexus-005-commercial/coingecko.key", FAKE_COMM, 0o644)
    env = {"HOME": str(h)}
    with pytest.raises(CredentialError, match="group/others"):
        load_profile_key(get_profile("commercial", env=env), env=env)


def test_commercial_profile_never_requests_top_holders(home, tmp_path):
    h, _ = home
    env = {"HOME": str(h)}
    seen: list = []
    out = run_once(SYN_MINT, get_profile("commercial", env=env), env=env, save=False, ledger=tmp_path / "ledger.jsonl",
                   cg_transport=synthetic_cg_transport(seen=seen), rpc_transport=synthetic_rpc_transport())
    assert seen and not any("top_holders" in s or s == "/key" for s in seen)
    th = metric(out["run"], "cg.top10_share_top_holders")
    assert th["value"] is None and th["status"] == "unavailable"
    assert "not on the commercial profile" in th["limitations"][0]
    assert out["verification"]["grounded"]


# ----------------------------------------------------------------------------- traceability and honesty
def test_every_memo_figure_is_cited_and_matches_its_evidence():
    r, md, d = offline_run()
    v = self_verify(md, d["evidence"])
    assert v["grounded"], v["issues"]
    assert v["numbers_checked"] >= 25
    for e in d["evidence"]:
        assert e["source"] and e["endpoint"] and e["status"]
        if e["source"].startswith(("CoinGecko", "Solana")) and e["value"] is not None:
            assert e["retrieved_at"], e["metric"]
        if e["source"] == "Solana JSON-RPC":
            assert isinstance(e["slot"], int), e["metric"]


def test_synthetic_runs_are_labelled_synthetic():
    r, md, d = offline_run()
    assert d["synthetic"] is True
    assert md.startswith("# Due diligence memo") and "SYNTHETIC DEMONSTRATION DATA" in md


def test_memo_carries_coingecko_attribution():
    _, md, _ = offline_run()
    assert "Powered by CoinGecko" in md and "Data provided by CoinGecko (https://www.coingecko.com/en/api)" in md


def test_no_recommendation_language():
    _, md, _ = offline_run()
    body = md.lower()
    for phrase in ("you should buy", "strong buy", "we recommend buying", "price target", "sell now"):
        assert phrase not in body


def test_unavailable_is_never_zero():
    r, md, d = offline_run(cg={"/top_holders": (500, {"error": "synthetic"}), "/coins/solana/contract/": (404, {"error": "x"})})
    th = metric(d, "cg.top10_share_top_holders")
    assert th["value"] is None and th["status"] == "unavailable"
    assert "Top-10 share, top-holders list: unavailable" in md
    assert metric(d, "cg_agg.price_usd")["value"] is None
    assert metric(d, "cg.market_cap_usd")["value"] is None  # null market cap is reported, never computed or zeroed
    assert self_verify(md, d["evidence"])["grounded"]


def test_coingecko_down_still_produces_onchain_memo():
    r, md, d = offline_run(cg={"/onchain/": (503, {"error": "down"}), "/coins/": (503, {"error": "down"})})
    assert r.status in ("partial", "complete")
    assert metric(d, "onchain.mint_authority")["value"] == "none"
    assert any("CoinGecko on-chain token data unavailable" in g for g in r.gaps)
    assert self_verify(md, d["evidence"])["grounded"]


def test_rpc_failure_stops_with_reason():
    r, md, _ = offline_run(rpc={"getAccountInfo": ("http", 429)})
    assert r.status == "stopped" and "Solana RPC unavailable" in r.stop_reason


# ----------------------------------------------------------------------------- validation
def test_authority_contradiction_is_detected_and_onchain_prevails():
    r, md, d = offline_run(rpc={"getAccountInfo": mint_account(mint_authority=syn("authority"))})
    names = {c.name: c.result for c in r.checks}
    assert names["Mint authority: CoinGecko vs on-chain"] == "contradiction"
    assert any(f.code == "mint_authority_live" for f in r.flags)
    assert metric(d, "cg.mint_authority")["status"] == "contradicted"


def test_supply_mismatch_is_a_contradiction():
    r, _, d = offline_run(rpc={"getAccountInfo": mint_account(supply=2_000_000_000)})
    assert {c.name: c.result for c in r.checks}["Total supply: CoinGecko vs on-chain"] == "contradiction"


def test_same_provider_total_mismatch_is_differs_not_contradiction():
    from nexus_agent.synthetic import cg_bodies
    tok = cg_bodies()["token"]
    tok["data"]["attributes"]["total_reserve_in_usd"] = "400000"   # page-1 pools sum to 550,000
    r, md, d = offline_run(cg={f"/onchain/networks/solana/tokens/{SYN_MINT}$": (200, tok)})
    res = {c.name: c.result for c in r.checks}
    assert res["Pool reserves (first page) vs token total reserves"] == "differs"
    assert r.coverage["contradictions"] == 0
    assert metric(d, "cg.total_reserve_usd")["status"] != "contradicted"
    assert self_verify(md, d["evidence"])["grounded"]


def test_pool_identity_mismatch_is_flagged():
    r, _, _ = offline_run(rpc={"getMultipleAccounts": [{"owner": TOKEN_2022_PROGRAM, "data": ["", "base64"]}, None, None]})
    assert any(f.code == "pool_identity_mismatch" for f in r.flags)


def test_stale_price_history_is_flagged():
    old = time.time() - 10 * 86400
    r, _, d = offline_run(now=old)
    assert metric(d, "history.last_close_usd")["status"] == "stale"
    assert any(f.code == "stale_history" for f in r.flags)


def test_token2022_extension_state_is_read_not_just_presence():
    exts = [
        {"extension": "transferFeeConfig", "state": {"newerTransferFee": {"transferFeeBasisPoints": 0}, "transferFeeConfigAuthority": syn("a")}},
        {"extension": "transferHook", "state": {"authority": syn("a"), "programId": None}},
        {"extension": "permanentDelegate", "state": {"delegate": syn("d")}},
    ]
    r, md, d = offline_run(rpc={"getAccountInfo": mint_account(program=TOKEN_2022_PROGRAM, extensions=exts)})
    codes = {f.code: f.severity for f in r.flags}
    assert codes["t22_transfer_fee_settable"] == "review" and "t22_transfer_fee" not in codes
    assert codes["t22_transfer_hook_settable"] == "review" and "t22_transfer_hook_active" not in codes
    assert codes["t22_permanent_delegate"] == "high"
    assert metric(d, "onchain.t22.transfer_fee_bps")["value"] == 0
    assert self_verify(md, d["evidence"])["grounded"]


# ----------------------------------------------------------------------------- verifier
def test_verifier_catches_invented_and_miscited_numbers():
    _, md, d = offline_run()
    price = metric(d, "cg.price_usd")
    ok = verify_text(f"The DEX price is ${price['value']} [{price['id']}].", d["evidence"])
    assert ok["grounded"]
    bad = verify_text(f"The DEX price is $9.99 [{price['id']}] and market cap is $42M.", d["evidence"])
    problems = {i["problem"].split(" (")[0] for i in bad["issues"]}
    assert not bad["grounded"] and len(bad["issues"]) == 2
    assert any("does not match" in p for p in problems) and any("not found" in p for p in problems)
    assert not verify_text("Supply is 5 [E99999].", d["evidence"])["grounded"]


# ----------------------------------------------------------------------------- MCP server
def test_mcp_server_lists_and_calls_tools(tmp_path):
    lines = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "0"}}},
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
        {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "token_due_diligence", "arguments": {"mint": SYN_MINT}}},
    ]
    out = io.StringIO()
    serve("offline", stdin=io.StringIO("\n".join(json.dumps(x) for x in lines) + "\nnot json\n"), stdout=out, out_dir=tmp_path)
    resp = [json.loads(l) for l in out.getvalue().splitlines()]
    assert resp[0]["result"]["serverInfo"]["name"] == "nexus-due-diligence"
    assert {t["name"] for t in resp[1]["result"]["tools"]} == {"token_due_diligence", "get_evidence", "verify_claims"}
    text = resp[2]["result"]["content"][0]["text"]
    assert "memo_grounded: True" in text and "SYNTHETIC" in text
    assert resp[3]["error"]["code"] == -32700


def test_mcp_tools_cannot_change_profile_and_verify_works(tmp_path):
    s = Server("offline", out_dir=tmp_path)
    r = s.call_tool("token_due_diligence", {"mint": SYN_MINT, "profile": "competition"})
    assert "SYNTHETIC" in r["content"][0]["text"]  # extra argument ignored; profile fixed at start
    run_id = next(iter(s.runs))
    ev = json.loads(s.call_tool("get_evidence", {"run_id": run_id, "evidence_id": "E1"})["content"][0]["text"])
    assert ev[0]["id"] == "E1"
    v = json.loads(s.call_tool("verify_claims", {"run_id": run_id, "text": "Liquidity is $123,456,789."})["content"][0]["text"])
    assert v["grounded"] is False


# ----------------------------------------------------------------------------- non-disclosure
def test_key_never_appears_in_outputs_or_ledger(home, tmp_path):
    h, _ = home
    env = {"HOME": str(h)}
    lp = tmp_path / "ledger.jsonl"
    out = run_once(SYN_MINT, get_profile("competition", env=env), env=env, out_dir=tmp_path / "runs", ledger=lp,
                   cg_transport=synthetic_cg_transport(), rpc_transport=synthetic_rpc_transport())
    blob = json.dumps(out, default=str)
    assert FAKE_HACK not in blob
    for f in (tmp_path / "runs").rglob("*"):
        if f.is_file():
            assert FAKE_HACK.encode() not in f.read_bytes()
    assert lp.exists() and len(lp.read_text().splitlines()) == 6
    assert FAKE_HACK.encode() not in lp.read_bytes()
