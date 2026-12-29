"""Run with OpenMixing's Python, cwd = the tracks folder. Reads one JSON command on stdin, prints one JSON result line.

  {"op": "build", "pool": [...], "duration_min": 9, "energy_arc": "build", ...}  -> build_set result (plan, order, arc)
  {"op": "validate", "plan": {...}}                                              -> validate_plan result
  {"op": "render", "plan": {...}, "name": "mix_x_v1", "out": "/abs/out.mp3"}     -> render metrics, clips, events, tracklist

Talks to OpenMixing through its own MCP server over stdio, so this uses exactly the tools an agent would.
"""
import asyncio
import json
import shutil
import sys

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


class ToolError(Exception):
    pass


async def call(s, name, args):
    r = await s.call_tool(name, args, read_timeout_seconds=None)
    text = r.content[0].text if r.content else "{}"
    try:
        out = json.loads(text)
    except ValueError:
        raise ToolError(f"{name}: {text[:300]}")
    if r.isError or (isinstance(out, dict) and "error" in out and len(out) <= 2):
        raise ToolError(json.dumps(out.get("error", out))[:600])
    return out


async def main():
    cmd = json.loads(sys.stdin.read())
    op = cmd.pop("op")
    params = StdioServerParameters(command=sys.executable, args=["-m", "openmixing"], cwd=".")
    async with stdio_client(params) as (r, w):
        async with ClientSession(r, w) as s:
            await s.initialize()
            if op == "build":
                out = await call(s, "build_set", cmd)
            elif op == "track":
                d = await call(s, "analyze_track", {"track": cmd["track"], "include_tension": False, "include_vocal": True, "max_points": 32})
                st = d.get("structure", {})
                out = {
                    "file": d.get("file"), "duration_sec": d.get("duration_sec"),
                    "tempo": {k: d["tempo"].get(k) for k in ("bpm", "first_downbeat_sec", "n_bars", "confidence")},
                    "key": {k: d["key"].get(k) for k in ("key", "camelot", "confidence")},
                    "energy": {k: d["energy"].get(k) for k in ("level_1_10", "danceability_heuristic")},
                    "loudness_lufs": d["loudness"].get("integrated_lufs"),
                    "sections": st.get("sections"), "phrase_bars": st.get("phrase_bars"),
                    "mix_points": d.get("mix_points"),
                    "vocal": {k: (d.get("vocal") or {}).get(k) for k in ("source", "regions", "density", "confidence")},
                }
            elif op == "stems":
                out = await call(s, "separate_stems", {"tracks": [cmd["track"]]})
                if out.get("errors"):
                    raise ToolError(json.dumps(out["errors"])[:600])
            elif op == "schema":
                out = await call(s, "get_plan_schema", {})
            elif op == "validate":
                out = await call(s, "validate_plan", {"plan": cmd["plan"]})
            elif op == "render":
                plan = dict(cmd["plan"], name=cmd["name"])
                await call(s, "new_set", {"name": cmd["name"]})
                applied = await call(s, "apply_plan", {"plan": plan})
                if not applied.get("applied"):
                    raise ToolError(json.dumps({"plan_errors": applied.get("errors", [])})[:2000])
                meta = await call(s, "render", {"format": "mp3"})
                shutil.copyfile(meta["path"], cmd["out"])
                got = await call(s, "get_set", {})
                out = {
                    "duration_sec": meta["duration_sec"],
                    "metrics": meta.get("metrics"),
                    "validation": meta.get("validation"),
                    "clips": applied["clips"],
                    "events": {c["clip"]: c.get("events", []) for c in got.get("clips", [])},
                }
            else:
                raise ToolError(f"unknown op {op}")
    print(json.dumps(out))


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except ToolError as e:
        print(json.dumps({"error": str(e)}))
        sys.exit(2)
