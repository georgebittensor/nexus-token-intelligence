"""Minimal MCP server (stdio, newline-delimited JSON-RPC 2.0), standard library only.

Lets an AI client (Claude Code, Cursor, any MCP host) use the agent as tools:
  * token_due_diligence(mint)       -> run the agent; returns the evidence-linked memo and run id
  * get_evidence(run_id, id?)       -> evidence entries of a run (source, endpoint, time, slot, status, limitations)
  * verify_claims(run_id, text)     -> check that every number in a text (e.g. an LLM's own summary) is in the evidence

The credential profile is fixed when the server starts (``--profile``); tool arguments cannot change it.
"""

from __future__ import annotations

import json
import sys

from . import AGENT_NAME, AGENT_VERSION
from .memo import BODY_END
from .profiles import get_profile
from .runner import run_once
from .verify import verify_text

PROTOCOL_VERSIONS = ("2025-06-18", "2025-03-26", "2024-11-05")

TOOLS = [
    {"name": "token_due_diligence",
     "description": "Run evidence-linked due diligence on a Solana token mint: on-chain mint/freeze authority, supply, "
                    "Token-2022 extensions, CoinGecko market and pool data, price history, holder concentration where the "
                    "data plan allows, cross-source validation. Every figure cites an evidence id. No buy/sell advice.",
     "inputSchema": {"type": "object", "properties": {"mint": {"type": "string", "description": "Solana token mint address (base58)"}},
                     "required": ["mint"], "additionalProperties": False}},
    {"name": "get_evidence",
     "description": "Return evidence entries of a previous run (all, or one id such as E12).",
     "inputSchema": {"type": "object", "properties": {"run_id": {"type": "string"}, "evidence_id": {"type": "string"}},
                     "required": ["run_id"], "additionalProperties": False}},
    {"name": "verify_claims",
     "description": "Check every number in a text against a run's evidence ledger. Use it on your own summary before "
                    "showing it to a user: any figure not backed by evidence is reported.",
     "inputSchema": {"type": "object", "properties": {"run_id": {"type": "string"}, "text": {"type": "string"}},
                     "required": ["run_id", "text"], "additionalProperties": False}},
]


class Server:
    def __init__(self, profile_name: str, **run_kwargs):
        self.profile = get_profile(profile_name)
        self.runs: dict[str, dict] = {}
        self.run_kwargs = run_kwargs

    def _text(self, obj, is_error=False) -> dict:
        txt = obj if isinstance(obj, str) else json.dumps(obj, indent=1, default=str)
        return {"content": [{"type": "text", "text": txt}], "isError": is_error}

    def call_tool(self, name: str, args: dict) -> dict:
        if not isinstance(args, dict):
            return self._text("arguments must be an object", True)
        if name == "token_due_diligence":
            mint = args.get("mint")
            if not isinstance(mint, str):
                return self._text("mint must be a string", True)
            out = run_once(mint, self.profile, **self.run_kwargs)
            run = out["run"]
            self.runs[run["run_id"]] = run
            body = out["markdown"].split(BODY_END)[0]
            return self._text(f"run_id: {run['run_id']}\nstatus: {run['status']}\nmemo_grounded: {out['verification']['grounded']}\n"
                              f"saved: {out['paths'].get('memo_html', '(not saved)')}\n\n{body}")
        if name == "get_evidence":
            run = self.runs.get(args.get("run_id"))
            if run is None:
                return self._text("unknown run_id (runs are kept for the life of this server process)", True)
            eid = args.get("evidence_id")
            ev = [e for e in run["evidence"] if eid is None or e["id"] == eid]
            return self._text(ev if ev else f"no evidence {eid}", not ev)
        if name == "verify_claims":
            run = self.runs.get(args.get("run_id"))
            if run is None or not isinstance(args.get("text"), str):
                return self._text("unknown run_id or missing text", True)
            return self._text(verify_text(args["text"], run["evidence"]))
        return self._text(f"unknown tool {name}", True)

    def handle(self, msg: dict) -> dict | None:
        mid = msg.get("id")
        method = msg.get("method")
        if mid is None:  # notification
            return None
        try:
            if method == "initialize":
                req = (msg.get("params") or {}).get("protocolVersion")
                return {"jsonrpc": "2.0", "id": mid, "result": {
                    "protocolVersion": req if req in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[0],
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": {"name": "nexus-due-diligence", "title": AGENT_NAME, "version": AGENT_VERSION},
                    "instructions": f"Profile: {self.profile.name}. {self.profile.purpose} Cite evidence ids; never present unavailable data as zero."}}
            if method == "ping":
                return {"jsonrpc": "2.0", "id": mid, "result": {}}
            if method == "tools/list":
                return {"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}}
            if method == "tools/call":
                p = msg.get("params") or {}
                return {"jsonrpc": "2.0", "id": mid, "result": self.call_tool(p.get("name"), p.get("arguments") or {})}
            return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {method}"}}
        except Exception as e:  # never leak stack traces or secrets; messages here never contain the key
            return {"jsonrpc": "2.0", "id": mid, "result": self._text(f"tool failed: {type(e).__name__}: {str(e)[:200]}", True)}


def serve(profile_name: str, stdin=sys.stdin, stdout=sys.stdout, **run_kwargs) -> None:
    srv = Server(profile_name, **run_kwargs)
    for line in stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            stdout.write(json.dumps({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}}) + "\n")
            stdout.flush()
            continue
        resp = srv.handle(msg) if isinstance(msg, dict) else {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "invalid request"}}
        if resp is not None:
            stdout.write(json.dumps(resp) + "\n")
            stdout.flush()
