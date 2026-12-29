"""Mixer library: songs (uploads, links, dedupe, analysis queue), Claude's mixes, and the Claude connector.

Runs on 127.0.0.1 behind the editor server (server/server.mjs), which signs people in and passes /v2/api, /mcp and
/oauth here. guard.py turns away everything else.
Config by environment:
  MIXER_DATA           data folder (tracks/, library.db)              default: <repo>/data/library
  MIXER_OPENMIXING_PY  Python that has openmixing installed          default: none (analysis and rendering say so)
  MIXER_PASSWORD       the site password, the same as the editor server's
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time
from contextlib import asynccontextmanager, closing
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response

from pydantic import BaseModel

from . import guard, intro, links, mixes, odb, oauth, sources

REPO = Path(__file__).resolve().parents[2]
DATA = Path(os.environ.get("MIXER_DATA", REPO / "data" / "library"))
TRACKS = DATA / "tracks"
DB = DATA / "library.db"
RENDERS = DATA / "renders"
ART = DATA / "art"           # 320 px square cover art per song: <id[:16]>.jpg (embedded art or the link's thumbnail)
OM_PY = os.environ.get("MIXER_OPENMIXING_PY", "")
STATIC = Path(__file__).parent / "static"

# What people can upload. iOS Safari greys out files for accept="audio/*" in some cases, so the page
# lists extensions; the server checks both the extension and that ffprobe finds an audio stream.
EXTS = {".mp3", ".m4a", ".wav", ".flac", ".aac"}
MAX_BYTES = 200 * 1024 * 1024
ANALYSIS_TIMEOUT = 15 * 60
STEMS_TIMEOUT = 40 * 60
STEM_NAMES = ("vocals", "drums", "bass", "other")

SCHEMA = """
create table if not exists tracks(
  id text primary key,            -- sha256 of the file bytes
  file text not null,             -- name inside tracks/
  orig_name text not null,
  title text not null,
  artist text not null default '',
  ext text not null,
  size integer not null,
  duration_sec real,
  bpm real, key text, camelot text, energy integer, lufs real, first_downbeat_sec real,
  status text not null default 'queued',   -- queued | analysing | ready | failed
  error text,
  added_at real not null,
  analysed_at real
);
create table if not exists jobs(
  id integer primary key autoincrement,
  kind text not null,             -- analyse (later: stems, render)
  track_id text not null,
  status text not null default 'queued',   -- queued | running | done | failed
  error text,
  created_at real not null, started_at real, finished_at real
);
"""


def db() -> sqlite3.Connection:
    c = sqlite3.connect(DB, timeout=30)
    c.row_factory = sqlite3.Row
    c.execute("pragma journal_mode=wal")
    return c


def init() -> None:
    TRACKS.mkdir(parents=True, exist_ok=True)
    RENDERS.mkdir(parents=True, exist_ok=True)
    ART.mkdir(parents=True, exist_ok=True)
    with closing(db()) as c, c:
        c.executescript(SCHEMA)
        mixes.init(c)
        odb.init(c)
        # Soft delete: a removed song keeps its files and row (mixes may use it) but leaves the lists.
        if "deleted_at" not in {r[1] for r in c.execute("pragma table_info(tracks)")}:
            c.execute("alter table tracks add column deleted_at real")
        # A restart mid-analysis leaves rows "running": queue them again.
        c.execute("update jobs set status='queued', started_at=null where status='running'")
        c.execute("update tracks set status='queued' where status='analysing'")


def probe(path: Path) -> dict:
    """ffprobe the file: must have an audio stream. Returns duration and title/artist tags."""
    p = subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format", str(path)],
                       capture_output=True, text=True, timeout=60)
    if p.returncode != 0:
        raise ValueError("not an audio file we can read")
    info = json.loads(p.stdout or "{}")
    if not any(s.get("codec_type") == "audio" for s in info.get("streams", [])):
        raise ValueError("no audio in this file")
    fmt = info.get("format", {})
    tags = {k.lower(): v for k, v in (fmt.get("tags") or {}).items()}
    dur = float(fmt["duration"]) if fmt.get("duration") else None
    return {"duration_sec": dur, "title": tags.get("title", "").strip(), "artist": tags.get("artist", "").strip()}


def row(r: sqlite3.Row) -> dict:
    d = dict(r)
    d["audio_url"] = f"/api/tracks/{d['id']}/audio"
    d["art_url"] = f"/api/tracks/{d['id']}/art" if (ART / f"{d['id'][:16]}.jpg").exists() else None
    return d


def make_art(src: Path, tid: str) -> bool:
    """Square cover from a picture, or from the picture embedded in an audio file. Quietly does nothing without one."""
    out = ART / f"{tid[:16]}.jpg"
    try:
        p = subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-an", "-frames:v", "1", "-vf",
                            "scale=320:320:force_original_aspect_ratio=increase,crop=320:320", "-q:v", "4", str(out)],
                           capture_output=True, timeout=60)
    except subprocess.TimeoutExpired:
        return False
    if p.returncode != 0 or not out.exists() or out.stat().st_size < 500:
        out.unlink(missing_ok=True)
        return False
    return True


# ---------------------------------------------------------------- analysis worker

_wake = threading.Event()
_link_wake = threading.Event()   # downloads have their own lane: a 3-minute stem split must not hold up a link
_stop = threading.Event()


def run_job(job: sqlite3.Row) -> None:
    payload = json.loads(job["payload"]) if job["payload"] else {}
    if job["kind"] == "build":
        return mixes.handle_build(job, payload)
    if job["kind"] == "render":
        return mixes.handle_render(job, payload)
    if job["kind"] == "stems":
        return run_stems(job)
    if job["kind"] == "link":
        return run_link(job, payload)
    with closing(db()) as c:
        t = c.execute("select * from tracks where id=?", (job["track_id"],)).fetchone()
    if t is None:
        raise RuntimeError("track is gone")
    if not OM_PY:
        raise RuntimeError(mixes.NO_OPENMIXING)
    p = subprocess.run([OM_PY, "-I", str(Path(__file__).with_name("analyze_one.py")), str(TRACKS), t["file"]],
                       capture_output=True, text=True, timeout=ANALYSIS_TIMEOUT, cwd=str(TRACKS))
    if p.returncode != 0:
        raise RuntimeError((p.stderr.strip().splitlines() or ["analysis failed"])[-1][:300])
    s = json.loads(p.stdout.strip().splitlines()[-1])
    with closing(db()) as c, c:
        c.execute("""update tracks set status='ready', error=null, bpm=?, key=?, camelot=?, energy=?, lufs=?, om_id=?,
                     first_downbeat_sec=?, duration_sec=coalesce(?, duration_sec), analysed_at=? where id=?""",
                  (s["bpm"], s["key"], s["camelot"], s["energy"], s["lufs"], s["om_id"], s["first_downbeat_sec"],
                   s["duration_sec"], time.time(), t["id"]))
        if t["stems"] in ("none", "failed"):   # split into vocals / drums / bass / other in the background
            c.execute("update tracks set stems='queued' where id=?", (t["id"],))
            enqueue(c, t["id"], "stems")


def run_link(job: sqlite3.Row, payload: dict) -> None:
    work = DATA / "links" / str(job["id"])
    try:
        f, info = links.fetch(payload["url"], work)
        h, size = hashlib.sha256(), 0
        with open(f, "rb") as fh:
            while chunk := fh.read(1 << 20):
                h.update(chunk)
                size += len(chunk)
        title = info.get("track") or info.get("title") or ""
        artist = info.get("artist") or info.get("uploader") or ""
        out = ingest(f, f"{title or f.stem}{f.suffix}", h.hexdigest(), size, title, artist,
                     info.get("webpage_url") or payload["url"], info.get("thumb"))
    finally:
        shutil.rmtree(work, ignore_errors=True)
    with closing(db()) as c, c:
        c.execute("update jobs set track_id=?, payload=? where id=?",
                  (out["track"]["id"], json.dumps({**payload, "duplicate": out["duplicate"],
                                                   "site": info.get("extractor_key")}), job["id"]))


def run_stems(job: sqlite3.Row) -> None:
    with closing(db()) as c:
        t = c.execute("select * from tracks where id=?", (job["track_id"],)).fetchone()
    if t is None:
        raise RuntimeError("track is gone")
    try:
        out = mixes.run_om({"op": "stems", "track": t["file"]}, STEMS_TIMEOUT)
    except Exception:
        with closing(db()) as c, c:
            c.execute("update tracks set stems='failed' where id=?", (t["id"],))
        raise
    q = (out.get("separated") or [{}])[0].get("quality")
    with closing(db()) as c, c:
        c.execute("update tracks set stems='ready', stems_quality=? where id=?", (json.dumps(q), t["id"]))


def worker(links_lane: bool = False) -> None:
    wake = _link_wake if links_lane else _wake
    lane = "kind = 'link'" if links_lane else "kind != 'link'"
    while not _stop.is_set():
        with closing(db()) as c, c:
            # Stem splits take minutes each: mixes and new songs always go first.
            job = c.execute(f"""select * from jobs where status='queued' and {lane}
                               order by case kind when 'stems' then 1 else 0 end, id limit 1""").fetchone()
            if job:
                c.execute("update jobs set status='running', started_at=? where id=?", (time.time(), job["id"]))
                if job["kind"] == "analyse":
                    c.execute("update tracks set status='analysing' where id=?", (job["track_id"],))
                if job["kind"] == "stems":
                    c.execute("update tracks set stems='splitting' where id=?", (job["track_id"],))
        if not job:
            wake.wait(5)
            wake.clear()
            continue
        try:
            run_job(job)
            status, err = "done", None
        except Exception as e:  # one bad file must never stop the queue
            status, err = "failed", str(e)[:1500] or e.__class__.__name__
            if job["kind"] == "analyse":
                with closing(db()) as c, c:
                    c.execute("update tracks set status='failed', error=? where id=?", (err, job["track_id"]))
            elif job["kind"] == "build":
                with closing(db()) as c, c:
                    p = json.loads(job["payload"])
                    mixes.log(c, "server", p["mix_id"], "error", f"Could not build the mix: {err}")
        with closing(db()) as c, c:
            c.execute("update jobs set status=?, error=?, finished_at=? where id=?", (status, err, time.time(), job["id"]))


def enqueue(c: sqlite3.Connection, track_id: str, kind: str = "analyse", payload: dict | None = None) -> None:
    c.execute("insert into jobs(kind, track_id, payload, created_at) values(?,?,?,?)",
              (kind, track_id, json.dumps(payload) if payload else None, time.time()))
    _wake.set()


# ---------------------------------------------------------------- app

@asynccontextmanager
async def lifespan(app: FastAPI):
    init()
    th = None
    if os.environ.get("MIXER_WORKER", "1") == "1":
        th = threading.Thread(target=worker, name="analysis", daemon=True)
        th.start()
        threading.Thread(target=worker, args=(True,), name="links", daemon=True).start()
    from . import mcp_server
    async with mcp_server.running():
        yield
    _stop.set()
    _wake.set()
    _link_wake.set()


app = FastAPI(title="mixer library", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def api_prefix(request: Request, call_next):
    # The editor server owns /api on the shared address, so its pages call this library at /v2/api/...
    if request.scope["path"].startswith("/v2/api/"):
        request.scope["path"] = request.scope["path"][3:]
        request.scope["raw_path"] = request.scope["path"].encode()
    resp = await call_next(request)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    return resp


@app.post("/api/upload")
async def upload(file: UploadFile):
    name = Path(file.filename or "song").name
    ext = Path(name).suffix.lower()
    if ext not in EXTS:
        raise HTTPException(415, f"{ext or 'This file type'} is not supported. Use MP3, M4A, WAV, FLAC or AAC.")
    h, size = hashlib.sha256(), 0
    with tempfile.NamedTemporaryFile(dir=DATA, suffix=ext, delete=False) as tmp:
        tmp_path = Path(tmp.name)
        try:
            while chunk := await file.read(1 << 20):
                size += len(chunk)
                if size > MAX_BYTES:
                    raise HTTPException(413, "File is over 200 MB.")
                h.update(chunk)
                tmp.write(chunk)
        except BaseException:
            tmp_path.unlink(missing_ok=True)
            raise
    try:
        return ingest(tmp_path, name, h.hexdigest(), size)
    except ValueError as e:
        raise HTTPException(422, f"{name}: {e}")


def ingest(tmp_path: Path, name: str, sha: str, size: int, title: str = "", artist: str = "",
           source_url: str | None = None, thumb: Path | None = None) -> dict:
    """Store one audio file in the library (dedupe by content hash) and queue its analysis."""
    ext = tmp_path.suffix.lower()
    with closing(db()) as c:
        existing = c.execute("select * from tracks where id=?", (sha,)).fetchone()
    if existing:
        tmp_path.unlink(missing_ok=True)
        if existing["deleted_at"] is not None:   # adding a removed song again brings it back
            with closing(db()) as c, c:
                c.execute("update tracks set deleted_at=null where id=?", (sha,))
                existing = c.execute("select * from tracks where id=?", (sha,)).fetchone()
            return {"track": row(existing), "duplicate": False}
        return {"track": row(existing), "duplicate": True}
    try:
        meta = probe(tmp_path)
    except (ValueError, subprocess.TimeoutExpired) as e:
        tmp_path.unlink(missing_ok=True)
        raise ValueError(str(e))
    stored = f"{sha[:16]}{ext}"
    shutil.move(tmp_path, TRACKS / stored)
    os.chmod(TRACKS / stored, 0o640)
    if not make_art(TRACKS / stored, sha) and thumb:
        make_art(thumb, sha)
    title = (title or meta["title"] or Path(name).stem)[:120]   # a link's own title beats file tags (often an id)
    with closing(db()) as c, c:
        c.execute("""insert into tracks(id, file, orig_name, title, artist, ext, size, duration_sec, added_at, source_url)
                     values(?,?,?,?,?,?,?,?,?,?)""",
                  (sha, stored, name, title, artist or meta["artist"], ext, size, meta["duration_sec"], time.time(),
                   source_url))
        enqueue(c, sha)
        r = c.execute("select * from tracks where id=?", (sha,)).fetchone()
    return {"track": row(r), "duplicate": False}


@app.get("/api/tracks")
def list_tracks():
    with closing(db()) as c:
        rows = c.execute("select * from tracks where deleted_at is null order by added_at desc").fetchall()
        q = c.execute("select count(*) from jobs where status in ('queued','running')").fetchone()[0]
    return {"tracks": [row(r) for r in rows], "queue": q}


@app.get("/api/tracks/{tid}")
def get_track(tid: str):
    with closing(db()) as c:
        r = c.execute("select * from tracks where id=?", (tid,)).fetchone()
    if not r:
        raise HTTPException(404, "No such song.")
    return row(r)


@app.delete("/api/tracks/{tid}")
def delete_track(tid: str):
    """Soft delete: hide the song from every list; its files stay so restore (and mixes that use it) keep working."""
    with closing(db()) as c, c:
        if not c.execute("select 1 from tracks where id=?", (tid,)).fetchone():
            raise HTTPException(404, "No such song.")
        c.execute("update tracks set deleted_at=coalesce(deleted_at, ?) where id=?", (time.time(), tid))
    return {"ok": True}


@app.post("/api/tracks/{tid}/restore")
def restore_track(tid: str):
    with closing(db()) as c, c:
        if not c.execute("select 1 from tracks where id=?", (tid,)).fetchone():
            raise HTTPException(404, "No such song.")
        c.execute("update tracks set deleted_at=null where id=?", (tid,))
        r = c.execute("select * from tracks where id=?", (tid,)).fetchone()
    return {"ok": True, "track": row(r)}


@app.post("/api/tracks/{tid}/reanalyse")
def reanalyse(tid: str):
    with closing(db()) as c, c:
        if not c.execute("select 1 from tracks where id=?", (tid,)).fetchone():
            raise HTTPException(404, "No such song.")
        c.execute("update tracks set status='queued', error=null where id=?", (tid,))
        enqueue(c, tid)
    return {"queued": True}


@app.get("/api/tracks/{tid}/audio")
def audio(tid: str):
    with closing(db()) as c:
        r = c.execute("select file, ext from tracks where id=?", (tid,)).fetchone()
    if not r:
        raise HTTPException(404, "No such song.")
    types = {".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".flac": "audio/flac", ".aac": "audio/aac"}
    return FileResponse(TRACKS / r["file"], media_type=types.get(r["ext"], "application/octet-stream"),
                        headers={"Cache-Control": "private, max-age=31536000, immutable"})


@app.get("/api/tracks/{tid}/art")
def track_art(tid: str):
    f = ART / f"{tid[:16]}.jpg"
    if len(tid) < 16 or not all(ch in "0123456789abcdef" for ch in tid) or not f.exists():
        raise HTTPException(404, "No cover for this song.")
    return FileResponse(f, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})


@app.post("/api/tracks/{tid}/stems")
def split_stems(tid: str):
    with closing(db()) as c, c:
        t = c.execute("select * from tracks where id=?", (tid,)).fetchone()
        if not t:
            raise HTTPException(404, "No such song.")
        if t["stems"] in ("queued", "splitting"):
            return {"stems": t["stems"]}
        c.execute("update tracks set stems='queued' where id=?", (tid,))
        enqueue(c, tid, "stems")
    return {"stems": "queued"}


@app.get("/api/tracks/{tid}/stem/{name}")
def stem_audio(tid: str, name: str):
    if name not in STEM_NAMES:
        raise HTTPException(404, "Stems are vocals, drums, bass and other.")
    with closing(db()) as c:
        t = c.execute("select om_id, stems from tracks where id=?", (tid,)).fetchone()
    if not t or t["stems"] != "ready" or not t["om_id"]:
        raise HTTPException(404, "This song has no stems yet.")
    return FileResponse(TRACKS / ".openmixing" / "stems" / t["om_id"] / f"{name}.flac", media_type="audio/flac",
                        headers={"Cache-Control": "private, max-age=31536000, immutable"})


class LinkIn(BaseModel):
    url: str


def add_link(url: str) -> dict:
    try:
        url = links.check_url(url)
    except ValueError as e:
        raise HTTPException(422, str(e))
    with closing(db()) as c, c:
        cur = c.execute("insert into jobs(kind, track_id, payload, created_at) values('link','',?,?)",
                        (json.dumps({"url": url}), time.time()))
        jid = cur.lastrowid
    _link_wake.set()
    return {"job": jid, "status": "queued"}


@app.post("/api/links")
def post_link(body: LinkIn):
    return add_link(body.url)


def link_jobs(limit: int = 20, job_id: int | None = None) -> list[dict]:
    with closing(db()) as c:
        q = "select * from jobs where kind='link'" + (" and id=?" if job_id else "") + " order by id desc limit ?"
        rows = c.execute(q, ((job_id,) if job_id else ()) + (limit,)).fetchall()
        out = []
        for r in rows:
            p = json.loads(r["payload"] or "{}")
            t = c.execute("select * from tracks where id=?", (r["track_id"],)).fetchone() if r["track_id"] else None
            out.append({"job": r["id"], "url": p.get("url"), "status": r["status"], "error": r["error"],
                        "duplicate": p.get("duplicate", False), "site": p.get("site"),
                        "track": row(t) if t else None, "created_at": r["created_at"]})
    return out


@app.get("/api/links")
def get_links(limit: int = 20):
    return {"links": link_jobs(min(limit, 100))}


@app.get("/api/jobs")
def jobs(limit: int = 50):
    with closing(db()) as c:
        rows = c.execute("select * from jobs order by id desc limit ?", (min(limit, 500),)).fetchall()
    return {"jobs": [dict(r) for r in rows]}


@app.get("/api/sources")
def list_sources():
    return {"sources": sources.listing(), "note": "Songs come in by upload. Download sources are a future plug-in."}


@app.get("/oauth/consent.css")
def consent_css():
    # Served under /oauth/ so it travels the same route as the consent page.
    css = (STATIC / "library.css").read_text() + "\n" + (STATIC / "consent.css").read_text()
    return Response(css, media_type="text/css", headers={"Cache-Control": "public, max-age=3600"})


@app.get("/healthz")
def health():
    return JSONResponse({"ok": True})


app.include_router(mixes.router)
app.include_router(intro.router)
app.include_router(oauth.router)


def _mount_mcp():
    from starlette.routing import Route
    from . import mcp_server
    app.router.routes.append(Route("/mcp", endpoint=oauth.BearerGuard(mcp_server.Endpoint()), methods=["GET", "POST", "DELETE"]))


_mount_mcp()

# Added last, so it runs first: nothing reaches a handler without passing it.
app.add_middleware(guard.Guard)
