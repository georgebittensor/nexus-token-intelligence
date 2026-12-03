"""Permanent differential engine fuzzer (M1.5 WS4).

Runs the Python reference engine and the TypeScript engine on malformed variants of the SYNTHETIC golden bundles and
on the regression corpus (tests/fuzz/corpus/engine). Zero tolerance: any crash, hang (per-case time limit) or
Python<->TS output difference fails the run. Offline only: no network, no credentials, no repository writes (scratch
files go to a temporary directory).

    python tests/fuzz/engine_fuzz.py --smoke        # CI smoke: fixed seed, 300 cases + the whole corpus
    python tests/fuzz/engine_fuzz.py --full         # milestone gate: 3 fixed seeds (9,600 cases) + 1 recorded random seed + corpus
    python tests/fuzz/engine_fuzz.py --corpus       # corpus replay only
    python tests/fuzz/engine_fuzz.py --cases N --seed S [--no-corpus]

Parity rule (as in tests/golden): numbers equal within 1e-9 relative, other leaves equal, "interpretation" ignored.
Corpus entries may be marked {"known": "<workstream>: <reason>"}: they must still FAIL (an unexpected pass fails the run,
so the marker is removed when the fix lands).
"""
import argparse
import copy
import json
import math
import os
import random
import re
import select
import subprocess
import sys
import tempfile
import time
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
GOLDEN = sorted((ROOT / "web/tests/golden").glob("*.json"))
CORPUS = HERE / "corpus" / "engine"
SMOKE_SEED, FULL_SEEDS, FULL_CASES_PER_SEED, RANDOM_SEED_CASES = 20261202, (20261202, 20261203, 20261204), 3200, 500
PER_CASE_S = 3.0

U64_MAX = 2**64 - 1
BAD = [
    # M1 sweep (number coercion, truthiness, lenient dates, trailing newlines, prototype names)
    "5\n", "1e3\n", "18446744073709551615\n", "2026-12-01T11:30:00Z\n", "2026-02-30T00:00:00Z", "2026-12-01T11:30:00", "-5",
    "0000-01-01T00:00:00Z", "0x10", "1_000", " 5", "1.", None, True, False, 0, -1, -6, 7, 1.5, -2.5, 2.0, 10**25, 10**400,
    -(10**30), "", "x", "1e3", "NaN", "Infinity", "-Infinity", "1e400", "-1e400", "9" * 40, "constructor", "__proto__",
    "toString", "hasOwnProperty", "valueOf", [], [1], ["x"], ["5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1"], [None, 2], {},
    {"a": 1}, {"ui": "1"},
    # WS4 additions (approved plan, section F): safe-integer and u64 limits as numbers and text; signs and padding;
    # decimals and basis-point bounds
    2**53 - 1, 2**53, 2**53 + 1, U64_MAX, 2**64, str(2**53 - 1), str(2**53), str(2**53 + 1), str(U64_MAX), str(2**64),
    "18446744073709551616", "+5", "007", 255, 256, 10_000, 10_001,
]

# Paths that feed parsing (targeted in addition to random paths). '*' = list index, '@' = dict key.
TARGETS = [
    ("cg", "pools", "data", "data", "*", "attributes", "address"),
    ("cg", "pools", "data", "data", "*", "attributes", "reserve_in_usd"),
    ("cg", "pools", "data", "data", "*", "relationships", "base_token", "data", "id"),
    ("cg", "pools", "data", "data", "*", "relationships", "quote_token", "data", "id"),
    ("cg", "pools", "data", "data", "*", "relationships", "dex", "data", "id"),
    ("cg", "pools", "data", "included", "*", "id"),
    ("cg", "pools_multi", "data", "data", "*", "attributes", "address"),
    ("cg", "top_holders", "data", "data", "attributes", "holders", "*", "address"),
    ("cg", "top_holders", "data", "data", "attributes", "holders", "*", "rank"),
    ("cg", "top_holders", "data", "data", "attributes", "holders", "*", "percentage"),
    ("cg", "ohlcv_day", "data", "data", "attributes", "ohlcv_list", "*", 0),
    ("cg", "ohlcv_day", "data", "data", "attributes", "ohlcv_list", "*", 4),
    ("cg", "token", "data", "data", "attributes", "fdv_usd"),
    ("rpc", "pools", "@", "owner_program"),
    ("rpc", "pools", "@", "validation", "counter_mint"),
    ("rpc", "pools", "@", "validation", "status"),
    ("rpc", "pools", "@", "validation", "token_amount", "raw"),
    ("rpc", "pools", "@", "validation", "token_amount", "decimals"),
    ("rpc", "holder_owner_programs", "@"),
    ("rpc", "holders", "@", "amount_ui"),
    ("rpc", "holders", "@", "token_accounts"),
    ("rpc", "mint", "decimals"),
    ("rpc", "mint", "supply_raw"),
    ("rpc", "mint", "extensions", "*", "extension"),
    ("rpc", "mint", "extensions", "*", "state", "newerTransferFee", "maximumFee"),
    ("rpc", "mint", "extensions", "*", "state", "newerTransferFee", "transferFeeBasisPoints"),
    ("rpc", "mint", "extensions", "*", "state", "newerTransferFee", "epoch"),
    ("rpc", "mint", "extensions", "*", "state", "olderTransferFee", "maximumFee"),
    ("rpc", "mint", "extensions", "*", "state", "olderTransferFee", "transferFeeBasisPoints"),
    ("rpc", "epoch",),
    ("mint",),
]
SKIP_TOP = {"assembled_at"}  # mutating the report time only shifts ages


def load_bases():
    return [(g.stem, json.loads(g.read_text(encoding="utf-8"))["bundle"]) for g in GOLDEN]


def all_paths(x, pre=()):
    yield pre
    if isinstance(x, dict):
        for k, v in x.items():
            if not pre and k in SKIP_TOP:
                continue
            yield from all_paths(v, pre + (k,))
    elif isinstance(x, list):
        for i, v in enumerate(x):
            yield from all_paths(v, pre + (i,))


def set_path(b, path, val):
    cur = b
    for k in path[:-1]:
        cur = cur[k]
    cur[path[-1]] = val


def resolve_target(b, tpl, rnd):
    cur, out = b, []
    for i, k in enumerate(tpl):
        last = i == len(tpl) - 1
        if k == "*":
            if not isinstance(cur, list) or not cur:
                return None
            k = rnd.randrange(len(cur))
        elif k == "@":
            if not isinstance(cur, dict) or not cur:
                return None
            k = rnd.choice(list(cur))
        elif isinstance(k, int):
            if not isinstance(cur, list) or k >= len(cur):
                return None
        elif not isinstance(cur, dict) or (k not in cur and not last):
            return None
        out.append(k)
        if not last:
            cur = cur[k]
    return tuple(out)


def mutate(rnd, bases):
    name, base = rnd.choice(bases)
    b = copy.deepcopy(base)
    muts = []
    for _ in range(rnd.choice([1, 1, 2, 3])):
        if rnd.random() < 0.6:
            p = resolve_target(b, rnd.choice(TARGETS), rnd)
        else:
            paths = [p for p in all_paths(b) if p]
            p = rnd.choice(paths) if paths else None
        if not p:
            continue
        v = copy.deepcopy(rnd.choice(BAD))
        try:
            set_path(b, p, v)
        except (KeyError, IndexError, TypeError):
            continue
        muts.append((list(p), v if not (isinstance(v, int) and abs(v) > 10**20) else f"<int {len(str(abs(v)))} digits>"))
    if rnd.random() < 0.15:  # a prototype-named key in a keyed RPC map
        tgt = rnd.choice(["holders", "holder_owner_programs", "pools"])
        if isinstance(b.get("rpc"), dict) and isinstance(b["rpc"].get(tgt), dict):
            k = rnd.choice(["constructor", "__proto__", "toString"])
            b["rpc"][tgt][k] = rnd.choice([{"token_accounts": 1, "amount_ui": "1"}, "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo"])
            muts.append((["rpc", tgt, k], "<added>"))
    return name, b, muts


def corpus_cases(bases):
    """Corpus entries: {"id", "origin", "note", "base": <golden stem>, "set": [[path, value], ...], "known"?: str}."""
    by_name = dict(bases)
    out = []
    for f in sorted(CORPUS.glob("*.json")):
        e = json.loads(f.read_text(encoding="utf-8"))
        b = copy.deepcopy(by_name[e["base"]])
        for path, val in e["set"]:
            set_path(b, tuple(path), val)
        out.append((e, b))
    return out


def isnum(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def compare(a, b, at, diffs):
    if isnum(a) and isnum(b):
        if abs(a - b) > 1e-9 * max(1, abs(a), abs(b)):
            diffs.append(f"{at}: ts={a} py={b}")
        return
    if isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            diffs.append(f"{at}: length ts={len(a)} py={len(b)}")
            return
        for i, (x, y) in enumerate(zip(a, b)):
            compare(x, y, f"{at}[{i}]", diffs)
        return
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            if k != "interpretation":
                compare(a.get(k), b.get(k), f"{at}.{k}", diffs)
        return
    if a != b:
        diffs.append(f"{at}: ts={json.dumps(a)[:80]} py={json.dumps(b)[:80]}")


def run_python(inp, n):
    """Python engine in a memory-capped child; a case exceeding PER_CASE_S (or a dead worker) is recorded as a HANG."""
    out, i = [None] * n, 0
    while i < n:
        p = subprocess.Popen([sys.executable, "-I", str(HERE / "py_worker.py"), str(inp), str(i)],
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        while i < n:
            r, _, _ = select.select([p.stdout], [], [], PER_CASE_S)
            line = p.stdout.readline() if r else ""
            if not line:
                p.kill()
                p.wait()
                out[i] = {"crash": f"HANG/limit: no result within {PER_CASE_S}s or worker died (exit {p.returncode})"}
                i += 1
                break
            res = json.loads(line)
            out[res.pop("i")] = res
            i += 1
        else:
            p.wait()
    return out


def run_ts(inp, out, n):
    """TypeScript engine in a Node child with a heap cap and a batch time limit (PER_CASE_S per case, at least 30 s)."""
    try:
        subprocess.run(["node", "--max-old-space-size=1024", str(HERE / "run_ts.mts"), str(inp), str(out)], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=max(30.0, PER_CASE_S * n))
    except subprocess.TimeoutExpired:
        return [{"crash": "HANG/limit: TypeScript batch exceeded its time limit"}] * n
    except subprocess.CalledProcessError as e:
        return [{"crash": f"TypeScript runner failed (exit {e.returncode})"}] * n
    res = [json.loads(line) for line in out.read_text(encoding="utf-8").splitlines() if line]
    return res if len(res) == n else [{"crash": "TypeScript runner returned a wrong number of results"}] * n


def evaluate(bundles, tmp, tag):
    inp, out = Path(tmp) / f"{tag}.jsonl", Path(tmp) / f"{tag}.ts.jsonl"
    inp.write_text("".join(json.dumps(b) + "\n" for b in bundles), encoding="utf-8")
    py, ts = run_python(inp, len(bundles)), run_ts(inp, out, len(bundles))
    results = []
    for p, t in zip(py, ts):
        problems = []
        if "crash" in p:
            problems.append("PY " + p["crash"])
        if "crash" in t:
            problems.append("TS " + t["crash"])
        if "ok" in p and "ok" in t:
            diffs = []
            compare(t["ok"], p["ok"], "profile", diffs)
            if diffs:
                problems.append("DIV " + re.sub(r"\[\d+\]", "[]", diffs[0].split(":")[0]) + " | " + diffs[0])
        results.append(problems)
    return results


def fuzz_batch(n, seed, bases, tmp):
    rnd = random.Random(seed)
    cases = [mutate(rnd, bases) for _ in range(n)]
    res = evaluate([b for _, b, _ in cases], tmp, f"seed{seed}")
    kinds, examples = Counter(), defaultdict(list)
    for (name, _, muts), probs in zip(cases, res):
        for pr in probs:
            key = pr.split(" | ")[0]
            kinds[key] += 1
            examples[key].append((name, muts, pr.split(" | ")[-1]))
    return kinds, examples


def replay_corpus(bases, tmp):
    entries = corpus_cases(bases)
    res = evaluate([b for _, b in entries], tmp, "corpus")
    failures = []
    for (e, _), probs in zip(entries, res):
        if e.get("known") and not probs:
            failures.append(f"{e['id']}: UNEXPECTED PASS (marked known: {e['known']}); remove the marker")
        elif probs and not e.get("known"):
            failures.append(f"{e['id']}: {probs[0]}")
    known = sum(1 for e, _ in entries if e.get("known"))
    return len(entries), known, failures


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--smoke", action="store_true")
    mode.add_argument("--full", action="store_true")
    mode.add_argument("--corpus", action="store_true")
    ap.add_argument("--cases", type=int, default=300)
    ap.add_argument("--seed", type=int, default=SMOKE_SEED)
    ap.add_argument("--random-seed", type=int, default=None, help="full mode: the extra random seed (default: generated and printed)")
    ap.add_argument("--no-corpus", action="store_true")
    a = ap.parse_args()

    bases = load_bases()
    if a.full:
        rs = a.random_seed if a.random_seed is not None else int.from_bytes(os.urandom(4), "big")
        batches = [(FULL_CASES_PER_SEED, s) for s in FULL_SEEDS] + [(RANDOM_SEED_CASES, rs)]
        print(f"full suite: fixed seeds {list(FULL_SEEDS)} x {FULL_CASES_PER_SEED} cases + recorded random seed {rs} x {RANDOM_SEED_CASES}")
    elif a.corpus:
        batches = []
    else:
        batches = [(a.cases if not a.smoke else 300, a.seed if not a.smoke else SMOKE_SEED)]
    started, bad = time.time(), 0
    with tempfile.TemporaryDirectory(prefix="nexus-fuzz-") as tmp:
        total = 0
        for n, seed in batches:
            kinds, examples = fuzz_batch(n, seed, bases, tmp)
            total += n
            found = sum(kinds.values())
            bad += found
            print(f"seed {seed}: {n} cases, {found} findings")
            for k, v in kinds.most_common():
                print(f"  {v:5d}  {k}\n         e.g. {json.dumps(examples[k][0], default=str)[:400]}")
        if not a.no_corpus:
            n_c, known, failures = replay_corpus(bases, tmp)
            bad += len(failures)
            print(f"corpus: {n_c} entries ({known} marked known), {len(failures)} failures")
            for f in failures:
                print(f"  {f}")
        print(f"total fuzz cases: {total}; elapsed {time.time() - started:.1f}s; result: {'FAIL' if bad else 'PASS'}")
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main())
