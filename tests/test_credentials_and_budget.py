import json
import os

import pytest

from nexus_solscan.budget import BudgetExceeded, RequestBudget
from nexus_solscan.credentials import MASK, CredentialError, SecretStr, load_api_key, redact

from conftest import FAKE_KEY


def test_secret_never_renders(key):
    for rendered in (repr(key), str(key), f"{key}", "%s" % key, json.dumps({"k": str(key)})):
        assert FAKE_KEY not in rendered
        assert MASK in rendered
    assert key.reveal() == FAKE_KEY


def test_secret_not_picklable(key):
    import pickle
    with pytest.raises(TypeError):
        pickle.dumps(key)


def test_load_from_private_file(tmp_path):
    f = tmp_path / "k.key"
    f.write_text(FAKE_KEY + "\n")
    os.chmod(f, 0o600)
    assert load_api_key(f, env={}).reveal() == FAKE_KEY


def test_reject_world_readable_file(tmp_path):
    f = tmp_path / "k.key"
    f.write_text(FAKE_KEY)
    os.chmod(f, 0o644)
    with pytest.raises(CredentialError) as e:
        load_api_key(f, env={})
    assert FAKE_KEY not in str(e.value)


def test_reject_empty_and_malformed(tmp_path):
    f = tmp_path / "k.key"
    for bad in ("", "   \n", "short", "has space inside key value"):
        f.write_text(bad)
        os.chmod(f, 0o600)
        with pytest.raises(CredentialError) as e:
            load_api_key(f, env={})
        assert bad.strip() == "" or bad not in str(e.value)


def test_missing_file(tmp_path):
    with pytest.raises(CredentialError):
        load_api_key(tmp_path / "nope.key", env={})


def test_env_var_takes_precedence(tmp_path):
    assert load_api_key(env={"COINGECKO_PRO_API_KEY": FAKE_KEY}).reveal() == FAKE_KEY


def test_redact(key):
    assert redact(f"error with {FAKE_KEY} inside", key) == f"error with {MASK} inside"
    assert redact("nothing", None) == "nothing"


def test_budget_persists_and_enforces(tmp_path):
    ledger = tmp_path / "ledger.jsonl"
    b = RequestBudget(3, ledger)
    b.record("/ping", 200)
    b.record("/x", 429, attempt=1)
    b2 = RequestBudget(3, ledger)              # new process sees prior attempts
    assert b2.used == 2 and b2.remaining == 1
    b2.check()
    b2.record("/x", 200, attempt=2)
    with pytest.raises(BudgetExceeded):
        b2.check()
    assert b2.summary()["by_status"] == {"200": 2, "429": 1}
    assert FAKE_KEY not in ledger.read_text()
