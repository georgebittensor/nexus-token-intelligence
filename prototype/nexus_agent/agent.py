"""The due-diligence agent: plan -> gather -> validate -> flag -> write -> self-verify.

The agent decides its own next steps from what it finds (for example: stop if the address is not a token mint; skip
market steps if CoinGecko does not index the token; skip holder concentration when the data plan does not include
it; choose the price-history pool and its orientation). Every decision is recorded in ``trace`` with its reason.

It never trades, signs, or moves funds, and it never issues buy/sell recommendations.
"""

from __future__ import annotations

import math
import statistics
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone

from nexus_solscan.budget import BudgetExceeded, RequestBudget
from nexus_solscan.coingecko import ApiError, ApiResult, CoinGeckoClient
from nexus_solscan.credentials import SecretStr
from nexus_solscan.solana_rpc import (AMM_PROGRAMS, PROGRAM_NAMES, RISK_EXTENSIONS, RpcError, SolanaRpcClient)
from nexus_solscan.validation import InvalidAddress, validate_solana_address

from . import AGENT_NAME, AGENT_VERSION, METHOD_VERSION
from .evidence import (CONSISTENT, CONTRADICTED, DERIVED, METHOD, SOURCE_AGENT, SOURCE_CG_AGG, SOURCE_CG_ONCHAIN,
                       SOURCE_METHOD, SOURCE_RPC, STALE, UNAVAILABLE, VALIDATED, EvidenceLedger, finite)
from .profiles import Profile

NET = "solana"

# ---------------------------------------------------------------- methodology constants (recorded as evidence)
THRESHOLDS = {
    "supply_tolerance": (0.005, "fraction", "Max relative gap between CoinGecko and on-chain total supply"),
    "price_tolerance_aggregated": (0.05, "fraction", "Max relative gap between on-chain DEX price and CoinGecko aggregated price"),
    "price_tolerance_last_close": (0.15, "fraction", "Max relative gap between current price and the last daily close of the largest pool"),
    "fdv_tolerance": (0.02, "fraction", "Max relative gap between reported FDV and price x supply"),
    "sum_tolerance": (0.05, "fraction", "Max relative excess of summed pool figures over token totals"),
    "ohlcv_max_age_days": (3, "days", "Daily candles older than this are stale"),
    "holders_max_age_days": (7, "days", "Holder statistics older than this are stale"),
    "low_liquidity_usd": (50_000, "USD", "Total pool reserves below this are flagged high"),
    "low_liquidity_to_fdv": (0.01, "fraction", "Total pool reserves / FDV below this is flagged medium"),
    "pool_concentration": (0.80, "fraction", "Largest pool share of reserves above this is flagged medium"),
    "top10_concentration": (0.50, "fraction", "Top-10 holder share above this is flagged medium"),
    "turnover_high": (5.0, "ratio", "24h volume / total reserves above this is flagged for review"),
    "pools_checked_onchain": (5, "pools", "Number of largest pools whose account owner program is verified on-chain"),
}

DEX_FAMILIES = {  # CoinGecko dex id substring -> AMM program names it may legitimately map to
    "raydium": ("Raydium AMM v4", "Raydium CPMM", "Raydium CLMM"),
    "orca": ("Orca Whirlpool",),
    "meteora": ("Meteora DLMM", "Meteora DAMM v1", "Meteora DAMM v2"),
    "pump": ("PumpSwap AMM", "Pump.fun bonding curve"),
}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _age_days(ts, now_s: float) -> float | None:
    if ts is None:
        return None
    if isinstance(ts, (int, float)) and math.isfinite(ts):
        return (now_s - float(ts)) / 86400
    if isinstance(ts, str):
        try:
            return (now_s - datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()) / 86400
        except ValueError:
            return None
    return None


def _rel_gap(a, b) -> float | None:
    a, b = finite(a), finite(b)
    if a is None or b is None or max(abs(a), abs(b)) == 0:
        return None
    return abs(a - b) / max(abs(a), abs(b))


def analyse_extensions(exts: list[dict], L: EvidenceLedger, acct: str, fetched, slot) -> list[tuple[str, str, str, str]]:
    """State-aware Token-2022 extension analysis. Records the decisive state as evidence; returns (severity, code, text, metric)."""
    out: list[tuple[str, str, str, str]] = []
    st = {str(x.get("extension")): (x.get("state") if isinstance(x.get("state"), dict) else {}) for x in exts}

    def ev(metric, value, unit):
        L.add(metric, value, unit, SOURCE_RPC, acct, fetched, slot=slot, status=CONSISTENT)
        return metric

    if "permanentDelegate" in st:
        d = st["permanentDelegate"].get("delegate")
        m = ev("onchain.t22.permanent_delegate", d or "none", "address")
        if d:
            out.append(("high", "t22_permanent_delegate", "A permanent delegate is set: it can transfer or burn tokens from any holder's account.", m))
    if "transferHook" in st:
        prog = st["transferHook"].get("programId")
        auth = st["transferHook"].get("authority")
        m = ev("onchain.t22.transfer_hook_program", prog or "none", "program")
        if prog:
            out.append(("high", "t22_transfer_hook_active", "A transfer-hook program runs on every transfer and can reject it.", m))
        elif auth:
            out.append(("review", "t22_transfer_hook_settable", "Transfer hook is not active, but an authority can enable one.", m))
    if "transferFeeConfig" in st:
        cfg = st["transferFeeConfig"]
        newer = cfg.get("newerTransferFee") if isinstance(cfg.get("newerTransferFee"), dict) else {}
        bps = newer.get("transferFeeBasisPoints") if isinstance(newer.get("transferFeeBasisPoints"), int) else None
        m = ev("onchain.t22.transfer_fee_bps", bps, "bps")
        if bps:
            out.append(("medium", "t22_transfer_fee", "Transfers currently pay a fee.", m))
        elif cfg.get("transferFeeConfigAuthority"):
            out.append(("review", "t22_transfer_fee_settable", "Transfer fee is zero now, but an authority can change it.", m))
    if "pausableConfig" in st:
        paused = st["pausableConfig"].get("paused")
        m = ev("onchain.t22.paused", bool(paused), "bool")
        out.append(("high", "t22_paused", "Transfers are currently paused.", m) if paused else
                   ("medium", "t22_pausable", "An authority can pause all transfers.", m))
    if "defaultAccountState" in st:
        state = st["defaultAccountState"].get("accountState")
        m = ev("onchain.t22.default_account_state", state or "unknown", "state")
        if state == "frozen":
            out.append(("high", "t22_default_frozen", "New token accounts start frozen and must be thawed by an authority.", m))
    if "nonTransferable" in st:
        m = ev("onchain.t22.non_transferable", True, "bool")
        out.append(("high", "t22_non_transferable", "Tokens cannot be transferred.", m))
    if "mintCloseAuthority" in st:
        ca = st["mintCloseAuthority"].get("closeAuthority")
        m = ev("onchain.t22.close_authority", ca or "none", "address")
        if ca:
            out.append(("medium", "t22_close_authority", "An authority can close the mint account (only when supply is zero).", m))
    if "confidentialTransferMint" in st:
        m = ev("onchain.t22.confidential_transfers", "enabled", "state")
        out.append(("review", "t22_confidential", "Confidential transfers are configured: some amounts may be hidden from public analytics.", m))
    return out


def _attrs(data) -> dict:
    d = data.get("data") if isinstance(data, dict) else None
    a = d.get("attributes") if isinstance(d, dict) else None
    return a if isinstance(a, dict) else {}


@dataclass
class Flag:
    severity: str           # high | medium | review | info
    code: str
    text: str
    evidence: list[str] = field(default_factory=list)


@dataclass
class Check:
    name: str
    result: str             # pass | contradiction | unavailable | stale
    detail: str
    evidence: list[str] = field(default_factory=list)


@dataclass
class RunResult:
    run_id: str
    mint: str
    profile: str
    synthetic: bool
    started_at: str
    finished_at: str
    status: str                       # complete | partial | stopped
    stop_reason: str | None
    token: dict
    ledger: EvidenceLedger
    flags: list[Flag]
    checks: list[Check]
    trace: list[dict]
    gaps: list[str]
    coverage: dict
    cg_requests: dict
    rpc_requests: int

    def to_dict(self) -> dict:
        return {
            "agent": AGENT_NAME, "agent_version": AGENT_VERSION, "method_version": METHOD_VERSION,
            "run_id": self.run_id, "mint": self.mint, "profile": self.profile, "synthetic": self.synthetic,
            "started_at": self.started_at, "finished_at": self.finished_at, "status": self.status,
            "stop_reason": self.stop_reason, "token": self.token,
            "flags": [f.__dict__ for f in self.flags], "checks": [c.__dict__ for c in self.checks],
            "coverage": self.coverage, "gaps": self.gaps, "trace": self.trace,
            "requests": {"coingecko": self.cg_requests, "solana_rpc": self.rpc_requests},
            "evidence": self.ledger.to_list(),
        }


class DueDiligenceAgent:
    def __init__(self, profile: Profile, cg: CoinGeckoClient | None, rpc: SolanaRpcClient, *, clock=time.time):
        self.profile = profile
        self.cg = cg
        self.rpc = rpc
        self.clock = clock

    # ------------------------------------------------------------------ tool wrappers
    def _cg(self, family: str, path: str, params: dict | None = None) -> tuple[ApiResult | None, str | None]:
        """One CoinGecko call. Returns (result, None) or (None, reason). Refuses endpoints outside the profile."""
        if not self.profile.allows(family):
            return None, f"not available on the {self.profile.name} profile's data plan"
        if self.cg is None:
            return None, "no CoinGecko client"
        try:
            return self.cg.get(path, params), None
        except ApiError as e:
            if e.status == 404:
                return None, "not found (404)"
            if e.status in (401, 403):
                return None, f"access denied by the data plan (HTTP {e.status})"
            return None, f"provider error ({e.status})"
        except BudgetExceeded:
            return None, "request budget exhausted"

    def _rpc(self, method: str, params: list):
        try:
            res, fetched = self.rpc.call(method, params)
            return res, fetched, None
        except RpcError as e:
            return None, None, f"RPC error: {str(e)[:120]}"

    # ------------------------------------------------------------------ run
    def run(self, mint_input) -> RunResult:
        started = _now()
        now_s = self.clock()
        L = EvidenceLedger()
        trace: list[dict] = []
        flags: list[Flag] = []
        checks: list[Check] = []
        gaps: list[str] = []
        token: dict = {}
        planned: list[str] = []
        done: list[str] = []

        def step(name: str, decision: str, reason: str):
            trace.append({"step": len(trace) + 1, "action": name, "decision": decision, "reason": reason, "at": _now()})

        def finish(status: str, stop_reason: str | None, mint: str) -> RunResult:
            coverage = {"planned_checks": len(planned), "completed_checks": len(done),
                        "contradictions": sum(1 for c in checks if c.result == "contradiction"),
                        "unavailable_items": sum(1 for e in L.items() if e.status == UNAVAILABLE),
                        "stale_items": sum(1 for e in L.items() if e.status == STALE)}
            return RunResult(
                run_id=f"{mint[:8] if mint else 'invalid'}-{datetime.fromtimestamp(now_s, timezone.utc).strftime('%Y%m%dT%H%M%SZ')}",
                mint=mint, profile=self.profile.name, synthetic=not self.profile.live, started_at=started,
                finished_at=_now(), status=status, stop_reason=stop_reason, token=token, ledger=L, flags=flags,
                checks=checks, trace=trace, gaps=gaps, coverage=coverage,
                cg_requests=self.cg.budget.summary() if self.cg else {}, rpc_requests=self.rpc.calls)

        # 1. validate input --------------------------------------------------------------
        try:
            mint = validate_solana_address(mint_input)
        except InvalidAddress as e:
            step("validate_input", "stop", f"not a valid Solana address: {e}")
            return finish("stopped", f"invalid input: {e}", "")
        step("validate_input", "continue", "base58, decodes to 32 bytes")
        for k, (v, unit, desc) in THRESHOLDS.items():
            L.add(f"threshold.{k}", v, unit, SOURCE_METHOD, METHOD_VERSION, None, status=METHOD, limitations=[desc])

        # 2. on-chain mint -----------------------------------------------------------------
        planned.append("onchain_mint")
        res, fetched, err = self._rpc("getAccountInfo", [mint, {"encoding": "jsonParsed", "commitment": "finalized"}])
        if err:
            step("read_mint_onchain", "stop", err)
            gaps.append("On-chain mint account could not be read; authorities and supply are unverified.")
            return finish("stopped", "Solana RPC unavailable for the mint account", mint)
        slot = (res or {}).get("context", {}).get("slot")
        value = (res or {}).get("value")
        acct = f"getAccountInfo({mint})"
        if value is None:
            L.add("onchain.account_exists", False, "bool", SOURCE_RPC, acct, fetched, slot=slot, status=CONSISTENT)
            step("read_mint_onchain", "stop", "no account at this address")
            return finish("stopped", "no account exists at this address on Solana mainnet", mint)
        owner = value.get("owner")
        parsed = (value.get("data") or {}).get("parsed") if isinstance(value.get("data"), dict) else None
        if not (owner in PROGRAM_NAMES and isinstance(parsed, dict) and parsed.get("type") == "mint"):
            L.add("onchain.account_owner_program", owner, "program id", SOURCE_RPC, acct, fetched, slot=slot, status=CONSISTENT)
            step("read_mint_onchain", "stop", "the account is not an SPL Token or Token-2022 mint")
            return finish("stopped", "the address is not a token mint", mint)
        info = parsed.get("info") or {}
        done.append("onchain_mint")
        program = PROGRAM_NAMES[owner]
        L.add("onchain.token_program", program, "program", SOURCE_RPC, acct, fetched, slot=slot, status=CONSISTENT, raw=value)
        mint_auth = info.get("mintAuthority")
        freeze_auth = info.get("freezeAuthority")
        L.add("onchain.mint_authority", mint_auth or "none", "address", SOURCE_RPC, acct, fetched, slot=slot, status=CONSISTENT)
        L.add("onchain.freeze_authority", freeze_auth or "none", "address", SOURCE_RPC, acct, fetched, slot=slot, status=CONSISTENT)
        decimals = info.get("decimals") if isinstance(info.get("decimals"), int) else None
        L.add("onchain.decimals", decimals, "decimals", SOURCE_RPC, acct, fetched, slot=slot, status=CONSISTENT)
        supply_raw = info.get("supply")
        try:
            supply = int(supply_raw) / 10 ** decimals if supply_raw is not None and decimals is not None else None
        except (TypeError, ValueError):
            supply = None
        L.add("onchain.total_supply", supply, "tokens", SOURCE_RPC, acct, fetched, slot=slot, status=CONSISTENT if supply is not None else UNAVAILABLE)
        exts = [x for x in (info.get("extensions") or []) if isinstance(x, dict)]
        ext_names = sorted({str(x.get("extension")) for x in exts})
        if program == "spl-token-2022":
            L.add("onchain.token2022_extensions", ", ".join(ext_names) or "none", "list", SOURCE_RPC, acct, fetched, slot=slot, status=CONSISTENT)
        step("read_mint_onchain", "continue", f"{program} mint at slot {slot}")
        if mint_auth:
            flags.append(Flag("high", "mint_authority_live", "Mint authority is live: the authority can mint new tokens (expected for issuer-managed stablecoins; a dilution risk for other tokens).", [L.get("onchain.mint_authority").id]))
        if freeze_auth:
            flags.append(Flag("high", "freeze_authority_live", "Freeze authority is live: holder token accounts can be frozen.", [L.get("onchain.freeze_authority").id]))
        if program == "spl-token-2022":
            for sev, code, text, metric in analyse_extensions(exts, L, acct, fetched, slot):
                flags.append(Flag(sev, code, text, [L.get(metric).id]))

        # 3. CoinGecko on-chain token ------------------------------------------------------
        planned.append("cg_token")
        tok_res, why = self._cg("token", f"/onchain/networks/{NET}/tokens/{mint}")
        indexed = tok_res is not None
        if not indexed:
            gaps.append(f"CoinGecko on-chain token data unavailable: {why}.")
            L.add("cg.price_usd", None, "USD", SOURCE_CG_ONCHAIN, f"/onchain/networks/{NET}/tokens/{{mint}}", None, limitations=[why])
            step("fetch_token_market_data", "skip market steps", f"token not available from CoinGecko on-chain data ({why})")
        else:
            done.append("cg_token")
            ta = _attrs(tok_res.data)
            ep, at = tok_res.endpoint, tok_res.fetched_at
            token.update({"name": ta.get("name"), "symbol": ta.get("symbol")})
            L.add("cg.name", ta.get("name"), "text", SOURCE_CG_ONCHAIN, ep, at, raw=tok_res.data)
            L.add("cg.symbol", ta.get("symbol"), "text", SOURCE_CG_ONCHAIN, ep, at)
            L.add("cg.price_usd", finite(ta.get("price_usd")), "USD", SOURCE_CG_ONCHAIN, ep, at)
            L.add("cg.fdv_usd", finite(ta.get("fdv_usd")), "USD", SOURCE_CG_ONCHAIN, ep, at)
            mc = finite(ta.get("market_cap_usd"))
            L.add("cg.market_cap_usd", mc, "USD", SOURCE_CG_ONCHAIN, ep, at,
                  limitations=[] if mc is not None else ["null: CoinGecko has not verified circulating supply; not computed by the agent"])
            L.add("cg.total_reserve_usd", finite(ta.get("total_reserve_in_usd")), "USD", SOURCE_CG_ONCHAIN, ep, at)
            L.add("cg.volume_24h_usd", finite((ta.get("volume_usd") or {}).get("h24") if isinstance(ta.get("volume_usd"), dict) else None), "USD", SOURCE_CG_ONCHAIN, ep, at)
            cg_dec = ta.get("decimals") if isinstance(ta.get("decimals"), int) else None
            L.add("cg.decimals", cg_dec, "decimals", SOURCE_CG_ONCHAIN, ep, at)
            norm = finite(ta.get("normalized_total_supply"))
            tot = finite(ta.get("total_supply"))
            cg_supply, supply_note = (norm, "normalized_total_supply") if norm is not None else (tot, "total_supply")
            if cg_supply is not None and supply and decimals is not None and _rel_gap(cg_supply / 10 ** decimals, supply) is not None \
                    and _rel_gap(cg_supply / 10 ** decimals, supply) < THRESHOLDS["supply_tolerance"][0] and _rel_gap(cg_supply, supply) > 0.5:
                cg_supply, supply_note = cg_supply / 10 ** decimals, "total_supply in base units, divided by 10^decimals"
            L.add("cg.total_supply", cg_supply, "tokens", SOURCE_CG_ONCHAIN, ep, at, limitations=[f"field: {supply_note}"])
            step("fetch_token_market_data", "continue", "token indexed by CoinGecko on-chain data")

        # 4. token info (security flags, holders summary) -----------------------------------
        if indexed:
            planned.append("cg_token_info")
            inf_res, why = self._cg("token_info", f"/onchain/networks/{NET}/tokens/{mint}/info")
            if inf_res is None:
                gaps.append(f"CoinGecko token info unavailable: {why}.")
                step("fetch_token_info", "continue without", why)
            else:
                done.append("cg_token_info")
                ia = _attrs(inf_res.data)
                ep, at = inf_res.endpoint, inf_res.fetched_at
                for fld in ("mint_authority", "freeze_authority"):
                    v = ia.get(fld)
                    L.add(f"cg.{fld}", v if v not in (None, "") else None, "reported", SOURCE_CG_ONCHAIN, ep, at,
                          raw=inf_res.data if fld == "mint_authority" else None)
                L.add("cg.gt_score", finite(ia.get("gt_score")), "points", SOURCE_CG_ONCHAIN, ep, at,
                      limitations=["scale 0 to 100", "GeckoTerminal's own composite score; reported, not recomputed"])
                h = ia.get("holders") if isinstance(ia.get("holders"), dict) else {}
                hc = finite(h.get("count"))
                L.add("cg.holder_count", int(hc) if hc is not None else None, "holders", SOURCE_CG_ONCHAIN, ep, at)
                dist = h.get("distribution_percentage") if isinstance(h.get("distribution_percentage"), dict) else {}
                t10 = finite(dist.get("top_10"))
                L.add("cg.top10_share_info", t10 / 100 if t10 is not None else None, "fraction", SOURCE_CG_ONCHAIN, ep, at,
                      limitations=["includes every wallet type (pools, exchanges, programs)"])
                L.add("cg.holders_last_updated", h.get("last_updated"), "time", SOURCE_CG_ONCHAIN, ep, at)
                hp = ia.get("is_honeypot")
                if hp is not None:
                    L.add("cg.is_honeypot", str(hp), "reported", SOURCE_CG_ONCHAIN, ep, at)
                step("fetch_token_info", "continue", "security flags and holder summary retrieved")

        # 5. pools ------------------------------------------------------------------------------
        pools: list[dict] = []
        if indexed:
            planned.append("cg_pools")
            pl_res, why = self._cg("token_pools", f"/onchain/networks/{NET}/tokens/{mint}/pools", {"page": 1, "include": "dex"})
            if pl_res is None:
                gaps.append(f"Pool list unavailable: {why}.")
                step("fetch_pools", "skip liquidity steps", why)
            else:
                done.append("cg_pools")
                for p in (pl_res.data or {}).get("data") or []:
                    if not isinstance(p, dict):
                        continue
                    a = p.get("attributes") or {}
                    rel = p.get("relationships") or {}
                    rid = lambda k: (((rel.get(k) or {}).get("data") or {}).get("id") or "")
                    addr = a.get("address")
                    try:
                        validate_solana_address(addr)
                    except InvalidAddress:
                        continue
                    base = rid("base_token").removeprefix(f"{NET}_")
                    quote = rid("quote_token").removeprefix(f"{NET}_")
                    pools.append({"address": addr, "name": a.get("name"), "dex": rid("dex"),
                                  "reserve_usd": finite(a.get("reserve_in_usd")),
                                  "volume_24h_usd": finite((a.get("volume_usd") or {}).get("h24") if isinstance(a.get("volume_usd"), dict) else None),
                                  "side": "base" if base == mint else "quote" if quote == mint else None,
                                  "created": a.get("pool_created_at")})
                ep, at = pl_res.endpoint, pl_res.fetched_at
                L.add("cg.pool_count_page1", len(pools), "pools", SOURCE_CG_ONCHAIN, ep, at, raw=pl_res.data,
                      limitations=["first page only (up to 20 pools)"])
                ranked = sorted([p for p in pools if p["reserve_usd"] is not None], key=lambda p: -p["reserve_usd"])
                sum_res = sum(p["reserve_usd"] for p in ranked) if ranked else None
                L.add("cg.pools_reserve_sum_usd", sum_res, "USD", SOURCE_AGENT, ep, at, status=DERIVED if sum_res is not None else None,
                      limitations=["both sides of each pool; first page only"])
                vols = [p["volume_24h_usd"] for p in pools if p["volume_24h_usd"] is not None]
                L.add("cg.pools_volume_sum_usd", sum(vols) if vols else None, "USD", SOURCE_AGENT, ep, at, status=DERIVED if vols else None)
                for i, p in enumerate(ranked[:3], 1):
                    L.add(f"pool{i}.reserve_usd", p["reserve_usd"], "USD", SOURCE_CG_ONCHAIN, ep, at,
                          limitations=[f"{p['name']} on {p['dex']} ({p['address']})"])
                    p["rank"] = i
                if ranked and sum_res:
                    L.add("derived.largest_pool_share", ranked[0]["reserve_usd"] / sum_res, "fraction", SOURCE_AGENT, "pool1.reserve_usd / cg.pools_reserve_sum_usd",
                          None, status=DERIVED, inputs=[L.get("pool1.reserve_usd").id, L.get("cg.pools_reserve_sum_usd").id])
                step("fetch_pools", "continue", f"{len(pools)} pools on page 1")
                pools = ranked + [p for p in pools if p["reserve_usd"] is None]

        # 6. pool identity on-chain ---------------------------------------------------------------
        top = [p for p in pools if p.get("reserve_usd") is not None][: int(THRESHOLDS["pools_checked_onchain"][0])]
        if top:
            planned.append("rpc_pool_identity")
            res, fetched, err = self._rpc("getMultipleAccounts", [[p["address"] for p in top], {"encoding": "base64", "dataSlice": {"offset": 0, "length": 0}}])
            if err:
                gaps.append(f"Pool identity not verified on-chain: {err}.")
                step("verify_pool_identity", "continue without", err)
            else:
                done.append("rpc_pool_identity")
                pslot = (res or {}).get("context", {}).get("slot")
                vals = (res or {}).get("value") or []
                ok = unknown = bad = 0
                for p, v in zip(top, vals):
                    prog = (v or {}).get("owner") if isinstance(v, dict) else None
                    known = AMM_PROGRAMS.get(prog, (None,))[0]
                    fam = next((fams for key, fams in DEX_FAMILIES.items() if key in (p["dex"] or "")), None)
                    if v is None:
                        p["identity"] = "account not found"; bad += 1
                    elif known is None:
                        p["identity"] = "unknown program"; unknown += 1
                    elif fam is None or known in fam:
                        p["identity"] = f"verified: {known}"; ok += 1
                    else:
                        p["identity"] = f"mismatch: on-chain {known}, reported dex {p['dex']}"; bad += 1
                L.add("onchain.pools_checked", len(top), "pools", SOURCE_RPC, "getMultipleAccounts(top pools)", fetched, slot=pslot, status=CONSISTENT)
                e = L.add("onchain.pools_identity_verified", ok, "pools", SOURCE_RPC, "getMultipleAccounts(top pools)", fetched,
                          slot=pslot, status=VALIDATED if bad == 0 else CONTRADICTED,
                          limitations=["owner program only; reserves are not decoded by this agent"] + ([f"{unknown} pool(s) owned by programs outside the known list"] if unknown else []))
                checks.append(Check("Pool accounts exist and belong to the reported DEX", "pass" if bad == 0 else "contradiction",
                                    f"{ok} verified, {unknown} unknown program, {bad} mismatched or missing", [e.id]))
                if bad:
                    flags.append(Flag("high", "pool_identity_mismatch", "At least one listed pool is missing on-chain or owned by a different program than reported.", [e.id]))
                step("verify_pool_identity", "continue", f"{ok}/{len(top)} verified")

        # 7. price history of the largest pool --------------------------------------------------------
        hist_pool = next((p for p in pools if p.get("side") and p.get("reserve_usd") is not None), None)
        if indexed and hist_pool:
            planned.append("cg_pool_ohlcv")
            oh_res, why = self._cg("pool_ohlcv_day", f"/onchain/networks/{NET}/pools/{hist_pool['address']}/ohlcv/day",
                                   {"limit": 31, "currency": "usd", "token": hist_pool["side"]})
            step("choose_history_pool", "use largest pool", f"{hist_pool['name']} (token is the {hist_pool['side']} side)")
            if oh_res is None:
                gaps.append(f"Price history unavailable: {why}.")
            else:
                rows = [r for r in (_attrs(oh_res.data).get("ohlcv_list") or []) if isinstance(r, list) and len(r) >= 5
                        and finite(r[0]) is not None and finite(r[4]) is not None and finite(r[4]) > 0]
                rows.sort(key=lambda r: r[0])
                ep, at = oh_res.endpoint, oh_res.fetched_at
                if len(rows) >= 2:
                    done.append("cg_pool_ohlcv")
                    closes = [float(r[4]) for r in rows]
                    last_ts = float(rows[-1][0])
                    age = _age_days(last_ts, now_s)
                    stale = age is not None and age > THRESHOLDS["ohlcv_max_age_days"][0]
                    lim = [f"{len(rows)} daily candles from pool {hist_pool['address']}"]
                    L.add("history.candles", len(rows), "days", SOURCE_CG_ONCHAIN, ep, at, raw=oh_res.data, limitations=lim)
                    L.add("history.last_close_usd", closes[-1], "USD", SOURCE_CG_ONCHAIN, ep, at, status=STALE if stale else CONSISTENT)
                    L.add("history.last_candle_age_days", round(age, 2) if age is not None else None, "days", SOURCE_AGENT, ep, at, status=DERIVED)
                    L.add("history.change", closes[-1] / closes[0] - 1, "fraction", SOURCE_AGENT, ep, at, status=STALE if stale else DERIVED,
                          limitations=[f"first to last close over {len(rows)} candles"])
                    peak, mdd = closes[0], 0.0
                    for c in closes:
                        peak = max(peak, c)
                        mdd = min(mdd, c / peak - 1)
                    L.add("history.max_drawdown", mdd, "fraction", SOURCE_AGENT, ep, at, status=STALE if stale else DERIVED)
                    rets = [math.log(closes[i] / closes[i - 1]) for i in range(1, len(closes))]
                    if len(rets) >= 7:
                        L.add("history.volatility_annualised", statistics.pstdev(rets) * math.sqrt(365), "fraction", SOURCE_AGENT, ep, at,
                              status=STALE if stale else DERIVED, limitations=["population st.dev of daily log returns x sqrt(365)"])
                    else:
                        L.add("history.volatility_annualised", None, "fraction", SOURCE_AGENT, ep, at, limitations=["fewer than 7 daily returns"])
                    if stale:
                        flags.append(Flag("review", "stale_history", "The largest pool's daily price history is stale.", [L.get("history.last_candle_age_days").id]))
                else:
                    gaps.append("Price history has fewer than two valid daily candles.")
                    L.add("history.candles", len(rows), "days", SOURCE_CG_ONCHAIN, ep, at, status=UNAVAILABLE, limitations=["fewer than 2 valid candles"])

        # 8. holders ------------------------------------------------------------------------------------
        planned.append("holder_concentration")
        if not self.profile.allows("top_holders"):
            L.add("cg.top10_share_top_holders", None, "fraction", SOURCE_CG_ONCHAIN, f"/onchain/networks/{NET}/tokens/{{mint}}/top_holders", None,
                  limitations=[f"not requested: not on the {self.profile.name} profile's data plan"])
            gaps.append("Top-holder list not included on this data plan; holder concentration relies on the token-info summary only.")
            step("fetch_top_holders", "skip", "endpoint not on this profile's data plan")
        elif indexed:
            th_res, why = self._cg("top_holders", f"/onchain/networks/{NET}/tokens/{mint}/top_holders", {"holders": 20})
            if th_res is None:
                L.add("cg.top10_share_top_holders", None, "fraction", SOURCE_CG_ONCHAIN, f"/onchain/networks/{NET}/tokens/{{mint}}/top_holders", None, limitations=[why])
                gaps.append(f"Top holders unavailable: {why}.")
                step("fetch_top_holders", "continue without", why)
            else:
                hs = [h for h in (_attrs(th_res.data).get("holders") or []) if isinstance(h, dict)]
                pcts = [finite(h.get("percentage")) for h in hs]
                ranked_p = sorted([p for p in pcts if p is not None], reverse=True)
                ep, at = th_res.endpoint, th_res.fetched_at
                if len(ranked_p) >= 10:
                    done.append("holder_concentration")
                    pool_addrs = {p["address"] for p in pools}
                    in_pools = [h for h in hs[:10] if h.get("address") in pool_addrs]
                    L.add("cg.top10_share_top_holders", sum(ranked_p[:10]) / 100, "fraction", SOURCE_CG_ONCHAIN, ep, at, raw=th_res.data,
                          limitations=["owner-level list as reported; may include pools, exchanges and programs"]
                          + ([f"{len(in_pools)} of the top 10 are listed pool addresses"] if in_pools else []))
                    L.add("cg.top1_share", ranked_p[0] / 100, "fraction", SOURCE_CG_ONCHAIN, ep, at)
                    step("fetch_top_holders", "continue", f"{len(hs)} holders returned")
                else:
                    L.add("cg.top10_share_top_holders", None, "fraction", SOURCE_CG_ONCHAIN, ep, at, limitations=[f"only {len(ranked_p)} holders with a percentage"])
                    gaps.append("Top-holder list too short to compute a top-10 share.")
        if L.value("cg.top10_share_info") is not None and "holder_concentration" not in done:
            done.append("holder_concentration")

        # 9. aggregated CoinGecko listing (cross-source price) ---------------------------------------------
        if indexed:
            planned.append("cg_aggregated_listing")
            co_res, why = self._cg("coin_by_contract", f"/coins/{NET}/contract/{mint}")
            if co_res is None:
                L.add("cg_agg.price_usd", None, "USD", SOURCE_CG_AGG, f"/coins/{NET}/contract/{{mint}}", None,
                      limitations=["not listed in CoinGecko's aggregated coin index" if "404" in (why or "") else why])
                step("fetch_aggregated_listing", "continue without", why)
                if "404" in (why or ""):
                    done.append("cg_aggregated_listing")
            else:
                done.append("cg_aggregated_listing")
                d = co_res.data if isinstance(co_res.data, dict) else {}
                md = d.get("market_data") if isinstance(d.get("market_data"), dict) else {}
                g = lambda k: finite((md.get(k) or {}).get("usd")) if isinstance(md.get(k), dict) else None
                ep, at = co_res.endpoint, co_res.fetched_at
                L.add("cg_agg.coin_id", d.get("id"), "id", SOURCE_CG_AGG, ep, at, raw=d)
                L.add("cg_agg.price_usd", g("current_price"), "USD", SOURCE_CG_AGG, ep, at)
                L.add("cg_agg.market_cap_usd", g("market_cap"), "USD", SOURCE_CG_AGG, ep, at)
                L.add("cg_agg.volume_24h_usd", g("total_volume"), "USD", SOURCE_CG_AGG, ep, at, limitations=["all venues tracked by CoinGecko, including centralised exchanges"])
                L.add("cg_agg.last_updated", md.get("last_updated") or d.get("last_updated"), "time", SOURCE_CG_AGG, ep, at)
                cats = d.get("categories") if isinstance(d.get("categories"), list) else []
                L.add("cg_agg.categories", ", ".join(str(c) for c in cats if c) or None, "list", SOURCE_CG_AGG, ep, at)
                rank = d.get("market_cap_rank")
                L.add("cg_agg.market_cap_rank", rank if isinstance(rank, int) else None, "rank", SOURCE_CG_AGG, ep, at)
                step("fetch_aggregated_listing", "continue", f"listed as {d.get('id')}")

        # 10. cross-source validation -----------------------------------------------------------------------
        def cross(name: str, a_metric: str, b_metric: str, tol_key: str | None, *, exact=False, note=""):
            a, b = L.get(a_metric), L.get(b_metric)
            if a is None or b is None or a.value is None or b.value is None:
                checks.append(Check(name, "unavailable", "one side unavailable", [e.id for e in (a, b) if e is not None]))
                return
            planned.append(f"check:{name}")
            if exact:
                ok = a.value == b.value
                detail = f"{a.value} vs {b.value}"
            else:
                gap = _rel_gap(a.value, b.value)
                tol = THRESHOLDS[tol_key][0]
                ok = gap is not None and gap <= tol
                detail = f"relative gap {gap:.4f} (tolerance {tol})" if gap is not None else "not comparable"
            ids = [a.id, b.id] + ([L.get(f"threshold.{tol_key}").id] if tol_key else [])
            done.append(f"check:{name}")
            if ok:
                for m in (a_metric, b_metric):
                    if L.get(m).status in (CONSISTENT, "unchecked"):
                        L.mark(m, VALIDATED)
                checks.append(Check(name, "pass", detail + (f"; {note}" if note else ""), ids))
            else:
                for m in (a_metric, b_metric):
                    L.mark(m, CONTRADICTED, f"disagrees with {b_metric if m == a_metric else a_metric}")
                checks.append(Check(name, "contradiction", detail, ids))
                flags.append(Flag("review", f"contradiction_{a_metric}", f"Sources disagree: {name} ({detail}).", ids))

        cross("Decimals: CoinGecko vs on-chain", "cg.decimals", "onchain.decimals", None, exact=True)
        cross("Total supply: CoinGecko vs on-chain", "cg.total_supply", "onchain.total_supply", "supply_tolerance")
        cross("Price: on-chain DEX vs CoinGecko aggregated", "cg.price_usd", "cg_agg.price_usd", "price_tolerance_aggregated")
        cross("Price: current vs last daily close of largest pool", "cg.price_usd", "history.last_close_usd", "price_tolerance_last_close")
        # authority flags reported by CoinGecko vs on-chain truth
        for fld in ("mint_authority", "freeze_authority"):
            rep, chain = L.get(f"cg.{fld}"), L.get(f"onchain.{fld}")
            if rep is None or rep.value is None or chain is None:
                continue
            planned.append(f"check:{fld}")
            rv = str(rep.value).strip().lower()
            rep_live = None if rv in ("", "unknown") else (rv not in ("no", "none", "false", "null", "renounced"))
            chain_live = chain.value != "none"
            if rep_live is None:
                checks.append(Check(f"{fld.replace('_', ' ').capitalize()}: CoinGecko vs on-chain", "unavailable", "reported value not interpretable", [rep.id, chain.id]))
                continue
            done.append(f"check:{fld}")
            if rep_live == chain_live:
                L.mark(f"cg.{fld}", VALIDATED); L.mark(f"onchain.{fld}", VALIDATED)
                checks.append(Check(f"{fld.replace('_', ' ').capitalize()}: CoinGecko vs on-chain", "pass", f"both {'live' if chain_live else 'revoked'}", [rep.id, chain.id]))
            else:
                L.mark(f"cg.{fld}", CONTRADICTED, "on-chain account state differs; on-chain value prevails")
                checks.append(Check(f"{fld.replace('_', ' ').capitalize()}: CoinGecko vs on-chain", "contradiction",
                                    f"CoinGecko reports {'live' if rep_live else 'revoked'}, on-chain is {'live' if chain_live else 'revoked'}", [rep.id, chain.id]))
                flags.append(Flag("review", f"contradiction_{fld}", f"CoinGecko and the mint account disagree on the {fld.replace('_', ' ')}; the on-chain state is used.", [rep.id, chain.id]))
        # FDV internal consistency
        fdv, px, sup = L.get("cg.fdv_usd"), L.get("cg.price_usd"), L.get("onchain.total_supply")
        if fdv and px and sup and None not in (fdv.value, px.value, sup.value):
            planned.append("check:fdv")
            done.append("check:fdv")
            implied = px.value * sup.value
            e = L.add("derived.fdv_implied_usd", implied, "USD", SOURCE_AGENT, "cg.price_usd x onchain.total_supply", None, status=DERIVED, inputs=[px.id, sup.id])
            gap = _rel_gap(fdv.value, implied)
            ok = gap is not None and gap <= THRESHOLDS["fdv_tolerance"][0]
            checks.append(Check("FDV: reported vs price x on-chain supply", "pass" if ok else "contradiction",
                                f"relative gap {gap:.4f} (tolerance {THRESHOLDS['fdv_tolerance'][0]})" if gap is not None else "not comparable",
                                [fdv.id, e.id, L.get("threshold.fdv_tolerance").id]))
            if ok and fdv.status in (CONSISTENT, "unchecked"):
                L.mark("cg.fdv_usd", VALIDATED)
            if not ok:
                L.mark("cg.fdv_usd", CONTRADICTED, "differs from price x on-chain supply")
        # summed pool figures must not exceed token totals
        for label, s_m, t_m in (("Pool reserves (first page) vs token total reserves", "cg.pools_reserve_sum_usd", "cg.total_reserve_usd"),
                                ("Pool 24h volume (first page) vs token 24h volume", "cg.pools_volume_sum_usd", "cg.volume_24h_usd")):
            s, t = L.get(s_m), L.get(t_m)
            if s and t and s.value is not None and t.value:
                planned.append(f"check:{label}")
                done.append(f"check:{label}")
                excess = s.value / t.value - 1
                tol = THRESHOLDS["sum_tolerance"][0]
                ok = excess <= tol
                # Both figures come from CoinGecko and their definitions are not documented as identical (pool
                # inclusion, update timing), so an excess is reported as "differs", not as a cross-source contradiction.
                checks.append(Check(label, "pass" if ok else "differs", f"sum/total - 1 = {excess:.4f} (tolerance {tol}; same provider, definitions may differ)",
                                    [s.id, t.id, L.get("threshold.sum_tolerance").id]))
                if ok:
                    L.mark(t_m, VALIDATED)
                else:
                    L.mark(t_m, CONSISTENT, f"the first-page pool sum exceeds this total by {excess * 100:.1f}%; same provider, definitions may differ")
        # two CoinGecko holder views
        a, b = L.get("cg.top10_share_top_holders"), L.get("cg.top10_share_info")
        if a and b and a.value is not None and b.value is not None:
            planned.append("check:top10")
            done.append("check:top10")
            gap = abs(a.value - b.value)
            ok = gap <= 0.05
            checks.append(Check("Top-10 share: top-holders list vs token-info summary", "pass" if ok else "contradiction",
                                f"absolute gap {gap:.4f} (tolerance 0.05; the two views may be computed at different times)", [a.id, b.id]))
        # freshness of holder stats
        hl = L.get("cg.holders_last_updated")
        if hl and hl.value:
            age = _age_days(hl.value, now_s)
            if age is not None and age > THRESHOLDS["holders_max_age_days"][0]:
                L.mark("cg.top10_share_info", STALE, f"holder statistics last updated {age:.1f} days before the run")
                L.mark("cg.holder_count", STALE, f"holder statistics last updated {age:.1f} days before the run")

        # 11. risk rules on validated evidence ------------------------------------------------------------
        res_sum, fdv_v = L.get("cg.pools_reserve_sum_usd"), L.get("cg.fdv_usd")
        if res_sum and res_sum.value is not None:
            if res_sum.value < THRESHOLDS["low_liquidity_usd"][0]:
                flags.append(Flag("high", "low_liquidity", "Total pool reserves are below the low-liquidity threshold.", [res_sum.id, L.get("threshold.low_liquidity_usd").id]))
            if fdv_v and fdv_v.value:
                ratio = res_sum.value / fdv_v.value
                e = L.add("derived.reserves_to_fdv", ratio, "fraction", SOURCE_AGENT, "cg.pools_reserve_sum_usd / cg.fdv_usd", None, status=DERIVED, inputs=[res_sum.id, fdv_v.id])
                if ratio < THRESHOLDS["low_liquidity_to_fdv"][0]:
                    flags.append(Flag("medium", "thin_liquidity_vs_fdv", "Pool reserves are small relative to FDV: large holders could not exit without a big price impact.", [e.id, L.get("threshold.low_liquidity_to_fdv").id]))
            vol = L.get("cg.volume_24h_usd")
            if vol and vol.value is not None and res_sum.value:
                t = vol.value / res_sum.value
                e = L.add("derived.turnover_24h", t, "ratio", SOURCE_AGENT, "cg.volume_24h_usd / cg.pools_reserve_sum_usd", None, status=DERIVED, inputs=[vol.id, res_sum.id])
                if t > THRESHOLDS["turnover_high"][0]:
                    flags.append(Flag("review", "high_turnover", "24h volume is very high relative to pool reserves; check for wash trading or a liquidity event.", [e.id, L.get("threshold.turnover_high").id]))
        share = L.get("derived.largest_pool_share")
        if share and share.value is not None and share.value > THRESHOLDS["pool_concentration"][0]:
            flags.append(Flag("medium", "single_pool_dependence", "Most liquidity sits in one pool.", [share.id, L.get("threshold.pool_concentration").id]))
        t10 = L.get("cg.top10_share_top_holders")
        t10 = t10 if (t10 and t10.value is not None) else L.get("cg.top10_share_info")
        if t10 and t10.value is not None and t10.value > THRESHOLDS["top10_concentration"][0]:
            flags.append(Flag("medium", "holder_concentration", "The top-10 holders control more than half of the supply (may include pools and exchanges).", [t10.id, L.get("threshold.top10_concentration").id]))
        if not flags:
            flags.append(Flag("info", "no_rule_triggered", "No rule in this method was triggered. This is not a safety guarantee.", []))

        status = "complete" if len(done) >= len(planned) else "partial"
        step("write_memo", "done", f"{len(L.items())} evidence items, {len(checks)} checks, {len(flags)} flags")
        return finish(status, None, mint)


def build_agent(profile: Profile, key: SecretStr | None, *, ledger_path=None, budget: int = 12, cg_transport=None,
                rpc_transport=None, rpc_url: str | None = None, sleep=time.sleep) -> DueDiligenceAgent:
    from nexus_solscan.httpclient import urllib_transport
    from nexus_solscan.solana_rpc import DEFAULT_RPC_URL
    b = RequestBudget(budget, ledger_path)
    if profile.live:
        if key is None:
            raise ValueError("live profile needs a key")
        cg = CoinGeckoClient(key, b, transport=cg_transport or urllib_transport, max_retries=1, sleep=sleep)
        rpc = SolanaRpcClient(rpc_url or DEFAULT_RPC_URL, transport=rpc_transport or urllib_transport, max_retries=1, sleep=sleep)
    else:
        from .synthetic import synthetic_cg_transport, synthetic_rpc_transport
        cg = CoinGeckoClient(SecretStr("offline-synthetic-placeholder"), b, transport=cg_transport or synthetic_cg_transport(), min_interval=0, sleep=lambda s: None)
        rpc = SolanaRpcClient("https://offline.invalid/synthetic", transport=rpc_transport or synthetic_rpc_transport(), min_interval=0, sleep=lambda s: None)
    return DueDiligenceAgent(profile, cg, rpc)
