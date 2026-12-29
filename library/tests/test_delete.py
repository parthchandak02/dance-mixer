"""Soft delete + restore of songs: hidden from every list, files kept, undo brings it back."""
from test_library import client, tone, up  # noqa: F401  (fixture + helpers)


def test_delete_and_restore(client, tmp_path):
    t = up(client, tone(tmp_path / "a.mp3")).json()["track"]
    other = up(client, tone(tmp_path / "b.mp3", 4)).json()["track"]
    stored = client.mod.TRACKS / t["file"]

    r = client.delete(f"/api/tracks/{t['id']}")
    assert r.status_code == 200 and r.json()["ok"] is True
    ids = [x["id"] for x in client.get("/api/tracks").json()["tracks"]]
    assert ids == [other["id"]]
    # files stay on disk and the song itself can still be read (mixes may use it)
    assert stored.exists()
    assert client.get(f"/api/tracks/{t['id']}").status_code == 200
    assert client.get(f"/api/tracks/{t['id']}/audio").status_code == 200
    # deleting twice is fine; the v2 prefix maps to the same handlers
    assert client.delete(f"/v2/api/tracks/{t['id']}").status_code == 200

    r = client.post(f"/v2/api/tracks/{t['id']}/restore")
    assert r.status_code == 200 and r.json()["track"]["id"] == t["id"]
    assert {x["id"] for x in client.get("/api/tracks").json()["tracks"]} == {t["id"], other["id"]}


def test_delete_unknown(client):
    assert client.delete("/api/tracks/nope").status_code == 404
    assert client.post("/api/tracks/nope/restore").status_code == 404


def test_upload_again_brings_back(client, tmp_path):
    a = tone(tmp_path / "a.mp3")
    t = up(client, a).json()["track"]
    client.delete(f"/api/tracks/{t['id']}")
    r = up(client, a).json()
    assert r["duplicate"] is False and r["track"]["id"] == t["id"]
    assert [x["id"] for x in client.get("/api/tracks").json()["tracks"]] == [t["id"]]


def test_mcp_list_songs_skips_deleted(client, tmp_path):
    from mixer_library import mcp_server
    t = up(client, tone(tmp_path / "a.mp3")).json()["track"]
    keep = up(client, tone(tmp_path / "b.mp3", 4)).json()["track"]
    client.delete(f"/api/tracks/{t['id']}")
    fn = getattr(mcp_server.list_songs, "__wrapped__", mcp_server.list_songs)
    songs = fn()["songs"]
    assert [s["song_id"] for s in songs] == [keep["id"][:16]]
