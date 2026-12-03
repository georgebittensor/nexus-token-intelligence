"""NEXUS Evidence-Linked Token Due Diligence Agent.

New feature built from 2026-12-03 for the Long Tail (CoinGecko x Superteam) AI Agents track. It is separate from the
pre-existing NEXUS fragility engine (``nexus_solscan`` / ``web/``): it reuses only the low-level HTTP, CoinGecko,
Solana RPC, budget and cache clients, and adds its own planner, evidence ledger, cross-source validation, risk rules,
memo writer, claim verifier and MCP server.

Standard library only. Every reported figure carries an evidence id that resolves to its source, endpoint or on-chain
account, retrieval time, slot (where applicable), validation status and limitations.
"""

AGENT_NAME = "NEXUS Due Diligence Agent"
AGENT_VERSION = "0.1.0"
METHOD_VERSION = "dd-agent-method/0.1"
