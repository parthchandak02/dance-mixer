"""Who may talk to the library at all.

With MIXER_PASSWORD set, only the editor server: it knows the same password and sends a key made from it. Without a
password, only this computer: a direct loopback request for a loopback name, never one that came through a proxy or
tunnel. server/server.mjs applies the same rules at the front door."""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import os

KEY_HEADER = b"x-mixer-key"
PROXY_HEADERS = {b"forwarded", b"x-forwarded-for", b"x-forwarded-host", b"x-forwarded-proto", b"x-real-ip", b"via",
                 b"cf-connecting-ip", b"cf-ray", b"true-client-ip"}
LOCAL_NAMES = {"localhost", "127.0.0.1", "[::1]"}


def library_key(password: str) -> str:
    return hmac.new(password.encode(), b"mixer-library", hashlib.sha256).hexdigest()


def _loopback(host: str) -> bool:
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def allowed(scope: dict, password: str) -> bool:
    headers: dict[bytes, bytes] = dict(scope.get("headers") or [])
    if password:
        return hmac.compare_digest(headers.get(KEY_HEADER, b""), library_key(password).encode())
    if PROXY_HEADERS & headers.keys():
        return False
    name = headers.get(b"host", b"").decode("latin-1").lower()
    name = name.rsplit(":", 1)[0] if not name.endswith("]") else name
    return _loopback((scope.get("client") or ("",))[0]) and name in LOCAL_NAMES


class Guard:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and not allowed(scope, os.environ.get("MIXER_PASSWORD", "")):
            body = json.dumps({"detail": "Open Mixer through the editor server."}).encode()
            await send({"type": "http.response.start", "status": 403, "headers": [(b"content-type", b"application/json")]})
            await send({"type": "http.response.body", "body": body})
            return
        await self.app(scope, receive, send)
