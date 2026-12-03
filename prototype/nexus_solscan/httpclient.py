"""Minimal HTTP transport (standard library only), injectable for tests."""

from __future__ import annotations

import json
import socket
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Callable, Protocol

USER_AGENT = "nexus-solscan-prototype/0.1 (+open-source research prototype)"


class TransportError(RuntimeError):
    """Network-level failure (DNS, connection reset, timeout...)."""


@dataclass
class RawResponse:
    status: int
    headers: dict
    body: bytes

    def json(self):
        if not self.body:
            return None
        try:
            return json.loads(self.body)
        except (ValueError, UnicodeDecodeError):
            return None


class Transport(Protocol):
    def __call__(self, method: str, url: str, headers: dict, body: bytes | None, timeout: float) -> RawResponse: ...


def urllib_transport(method: str, url: str, headers: dict, body: bytes | None, timeout: float) -> RawResponse:
    req = urllib.request.Request(url, data=body, method=method, headers={"User-Agent": USER_AGENT, **headers})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return RawResponse(resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read())
    except urllib.error.HTTPError as exc:  # non-2xx still carries a body
        try:
            payload = exc.read()
        except Exception:  # pragma: no cover
            payload = b""
        return RawResponse(exc.code, {k.lower(): v for k, v in (exc.headers or {}).items()}, payload)
    except (urllib.error.URLError, socket.timeout, TimeoutError, ConnectionError) as exc:
        # str(exc) never includes request headers, so no credential can leak here
        raise TransportError(f"{type(exc).__name__}: {getattr(exc, 'reason', exc)}") from None


TransportFn = Callable[[str, str, dict, "bytes | None", float], RawResponse]
