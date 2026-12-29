"""Add a song from a link (YouTube, Instagram, SoundCloud, Facebook, X and ~1,800 other sites) with yt-dlp.

No account or cookies are ever used. MIXER_YTDLP names the yt-dlp to run; keep it up to date, because sites change
often. YouTube often answers a server with "confirm you're not a bot": that is reported plainly and the person uploads
the file instead. Only add songs you have the right to use.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

YTDLP = os.environ.get("MIXER_YTDLP", "yt-dlp")
TIMEOUT = 10 * 60
MAX_MINUTES = 20
KEEP = {".mp3", ".m4a", ".wav", ".flac", ".aac"}

URL = re.compile(r"^https?://[^\s/$.?#][^\s]*$", re.I)


def check_url(url: str) -> str:
    url = (url or "").strip()
    if not URL.match(url) or len(url) > 2000:
        raise ValueError("Paste a full link starting with https://")
    return url


NAMES = {"youtu": "YouTube", "instagram": "Instagram", "soundcloud": "SoundCloud", "facebook": "Facebook",
         "fb.watch": "Facebook", "twitter": "X", "x.com": "X", "tiktok": "TikTok", "bandcamp": "Bandcamp",
         "mixcloud": "Mixcloud", "vimeo": "Vimeo", "dailymotion": "Dailymotion", "audiomack": "Audiomack"}


def site_name(url: str) -> str:
    host = re.sub(r"^https?://", "", url.lower()).split("/")[0]
    return next((v for k, v in NAMES.items() if k in host), "This site")


def friendly(stderr: str, url: str) -> str:
    err = next((l for l in reversed(stderr.splitlines()) if "ERROR" in l), stderr.strip().splitlines()[-1:] or [""])
    err = err if isinstance(err, str) else (err[0] if err else "")
    low = err.lower()
    site = site_name(url)
    if "audio codec" in low or "no audio" in low or "requested format is not available" in low:
        return "This post has no sound."
    if "not a bot" in low or "ip address is blocked" in low or "too many requests" in low or "429" in low:
        return f"{site} blocked this link."
    if "vpn or a proxy" in low or "geo restrict" in low or "not available in your country" in low:
        return f"{site} doesn't allow this one from the server's country."
    if "failed to parse json" in low or "unable to extract" in low:
        return f"{site} changed something; updating yt-dlp usually fixes this."
    if "logged-in" in low or "login" in low or "log in" in low or "sign in" in low or "cookies" in low:
        return f"{site} wants a signed-in account."
    if "unsupported url" in low:
        return "This site isn't supported."
    if "private" in low:
        return "This one is private."
    if "unavailable" in low or "not available" in low or "404" in low:
        return "This link has nothing to download (removed or not available)."
    if "does not pass filter" in low:
        return f"Over {MAX_MINUTES} minutes: too long for a song."
    if "larger than max-filesize" in low:
        return "Over 200 MB."
    return (re.sub(r"^ERROR:\s*", "", err) or "Download failed.")[:300]


def fetch(url: str, dest: Path) -> tuple[Path, dict]:
    """Download the best audio of one link into dest. Returns (file, info). Raises RuntimeError with a plain message."""
    dest.mkdir(parents=True, exist_ok=True)
    p = subprocess.run(
        [YTDLP, "--no-config", "--no-playlist", "--no-progress", "--no-warnings",
         "--no-cookies-from-browser", "--no-mtime", "--max-filesize", "200M",
         "--retries", "3", "--extractor-retries", "3", "--retry-sleep", "exp=1:8",
         "--match-filter", f"duration <? {MAX_MINUTES * 60}",
         "-f", "bestaudio/best", "-x", "--audio-format", "best",
         "--write-thumbnail", "--convert-thumbnails", "jpg",
         "-o", str(dest / "%(id).80s.%(ext)s"),
         "--print", "after_move:%(.{filepath,title,track,artist,uploader,webpage_url,extractor_key,duration})j",
         "--", url],
        capture_output=True, text=True, timeout=TIMEOUT, cwd=str(dest))
    lines = [l for l in p.stdout.splitlines() if l.startswith("{")]
    if p.returncode != 0 or not lines:
        both = f"{p.stdout}\n{p.stderr}"
        if "does not pass filter" in both or (p.returncode == 0 and not lines):   # skipped by the length limit
            raise RuntimeError(f"Over {MAX_MINUTES} minutes: too long for a song.")
        raise RuntimeError(friendly(p.stderr or p.stdout or "", url))
    info = json.loads(lines[-1])
    f = Path(info["filepath"])
    thumbs = [t for t in dest.iterdir() if t.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp")]
    info["thumb"] = thumbs[0] if thumbs else None
    if f.suffix.lower() not in KEEP:   # opus / webm / ogg: decode once to lossless FLAC for analysis and stems
        out = f.with_suffix(".flac")
        q = subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(f), "-vn", "-c:a", "flac", str(out)],
                           capture_output=True, text=True, timeout=300)
        if q.returncode != 0:
            raise RuntimeError("Downloaded, but could not convert the audio.")
        f.unlink(missing_ok=True)
        f = out
    return f, info
