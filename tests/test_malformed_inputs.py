"""C8 M1 review, D1/D2: malformed upstream values are treated as missing/unparseable, never crash or hang.

Mirrors the "malformed inputs" block in web/tests/unit/core.test.ts. The shared golden cases
(malformed_shapes, malformed_keys, malformed_fee_bounds) check Python<->TypeScript parity end to end;
these tests pin the exact boundaries. All data is SYNTHETIC; no network.
"""
import copy
import json
import time
from pathlib import Path

import pytest

from nexus_solscan.engine_v2 import UnparseableFeeConfig, compute_profile, num, to_int, transfer_fee, ts

GOLDEN = Path(__file__).resolve().parents[1] / "web" / "tests" / "golden"
U64_MAX = 2**64 - 1


def fee_mint(decimals=6, **fee):
    cfg = {"epoch": 900, "maximumFee": 5000, "transferFeeBasisPoints": 100, **fee}
    return {"decimals": decimals, "extensions": [{"extension": "transferFeeConfig",
                                                  "state": {"newerTransferFee": cfg, "olderTransferFee": cfg}}]}


@pytest.mark.parametrize("mint", [
    fee_mint(decimals=-1), fee_mint(decimals=-3), fee_mint(decimals=256), fee_mint(decimals="9" * 40),
    fee_mint(decimals=10**25), fee_mint(decimals=[6]), fee_mint(maximumFee=-1), fee_mint(transferFeeBasisPoints=-1),
    fee_mint(transferFeeBasisPoints=10_001), fee_mint(epoch=-1), fee_mint(maximumFee="1e3"),
])
def test_out_of_range_fee_fields_are_unparseable_and_fast(mint):
    t0 = time.monotonic()
    with pytest.raises(UnparseableFeeConfig):
        transfer_fee(mint, 1000)
    assert time.monotonic() - t0 < 1.0  # huge decimals used to make 10 ** dec effectively unbounded


def test_boundary_fee_values_are_still_accepted():
    # M1.5 B1 (WS3): a full-width u64 fee cap is accepted only as exact decimal TEXT. Under M1 the JSON number was
    # accepted here too; it is now rejected (Python would read it exactly, JavaScript rounded), see the WS3 tests below.
    f = transfer_fee(fee_mint(decimals=6, maximumFee=str(U64_MAX), transferFeeBasisPoints=10_000), 1000)
    assert f["bps"] == 10_000 and f["max_fee_tokens"] == pytest.approx(U64_MAX / 1e6)
    with pytest.raises(UnparseableFeeConfig):
        transfer_fee(fee_mint(decimals=6, maximumFee=U64_MAX, transferFeeBasisPoints=10_000), 1000)
    assert transfer_fee(fee_mint(decimals=0), 1000)["max_fee_tokens"] == 5000
    assert transfer_fee(fee_mint(decimals=255), 1000)["max_fee_tokens"] == pytest.approx(5000 / 10**255)
    assert transfer_fee(fee_mint(decimals=None), 1000)["max_fee_tokens"] == 5000  # missing decimals -> 0 (unchanged rule)


def test_num_and_to_int_are_type_strict():
    assert [num(x) for x in ([1], {}, True, 10**400, "0x10", "1_000", " 5", "NaN", "Infinity", "")] == [None] * 10
    assert [num(x) for x in ("1e3", "1.", ".5", "-2.5", 7, 2.0)] == [1000.0, 1.0, 0.5, -2.5, 7.0, 2.0]
    assert [to_int(x) for x in (2.5, [5], "9" * 21, " 5", "+5", True, None, float("nan"))] == [None] * 8
    assert [to_int(x) for x in (2.0, "-0", "007", U64_MAX, str(U64_MAX))] == [2, 0, 7, U64_MAX, U64_MAX]


# A1 (C8 M1 audit): a trailing newline must be rejected by all three validators, exactly as in engine.ts.
# Before the fix Python accepted the first three ("$" matches before a final "\n"; float()/int() strip it).
TRAILING_NEWLINE_CASES = [
    (num, "5\n"),
    (num, "1e3\n"),
    (to_int, "5\n"),
    (to_int, "18446744073709551615\n"),
    (ts, "2026-12-01T11:30:00Z\n"),
]


@pytest.mark.parametrize("fn,value", TRAILING_NEWLINE_CASES, ids=lambda v: repr(v) if isinstance(v, str) else v.__name__)
def test_trailing_newline_is_rejected_like_typescript(fn, value):
    assert fn(value) is None
    assert fn(value.rstrip("\n")) is not None  # the same value without the newline is valid


def test_timestamps_require_iso_8601_with_timezone_and_a_real_date():
    assert ts("2026-12-01T11:30:00Z") == ts("2026-12-01T11:30:00+00:00") == ts("2026-12-01T11:30:00.000Z")
    for bad in ("2026-02-30T00:00:00Z", "2026-12-01T11:30:00", "-5", "0000-01-01T00:00:00Z", "2026-12-01T24:00:00Z", 5, ["x"]):
        assert ts(bad) is None, bad


def test_profile_with_unparseable_fee_caps_confidence_and_marks_fee_unavailable():
    g = json.loads((GOLDEN / "malformed_fee_bounds.json").read_text())
    p = compute_profile(copy.deepcopy(g["bundle"]))
    assert p["metrics"]["transfer_fee"]["status"] == "unavailable"
    assert p["exit_door"]["scenarios"]["baseline"]["confidence"] == "low"
    valid = copy.deepcopy(g["bundle"])
    valid["rpc"]["mint"]["decimals"] = 6  # same bundle with valid decimals: the cap is what lowers confidence
    assert compute_profile(valid)["exit_door"]["scenarios"]["baseline"]["confidence"] == "high"


def test_non_string_and_prototype_named_keys_never_crash_or_match_inherited_members():
    g = json.loads((GOLDEN / "malformed_keys.json").read_text())
    p = compute_profile(copy.deepcopy(g["bundle"]))
    by_addr = {x["address"]: x for x in p["pools"]}
    assert all(isinstance(a, str) for a in by_addr)                      # list-address pool skipped
    assert [x["hard_quote"] for x in p["pools"] if x["counter_symbol"] is None] == [False]  # quote id "constructor"
    assert {x["identity"] for x in p["pools"]} >= {"unsupported-program", "not-checked"}    # "hasOwnProperty"/list program
    assert p["metrics"]["transfer_fee"]["inputs"]["risk_extensions"] == ["permanentDelegate"]


# --------------------------------------------------------------------------------------------------- M1.5 WS3
# B1 numeric parsers in the Python engine. The limit cases are shared with web/tests/unit/ws3.numbers.test.ts
# (tests/fixtures/b1_cases.json) and include every JSON-representable case of the WS1 TypeScript parser tests in
# web/tests/unit/core.test.ts. All data is SYNTHETIC; no network.
import math  # noqa: E402
import unicodedata  # noqa: E402

from nexus_solscan import engine_v2  # noqa: E402

B1 = json.loads((Path(__file__).resolve().parent / "fixtures" / "b1_cases.json").read_text(encoding="utf-8"))


def _b1(name):
    fn = getattr(engine_v2, name, None)
    assert fn is not None, f"engine_v2.{name} is missing (M1.5 B1)"
    return fn


def test_b1_constants_are_defined_once_with_the_exact_limits():
    assert (engine_v2.U64_MAX, engine_v2.SAFE_INT_MAX) == (18_446_744_073_709_551_615, 9_007_199_254_740_991)
    assert (engine_v2.U8_MAX, engine_v2.MAX_FEE_BPS) == (255, 10_000)


@pytest.mark.parametrize("value,expected", B1["parse_u64_str"], ids=repr)
def test_parse_u64_str_shared_cases(value, expected):
    got = _b1("parse_u64_str")(value)
    assert got == (None if expected is None else int(expected))
    assert got is None or type(got) is int


@pytest.mark.parametrize("value,lo,hi,expected", B1["parse_safe_int"], ids=repr)
def test_parse_safe_int_shared_cases(value, lo, hi, expected):
    f = _b1("parse_safe_int")
    got = f(value) if lo is None else f(value, lo, hi)
    assert got == expected and (got is None or type(got) is int)


@pytest.mark.parametrize("value,expected", B1["int_field"], ids=repr)
def test_int_field_shared_cases(value, expected):
    got = _b1("int_field")(value)
    assert got == expected and (got is None or type(got) is int)


@pytest.mark.parametrize("value", [math.nan, math.inf, -math.inf, 2.0**60, -(2.0**53), 2**64 - 1, -(2**63), 10**400, False])
def test_b1_python_only_values_are_rejected(value):
    """Values JSON cannot carry (NaN, infinities), floats and ints beyond 2^53 that Python would otherwise keep exactly."""
    assert _b1("parse_safe_int")(value) is None and _b1("int_field")(value) is None and _b1("parse_u64_str")(value) is None


def _fee_bundle(case):
    d = B1["fee"]["defaults"]
    b = json.loads((GOLDEN / "cpmm_verified.json").read_text())["bundle"]
    b["rpc"]["mint"].update(program="spl-token-2022", decimals=case.get("decimals", d["decimals"]), extensions=[
        {"extension": "transferFeeConfig", "state": {"newerTransferFee": {**d["newer"], **case.get("newer", {})},
                                                    "olderTransferFee": {**d["older"], **case.get("older", {})}}}])
    b["rpc"]["epoch"] = case.get("epoch", d["epoch"])
    return b


@pytest.mark.parametrize("case", B1["fee"]["cases"], ids=lambda c: c["name"])
def test_fee_fields_follow_b1_end_to_end(case):
    m = compute_profile(_fee_bundle(case))["metrics"]["transfer_fee"]
    e = case["expect"]
    assert m["status"] == e["status"], m.get("interpretation")
    if e["status"] == "ok":
        fee = m["inputs"]["fee"]
        assert (m["value"], fee["bps"], fee["epoch_known"], fee["pending_change"], m["confidence"]) == (
            e["bps"], e["bps"], e["epoch_known"], e["pending_change"], e["confidence"])
        assert fee["max_fee_tokens"] == pytest.approx(e["max_fee_tokens"], rel=1e-12)
    else:  # M1 rule kept: an unparseable fee is unavailable and caps Exit Door confidence at low
        assert m["interpretation"] == "Unavailable: transferFeeConfig present but unparseable"


def _ints(x, at="profile"):
    if isinstance(x, bool):
        return
    if isinstance(x, int):
        yield at, x
    elif isinstance(x, dict):
        for k, v in x.items():
            yield from _ints(v, f"{at}.{k}")
    elif isinstance(x, list):
        for i, v in enumerate(x):
            yield from _ints(v, f"{at}[{i}]")


def _malformed_numbers():
    from golden.build_golden import cases
    return compute_profile(copy.deepcopy(cases()["malformed_numbers"]))


def test_malformed_numbers_display_integers_are_safe_integers_or_null():
    p = _malformed_numbers()
    unsafe = [(at, v) for at, v in _ints(p) if abs(v) > 2**53 - 1]
    assert unsafe == []                                                   # I5: no integer outside the safe range in the output
    assert p["metrics"]["mint_authority"]["inputs"]["slot"] is None       # 2^53 + 1 as a JSON number
    assert p["metrics"]["freeze_authority"]["inputs"]["slot"] is None
    onchain = next(x["onchain"] for x in p["pools"] if x["onchain"])
    assert (onchain["slot"], onchain["token_decimals"]) == (476414805, 6)  # digit text becomes an integer
    assert type(onchain["slot"]) is int and type(onchain["token_decimals"]) is int
    ver = p["metrics"]["top10_holder_share"]["inputs"]["verification"]
    assert [(v["rank"], v["token_accounts"]) for v in ver] == [(1, None), (None, None), (4, 3)]


def test_malformed_numbers_fee_uses_exact_u64_text_and_rejects_unsafe_numbers():
    m = _malformed_numbers()["metrics"]["transfer_fee"]
    fee = m["inputs"]["fee"]
    assert (m["status"], fee["bps"], fee["epoch_known"], fee["pending_change"], m["confidence"]) == ("ok", 250, False, True, "medium")
    assert fee["max_fee_tokens"] == pytest.approx(U64_MAX / 1e6, rel=1e-12)


# N7: the timestamp pattern accepts ASCII digits only (Python's \d also matches other Unicode digits). ts() already
# returned None for these because datetime.fromisoformat rejects them; the pattern itself must now reject them too.
@pytest.mark.parametrize("iso", ["２０２６-12-01T11:30:00Z", "2026-12-01T11:30:00.१२३Z", "2026-12-01T11:30:00+0٥:30", "2026-12-0١T11:30:00Z"])
def test_n7_timestamp_pattern_is_ascii_only(iso):
    assert engine_v2._ISO_RE.fullmatch(iso) is None
    assert ts(iso) is None
    assert ts("".join(str(unicodedata.digit(c)) if c.isdigit() else c for c in iso)) is not None  # the ASCII form is valid


# D-4 (found by the WS3 tests): a 100% fee (10,000 bps, valid under B1) made sale_for_marginal_drop divide by zero in
# Python (ZeroDivisionError, so compute_profile crashed); TypeScript divides to Infinity and the fee cap binds. Python
# now follows the same division rule. Mirrored in web/tests/unit/ws3.numbers.test.ts.
def test_d4_full_fee_sale_lets_the_cap_bind_like_typescript():
    net = 1000 * (1 / math.sqrt(1 - 0.1) - 1)
    assert engine_v2.sale_for_marginal_drop(0.1, 1000.0, 50.0, {"bps": 10_000, "max_fee_tokens": 5.0}, 2.0) == pytest.approx((net + 5.0) * 2.0, rel=1e-12)
    assert math.isnan(engine_v2.sale_for_marginal_drop(0.1, 0.0, 50.0, {"bps": 10_000, "max_fee_tokens": 5.0}, 2.0))  # 0 / 0, as in JavaScript
    # below 100% the formula is unchanged
    assert engine_v2.sale_for_marginal_drop(0.1, 1000.0, 50.0, {"bps": 9_999, "max_fee_tokens": 1e12}, 2.0) == pytest.approx(net / 0.0001 * 2.0, rel=1e-12)


def test_d4_full_fee_profile_computes_and_caps_the_fee():
    case = {"newer": {"transferFeeBasisPoints": 10_000}}
    p = compute_profile(_fee_bundle(case))
    assert p["metrics"]["transfer_fee"]["value"] == 10_000 and p["exit_door"]["status"] == "ok"
    depth = p["exit_door"]["scenarios"]["baseline"]["depth_usd"]["-10%"]
    assert depth is not None and math.isfinite(depth)
