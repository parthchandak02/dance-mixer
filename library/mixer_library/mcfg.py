"""Settings the connector's OAuth module (oauth.py, shared with Music sync) reads."""
import os
import secrets
from pathlib import Path

BASE_URL = os.environ.get("MIXER_BASE_URL", "http://127.0.0.1:8811").rstrip("/")
MCP_URL = f"{BASE_URL}/mcp"
SECURE_COOKIES = BASE_URL.startswith("https://")
# The site password. Tokens depend on it, so changing it signs every connected app out.
PASSWORD = os.environ.get("MIXER_PASSWORD", "")


def secret_key() -> bytes:
    from .app import DATA
    p = Path(DATA) / "secret.key"
    if not p.exists():
        p.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(secrets.token_hex(32))
    return p.read_text().strip().encode()
