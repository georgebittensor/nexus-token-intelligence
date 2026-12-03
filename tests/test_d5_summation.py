"""M1.5 D-5: one deterministic, correctly rounded summation algorithm in both engines.

Python's sum() (compensated since CPython 3.12) and TypeScript's left-to-right addition rounded differently under extreme
cancellation, so the engines disagreed (fuzz random seed 1845958007). Both engines now use exact_sum / exactSum
(Shewchuk's exact partials with a final round-half-even step, the algorithm of math.fsum). The cases in
tests/fixtures/d5_sum_cases.json are shared with web/tests/unit/d5.summation.test.ts; the expected sums are math.fsum.
All data is SYNTHETIC. The two fuzz tests run the WS4 differential fuzzer unchanged (Python and Node, offline).
"""
import copy
import json
import math
import random
import struct
import subprocess
import sys
from pathlib import Path

import pytest

from nexus_solscan import engine_v2
from nexus_solscan.engine_v2 import compute_profile

ROOT = Path(__file__).resolve().parents[1]
CASES = json.loads((ROOT / "tests" / "fixtures" / "d5_sum_cases.json").read_text(encoding="utf-8"))["cases"]
D5_CORPUS = ROOT / "tests" / "fuzz" / "corpus_d5" / "engine"
DEC = {"NaN": math.nan, "Infinity": math.inf, "-Infinity": -math.inf}


def dec(v):
    return DEC[v] if isinstance(v, str) else float(v)


def bits(v):
    return struct.pack(">d", v).hex()


def exact_sum():
    fn = getattr(engine_v2, "exact_sum", None)
    assert fn is not None, "engine_v2.exact_sum is missing (M1.5 D-5)"
    return fn


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["name"])
def test_exact_sum_shared_cases_bit_for_bit(case):
    got = exact_sum()([dec(x) for x in case["terms"]])
    want = dec(case["sum"])
    assert (math.isnan(got) and math.isnan(want)) or bits(float(got)) == bits(want), (got, want)


def test_exact_sum_is_independent_of_term_order():
    rnd = random.Random(1845958007)
    for case in CASES:
        xs = [dec(x) for x in case["terms"]]
        if not all(math.isfinite(x) for x in xs):
            continue
        want = bits(float(exact_sum()(xs)))
        for _ in range(3):
            rnd.shuffle(xs)
            assert bits(float(exact_sum()(xs))) == want, case["name"]


def test_integer_only_sums_stay_exact_integers():
    """Python-only rule: an empty or integer-only sum keeps sum()'s exact int (JSON 0, not 0.0), as before D-5."""
    assert exact_sum()([]) == 0 and type(exact_sum()([])) is int
    assert exact_sum()([0, 0]) == 0 and type(exact_sum()([0, 0])) is int
    assert exact_sum()([0, 1.5]) == 1.5 and type(exact_sum()([0, 1.5])) is float


def _d5_entry():
    return json.loads(next(D5_CORPUS.glob("*.json")).read_text(encoding="utf-8"))


def _apply(entry):
    b = copy.deepcopy(json.loads((ROOT / "web" / "tests" / "golden" / f"{entry['base']}.json").read_text())["bundle"])
    for path, val in entry["set"]:
        cur = b
        for k in path[:-1]:
            cur = cur[k]
        cur[path[-1]] = val
    return b


def test_extreme_cancellation_matches_the_correctly_rounded_sum():
    e = _d5_entry()
    p = compute_profile(_apply(e))
    for path, want in e["expect"].items():
        got = p
        for k in path.split("."):
            got = got[k]
        assert bits(float(got)) == bits(want), (path, got, want)
    pools = p["exit_door"]["pools_used"]   # the oracle, independent of the engine's summation
    assert p["exit_door"]["scenarios"]["baseline"]["Y_usd"] == math.fsum(x["exit_usd"] for x in pools)


def _fuzzer():
    sys.path.insert(0, str(ROOT / "tests" / "fuzz"))
    try:
        import engine_fuzz
    finally:
        sys.path.pop(0)
    return engine_fuzz


def test_fuzz_random_seed_1845958007_has_no_engine_difference():
    """The seed that found D-5, replayed through the unchanged WS4 differential fuzzer (both engines, 500 cases)."""
    r = subprocess.run([sys.executable, "-I", str(ROOT / "tests" / "fuzz" / "engine_fuzz.py"), "--cases", "500",
                        "--seed", "1845958007", "--no-corpus"], capture_output=True, text=True, timeout=300)
    assert r.returncode == 0, r.stdout[-1500:] + r.stderr[-500:]
    assert "seed 1845958007: 500 cases, 0 findings" in r.stdout


def test_d5_corpus_replays_without_difference(tmp_path, monkeypatch):
    """The dedicated D-5 corpus (tests/fuzz/corpus_d5, separate from the closed WS4 corpus) through the WS4 replay."""
    fz = _fuzzer()
    monkeypatch.setattr(fz, "CORPUS", D5_CORPUS)
    n, known, failures = fz.replay_corpus(fz.load_bases(), tmp_path)
    assert (n, known, failures) == (1, 0, [])
