import importlib

import pytest
from fastapi.testclient import TestClient

from mixer_library import mixes


def test_key_relation():
    assert mixes.key_relation("8B", "8B") == "same key"
    assert mixes.key_relation("8B", "9B") == "neighbouring keys"
    assert mixes.key_relation("12A", "1A") == "neighbouring keys"
    assert mixes.key_relation("8A", "8B") == "relative major/minor"
    assert mixes.key_relation("8B", "6B") == "keys two steps apart"
    assert mixes.key_relation("1A", "7B") == "keys far apart"
    assert mixes.key_relation(None, "7B") == ""


def test_describe_transitions_uses_titles_and_given_notes():
    render = {"clips": [
        {"track": "a.mp3", "start_sec": 0, "end_sec": 100, "bpm_native": 107, "camelot": "8B", "label": "A"},
        {"track": "b.mp3", "start_sec": 90, "end_sec": 200, "bpm_native": 136, "camelot": "8B", "label": "B"},
        {"track": "c.mp3", "start_sec": 195, "end_sec": 300, "bpm_native": 125, "camelot": "6B", "label": "C"}]}
    tmap = {"a.mp3": {"title": "Song A"}, "b.mp3": {"title": "Song B"}, "c.mp3": {"title": "Song C"}}
    order = [{}, {"transition": {"style": "bass_swap", "bars": 8}}, {"transition": {"style": "echo_out", "bars": 4}}]
    t = mixes.describe_transitions(order, render, tmap, [{}, {"note": "Clean chorus."}])
    assert [x["from"] for x in t] == ["Song A", "Song B"] and t[0]["at"] == "1:30"
    assert t[0]["style"] == "bass_swap" and "107 to 136" in t[0]["note"] and "same key" in t[0]["note"]
    assert t[1]["note"] == "Clean chorus." and t[1]["style"] == "echo_out"
    assert t[0]["end_sec"] == 100


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MIXER_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("MIXER_WORKER", "0")
    import mixer_library.app as appmod
    appmod = importlib.reload(appmod)
    with TestClient(appmod.app, base_url="http://localhost", client=("127.0.0.1", 5000)) as c:
        yield c


def test_mix_api_errors(client):
    assert client.post("/api/mixes", json={"name": "x", "track_ids": ["nope"]}).status_code == 404
    assert client.post("/api/mixes", json={"name": "x", "track_ids": []}).status_code == 422
    assert client.post("/api/mixes", json={"name": "x", "track_ids": ["a"], "energy_arc": "zigzag"}).status_code == 422
    assert client.get("/api/mixes/nope").status_code == 404
    assert client.post("/api/mixes/nope/versions", json={"plan": {}, "notes": "n"}).status_code == 404
    assert client.get("/api/mixes/nope/v/1/audio").status_code == 404
    assert client.post("/api/activity/99/undo").status_code == 404
    assert client.get("/api/mixes").json() == {"mixes": []}


def test_v2_api_prefix(client):
    assert client.get("/v2/api/mixes").json() == {"mixes": []}
    assert client.get("/v2/api/tracks").status_code == 200
    assert client.get("/v2/api/mixes/nope").status_code == 404
