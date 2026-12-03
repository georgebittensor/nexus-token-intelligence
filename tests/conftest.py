"""Shared fixtures. All tests here are offline: network is replaced by fakes.

Synthetic fixtures are clearly synthetic (round numbers, fake addresses built
from valid base58) and are never presented as real market data.
"""

from __future__ import annotations

import json

import pytest

from nexus_solscan.credentials import SecretStr
from nexus_solscan.httpclient import RawResponse

FAKE_KEY = "CG-TEST-not-a-real-key-0123456789"

# SYNTHETIC addresses: base58(sha256("nexus-solscan-synthetic-<name>")). Valid 32-byte keys that do
# not correspond to any known wallet/pool. Real *program ids* and the SOL/USDC mints are public
# infrastructure constants and are used deliberately because classification logic depends on them.
MINT = "Db9nfL9jn693nQYyfFLowxUUwgguPAUQdTrRBtAYqX4t"
POOL_A = "3SKuciWcKCoTAUY5U1LZzRx5SJiVTCfQ2hnwFzqVk6ow"
POOL_B = "8VYw9qi5DeWgZyKxhHZJqDcunBmRvp1vLgu8QExNP2BE"
WALLET_1 = "FAujDKYnzbuCfWLKaUzCWckbsjPcUQEgTV1PLascTnuU"
OTHER_MINT = "3jrqXJEYE2T5eCEKKGDEvwFYJDMiMBSBtF9qhSWCsbG6"
SOFT_POOL = "DxMxYuHscjViKioeawB98RsvdmHMCrWbcefvgHLgLfJg"
SOL = "So11111111111111111111111111111111111111112"
USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"


class FakeTransport:
    """Scripted transport: a list of RawResponse or Exception, consumed in order."""

    def __init__(self, script):
        self.script = list(script)
        self.calls = []

    def __call__(self, method, url, headers, body, timeout):
        self.calls.append({"method": method, "url": url, "headers": dict(headers), "body": body, "timeout": timeout})
        item = self.script.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def jresp(status=200, payload=None, headers=None):
    return RawResponse(status, headers or {}, json.dumps(payload if payload is not None else {}).encode())


@pytest.fixture
def key():
    return SecretStr(FAKE_KEY)


@pytest.fixture
def no_sleep():
    sleeps = []
    return sleeps, sleeps.append
