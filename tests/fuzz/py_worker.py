"""Python-engine worker for the differential fuzzer (M1.5 WS4).

Evaluates cases.jsonl from index argv[2] and writes one JSON result line per case. The address space is capped at
2 GiB so a runaway computation fails instead of exhausting the machine; the driver enforces a per-case time limit.
"""
import copy
import json
import math
import resource
import sys
import traceback
from pathlib import Path

resource.setrlimit(resource.RLIMIT_AS, (2 << 30, 2 << 30))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "prototype"))
from nexus_solscan.engine_v2 import compute_profile  # noqa: E402


def jsonable(x):
    """The Python output as JavaScript would serialise it (non-finite -> null; integers beyond 2^53 as doubles)."""
    if isinstance(x, float) and not math.isfinite(x):
        return None
    if isinstance(x, int) and not isinstance(x, bool) and abs(x) > 2**53:
        try:
            v = float(x)
        except OverflowError:
            return None
        return v if math.isfinite(v) else None
    if isinstance(x, dict):
        return {str(k): jsonable(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [jsonable(v) for v in x]
    return x


lines = open(sys.argv[1], encoding="utf-8").read().splitlines()
for i in range(int(sys.argv[2]), len(lines)):
    b = json.loads(lines[i])
    try:
        r = {"ok": jsonable(json.loads(json.dumps(jsonable(compute_profile(copy.deepcopy(b))))))}
    except Exception as e:  # noqa: BLE001 - every exception is a finding
        tb = traceback.extract_tb(e.__traceback__)[-1]
        r = {"crash": f"{type(e).__name__}: {str(e)[:100]} @ line {tb.lineno}"}
    sys.stdout.write(json.dumps({"i": i, **r}) + "\n")
    sys.stdout.flush()
