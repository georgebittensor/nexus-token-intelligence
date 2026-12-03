"""Wiring: build budgeted, cached clients from local configuration."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from .budget import RequestBudget
from .cache import FileCache
from .coingecko import CoinGeckoClient
from .credentials import load_api_key
from .solana_rpc import DEFAULT_RPC_URL, SolanaRpcClient

PROTOTYPE_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = Path(os.environ.get("NEXUS_CACHE_DIR", PROTOTYPE_DIR / ".cache"))
LEDGER = Path(os.environ.get("NEXUS_CG_LEDGER", CACHE_DIR / "request_ledger.jsonl"))  # C7 uses a separate ledger
DEFAULT_BUDGET = int(os.environ.get("NEXUS_CG_BUDGET", "100"))


@dataclass
class Session:
    cg: CoinGeckoClient
    rpc: SolanaRpcClient
    budget: RequestBudget
    cache: FileCache


def make_session(*, replay: bool = False, ttl_seconds: int = 6 * 3600, budget_limit: int = DEFAULT_BUDGET) -> Session:
    cache = FileCache(CACHE_DIR / "http", ttl_seconds=ttl_seconds, replay=replay)
    budget = RequestBudget(budget_limit, LEDGER)
    cg = CoinGeckoClient(load_api_key(), budget, cache)
    rpc = SolanaRpcClient(os.environ.get("SOLANA_RPC_URL", DEFAULT_RPC_URL), cache=cache)
    return Session(cg, rpc, budget, cache)
