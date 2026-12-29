"""Run with OpenMixing's Python: analyze_one.py TRACKS_ROOT FILE_NAME -> prints one JSON summary line.

Kept separate from the web server so a crash or memory spike in analysis never takes the server down,
and so the server's own venv stays small (OpenMixing pulls numpy/librosa/scipy).
"""
import json
import sys

from openmixing.library import Library


def main() -> None:
    root, name = sys.argv[1], sys.argv[2]
    d = Library(root).analyze(name)
    t, k, e, lo = d["tempo"], d["key"], d["energy"], d["loudness"]
    print(json.dumps({
        "om_id": d["id"],
        "duration_sec": round(d["duration_sec"], 2),
        "bpm": round(t["bpm"], 2),
        "bpm_confidence": t.get("confidence"),
        "first_downbeat_sec": t.get("first_downbeat_sec"),
        "key": k.get("key"),
        "camelot": k.get("camelot"),
        "energy": e.get("level_1_10"),
        "lufs": lo.get("integrated_lufs"),
        "tags": {x: d["tags"].get(x) for x in ("title", "artist", "album") if d["tags"].get(x)},
    }))


if __name__ == "__main__":
    main()
