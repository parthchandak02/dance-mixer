import importlib
import os
import subprocess
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

SONG = Path(os.environ.get("TEST_SONG", ""))   # a real song, to test analysis with OpenMixing


def tone(path: Path, seconds=3):
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}", "-y", str(path)], check=True)
    return path


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MIXER_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("MIXER_WORKER", os.environ.get("TEST_WORKER", "0"))
    import mixer_library.app as appmod
    appmod = importlib.reload(appmod)
    with TestClient(appmod.app, base_url="http://localhost", client=("127.0.0.1", 5000)) as c:
        c.mod = appmod
        yield c


def up(c, path, name=None):
    with open(path, "rb") as f:
        return c.post("/api/upload", files={"file": (name or path.name, f, "application/octet-stream")})


def test_upload_dedupe_and_list(client, tmp_path):
    a = tone(tmp_path / "a.mp3")
    r = up(client, a)
    assert r.status_code == 200 and r.json()["duplicate"] is False
    t = r.json()["track"]
    assert t["title"] == "a" and t["status"] == "queued" and t["duration_sec"] > 2
    r2 = up(client, a, "renamed copy.mp3")
    assert r2.json()["duplicate"] is True and r2.json()["track"]["id"] == t["id"]
    lst = client.get("/api/tracks").json()
    assert len(lst["tracks"]) == 1 and lst["queue"] == 1
    assert client.get("/api/jobs").json()["jobs"][0]["track_id"] == t["id"]


def test_formats_accepted(client, tmp_path):
    for ext in (".m4a", ".wav", ".flac", ".aac"):
        p = tmp_path / f"s{ext}"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"sine=frequency={300+len(ext)*50}:duration=2", "-y", str(p)], check=True)
        r = up(client, p)
        assert r.status_code == 200, (ext, r.text)


def test_rejects(client, tmp_path):
    bad = tmp_path / "notes.txt"; bad.write_text("hi")
    assert up(client, bad).status_code == 415
    fake = tmp_path / "fake.mp3"; fake.write_bytes(b"not audio at all" * 100)
    assert up(client, fake).status_code == 422
    assert client.get("/api/tracks").json()["tracks"] == []
    # nothing left behind in the data folder
    assert [p.name for p in client.mod.DATA.iterdir() if p.is_file() and p.suffix in (".mp3", ".txt")] == []


def test_audio_range_and_headers(client, tmp_path):
    t = up(client, tone(tmp_path / "b.mp3")).json()["track"]
    r = client.get(t["audio_url"], headers={"Range": "bytes=0-99"})
    assert r.status_code == 206 and len(r.content) == 100 and r.headers["content-type"] == "audio/mpeg"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert client.get("/api/tracks/nope/audio").status_code == 404


def test_path_tricks(client, tmp_path):
    t = tone(tmp_path / "c.mp3")
    r = up(client, t, "../../etc/evil.mp3")
    assert r.status_code == 200
    stored = r.json()["track"]["file"]
    assert "/" not in stored and (client.mod.TRACKS / stored).exists()


def test_sources_stub(client):
    assert [s["name"] for s in client.get("/api/sources").json()["sources"]] == ["link"]


@pytest.mark.skipif(not SONG.is_file(), reason="set TEST_SONG to an audio file")
def test_real_analysis(tmp_path, monkeypatch):
    monkeypatch.setenv("MIXER_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("MIXER_WORKER", "1")
    import mixer_library.app as appmod
    appmod = importlib.reload(appmod)
    with TestClient(appmod.app, base_url="http://localhost", client=("127.0.0.1", 5000)) as c:
        tid = up(c, SONG).json()["track"]["id"]
        for _ in range(240):
            t = c.get(f"/api/tracks/{tid}").json()
            if t["status"] in ("ready", "failed"):
                break
            time.sleep(1)
        assert t["status"] == "ready", t
        assert 40 < t["bpm"] < 220 and t["camelot"]


def test_stems_queue_and_endpoints(client, tmp_path):
    t = up(client, tone(tmp_path / "s.mp3")).json()["track"]
    assert t["stems"] == "none"
    assert client.get(f"/api/tracks/{t['id']}/stem/vocals").status_code == 404
    assert client.get(f"/api/tracks/{t['id']}/stem/../../x").status_code == 404
    assert client.post(f"/api/tracks/{t['id']}/stems").json() == {"stems": "queued"}
    assert client.post(f"/api/tracks/{t['id']}/stems").json() == {"stems": "queued"}   # no second job
    jobs = [j["kind"] for j in client.get("/api/jobs").json()["jobs"]]
    assert jobs.count("stems") == 1 and "analyse" in jobs
    assert client.post("/api/tracks/nope/stems").status_code == 404


def test_cover_art(client, tmp_path):
    plain = up(client, tone(tmp_path / "plain.mp3")).json()["track"]
    assert plain["art_url"] is None
    assert client.get(f"/api/tracks/{plain['id']}/art").status_code == 404
    pic = tmp_path / "c.png"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=orange:s=600x400", "-frames:v", "1", "-y", str(pic)], check=True)
    song = tmp_path / "withart.mp3"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=330:duration=3", "-i", str(pic),
                    "-map", "0:a", "-map", "1:v", "-c:v", "png", "-disposition:v", "attached_pic", "-y", str(song)], check=True)
    t = up(client, song).json()["track"]
    assert t["art_url"] == f"/api/tracks/{t['id']}/art"
    r = client.get(t["art_url"])
    assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg"
    assert client.get("/api/tracks/../../etc/art").status_code == 404
