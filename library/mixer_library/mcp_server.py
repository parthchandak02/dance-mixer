"""The Claude connector: the mixer's tools over MCP (Streamable HTTP at /mcp, OAuth in oauth.py).

The main way the mixer is used: the person gives songs and describes the mix they want; Claude builds or revises
the mix here and points them at the Mix view to listen. Every change is a new version, so nothing is lost and
go_back_to_version undoes anything. Thin wrappers over app.py / mixes.py and OpenMixing (om_runner.py)."""
from __future__ import annotations

import functools
import json
from contextlib import asynccontextmanager, closing

from fastapi import HTTPException
from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import ToolAnnotations

from . import intro, mcfg, mixes

INSTRUCTIONS = """Mixer makes DJ-style mixes from the person's songs (uploaded on the Songs page, or added from a link
with add_song_from_link). The usual flow: the person names songs and describes what they want ("smooth party opener, build
energy, drop on the chorus"); you build or revise the mix and send them the Mix view link to listen.

- Songs from links: add_song_from_link works without any account for Instagram, SoundCloud, Facebook, X and many
  other sites. YouTube often blocks this server ("confirm you're not a bot"): then ask the person to upload the file.
- Find songs with list_songs. A song is usable once its status is ready (analysed: BPM, key, energy).
- Quick start: create_mix picks an order and transitions automatically. For control, read song_details (sections,
  mix points, vocals) and get_plan_schema, then write an OpenMixing plan and save it with revise_mix.
- revise_mix always makes a new version and renders it (about 1 minute per 5 minutes of mix); poll get_mix until the
  version is ready, check its validation, then share view_url. Write `notes` and per-transition notes in plain words:
  the person reads them on their phone.
- Making and revising mixes is safe and needs no confirmation: nothing is overwritten. go_back_to_version undoes.
- Check a plan with check_plan before revise_mix to catch errors without a render.
- The person can tweak a mix by hand: "Edit in editor" on the Mix view (or Edit on the Mixer home) opens an editable copy
  of that version in their editor. Hand edits stay in that copy; your versions here are unchanged. Songs they add in
  the editor also land in this library.
- Stems: every song is split into vocals, drums, bass and other in the background after upload (about 3 minutes a
  song; list_songs shows stems: ready). In a plan set "stems": true on a clip and fade parts with "stem_levels", e.g.
  {"vocals": [{"at": 0, "level": 0}, {"at": 8, "level": 1, "ramp_bars": 4}]} to bring a vocal in over another song's
  instrumental. Say in the transition note which parts you used.
- Entry song intros (10 to 20 seconds, for walking in): make_intro with 1 to 3 songs makes one mix with a version per
  idea (vocals over another song's beat, riser into the drop, hook medley), tempo and key matched. Share view_url: the
  person flips between ideas with the version picker. Refine one with revise_mix like any mix."""

server = MCPServer(name="mixer", title="Mixer", instructions=INSTRUCTIONS, website_url=mcfg.BASE_URL, version="0.1.0")

READ = ToolAnnotations(read_only_hint=True, open_world_hint=False)
MAKE = ToolAnnotations(read_only_hint=False, destructive_hint=False, idempotent_hint=False, open_world_hint=False)


def A():
    from . import app
    return app


_manager = None


class Endpoint:
    async def __call__(self, scope, receive, send):
        if _manager is None:
            raise RuntimeError("the MCP session manager is not running")
        await _manager.handle_request(scope, receive, send)


@asynccontextmanager
async def running():
    global _manager
    server.streamable_http_app(stateless_http=True, json_response=True,
                               transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False))
    _manager = server.session_manager
    async with _manager.run():
        yield
    _manager = None


def tool(annotations: ToolAnnotations, title: str):
    def wrap(fn):
        @functools.wraps(fn)
        def inner(*a, **kw):
            try:
                return fn(*a, **kw)
            except HTTPException as e:
                return {"ok": False, "error": str(e.detail)}
            except RuntimeError as e:
                return {"ok": False, "error": str(e)[:1500]}
        server.add_tool(inner, name=fn.__name__, title=title, description=fn.__doc__, annotations=annotations)
        return inner
    return wrap


def view_url(mix_id: str, version: int | None = None) -> str:
    return f"{mcfg.BASE_URL}/mix/{mix_id}" + (f"?v={version}" if version else "")


def song(r) -> dict:
    return {"song_id": r["id"][:16], "om_id": r["om_id"], "title": r["title"], "artist": r["artist"] or None,
            "status": r["status"], "bpm": round(r["bpm"], 1) if r["bpm"] else None, "key": r["key"], "camelot": r["camelot"],
            "energy_1_10": r["energy"], "length": mixes.clock(r["duration_sec"]) if r["duration_sec"] else None,
            "duration_sec": r["duration_sec"], "stems": r["stems"], "error": r["error"]}


def find_song(c, ref: str):
    r = c.execute("select * from tracks where id like ? or om_id=? or file=?", (ref + "%", ref, ref)).fetchall()
    if len(r) != 1:
        raise HTTPException(404, f"No single song matches {ref!r}. Use a song_id from list_songs.")
    return r[0]


@tool(READ, "List songs")
def list_songs(query: str = "") -> dict:
    """Songs in the library (newest first), with BPM, key (Camelot), energy and length. query filters by title or artist."""
    with closing(A().db()) as c:
        q = f"%{query.strip()}%"
        rows = c.execute("select * from tracks where deleted_at is null and (title like ? or artist like ? or orig_name like ?) order by added_at desc",
                         (q, q, q)).fetchall()
        queue = c.execute("select count(*) from jobs where status in ('queued','running')").fetchone()[0]
    return {"songs": [song(r) for r in rows], "jobs_waiting": queue,
            "note": "Songs are added by the person on the Songs page: " + f"{mcfg.BASE_URL}/library"}


@tool(READ, "Song details")
def song_details(song_id: str) -> dict:
    """One song's analysis for planning: beat grid (bpm, first downbeat, bars), key, energy, sections with labels and times,
    mix-in / mix-out points and vocal regions. Bars count from the first downbeat."""
    with closing(A().db()) as c:
        r = find_song(c, song_id)
    if r["status"] != "ready":
        raise HTTPException(409, f"{r['title']} is still {r['status']}.")
    d = mixes.run_om({"op": "track", "track": r["file"]}, 300)
    d["sections"] = [{k: s.get(k) for k in ("label", "start_bar", "end_bar", "start_sec", "end_sec", "energy")} for s in d.get("sections") or []]
    return {**song(r), "file": r["file"], "analysis": d}


@tool(READ, "Plan format")
def get_plan_schema() -> dict:
    """The OpenMixing plan JSON schema (clips, start positions, tempo, EQ, volume, fx, transitions). In a plan, `track` is
    the song's om_id or its file name."""
    return mixes.run_om({"op": "schema"}, 120)


@tool(READ, "Check a plan")
def check_plan(plan: dict) -> dict:
    """Validate a plan without rendering. Returns every problem with a suggested fix."""
    return mixes.run_om({"op": "validate", "plan": plan}, 120)


@tool(MAKE, "Split into stems")
def split_stems(song_ids: list[str]) -> dict:
    """Queue songs to be split into vocals, drums, bass and other (normally done automatically after upload; use this to
    retry a failed split). About 3 minutes per song; list_songs shows the stems status."""
    a = A()
    out = {}
    with closing(a.db()) as c:
        ids = [(s, find_song(c, s)["id"]) for s in song_ids]
    for ref, tid in ids:
        out[ref] = a.split_stems(tid)["stems"]
    return {"ok": True, "stems": out}


@tool(MAKE, "Add a song from a link")
def add_song_from_link(url: str) -> dict:
    """Download the audio of one link (YouTube, Instagram reel, SoundCloud, Facebook, X, ~1,800 sites) into the song
    library, with no account. Waits up to 2 minutes; then it is analysed and split like an upload (list_songs shows
    it ready). If the site refuses, the error says so in plain words: ask the person to upload the file instead."""
    import time as _t
    a = A()
    try:
        jid = a.add_link(url)["job"]
    except HTTPException as e:
        return {"ok": False, "error": e.detail}
    for _ in range(120):
        j = a.link_jobs(1, jid)[0]
        if j["status"] in ("done", "failed"):
            break
        _t.sleep(1)
    if j["status"] == "failed":
        return {"ok": False, "error": j["error"]}
    if j["status"] != "done":
        return {"ok": True, "status": "still downloading", "job": jid, "hint": "check list_songs in a minute"}
    return {"ok": True, "already_had_it": j["duplicate"], "song": song(j["track"])}


@tool(READ, "List mixes")
def list_mixes() -> dict:
    """All mixes, newest change first, with the current version's status and length."""
    out = mixes.list_mixes()["mixes"]
    for m in out:
        m["view_url"] = view_url(m["id"])
    return {"mixes": out}


@tool(READ, "Get a mix")
def get_mix(mix_id: str, version: int = 0, include_plan: bool = False) -> dict:
    """A mix with its versions. For the chosen version (default: current): status, transitions (time, songs, type, note),
    the songs' clip times, render checks (loudness, clipping, beat drift, vocal and key clashes) and the plan if asked."""
    with closing(A().db()) as c:
        m = mixes.get_mix_full(c, mix_id)
    v = version or m["current_version"]
    sel = next((x for x in m["versions"] if x["version"] == v), None)
    if sel and not include_plan:
        sel = {k: x for k, x in sel.items() if k != "plan"}
    if sel and sel.get("render"):
        rd = sel["render"]
        sel["render"] = {"duration_sec": rd.get("duration_sec"), "metrics": rd.get("metrics"),
                         "clips": [{k: cl.get(k) for k in ("clip", "label", "track", "start_sec", "end_sec", "bpm_native", "camelot")}
                                   for cl in rd.get("clips") or []]}
    return {"id": m["id"], "name": m["name"], "brief": m["brief"], "current_version": m["current_version"],
            "versions": [{"version": x["version"], "status": x["status"], "notes": x["notes"], "by": x["by"]} for x in m["versions"]],
            "selected": sel, "view_url": view_url(mix_id, v if version else None)}


@tool(MAKE, "Create a mix")
def create_mix(name: str, song_ids: list[str], brief: str = "", energy_arc: str = "build", duration_min: float = 0,
               start_with: str | None = None) -> dict:
    """Start a mix from songs: OpenMixing picks the order, cut points and transitions, then v1 renders in the background.
    energy_arc: build | warm_up_peak_cooldown | plateau | wave. duration_min 0 = about 85% of the songs' total length.
    Returns the mix id; poll get_mix until v1 is ready."""
    with closing(A().db()) as c:
        ids = [find_song(c, s)["id"] for s in song_ids]
        sw = find_song(c, start_with)["id"] if start_with else None
    m = mixes.create_mix(mixes.NewMix(name=name, brief=brief, track_ids=ids, energy_arc=energy_arc, duration_min=duration_min,
                                      start_with=sw), "claude")
    return {"ok": True, "mix_id": m["id"], "view_url": view_url(m["id"]), "status": "building"}


@tool(MAKE, "Make an entry intro")
def make_intro(song_ids: list[str], seconds: float = 16, name: str = "") -> dict:
    """Make 10 to 20 second entry-song intros from 1 to 3 songs: one mix, one version per idea (vocals over another
    song's beat using stems, riser into the drop, hook medley), tempo and key matched. Renders in the background (a few
    seconds each); poll get_mix, then share view_url. skipped lists ideas these songs could not make, with why."""
    if not 1 <= len(song_ids) <= 3:
        raise HTTPException(422, "Give 1 to 3 songs.")
    with closing(A().db()) as c:
        ids = [find_song(c, s)["id"] for s in song_ids]
    r = intro.make_intro(intro.NewIntro(track_ids=ids, seconds=max(10, min(20, seconds)), name=name), "claude")
    return {**r, "ok": True, "view_url": view_url(r["mix_id"]), "status": "rendering"}


@tool(MAKE, "Revise a mix")
def revise_mix(mix_id: str, plan: dict, notes: str, transitions: list[dict] | None = None) -> dict:
    """Save a new version of a mix from a full plan and render it. notes: what changed and why, in plain words.
    transitions: optional list, one per song change in order, each {style, bars, note}; style is a word like bass_swap,
    long_blend, echo_out, filter_fade, drop_swap, stem_blend. Start from get_mix(include_plan=True) to change one part."""
    v = mixes.add_version(mix_id, mixes.NewVersion(plan=plan, notes=notes, transitions=transitions), "claude")
    return {"ok": True, "version": v["version"], "status": v["status"], "view_url": view_url(mix_id, v["version"])}


@tool(MAKE, "Go back to a version")
def go_back_to_version(mix_id: str, version: int) -> dict:
    """Make an earlier (or later) version the current one. Nothing is deleted."""
    m = mixes.set_current(mix_id, version, "claude")
    return {"ok": True, "current_version": m["current_version"], "view_url": view_url(mix_id)}


@tool(READ, "Recent activity")
def recent_activity(mix_id: str | None = None, limit: int = 20) -> dict:
    """What changed lately (by you, Claude or the server), newest first."""
    return mixes.activity(limit=limit, mix_id=mix_id)
