"""The committed golden vectors must equal what the Python v0.2 reference engine produces now."""
import json

from golden.build_golden import OUT, build


def test_golden_vectors_are_current():
    fresh = build(write=False)
    assert fresh, "no golden cases"
    for name, v in fresh.items():
        f = OUT / f"{name}.json"
        assert f.exists(), f"missing golden vector {name}; run tests/golden/build_golden.py"
        stored = json.loads(f.read_text())
        assert stored["expected"] == json.loads(json.dumps(v["expected"])), f"golden vector {name} is stale"
