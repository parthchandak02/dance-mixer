"""Entry intro maker: plans from song analyses, the API, and the connector tool (OpenMixing faked)."""
import json

import pytest

from mixer_library import intro
from test_mixes import client  # noqa: F401  (fixture)


def an(bpm, energy, sections, vocal=((0, 200),)):
    return {"tempo": {"bpm": bpm}, "energy": {"level_1_10": energy},
            "sections": [{"label": l, "start_bar": a, "end_bar": b, "energy": e} for l, a, b, e in sections],
            "vocal": {"regions": [{"start_bar": a, "end_bar": b} for a, b in vocal]}}


SONGS = {
    "slow": an(107, 5, [("intro", 0, 20, .7), ("drop", 20, 28, .95), ("groove", 28, 38, .7), ("drop", 38, 75, .8)]),
    "fast": an(136, 6, [("intro", 0, 8, .1), ("build", 8, 24, .5), ("drop", 24, 48, .9), ("outro", 48, 52, 0)]),
    "mid": an(125, 6, [("intro", 0, 6, .3), ("drop", 6, 44, .66), ("drop", 44, 56, .9), ("outro", 56, 60, .1)]),
}


def songs(*names, stems="ready"):
    return [{"row": {"om_id": n, "title": n.title(), "stems": stems}, "an": SONGS[n]} for n in names]


def test_three_ideas_from_three_songs():
    ideas = intro.plans_for(songs("slow", "fast", "mid"), 16)
    assert [i["title"] for i in ideas] == ["Vocals over a beat", "Riser into the drop", "Hook medley"]
    vob = ideas[0]["plan"]["clips"]
    # closest tempos pair up (125 and 136), the beat drops after a build, not out of the quiet intro
    assert {vob[0]["track"], vob[1]["track"]} == {"mid", "fast"}
    beat = vob[0]
    assert beat["src_start"] + beat["triggers"][0]["at"] == {"fast": 24, "mid": 44}[beat["track"]]
    assert beat["stem_levels"]["vocals"] == [{"at": 0, "level": 0}]
    assert vob[1]["key_match"]["to"] == "beat" and vob[1]["bpm"] == pytest.approx(SONGS[beat["track"]]["tempo"]["bpm"])
    riser = ideas[1]["plan"]["clips"][0]
    assert riser["src_start"] >= 6   # skips "mid"'s quiet opening
    for i in ideas:   # every idea fits 10 to 20 seconds
        clips = i["plan"]["clips"]
        t = clips[-1].get("bpm") or SONGS[clips[0]["track"]]["tempo"]["bpm"]
        bars = sum(c["bars"] for c in clips) if i["title"] == "Hook medley" else clips[0]["bars"]
        assert 10 <= bars * 240 / t <= 21, i["title"]


def test_one_song_gives_the_riser_only():
    ideas = intro.plans_for(songs("fast"), 12)
    assert [i["title"] for i in ideas] == ["Riser into the drop"]


def test_no_stems_no_vocal_idea():
    ideas = intro.plans_for(songs("fast", "mid", stems="none"), 16)
    assert "Vocals over a beat" not in [i["title"] for i in ideas]
    assert "stems" not in ideas[0]["plan"]["clips"][0]


def test_intro_api(client, monkeypatch):
    from mixer_library import app as appmod, mixes
    with appmod.db() as c:
        for n in ("fast", "mid"):
            c.execute("""insert into tracks(id, file, orig_name, title, ext, size, status, added_at, om_id, stems)
                         values(?,?,?,?,?,?,?,?,?,?)""", (n * 8, n + ".mp3", n, n.title(), "mp3", 1, "ready", 0, n, "ready"))
        c.commit()
    monkeypatch.setattr(mixes, "run_om", lambda cmd, t: SONGS[cmd["track"].split(".")[0]] if cmd["op"] == "track"
                        else {"ok": True, "errors": []})
    assert client.post("/api/intros", json={"track_ids": []}).status_code == 422
    assert client.post("/api/intros", json={"track_ids": ["nope"]}).status_code == 404
    r = client.post("/v2/api/intros", json={"track_ids": ["fast", "mid"], "seconds": 15})
    assert r.status_code == 200, r.text
    d = r.json()
    assert [v["title"] for v in d["versions"]] == ["Vocals over a beat", "Riser into the drop", "Hook medley"]
    m = client.get(f"/api/mixes/{d['mix_id']}").json()
    assert m["current_version"] == 1 and len(m["versions"]) == 3 and m["name"].startswith("Entry intro")
    with appmod.db() as c:
        assert c.execute("select count(*) from jobs where kind='render'").fetchone()[0] == 3


def test_failed_check_is_skipped(client, monkeypatch):
    from mixer_library import app as appmod, mixes
    with appmod.db() as c:
        c.execute("""insert into tracks(id, file, orig_name, title, ext, size, status, added_at, om_id, stems)
                     values('fastfastfast','fast.mp3','f','Fast','mp3',1,'ready',0,'fast','ready')""")
        c.commit()
    monkeypatch.setattr(mixes, "run_om", lambda cmd, t: SONGS["fast"] if cmd["op"] == "track"
                        else {"ok": False, "errors": ["bad"]})
    r = client.post("/api/intros", json={"track_ids": ["fast"]})
    assert r.status_code == 422
