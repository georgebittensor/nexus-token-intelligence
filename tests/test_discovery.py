from nexus_solscan.discovery import exclusion_reason, select_from_band
from nexus_solscan import metrics as M

from conftest import SOL, USDC

from conftest import MINT  # synthetic address, not in the exclusion list


def test_exclusions():
    assert exclusion_reason(SOL, "SOL", "Wrapped SOL [wrapped-solana]")
    assert exclusion_reason("x", "HYPE", "HYPE [wormhole-bridged-hype]") == "bridged asset"
    assert exclusion_reason("x", "NVDAx", "NVIDIA xStock [nvidia-xstock]") == "tokenized equity"
    assert exclusion_reason("x", "MU", "Micron Technology - Backpack Securities []") == "tokenized equity"
    assert exclusion_reason("x", "USDe", "Ethena USDe []")
    assert exclusion_reason("x", "CLAUDIA", "Claudia [claudia-2]") is None


def test_select_skips_excluded_and_already_chosen():
    def pool(addr, base, quote):
        return {"attributes": {"address": addr, "name": "p"}, "relationships": {
            "base_token": {"data": {"id": f"solana_{base}"}}, "quote_token": {"data": {"id": f"solana_{quote}"}}, "dex": {"data": {"id": "d"}}}}
    resp = {"data": [pool("P1", USDC, SOL), pool("P2", "BRIDGED", SOL), pool("P3", MINT, SOL), pool("P4", "OTHER", USDC)],
            "included": [{"type": "token", "id": "solana_BRIDGED", "attributes": {"symbol": "HYPE", "name": "HYPE", "coingecko_coin_id": "wormhole-bridged-hype"}},
                         {"type": "token", "id": f"solana_{MINT}", "attributes": {"symbol": "TKN", "name": "Token", "coingecko_coin_id": "tkn"}},
                         {"type": "token", "id": "solana_OTHER", "attributes": {"symbol": "OTH", "name": "Other"}}]}
    c, inspected = select_from_band(resp, already=set())
    assert c["mint"] == MINT and inspected == 3
    c2, _ = select_from_band(resp, already={MINT})
    assert c2["mint"] == "OTHER"


def test_turnover_unavailable_for_effectively_empty_pools():
    m = M.volume_to_liquidity(27_000_000, 7e-8)
    assert m.value is None and m.status == "unavailable"
