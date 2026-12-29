"""Mixes: a mix has numbered versions; each version is an OpenMixing plan plus its render and notes.

Main use: a person gives songs and a description, Claude makes or revises a plan (through the connector), the server renders it,
and the Mix view shows what happened. Nothing is ever overwritten: a change makes a new version, and "current" can point
back at any earlier one (that is the undo).
"""
from __future__ import annotations

import json
import secrets
import subprocess
import time
from contextlib import closing
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

router = APIRouter()

SCHEMA = """
create table if not exists mixes(
  id text primary key, name text not null, brief text not null default '',
  current_version integer, created_at real not null, updated_at real not null
);
create table if not exists mix_versions(
  mix_id text not null, version integer not null,
  plan text not null,              -- OpenMixing plan JSON
  notes text not null default '',  -- what changed in this version, plain words
  transitions text,                -- JSON list, filled after render
  status text not null default 'queued',   -- queued | rendering | ready | failed
  error text, render_file text, render text,  -- render: metrics + clips JSON
  by text not null default 'claude', created_at real not null,
  primary key (mix_id, version)
);
create table if not exists activity(
  id integer primary key autoincrement, at real not null, actor text not null,
  mix_id text, action text not null, summary text not null, undo text
);
"""

ARCS = {"warm_up_peak_cooldown", "build", "plateau", "wave"}
RENDER_TIMEOUT = 30 * 60


def A():
    from . import app
    return app


def init(c) -> None:
    c.executescript(SCHEMA)
    cols = {r[1] for r in c.execute("pragma table_info(jobs)")}
    if "payload" not in cols:
        c.execute("alter table jobs add column payload text")
    tcols = {r[1] for r in c.execute("pragma table_info(tracks)")}
    if "om_id" not in tcols:
        c.execute("alter table tracks add column om_id text")
    if "stems" not in tcols:   # none | queued | splitting | ready | failed
        c.execute("alter table tracks add column stems text not null default 'none'")
        c.execute("alter table tracks add column stems_quality text")
    if "source_url" not in tcols:   # the link a song was downloaded from (empty for uploads)
        c.execute("alter table tracks add column source_url text")
    c.execute("update tracks set stems='queued' where stems='splitting'")
    c.execute("update jobs set status='queued' where kind='link' and status='running'")
    c.execute("update mix_versions set status='queued' where status='rendering'")


def log(c, actor: str, mix_id: str | None, action: str, summary: str, undo: dict | None = None) -> None:
    c.execute("insert into activity(at, actor, mix_id, action, summary, undo) values(?,?,?,?,?,?)",
              (time.time(), actor, mix_id, action, summary, json.dumps(undo) if undo else None))


NO_OPENMIXING = "OpenMixing isn't set up on this server yet. Install it and set MIXER_OPENMIXING_PY (see the README)."


def run_om(cmd: dict, timeout: int) -> dict:
    a = A()
    if not a.OM_PY:
        raise RuntimeError(NO_OPENMIXING)
    p = subprocess.run([a.OM_PY, "-I", str(Path(__file__).with_name("om_runner.py"))], input=json.dumps(cmd),
                       capture_output=True, text=True, timeout=timeout, cwd=str(a.TRACKS))
    lines = p.stdout.strip().splitlines()
    out = json.loads(lines[-1]) if lines else {}
    if p.returncode != 0 or "error" in out and len(out) == 1:
        # The useful line of a traceback is the last one naming an error, not the box drawing of an ExceptionGroup.
        lines = [l.strip(" |+-") for l in p.stderr.splitlines()]
        named = [l for l in lines if "Error" in l or "Exception:" in l] or [l for l in lines if l] or ["OpenMixing failed"]
        raise RuntimeError(out.get("error") or named[-1][:500])
    return out


def track_map(c) -> dict:
    """OpenMixing track id -> our track row (title, bpm, key...)."""
    out = {}
    for r in c.execute("select * from tracks"):
        d = dict(r)
        for k in (d["om_id"], d["file"], Path(d["file"]).stem):
            if k:
                out[k] = d
    return out


def clock(s: float) -> str:
    return f"{int(s // 60)}:{int(s % 60):02d}"


def key_relation(a: str | None, b: str | None) -> str:
    if not a or not b:
        return ""
    if a == b:
        return "same key"
    na, la, nb, lb = int(a[:-1]), a[-1], int(b[:-1]), b[-1]
    step = min((na - nb) % 12, (nb - na) % 12)
    if la == lb and step == 1:
        return "neighbouring keys"
    if la != lb and step == 0:
        return "relative major/minor"
    if la == lb and step == 2:
        return "keys two steps apart"
    return "keys far apart"


STYLE_WORDS = {
    "bass_swap": "Bass swap: the new song comes in without its bass, then the basses trade places on the downbeat",
    "long_blend": "Long blend: both songs play together and cross over slowly",
    "filter_fade": "Filter fade: the old song is filtered away while the new one rises",
    "echo_out": "Echo out: the old song ends on an echo and the new one starts clean",
    "drop_swap": "Drop swap: a hard cut onto the new song's downbeat",
    "loop_roll_out": "Loop roll: the old song loops shorter and shorter into the new one",
    "stem_blend": "Stem blend: vocals and instruments from the two songs are mixed separately",
}


def describe_transitions(order: list[dict] | None, render: dict, tmap: dict, given: list[dict] | None) -> list[dict]:
    """One entry per change of song: when, how, and why in plain words."""
    clips = sorted(render["clips"], key=lambda c: c["start_sec"])
    out = []
    for i in range(1, len(clips)):
        a, b = clips[i - 1], clips[i]
        ta, tb = tmap.get(a["track"], {}), tmap.get(b["track"], {})
        o = (order[i] if order and i < len(order) else {}) or {}
        tr = o.get("transition") or {}
        g = (given[i - 1] if given and i - 1 < len(given) else {}) or {}
        style = g.get("style") or tr.get("style") or "blend"
        bpm_a, bpm_b = a.get("bpm_native") or ta.get("bpm"), b.get("bpm_native") or tb.get("bpm")
        why = g.get("note")
        if not why:
            bits = [STYLE_WORDS.get(style, style.replace("_", " ").capitalize())]
            rel = key_relation(a.get("camelot") or ta.get("camelot"), b.get("camelot") or tb.get("camelot"))
            if rel:
                bits.append(f"{rel} ({a.get('camelot')} to {b.get('camelot')})")
            if bpm_a and bpm_b and abs(bpm_a - bpm_b) > 1:
                bits.append(f"tempo eases from {round(bpm_a)} to {round(bpm_b)} BPM")
            why = "; ".join(bits) + "."
        at, end = b["start_sec"], max(min(a["end_sec"], b["end_sec"]), b["start_sec"])
        out.append({"index": i, "from": ta.get("title") or a.get("label"), "to": tb.get("title") or b.get("label"),
                    "at_sec": round(at, 2), "end_sec": round(end, 2), "at": clock(at), "style": style,
                    "bars": g.get("bars") or tr.get("bars"), "note": why})
    return out


# ---------------------------------------------------------------- jobs

def handle_build(job, payload: dict) -> None:
    a = A()
    mix_id = payload["mix_id"]
    res = run_om({"op": "build", **payload["build"]}, 15 * 60)
    if res.get("infeasible"):
        raise RuntimeError(f"Could not build: {res['infeasible']}")
    with closing(a.db()) as c:
        tmap = track_map(c)
    for clip in res["plan"].get("clips", []):   # name clips after the songs, not the stored file names
        t = tmap.get(clip.get("track")) or tmap.get(clip.get("label"))
        if t:
            clip["label"] = t["title"]
    note = payload.get("notes") or "First version, built from your songs and description."
    with closing(a.db()) as c, c:
        c.execute("""insert into mix_versions(mix_id, version, plan, notes, by, created_at, render)
                     values(?,?,?,?,?,?,?)""", (mix_id, 1, json.dumps(res["plan"]), note, payload.get("by", "auto"), time.time(),
                                                json.dumps({"order": res.get("order"), "arc": res.get("arc")})))
        c.execute("update mixes set current_version=1, updated_at=? where id=?", (time.time(), mix_id))
        a.enqueue(c, f"{mix_id}:1", "render", {"mix_id": mix_id, "version": 1})


def handle_render(job, payload: dict) -> None:
    a = A()
    mix_id, v = payload["mix_id"], payload["version"]
    with closing(a.db()) as c, c:
        row = c.execute("select * from mix_versions where mix_id=? and version=?", (mix_id, v)).fetchone()
        c.execute("update mix_versions set status='rendering' where mix_id=? and version=?", (mix_id, v))
    out = a.RENDERS / f"{mix_id}-v{v}.mp3"
    try:
        res = run_om({"op": "render", "plan": json.loads(row["plan"]), "name": f"mix_{mix_id}_v{v}", "out": str(out)}, RENDER_TIMEOUT)
    except Exception as e:
        with closing(a.db()) as c, c:
            c.execute("update mix_versions set status='failed', error=? where mix_id=? and version=?", (str(e)[:2000], mix_id, v))
        raise
    prev = json.loads(row["render"]) if row["render"] else {}
    with closing(a.db()) as c, c:
        tmap = track_map(c)
        given = json.loads(row["transitions"]) if row["transitions"] else None
        trans = describe_transitions(prev.get("order"), res, tmap, given)
        c.execute("""update mix_versions set status='ready', error=null, render_file=?, render=?, transitions=?
                     where mix_id=? and version=?""",
                  (out.name, json.dumps({**prev, **res}), json.dumps(trans), mix_id, v))


# ---------------------------------------------------------------- API

class NewMix(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    brief: str = Field(default="", max_length=2000)
    track_ids: list[str] = Field(min_length=1, max_length=60)
    duration_min: float = Field(default=0, ge=0, le=180)   # 0 = use the songs' natural length
    energy_arc: str = "build"
    start_with: str | None = None


class NewVersion(BaseModel):
    plan: dict
    notes: str = Field(min_length=1, max_length=2000)
    transitions: list[dict] | None = None   # optional per-transition {style, bars, note} written by Claude


def version_row(r) -> dict:
    d = dict(r)
    for k in ("plan", "render", "transitions"):
        d[k] = json.loads(d[k]) if d.get(k) else None
    if d["render"]:
        d["render"] = {k: d["render"].get(k) for k in ("duration_sec", "metrics", "clips", "events") if k in d["render"]}
    d["audio_url"] = f"/api/mixes/{d['mix_id']}/v/{d['version']}/audio" if d["status"] == "ready" else None
    return d


def get_mix_full(c, mix_id: str) -> dict:
    m = c.execute("select * from mixes where id=?", (mix_id,)).fetchone()
    if not m:
        raise HTTPException(404, "No such mix.")
    vs = c.execute("select * from mix_versions where mix_id=? order by version", (mix_id,)).fetchall()
    return {**dict(m), "versions": [version_row(v) for v in vs]}


def create_mix(body: NewMix, actor: str) -> dict:
    a = A()
    if body.energy_arc not in ARCS:
        raise HTTPException(422, f"energy_arc must be one of {sorted(ARCS)}")
    with closing(a.db()) as c, c:
        rows = [c.execute("select * from tracks where id=? or om_id=?", (t, t)).fetchone() for t in body.track_ids]
        missing = [t for t, r in zip(body.track_ids, rows) if r is None]
        if missing:
            raise HTTPException(404, f"Unknown songs: {missing}")
        not_ready = [r["title"] for r in rows if r["status"] != "ready" or not r["om_id"]]
        if not_ready:
            raise HTTPException(409, f"Still being analysed: {not_ready}")
        files = [r["file"] for r in rows]
        dur = body.duration_min or round(sum(r["duration_sec"] or 0 for r in rows) / 60 * 0.85, 1)
        build = {"pool": files, "duration_min": dur, "energy_arc": body.energy_arc}
        if body.start_with:
            sw = c.execute("select file from tracks where id=? or om_id=?", (body.start_with, body.start_with)).fetchone()
            if sw:
                build["start_with"] = sw["file"]
        mix_id = secrets.token_urlsafe(6).replace("-", "x").replace("_", "y")
        now = time.time()
        c.execute("insert into mixes(id, name, brief, created_at, updated_at) values(?,?,?,?,?)", (mix_id, body.name, body.brief, now, now))
        log(c, actor, mix_id, "create", f"Started a mix \"{body.name}\" from {len(rows)} songs")
        a.enqueue(c, f"{mix_id}:build", "build", {"mix_id": mix_id, "build": build, "by": actor})
        return get_mix_full(c, mix_id)


def add_version(mix_id: str, body: NewVersion, actor: str) -> dict:
    a = A()
    with closing(a.db()) as c, c:
        m = c.execute("select * from mixes where id=?", (mix_id,)).fetchone()
        if not m:
            raise HTTPException(404, "No such mix.")
        v = (c.execute("select max(version) from mix_versions where mix_id=?", (mix_id,)).fetchone()[0] or 0) + 1
        prev = m["current_version"]
        # Keep each transition's type and length from the version this one revises, unless the new version says otherwise.
        base = c.execute("select transitions from mix_versions where mix_id=? and version=?", (mix_id, prev)).fetchone() if prev else None
        old = json.loads(base["transitions"]) if base and base["transitions"] else []
        given = list(body.transitions or [])
        n = max(len(old), len(given))
        merged = []
        for i in range(n):
            g = dict(given[i]) if i < len(given) and given[i] else {}
            o = old[i] if i < len(old) else {}
            g.setdefault("style", o.get("style"))
            g.setdefault("bars", o.get("bars"))
            merged.append(g)
        body.transitions = merged or None
        c.execute("""insert into mix_versions(mix_id, version, plan, notes, transitions, by, created_at)
                     values(?,?,?,?,?,?,?)""", (mix_id, v, json.dumps(body.plan), body.notes,
                                                json.dumps(body.transitions) if body.transitions else None, actor, time.time()))
        c.execute("update mixes set current_version=?, updated_at=? where id=?", (v, time.time(), mix_id))
        log(c, actor, mix_id, "version", f"v{v}: {body.notes}", {"set_current": prev})
        a.enqueue(c, f"{mix_id}:{v}", "render", {"mix_id": mix_id, "version": v})
        return version_row(c.execute("select * from mix_versions where mix_id=? and version=?", (mix_id, v)).fetchone())


def set_current(mix_id: str, version: int, actor: str) -> dict:
    a = A()
    with closing(a.db()) as c, c:
        m = c.execute("select * from mixes where id=?", (mix_id,)).fetchone()
        if not m or not c.execute("select 1 from mix_versions where mix_id=? and version=?", (mix_id, version)).fetchone():
            raise HTTPException(404, "No such mix version.")
        c.execute("update mixes set current_version=?, updated_at=? where id=?", (version, time.time(), mix_id))
        log(c, actor, mix_id, "switch", f"Went back to v{version}", {"set_current": m["current_version"]})
        return get_mix_full(c, mix_id)


@router.get("/api/mixes")
def list_mixes():
    a = A()
    with closing(a.db()) as c:
        rows = c.execute("""select m.*, v.status, v.render from mixes m left join mix_versions v
                            on v.mix_id=m.id and v.version=m.current_version order by m.updated_at desc""").fetchall()
    out = []
    for r in rows:
        d = dict(r)
        rd = json.loads(d.pop("render")) if d.get("render") else {}
        d["duration_sec"] = rd.get("duration_sec")
        out.append(d)
    return {"mixes": out}


@router.post("/api/mixes")
def post_mix(body: NewMix):
    return create_mix(body, "you")


@router.get("/api/mixes/{mix_id}")
def get_mix(mix_id: str):
    a = A()
    with closing(a.db()) as c:
        return get_mix_full(c, mix_id)


@router.post("/api/mixes/{mix_id}/versions")
def post_version(mix_id: str, body: NewVersion):
    return add_version(mix_id, body, "you")


@router.post("/api/mixes/{mix_id}/current/{version}")
def post_current(mix_id: str, version: int):
    return set_current(mix_id, version, "you")


@router.get("/api/mixes/{mix_id}/v/{version}/audio")
def mix_audio(mix_id: str, version: int):
    a = A()
    with closing(a.db()) as c:
        r = c.execute("select render_file from mix_versions where mix_id=? and version=? and status='ready'", (mix_id, version)).fetchone()
    if not r:
        raise HTTPException(404, "This version has no audio yet.")
    return FileResponse(a.RENDERS / r["render_file"], media_type="audio/mpeg",
                        headers={"Cache-Control": "private, max-age=31536000, immutable"})


@router.get("/api/mixes/{mix_id}/v/{version}/transition/{index}")
def transition_preview(mix_id: str, version: int, index: int):
    """About 25 s around one transition, cut from the full render (cached)."""
    a = A()
    with closing(a.db()) as c:
        r = c.execute("select render_file, transitions from mix_versions where mix_id=? and version=? and status='ready'",
                      (mix_id, version)).fetchone()
    if not r:
        raise HTTPException(404, "This version has no audio yet.")
    tr = next((t for t in json.loads(r["transitions"] or "[]") if t["index"] == index), None)
    if not tr:
        raise HTTPException(404, "No such transition.")
    out = a.RENDERS / "previews" / f"{mix_id}-v{version}-t{index}.mp3"
    if not out.exists():
        out.parent.mkdir(exist_ok=True)
        start = max(tr["at_sec"] - 10, 0)
        length = min(max(tr["end_sec"] - tr["at_sec"], 0) + 20, 45)
        subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{start:.2f}", "-t", f"{length:.2f}", "-i", str(a.RENDERS / r["render_file"]),
                        "-c:a", "libmp3lame", "-b:a", "192k", "-af", "afade=t=in:d=0.5", "-y", str(out)], check=True, timeout=120)
    return FileResponse(out, media_type="audio/mpeg")


@router.get("/api/activity")
def activity(limit: int = 50, mix_id: str | None = None):
    a = A()
    with closing(a.db()) as c:
        q = "select * from activity" + (" where mix_id=?" if mix_id else "") + " order by id desc limit ?"
        rows = c.execute(q, ((mix_id,) if mix_id else ()) + (min(limit, 500),)).fetchall()
    return {"activity": [dict(r) | {"undo": json.loads(r["undo"]) if r["undo"] else None} for r in rows]}


@router.post("/api/activity/{aid}/undo")
def undo(aid: int):
    a = A()
    with closing(a.db()) as c:
        r = c.execute("select * from activity where id=?", (aid,)).fetchone()
    if not r or not r["undo"]:
        raise HTTPException(404, "Nothing to undo here.")
    u = json.loads(r["undo"])
    if u.get("set_current") is None:
        raise HTTPException(409, "This was the first version, so there is nothing to go back to.")
    return set_current(r["mix_id"], u["set_current"], "you")
