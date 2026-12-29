"""Entry song intro maker: 10 to 20 second intros from one to three songs, as one mix with a version per idea.

Ideas (each only when the songs allow it):
  1. Vocals over a beat: one song's vocals (stems) over another song's music, tempo and key matched, riser into its drop.
  2. Riser into the drop: the most energetic song's build, a low-pass sweep and a riser, landing on the drop.
  3. Hook medley: a few bars of each song's hook back to back at one tempo, a crash on every change.
Every plan is checked by OpenMixing before it is saved; ideas that fail the check are left out and said so.
"""
from __future__ import annotations

import json
import math
import secrets
import time
from contextlib import closing

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from . import mixes

router = APIRouter()

MAX_STRETCH = 0.22   # play a song at most 22% faster or slower; more sounds wrong


class NewIntro(BaseModel):
    track_ids: list[str] = Field(min_length=1, max_length=3)
    seconds: float = Field(default=16, ge=10, le=20)
    name: str = Field(default="", max_length=80)


def bar_s(bpm: float) -> float:
    return 240.0 / bpm


def first_drop(an: dict, lead: int = 4) -> int:
    """Bar where the intro should land: the section start with the biggest jump in energy that has at least `lead` bars
    of music before it (a drop after a build), preferring sections labelled drop. Falls back to the loudest section."""
    secs = an.get("sections") or []
    # The build before the landing should be music, not the song's quiet opening.
    intro_end = max([s.get("end_bar") or 0 for s in secs if s.get("label") == "intro"] or [0])
    best, score = None, -1.0
    for prev, s in zip(secs, secs[1:]):
        if (s.get("start_bar") or 0) - lead < intro_end or s.get("label") in ("outro", "breakdown"):
            continue
        jump = (s.get("energy") or 0) - (prev.get("energy") or 0) + (0.1 if s.get("label") == "drop" else 0)
        if jump > score:
            best, score = s, jump
    if best is None:
        best = max((s for s in secs if (s.get("start_bar") or 0) >= lead), key=lambda s: s.get("energy") or 0, default=None)
    return int(best["start_bar"]) if best else max(lead, 8)


def hook_bar(an: dict) -> int:
    """Start of the song's catchiest part: the highest-energy section that has singing, on a 4-bar line."""
    vocal = (an.get("vocal") or {}).get("regions") or []
    def sung(s):
        return any(r["start_bar"] < s["end_bar"] and r["end_bar"] > s["start_bar"] for r in vocal)
    secs = [s for s in an.get("sections") or [] if s.get("label") not in ("intro", "outro")]
    pool = [s for s in secs if sung(s)] or secs
    if not pool:
        return 0
    s = max(pool, key=lambda s: s.get("energy") or 0)
    return int(s["start_bar"])


def vocal_bar(an: dict, near: int) -> int:
    """A bar inside a sung part, as close to `near` as possible."""
    regions = (an.get("vocal") or {}).get("regions") or []
    for r in regions:
        if r["start_bar"] <= near < r["end_bar"] - 4:
            return near
    if regions:
        return int(regions[0]["start_bar"])
    return near


def even(n: float, lo: int = 4) -> int:
    return max(lo, int(round(n / 2.0)) * 2)


def build_levels(pre: int, vocals: bool = True) -> dict:
    """Stem faders for a build and drop: bass out until the drop, drums out for the last bar, everything back on the drop."""
    gap = 1 if pre >= 4 else 0.5
    lv = {"bass": [{"at": 0, "level": 0}, {"at": pre, "level": 1}],
          "drums": [{"at": 0, "level": 1}, {"at": pre - gap, "level": 0}, {"at": pre, "level": 1}]}
    if not vocals:
        lv["vocals"] = [{"at": 0, "level": 0}]
    return lv


def lift(pre: float, n: float) -> dict:
    """Fade in over a bar, hold the build a little lower, full level on the drop, fade out over the last bar."""
    return {"points": [[0, 0.0], [1, 0.78], [pre - 0.02, 0.8], [pre, 1], [n - 1, 1], [n, 0]]}


def fade_end(n: int) -> dict:
    return {"points": [[0, 1], [max(0, n - 1), 1], [n, 0]]}


def plans_for(songs: list[dict], seconds: float) -> list[dict]:
    """songs: [{row, an}] with an = OpenMixing analysis. Returns [{title, notes, plan}]."""
    out = []
    energy = lambda s: (s["an"].get("energy") or {}).get("level_1_10") or 0
    bpm = lambda s: float(s["an"]["tempo"]["bpm"])
    star = max(songs, key=energy)   # the song the intro lands on

    # 1. Vocals over a beat: the pair whose tempos are closest; the higher-energy one gives the beat.
    stems = [s for s in songs if s["row"]["stems"] == "ready"]
    pairs = [(a, b) for a in stems for b in stems if a is not b and energy(b) >= energy(a)]
    pairs = [(a, b) for a, b in pairs if abs(math.log(bpm(b) / bpm(a))) <= math.log(1 + MAX_STRETCH)]
    if pairs:
        voice, beat = min(pairs, key=lambda p: (abs(math.log(bpm(p[1]) / bpm(p[0]))), -energy(p[1])))
        t = bpm(beat)
        n = even(seconds / bar_s(t), 6)
        post = 4
        pre = max(4, n - post)
        drop = first_drop(beat["an"], pre)
        src = max(0, drop - pre)
        pre = drop - src
        n = pre + post
        vstart = vocal_bar(voice["an"], hook_bar(voice["an"]))
        plan = {"version": "1.1", "name": "intro_vocals_over_beat", "clips": [
            {"id": "beat", "track": beat["row"]["om_id"], "label": beat["row"]["title"], "src_start": src, "bars": n,
             "start": {"at_sec": 0}, "stems": True,
             "stem_levels": build_levels(pre, vocals=False),
             "filter": {"points": [[0, -0.45], [pre - 0.25, 0]]},
             "volume": lift(pre, n),
             "triggers": [{"id": "rise", "kind": "riser", "at": pre, "bars": min(4, pre), "align": "end", "gain_db": -2},
                          {"id": "hit", "kind": "impact", "at": pre, "align": "start", "gain_db": 0},
                          {"id": "crash", "kind": "crash", "at": pre, "align": "start", "gain_db": -6}]},
            {"id": "voice", "track": voice["row"]["om_id"], "label": voice["row"]["title"], "src_start": vstart, "bars": n,
             "start": {"over": "beat", "at_bar": 0}, "stems": True, "bpm": round(t, 2),
             "key_match": {"to": "beat", "mode": "nearest_compatible", "max_shift": 3},
             "stem_levels": {"drums": [{"at": 0, "level": 0}], "bass": [{"at": 0, "level": 0}], "other": [{"at": 0, "level": 0}]},
             "volume": fade_end(n)},
        ]}
        stretch = round(abs(t / bpm(voice) - 1) * 100)
        out.append({"title": "Vocals over a beat", "plan": plan, "notes":
                    f"Vocals over a beat: the singing from {voice['row']['title']} over the music of {beat['row']['title']}, "
                    f"{'sped up' if t > bpm(voice) else 'slowed'} {stretch}% and key matched. The music opens up with a riser and "
                    f"lands on its drop after {round(pre * bar_s(t))} seconds."})

    # 2. Riser into the drop, one song.
    t = bpm(star)
    n = even(seconds / bar_s(t), 6)
    post = 4
    drop = first_drop(star["an"], max(4, n - post))
    src = max(0, drop - (n - post))
    pre = drop - src
    n = pre + post
    out.append({"title": "Riser into the drop", "notes":
                f"Riser into the drop: the build of {star['row']['title']} starts muffled, opens up under a riser and hits the "
                f"drop at {round(pre * bar_s(t))} seconds with a big hit.", "plan": {
        "version": "1.1", "name": "intro_riser_drop", "clips": [
            {"id": "song", "track": star["row"]["om_id"], "label": star["row"]["title"], "src_start": src, "bars": n,
             "start": {"at_sec": 0}, "stems": star["row"]["stems"] == "ready",
             "filter": {"points": [[0, -0.5], [pre - 0.25, 0]]},
             "volume": lift(pre, n),
             "triggers": [{"id": "rise", "kind": "riser", "at": pre, "bars": min(4, pre), "align": "end", "gain_db": -2},
                          {"id": "hit", "kind": "impact", "at": pre, "align": "start", "gain_db": 0},
                          {"id": "crash", "kind": "crash", "at": pre, "align": "start", "gain_db": -6}]}]}})
    if star["row"]["stems"] == "ready":
        out[-1]["plan"]["clips"][0]["stem_levels"] = build_levels(pre)
    else:
        out[-1]["plan"]["clips"][0].pop("stems")

    # 3. Hook medley: two or three songs, a few bars of each, the energetic one last, all at its tempo.
    usable = [s for s in songs if abs(math.log(bpm(star) / bpm(s))) <= math.log(1 + MAX_STRETCH)]
    if len(usable) >= 2:
        order = sorted(usable, key=energy)
        order.remove(star) if star in order else None
        order = order[-2:] + [star]
        t = bpm(star)
        total = even(seconds / bar_s(t), 6)
        each = max(2, (total // len(order)) // 2 * 2)
        clips = []
        for i, s in enumerate(order):
            last = i == len(order) - 1
            bars = total - each * (len(order) - 1) if last else each
            c = {"id": f"h{i}", "track": s["row"]["om_id"], "label": s["row"]["title"], "src_start": hook_bar(s["an"]),
                 "bars": bars, "bpm": round(t, 2), "volume": fade_end(bars) if last else {"points": [[0, 1], [bars, 1]]}}
            if i == 0:
                c["start"] = {"at_sec": 0}
                c["volume"] = {"points": [[0, 0.0], [0.5, 1], [bars, 1]]}
            else:
                c["key_match"] = {"to": f"h{len(order) - 1}" if not last else "h0", "mode": "nearest_compatible", "max_shift": 3}
                c["triggers"] = [{"id": f"crash{i}", "kind": "crash", "at": 0, "align": "start", "gain_db": -10}]
            if last:
                c.pop("key_match", None)
            clips.append(c)
        # A riser at the end of the clip before the last one, into the final hook.
        clips[-2].setdefault("triggers", []).append({"id": "rise", "kind": "riser", "at": clips[-2]["bars"],
                                                    "bars": min(2, clips[-2]["bars"]), "align": "end", "gain_db": -8})
        names = ", then ".join(s["row"]["title"] for s in order)
        out.append({"title": "Hook medley", "notes": f"Hook medley: {names}, a few bars of each song's catchiest part at one "
                    f"tempo, with a crash on every change and a riser into the last one.",
                    "plan": {"version": "1.1", "name": "intro_hook_medley", "clips": clips}})
    return out


def make_intro(body: NewIntro, actor: str) -> dict:
    a = mixes.A()
    with closing(a.db()) as c:
        rows = []
        for t in body.track_ids:
            r = c.execute("select * from tracks where (id like ? or om_id=?) and deleted_at is null", (t + "%", t)).fetchall()
            if len(r) != 1:
                raise HTTPException(404, f"No single song matches {t!r}.")
            rows.append(r[0])
    not_ready = [r["title"] for r in rows if r["status"] != "ready" or not r["om_id"]]
    if not_ready:
        raise HTTPException(409, f"Still being analysed: {not_ready}")
    songs = [{"row": r, "an": mixes.run_om({"op": "track", "track": r["file"]}, 300)} for r in rows]
    ideas, skipped = [], []
    for idea in plans_for(songs, body.seconds):
        check = mixes.run_om({"op": "validate", "plan": idea["plan"]}, 120)
        if check.get("ok") is False or check.get("errors"):
            skipped.append({"title": idea["title"], "why": (check.get("errors") or ["did not pass the check"])[:3]})
        else:
            ideas.append(idea)
    if not ideas:
        raise HTTPException(422, {"detail": "None of the intro ideas worked for these songs.", "skipped": skipped})
    name = body.name.strip() or "Entry intro: " + " + ".join(r["title"] for r in rows)
    if len(name) > 48 and not body.name.strip():
        name = f"Entry intro: {rows[0]['title']}" + (f" + {len(rows) - 1} more" if len(rows) > 1 else "")
    mix_id = secrets.token_urlsafe(6).replace("-", "x").replace("_", "y")
    now = time.time()
    with closing(a.db()) as c, c:
        c.execute("insert into mixes(id, name, brief, created_at, updated_at) values(?,?,?,?,?)",
                  (mix_id, name[:80], f"Entry song intro, about {round(body.seconds)} seconds. Each version is a different idea.", now, now))
        for v, idea in enumerate(ideas, 1):
            c.execute("""insert into mix_versions(mix_id, version, plan, notes, by, created_at) values(?,?,?,?,?,?)""",
                      (mix_id, v, json.dumps(idea["plan"]), idea["notes"], actor, now + v / 1000))
            a.enqueue(c, f"{mix_id}:{v}", "render", {"mix_id": mix_id, "version": v})
        c.execute("update mixes set current_version=1 where id=?", (mix_id,))
        mixes.log(c, actor, mix_id, "create", f"Made {len(ideas)} intro ideas \"{name}\"")
    return {"mix_id": mix_id, "name": name, "versions": [{"version": i + 1, "title": x["title"], "notes": x["notes"]}
                                                          for i, x in enumerate(ideas)], "skipped": skipped}


@router.post("/api/intros")
def post_intro(body: NewIntro):
    return make_intro(body, "you")
