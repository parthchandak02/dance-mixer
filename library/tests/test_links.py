"""Add-from-link: URL checks, plain error messages, and a full link job with a stand-in yt-dlp (no network)."""
import json
import stat
import sys

import pytest

from mixer_library import links
from test_library import client  # noqa: F401  (fixture)

FAKE = r'''#!/bin/sh
url=""; out=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift;; --) url="$2"; shift;; esac; shift; done
case "$url" in *bot*) echo "ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies" >&2; exit 1;; esac
f=$(echo "$out" | sed 's/%(id).80s/vid/; s/%(ext)s/opus/')
ffmpeg -v error -f lavfi -i sine=frequency=520:duration=3 -c:a libopus -y "$f" || exit 1
printf '{"filepath": "%s", "title": "Test Song", "track": null, "artist": null, "uploader": "Some Channel", "webpage_url": "%s", "extractor_key": "Fake", "duration": 3}\n' "$f" "$url"
'''


@pytest.fixture
def fake_ytdlp(tmp_path, monkeypatch):
    p = tmp_path / "yt-dlp"
    p.write_text(FAKE)
    p.chmod(p.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setattr(links, "YTDLP", str(p))
    return p


def test_check_url():
    assert links.check_url(" https://youtu.be/abc ") == "https://youtu.be/abc"
    for bad in ("", "youtube.com/watch?v=1", "ftp://x/y", "javascript:alert(1)"):
        with pytest.raises(ValueError):
            links.check_url(bad)


def test_site_names_and_more_errors():
    assert links.site_name("https://m.youtube.com/watch?v=1") == "YouTube"
    assert links.site_name("https://x.com/a/status/1") == "X"
    assert links.site_name("https://example.org/a") == "This site"
    assert "TikTok blocked" in links.friendly("ERROR: [TikTok] 1: Your IP address is blocked from accessing this post", "https://www.tiktok.com/@a/video/1")
    assert "country" in links.friendly("ERROR: [dailymotion] x: ... You might want to use a VPN or a proxy server", "https://dailymotion.com/video/x")
    assert "updating yt-dlp" in links.friendly("ERROR: [audiomack] a: Failed to parse JSON", "http://audiomack.com/song/a/b")


def test_friendly_errors():
    yt = "https://www.youtube.com/watch?v=1"
    assert "blocked this link" in links.friendly("ERROR: [youtube] 1: Sign in to confirm you’re not a bot.", yt)
    assert "signed-in account" in links.friendly("ERROR: [vimeo] 1: The web client only works when logged-in.", "https://vimeo.com/1")
    assert "no sound" in links.friendly("Postprocessing: WARNING: unable to obtain file audio codec with ffprobe", "https://instagram.com/p/1")
    assert "isn't supported" in links.friendly("ERROR: Unsupported URL: https://x.y", "https://x.y")


def test_link_job_end_to_end(client, fake_ytdlp):  # noqa: F811
    assert client.post("/api/links", json={"url": "not a link"}).status_code == 422
    jid = client.post("/api/links", json={"url": "https://example.com/watch?v=1"}).json()["job"]
    job = client.mod.db().execute("select * from jobs where id=?", (jid,)).fetchone()
    client.mod.run_job(job)
    with client.mod.db() as c:
        c.execute("update jobs set status='done' where id=?", (jid,))
    l = client.get("/api/links").json()["links"][0]
    assert l["status"] == "done" and l["site"] == "Fake" and l["duplicate"] is False
    t = l["track"]
    assert t["title"] == "Test Song" and t["artist"] == "Some Channel" and t["ext"] == ".flac"
    assert t["source_url"] == "https://example.com/watch?v=1" and t["status"] == "queued"
    assert not (client.mod.DATA / "links" / str(jid)).exists()     # work folder cleaned
    # same audio again: no second copy
    jid2 = client.post("/api/links", json={"url": "https://example.com/watch?v=2"}).json()["job"]
    client.mod.run_job(client.mod.db().execute("select * from jobs where id=?", (jid2,)).fetchone())
    assert len(client.get("/api/tracks").json()["tracks"]) == 1


def test_link_job_blocked(client, fake_ytdlp):  # noqa: F811
    jid = client.post("/api/links", json={"url": "https://www.youtube.com/watch?v=bot"}).json()["job"]
    with pytest.raises(RuntimeError, match="blocked this link"):
        client.mod.run_job(client.mod.db().execute("select * from jobs where id=?", (jid,)).fetchone())
    assert not (client.mod.DATA / "links" / str(jid)).exists()
