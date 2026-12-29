"""Song sources: where songs come from besides an upload.

Uploads, plus links (links.py, yt-dlp): paste a link and the server
downloads the audio, then treats it exactly like an upload. A future source implements SongSource and is added to SOURCES; the library then offers its
search results and stores what `fetch` writes exactly like an upload (same hashing, dedupe and analysis).
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Protocol


@dataclass
class Candidate:
    source: str          # SongSource.name
    ref: str             # the source's own id or URL
    title: str
    artist: str = ""
    duration_sec: float | None = None
    note: str = ""       # e.g. "official audio", "live", "remix"


class SongSource(Protocol):
    name: str            # short id, e.g. "example"
    label: str           # what people see, e.g. "Example"

    def search(self, query: str, limit: int = 10) -> list[Candidate]: ...

    def fetch(self, candidate: Candidate, dest_dir: Path) -> Path:
        """Write one audio file into dest_dir and return its path. The library hashes, dedupes and analyses it."""
        ...


SOURCES: list[SongSource] = []


def listing() -> list[dict]:
    return [{"name": "link", "label": "Link (YouTube, Instagram, SoundCloud, Facebook, X and more)"}] + \
        [{"name": s.name, "label": s.label} for s in SOURCES]
