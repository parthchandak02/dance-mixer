import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { engine } from "./engine";
import { Icon } from "./icons";
import { dur, fmt, span } from "./time";
import { go } from "./main";
import { toast, Toasts } from "./Toast";
import { colorForId } from "./colors";
import Timeline, { blendsOf, fitFades, fitPps, junctionsOf, PAD, trackLabel, VolumeRange, type Blend, type Junction, type View } from "./Timeline";
import BlendRow from "./ui/BlendRow";
import Songs, { SongTile } from "./Songs";
import PartSheet from "./PartSheet";
import Inspector, { noFades, PartActions, SECTION_TITLES, type Phase, type Section } from "./Inspector";
import ExportSheet from "./ExportSheet";
import FxLibrary from "./FxLibrary";
import { Sheet, TimeInput, type Grid } from "./controls";
import { lib } from "./lib";
import type { Clip, LibrarySong, Mix, Sound, Track } from "./types";
import { clipEnd, clipLength, mixLength, newId } from "./types";
import "./styles/editor.css";

type SaveState = "saved" | "saving" | "error";
type Panel = "songs" | "fx" | "part";
type PhoneSheet = null | "songs" | "fx";
const VIEW_KEY = "mixer.editor.view";
const HINT_KEY = "mixer.editor.hintDone";
const CLAUDE_TAG = /\s*\(Claude v\d+\)\s*$/;   // editable copies of Claude mixes are named "<mix> (Claude v5)"

function useWide() {
  const q = "(min-width: 900px)";
  const [wide, setWide] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q), on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}
// Zoom on open: the whole mix on wide screens and in Tracks. In Simple on phones, zoomed in enough that song parts
// are at least 72 px wide, but never more than four screens of mix.
function startPps(w: number, m: Mix, view: View, phone: boolean) {
  const fit = fitPps(w, mixLength(m));
  if (!phone || view === "tracks") return fit;
  const songs = m.clips.filter(c => !c.soundId.startsWith("fx") && m.sounds.find(s => s.id === c.soundId)?.kind !== "fx").map(clipLength);
  if (!songs.length) return fit;
  return Math.max(fit, Math.min(72 / Math.min(...songs), fit * 4, 60));
}
// A copy of a Claude mix shows as "<name> (my edit)", like on Home. The stored name (with its "(Claude v5)" tag) is unchanged.
const shownNameOf = (n: string) => (CLAUDE_TAG.test(n) ? `${n.replace(CLAUDE_TAG, "") || n} (my edit)` : n);
const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "gray";

export default function Editor({ id }: { id: string }) {
  const [mix, setMixState] = useState<Mix | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const mixRef = useRef<Mix | null>(null);
  const past = useRef<Mix[]>([]);
  const future = useRef<Mix[]>([]);
  const [, setHistVer] = useState(0);
  const [sel, setSel] = useState<string | null>(null);
  const [pps, setPps] = useState(14);
  const [playing, setPlaying] = useState(false);
  const [now, setNow] = useState(0);
  const [save, setSave] = useState<SaveState>("saved");
  const [panel, setPanel] = useState<Panel>("songs");
  const [sheet, setSheet] = useState<PhoneSheet>(null);
  const [linkFocus, setLinkFocus] = useState(false);
  const [view, setViewState] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === "tracks" ? "tracks" : "simple"));
  const [preparing, setPreparing] = useState(false);
  const [partSound, setPartSound] = useState<Sound | null>(null);
  const [exporting, setExporting] = useState<null | "share" | "download">(null);
  const [bufVer, setBufVer] = useState(0);
  const [incoming, setIncoming] = useState<File[] | null>(null);
  const [dropping, setDropping] = useState(false);
  const [tool, setTool] = useState<Section>("trim");
  const [trackSel, setTrackSel] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ a: number; b: number; key: number } | null>(null);
  const [activeBlend, setActiveBlend] = useState<string | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [pulse, setPulse] = useState<string | null>(null);   // first time on this device: the first part pulses gently
  const [partMenu, setPartMenu] = useState(false);          // phone: Play, Split, Duplicate, Delete behind "more"
  const [blendPlay, setBlendPlay] = useState<string | null>(null);
  const [fresh, setFresh] = useState(false);       // the open part sheet's song was just added for it
  const [exportMenu, setExportMenu] = useState(false);
  const [libIds, setLibIds] = useState<Map<string, string>>(new Map());
  const [grids, setGrids] = useState<Map<string, Grid>>(new Map());   // library song id -> beat grid
  const [partsOpen, setPartsOpen] = useState(true);                   // phone: Parts list open by default, can be folded
  const [vh, setVh] = useState(() => window.innerHeight);
  const [nudgePlay, setNudgePlay] = useState(false);                  // ?play=1 was blocked by the browser
  const autoPlay = useRef(new URLSearchParams(location.search).get("play") === "1");
  const vpW = useRef(0), fitted = useRef(false);
  const dragDepth = useRef(0);
  const wide = useWide();

  const viewRef = useRef(view);
  const setView = (v: View) => { viewRef.current = v; setViewState(v); localStorage.setItem(VIEW_KEY, v); fitted.current = false; setTrackSel(null); };
  // Zoom is set on open and after switching views; zooming out stops at the whole mix.
  const onViewport = useCallback((w: number) => {
    vpW.current = w;
    const m = mixRef.current;
    if (!fitted.current && m && m.clips.length) {
      fitted.current = true;
      setPps(startPps(w, m, viewRef.current, !matchMedia("(min-width: 900px)").matches));
    }
  }, []);

  // ---------- load ----------
  useEffect(() => {
    engine.stop(false); engine.seek(0);
    api.mix(id).then(m => {
      mixRef.current = m; setMixState(m);
      document.title = shownNameOf(m.name);
      fitted.current = false;
      if (!m.sounds.some(s => s.kind !== "fx")) setPanel("songs");
      // Once per device: the first part pulses gently a few times, so it reads as something to tap.
      const first = [...m.clips].sort((a, b) => a.start - b.start)[0];
      if (first && localStorage.getItem(HINT_KEY) !== "1") {
        localStorage.setItem(HINT_KEY, "1");
        window.setTimeout(() => setPulse(first.id), 700);
        window.setTimeout(() => setPulse(null), 5200);
      }
    }, e => setLoadErr(e.message));
    return () => engine.stop(false);
  }, [id]);

  // Song colours follow the library song, so a song looks the same on every screen.
  const soundKey = (mix?.sounds ?? []).map(s => s.id).join(",");
  useEffect(() => {
    api.library().then((l: LibrarySong[]) => setLibIds(new Map(l.filter(t => t.soundId).map(t => [t.soundId!, t.id]))), () => {});
  }, [soundKey]);
  // Beat grids (tempo and first downbeat) from the library, so picked bits start and end on a beat.
  useEffect(() => {
    lib.tracks().then(({ tracks }) => setGrids(new Map(tracks.flatMap(t => {
      const first = (t as { first_downbeat_sec?: number | null }).first_downbeat_sec;
      return t.bpm && t.bpm > 40 && t.bpm < 250 ? [[t.id, { bpm: t.bpm, first: first ?? 0 }] as [string, Grid]] : [];
    }))), () => {});
  }, [soundKey]);
  useEffect(() => {
    const on = () => setVh(window.innerHeight);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  // ?play=1 (from a mix's play button): start playing once every song has loaded. If the browser blocks sound
  // without a tap, the play button pulses instead.
  useEffect(() => {
    if (!autoPlay.current || !mix) return;
    if (mix.clips.some(c => !engine.buffers.has(c.soundId))) return;
    autoPlay.current = false;
    history.replaceState(null, "", location.pathname);
    if (!mix.clips.length) return;
    (async () => {
      await play(0);
      await new Promise(r => setTimeout(r, 350));
      if (engine.ctx?.state !== "running") { pause(); seek(0); setNudgePlay(true); toast("Tap play to listen"); }
    })();
  }, [mix, bufVer]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    for (const s of mix?.sounds ?? []) if (!engine.buffers.has(s.id)) engine.load(s.id).then(() => setBufVer(v => v + 1), () => {});
  }, [mix?.sounds]);

  // ---------- saving ----------
  const timer = useRef(0), inFlight = useRef(false), dirty = useRef(false);
  const flush = useCallback(async () => {
    if (inFlight.current || !dirty.current || !mixRef.current) return;
    inFlight.current = true; dirty.current = false;
    try {
      const r = await api.saveMix(mixRef.current);
      mixRef.current = { ...mixRef.current, version: r.version };
      setMixState(m => (m ? { ...m, version: r.version } : m));
      if (!dirty.current) setSave("saved");
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.body?.mix) {
        mixRef.current = e.body.mix; setMixState(e.body.mix);
        toast("This mix was changed on another device. Showing the latest.");
        setSave("saved");
      } else { dirty.current = true; setSave("error"); window.setTimeout(flush, 4000); }
    } finally {
      inFlight.current = false;
      if (dirty.current) timer.current = window.setTimeout(flush, 300);
    }
  }, []);
  const queueSave = useCallback(() => {
    dirty.current = true; setSave("saving");
    clearTimeout(timer.current); timer.current = window.setTimeout(flush, 600);
  }, [flush]);
  useEffect(() => {
    const on = () => { if (document.visibilityState === "hidden") { clearTimeout(timer.current); flush(); } };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [flush]);

  // ---------- changes ----------
  const setLive = (m: Mix) => { mixRef.current = m; setMixState(m); };
  const commit = (next: Mix, before = mixRef.current!) => {
    past.current = [...past.current.slice(-99), before];
    future.current = [];
    setLive({ ...next, version: mixRef.current!.version });
    setHistVer(v => v + 1);
    queueSave();
  };
  const change = (fn: (m: Mix) => Mix) => commit(fn(mixRef.current!));
  // Dragged controls show each step live and make one undo step when let go.
  const liveBase = useRef<Mix | null>(null);
  const changeLive = (fn: (m: Mix) => Mix, phase?: Phase) => {
    if (phase === "live") { if (!liveBase.current) liveBase.current = mixRef.current; setLive(fn(mixRef.current!)); return; }
    const before = liveBase.current ?? mixRef.current!;
    liveBase.current = null;
    commit(fn(mixRef.current!), before);
  };
  function undo() {
    const prev = past.current.pop(); if (!prev) return;
    future.current.push(mixRef.current!);
    setLive({ ...prev, version: mixRef.current!.version }); setHistVer(v => v + 1); queueSave();
  }
  function redo() {
    const next = future.current.pop(); if (!next) return;
    past.current.push(mixRef.current!);
    setLive({ ...next, version: mixRef.current!.version }); setHistVer(v => v + 1); queueSave();
  }

  // Hear edits right away while playing.
  useEffect(() => {
    if (!mix) return;
    if (engine.needsPrep(mix)) { setPreparing(true); engine.prepare(mix).finally(() => setPreparing(false)); }
    if (!engine.playing) return;
    const t = window.setTimeout(async () => {
      if (engine.needsPrep(mix)) await engine.prepare(mix);
      if (engine.playing) engine.play(mixRef.current!, engine.time);
    }, 120);
    return () => clearTimeout(t);
  }, [mix]);

  // ---------- playback ----------
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => { setNow(engine.time); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  async function play(from?: number, until?: number) {
    setNudgePlay(false);
    const m = mixRef.current!;
    if (!m.clips.length) { toast("Add a song first"); return; }
    await Promise.all(m.clips.map(c => engine.load(c.soundId))).catch(() => toast("A song file could not be loaded", undefined, true));
    if (engine.needsPrep(m)) { setPreparing(true); await engine.prepare(m).finally(() => setPreparing(false)); }
    const len = mixLength(m);
    let t = from ?? engine.time;
    if (t >= len - 0.05) t = 0;
    engine.onEnd = () => { setPlaying(false); setNow(engine.time); setBlendPlay(null); };
    engine.play(m, t, until);
    setPlaying(true);
  }
  function pause() { engine.stop(); setPlaying(false); setNow(engine.time); setBlendPlay(null); }
  function seek(t: number) {
    if (engine.playing) engine.play(mixRef.current!, t);
    else engine.seek(t);
    setNow(t);
  }

  // Selecting a part shows its settings: the Part tab on wide screens, the part bar on phones.
  const select = (cid: string | null) => {
    setSel(cid);
    setPartMenu(false);
    if (cid) { setTrackSel(null); setPulse(null); }
    if (cid && wide) { setPanel("part"); if (partSound) closePart(); }
  };
  function openSongs(link = false) {
    setLinkFocus(link);
    if (wide) setPanel("songs"); else { setSel(null); setTrackSel(null); setSheet("songs"); }
  }

  // ---------- keyboard ----------
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]");
      if (typing || partSound || exporting) return;
      if (e.key === "Escape" && exportMenu) { setExportMenu(false); return; }
      if (e.key === "Escape" && partMenu) { setPartMenu(false); return; }
      if (e.key === "Escape" && trackSel) { setTrackSel(null); return; }
      if (e.key === " ") { e.preventDefault(); engine.playing ? pause() : play(); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
      else if ((e.key === "Backspace" || e.key === "Delete") && sel) { e.preventDefault(); removeClip(sel); }
      else if (e.key === "Escape" && !sheet) { select(null); setTrackSel(null); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  if (loadErr) return (
    <div className="ed ed-state"><p className="ed-error">{loadErr}</p>
      <button className="ed-btn ed-btn-secondary" onClick={() => go("/")}><Icon name="back" size={18} />Back to mixes</button></div>
  );
  if (!mix) return <div className="ed ed-state"><p className="ed-working"><span className="ed-pulse" />Opening mix</p></div>;

  const songsOnly = mix.sounds.filter(s => s.kind !== "fx");
  const isFx = (sid: string) => sid.startsWith("fx") || mix.sounds.find(s => s.id === sid)?.kind === "fx";
  const sheetOpen = !!(sheet || (partSound && !wide) || exporting);
  const colorOf = (sid: string) => {
    if (isFx(sid)) return cssVar("--ink-3");
    const s = mix.sounds.find(x => x.id === sid);
    return colorForId(s?.trackId ?? libIds.get(sid) ?? sid);
  };
  const gridOf = (sid: string): Grid | null => {
    const s = mix.sounds.find(x => x.id === sid);
    const tid = s?.trackId ?? libIds.get(sid);
    return (tid && grids.get(tid)) || null;
  };
  const selClip = mix.clips.find(c => c.id === sel) ?? null;
  const len = mixLength(mix);
  const hasParts = mix.clips.length > 0;
  void bufVer;
  const isCopy = CLAUDE_TAG.test(mix.name);
  const copyTag = isCopy ? mix.name.match(CLAUDE_TAG)![0] : "";
  // Editing a copy's name edits the part before the tag; the tag stays on the stored name.
  const baseName = isCopy ? mix.name.replace(CLAUDE_TAG, "") : mix.name;
  const shownName = editingName ? baseName : shownNameOf(mix.name);
  const blends = blendsOf(mix, isFx);
  const joins = junctionsOf(mix, isFx);
  const nameOf = (sid: string) => mix.sounds.find(s => s.id === sid)?.name ?? "Song";

  // ---------- actions ----------
  function addSound(s: Sound) {
    change(m => ({ ...m, sounds: [...m.sounds.filter(x => x.id !== s.id), s] }));
    engine.load(s.id).then(() => setBufVer(v => v + 1), () => {});
    setSheet(null);
    setFresh(!mixRef.current!.clips.some(c => c.soundId === s.id));
    setPartSound(s);
  }
  // Closing the sheet of a song added just for it (Cancel, close or tap outside) takes the unused song out again.
  function closePart() {
    const s = partSound;
    setPartSound(null);
    if (s && fresh && !mixRef.current!.clips.some(c => c.soundId === s.id)) change(m => ({ ...m, sounds: m.sounds.filter(x => x.id !== s.id) }));
  }
  function addPart(sound: Sound, from: number, to: number, trackId: string, blend: boolean) {
    let m = mixRef.current!;
    let prev: Clip | null;
    if (view === "simple") {
      // Simple view: the new part goes after the last part of the mix, on another track when it blends.
      prev = m.clips.filter(c => !isFx(c.soundId)).reduce<Clip | null>((a, c) => (!a || clipEnd(c) > clipEnd(a) ? c : a), null);
      trackId = prev?.trackId ?? m.tracks[0].id;
      if (blend && prev) {
        let other = m.tracks.find(t => t.id !== prev!.trackId);
        if (!other) { other = { id: newId(6), name: `Track ${m.tracks.length + 1}`, volume: 1, muted: false }; m = { ...m, tracks: [...m.tracks, other] }; }
        trackId = other.id;
      }
    } else {
      const onTrack = m.clips.filter(c => c.trackId === trackId);
      prev = onTrack.reduce<Clip | null>((a, c) => (!a || clipEnd(c) > clipEnd(a) ? c : a), null);
    }
    const b = blend && prev ? Math.min(1, (to - from) / 2, clipLength(prev) / 2) : 0;
    const clip: Clip = { id: newId(), trackId, soundId: sound.id, start: prev ? Math.max(0, clipEnd(prev) - b) : 0, from, to, fadeIn: b, fadeOut: 0, volume: 1 };
    commit({
      ...m,
      clips: [...m.clips.map(c => (prev && c.id === prev.id && b ? { ...c, fadeOut: Math.max(c.fadeOut, b) } : c)), clip],
    });
    setPartSound(null); select(clip.id);
    const total = Math.max(len, clipEnd(clip));
    if (len === 0 || total * pps > vpW.current * 2.5) setPps(fitPps(vpW.current || window.innerWidth, total));
    toast(`Added ${sound.name} at ${fmt(clip.start, false)}`);
  }
  // A sound effect goes in at the playhead, on the first track that is free there.
  function addEffect(s: Sound) {
    const m = mixRef.current!;
    const t = engine.time;
    const free = (tid: string) => !m.clips.some(c => c.trackId === tid && c.start < t + s.length && clipEnd(c) > t);
    let tracks = m.tracks;
    let track = [...tracks].reverse().find(tr => free(tr.id));
    if (!track) { track = { id: newId(6), name: "Sound FX", volume: 1, muted: false }; tracks = [...tracks, track]; }
    const clip: Clip = { id: newId(), trackId: track.id, soundId: s.id, start: t, from: 0, to: s.length, fadeIn: 0, fadeOut: 0, volume: 1 };
    commit({ ...m, tracks, sounds: m.sounds.some(x => x.id === s.id) ? m.sounds : [...m.sounds, { ...s, kind: "fx" }], clips: [...m.clips, clip] });
    engine.load(s.id).then(() => setBufVer(v => v + 1), () => {});
    setSheet(null); select(clip.id);
    toast(`Added ${s.name} to Sound FX at ${fmt(t, false)}`);
  }
  function updateClip(cid: string, patch: Partial<Clip>, phase?: Phase) {
    // A shorter part (trim, speed) shortens its fades so both still fit in it.
    changeLive(m => ({ ...m, clips: m.clips.map(c => (c.id === cid ? fitFades({ ...c, ...patch }) : c)) }), phase);
  }
  // Simple view: removing a song part closes the gap. The next song part takes its place (keeping the blend the
  // removed part had with the one before), and every later part and sound effect moves left with it.
  // Tracks view leaves everything where it is. Undo puts the mix back exactly.
  function removeClip(cid: string) {
    const before = mixRef.current!;
    const c = before.clips.find(x => x.id === cid); if (!c) return;
    const songsLeft = before.clips.filter(x => x.id !== cid && !isFx(x.soundId));
    let shift = 0;
    if (view === "simple" && !isFx(c.soundId)) {
      const prevEnd = Math.max(-Infinity, ...songsLeft.filter(x => x.start <= c.start).map(clipEnd));
      const later = songsLeft.filter(x => x.start > c.start + 0.01);
      if (later.length && clipEnd(c) > prevEnd) shift = Math.max(0, Math.min(...later.map(x => x.start)) - c.start);
    }
    const moves = (x: Clip) => shift > 0 && (isFx(x.soundId) ? x.start >= clipEnd(c) - 0.01 : x.start > c.start + 0.01);
    change(m => ({ ...m, clips: m.clips.filter(x => x.id !== cid).map(x => (moves(x) ? { ...x, start: Math.max(0, Math.round((x.start - shift) * 1000) / 1000) } : x)) }));
    select(null);
    toast("Part removed", { label: "Undo", run: () => {
      if (past.current[past.current.length - 1] === before) undo();
      else commit({ ...mixRef.current!, clips: [...mixRef.current!.clips.map(x => before.clips.find(y => y.id === x.id && moves(y)) ?? x), c] });
    } });
  }
  function splitClip(c: Clip) {
    const t = engine.time;
    if (!(t > c.start + 0.1 && t < clipEnd(c) - 0.1)) { toast("Tap the time ruler over this part, then Split"); return; }
    const cut = c.from + (t - c.start) * (c.speed ?? 1);
    const b: Clip = { ...c, id: newId(), start: t, from: cut, fadeIn: 0 };
    change(m => ({ ...m, clips: m.clips.flatMap(x => (x.id === c.id ? [{ ...x, to: cut, fadeOut: 0 }, b] : [x])) }));
    setSel(b.id);
    toast("Split at the playhead", { label: "Undo", run: undo });
  }
  function copyClip(c: Clip) {
    const pool = view === "simple" ? mixRef.current!.clips : mixRef.current!.clips.filter(x => x.trackId === c.trackId);
    const end = Math.max(0, ...pool.map(clipEnd));
    const d: Clip = { ...c, id: newId(), start: end };
    change(m => ({ ...m, clips: [...m.clips, d] }));
    setSel(d.id);
    toast("Copy added at the end", { label: "Undo", run: undo });
  }
  function updateTrack(tid: string, patch: Partial<Track>) {
    change(m => ({ ...m, tracks: m.tracks.map(t => (t.id === tid ? { ...t, ...patch } : t)) }));
  }
  function addTrack() {
    change(m => ({ ...m, tracks: [...m.tracks, { id: newId(6), name: `Track ${m.tracks.length + 1}`, volume: 1, muted: false }] }));
  }
  function removeSound(s: Sound) {
    change(m => ({ ...m, sounds: m.sounds.filter(x => x.id !== s.id) }));
    setPartSound(null);
    toast(`Removed ${s.name}`, { label: "Undo", run: undo });
  }
  // A cut or gap becomes a 2 s blend: the later part moves left to overlap the one before, and fades in while that one
  // fades out. In Simple view everything after it moves left too, so the rest of the mix keeps its order.
  function joinParts(j: Junction) {
    const m = mixRef.current!;
    const a = m.clips.find(c => c.id === j.out.id), b = m.clips.find(c => c.id === j.into.id);
    if (!a || !b) return;
    const len = Math.max(0.5, Math.min(2, clipLength(a) / 2, clipLength(b) / 2));
    const shift = b.start - (clipEnd(a) - len);
    if (shift <= 0) return;
    const moves = (x: Clip) => x.id === b.id || (view === "simple" && x.id !== a.id && x.start >= b.start - 0.01);
    let tracks = m.tracks, trackId = b.trackId;
    if (view === "tracks" && b.trackId === a.trackId) {
      // Tracks view: the blending part goes on a track that is free there, or a new one.
      const s0 = b.start - shift, s1 = s0 + clipLength(b);
      const free = tracks.find(t => t.id !== a.trackId && !m.clips.some(c => c.trackId === t.id && c.id !== b.id && c.start < s1 && clipEnd(c) > s0));
      if (free) trackId = free.id;
      else { const t = { id: newId(6), name: `Track ${tracks.length + 1}`, volume: 1, muted: false }; tracks = [...tracks, t]; trackId = t.id; }
    }
    const r3 = (t: number) => Math.max(0, Math.round(t * 1000) / 1000);
    commit({
      ...m, tracks,
      clips: m.clips.map(x => {
        if (x.id === a.id) return { ...x, fadeOut: Math.max(x.fadeOut, len) };
        if (x.id === b.id) return { ...x, start: r3(x.start - shift), fadeIn: Math.max(x.fadeIn, len), trackId };
        return moves(x) ? { ...x, start: r3(x.start - shift) } : x;
      }),
    });
    setActiveBlend(`${a.id}-${b.id}`);
    toast(`Blended at ${fmt(clipEnd(a) - len, false)}`, { label: "Undo", run: undo });
  }
  const minPps = vpW.current && len > 0 ? fitPps(vpW.current, len) : 1;
  const zoom = (f: number) => setPps(p => Math.max(minPps, Math.min(200, p * f)));
  // A blend: zoom in so it and a little of both songs fill the view, and park the playhead just before it.
  function focusBlend(b: Blend) {
    const span = Math.max(16, (b.b - b.a) * 4);
    setPps(Math.max(minPps, Math.min(60, (vpW.current - PAD * 2) / span)));
    setFocus({ a: b.a, b: b.b, key: Date.now() });
    setActiveBlend(b.key);
    if (!engine.playing) seek(Math.max(0, b.a - 2));
  }
  const playBlend = (b: Blend) => {
    if (playing && blendPlay === b.key) { pause(); return; }
    setActiveBlend(b.key); play(Math.max(0, b.a - 4), b.b + 4).then(() => setBlendPlay(b.key));
  };

  // One status in the header: loading or preparing audio first, then saving, then Saved.
  const busy = save === "error" ? "" : mix.clips.some(c => !engine.buffers.has(c.soundId)) ? "Loading songs" : preparing ? "Preparing" : save === "saving" ? "Saving" : "";
  const saveLabel = save === "error" ? "Not saved, retrying" : busy || "Saved";
  const songs = (
    <Songs mix={mix} colorOf={colorOf} loaded={sid => engine.buffers.has(sid)} onAdd={addSound}
      onOpen={s => { setSheet(null); setFresh(false); setPartSound(s); }} incoming={incoming} onIncoming={() => setIncoming(null)} focusLink={linkFocus} />
  );
  const fxLib = <FxLibrary onAdd={addEffect} atLabel={fmt(now, false)} />;
  const playPart = (c: Clip) => play(c.start, clipEnd(c));
  const inspector = (section: Section) => selClip && (
    <Inspector mix={mix} clip={selClip} preparing={preparing} section={section} color={colorOf(selClip.soundId)} grid={gridOf(selClip.soundId)}
      ready={engine.buffers.has(selClip.soundId)} onChange={(p, phase) => updateClip(selClip.id, p, phase)} />
  );
  const toolName = (t: Section) => (t === "fades" && selClip && noFades(selClip) ? "Volume" : SECTION_TITLES[t]);
  const fxSel = !!selClip && isFx(selClip.soundId);
  const canSplit = !!selClip && now > selClip.start + 0.1 && now < clipEnd(selClip) - 0.1;
  // Phones: Play and Duplicate sit behind a "more" button next to Done; Split and Delete are in the bottom bar.
  const moreMenu = selClip && (
    <span className="pp-more">
      <button className="ed-icon" onClick={() => setPartMenu(o => !o)} aria-label="More for this part" aria-haspopup="menu" aria-expanded={partMenu}>
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>
      </button>
      {partMenu && <>
        <span className="ed-menu-catch" onPointerDown={() => setPartMenu(false)} />
        <div className="ed-menu ed-menu-top" role="menu" aria-label="Part">
          <button role="menuitem" onClick={() => { setPartMenu(false); playPart(selClip); }}><Icon name="play" size={20} />Play part</button>
          <button role="menuitem" onClick={() => { setPartMenu(false); copyClip(selClip); }}><Icon name="copy" size={20} />Duplicate</button>
        </div>
      </>}
    </span>
  );
  // The selected part, the same on both widths: cover, name, its place in the mix, then one group of settings.
  // Phones pick the group in the bottom bar and keep the actions in a menu; wide screens show tabs and an action row.
  const partPanel = selClip && !fxSel && (
    <section className="pp" aria-label="Selected part">
      <div className="pp-head">
        <SongTile name={nameOf(selClip.soundId)} color={colorOf(selClip.soundId)} size={44} />
        <div className="pp-title">
          <strong>{nameOf(selClip.soundId)}</strong>
          <span className="ed-meta">In mix {span(selClip.start, clipEnd(selClip))} · {dur(clipLength(selClip))}</span>
        </div>
        {!wide && moreMenu}
        <button className="ed-done" onClick={() => select(null)}>Done</button>
      </div>
      {wide && (
        <PartActions canSplit={canSplit} onPlay={() => playPart(selClip)}
          onSplit={() => splitClip(selClip)} onCopy={() => copyClip(selClip)} onRemove={() => removeClip(selClip.id)} />
      )}
      {wide && (
        <div className="ed-seg ed-seg-fill pp-tabs" role="tablist" aria-label="Part settings">
          {(["trim", "fades", "speed", "effects"] as Section[]).map(t => (
            <button key={t} role="tab" aria-selected={tool === t} className={tool === t ? "ed-seg-on" : ""} onClick={() => setTool(t)}>{toolName(t)}</button>
          ))}
        </div>
      )}
      <div className="pp-body">{inspector(tool)}</div>
    </section>
  );
  // A selected sound effect: where it starts, its volume, Duplicate and Delete. Nothing else applies to a short sound.
  const fxPanel = selClip && fxSel && (
    <section className="pp pp-fxp" aria-label="Selected sound">
      <div className="pp-head">
        <span className="pl-fx pp-fx"><Icon name="bolt" size={20} /></span>
        <div className="pp-title">
          <strong>{nameOf(selClip.soundId)}</strong>
          <span className="ed-meta">Sound · {dur(clipLength(selClip))}</span>
        </div>
        <button className="ed-done" onClick={() => select(null)}>Done</button>
      </div>
      <div className="ins-inline">
        <span className="ed-label">Starts at</span>
        <TimeInput bare id={`fx-start-${selClip.id}`} label="Starts in the mix at" value={selClip.start} onChange={v => updateClip(selClip.id, { start: v })} />
      </div>
      <div className="ed-field">
        <span className="ed-label ed-label-row"><span>Volume</span><span className="ed-value">{Math.round(selClip.volume * 100)}%</span></span>
        <VolumeRange value={selClip.volume} label="Sound volume" onChange={v => updateClip(selClip.id, { volume: v })} />
      </div>
      <div className="pp-fx-acts">
        <button className="ed-btn ed-btn-secondary" onClick={() => copyClip(selClip)}><Icon name="copy" size={18} />Duplicate</button>
        <button className="ed-btn ed-btn-quiet ed-btn-danger" onClick={() => removeClip(selClip.id)}><Icon name="trash" size={18} />Delete</button>
      </div>
    </section>
  );
  const selPanel = fxSel ? fxPanel : partPanel;

  const viewToggle = (
    <div className="ed-seg ed-view" role="radiogroup" aria-label="Timeline view">
      <button role="radio" aria-checked={view === "simple"} className={view === "simple" ? "ed-seg-on" : ""} onClick={() => setView("simple")} title="Songs in one row">
        {wide && <Icon name="rows" size={16} />}Simple
      </button>
      <button role="radio" aria-checked={view === "tracks"} className={view === "tracks" ? "ed-seg-on" : ""} onClick={() => setView("tracks")} title="Tracks with volume and mute">
        {wide && <Icon name="layers" size={16} />}Tracks
      </button>
    </div>
  );

  function onDrop(e: React.DragEvent) {
    e.preventDefault(); setDropping(false); dragDepth.current = 0;
    const files = Array.from(e.dataTransfer.files);
    if (!files.length) return;
    openSongs();
    setIncoming(files);
  }

  // ---------- the space under the timeline ----------
  // Only real blends; cuts and gaps are the "+" marks on the timeline (they pulse once when the editor opens).
  // No blends yet but a "+" to tap: the list waits until there is one.
  const blendList = (blends.length > 0 || !joins.length) && (
    <section className="bl" aria-label="Blends">
      <h3 className="ed-sub">Blends<span className="ed-count">{blends.length}</span></h3>
      {blends.length > 0 && (
        <ul className="bl-list">
          {blends.map(b => (
            <li key={b.key}>
              <BlendRow from={nameOf(b.out.soundId)} to={nameOf(b.into.soundId)} at={fmt(b.a, false)} len={dur(b.b - b.a)}
                colors={[colorOf(b.out.soundId), colorOf(b.into.soundId)]} active={activeBlend === b.key}
                playing={playing && blendPlay === b.key} onClick={() => focusBlend(b)} onPlay={() => playBlend(b)} />
            </li>
          ))}
        </ul>
      )}
      {!blends.length && <p className="bl-none">Add another song to blend into this one.</p>}
    </section>
  );
  const inOrder = [...mix.clips].sort((a, b) => Number(isFx(a.soundId)) - Number(isFx(b.soundId)) || a.start - b.start);
  const showParts = wide || partsOpen;
  const partList = (
    <section className="bl" aria-label="Parts">
      {wide ? <h3 className="ed-sub">Parts<span className="ed-count">{mix.clips.length}</span></h3> : (
        <button className="ed-sub pl-toggle" aria-expanded={partsOpen} aria-controls="ed-parts" onClick={() => setPartsOpen(o => !o)}>
          Parts<span className="ed-count">{mix.clips.length}</span><Icon name="chevron" size={18} />
        </button>
      )}
      {showParts && <ul className="pl-list" id="ed-parts">
        {inOrder.map(c => (
          <li key={c.id}>
            <button className={`pl-row${sel === c.id ? " pl-row-on" : ""}`} onClick={() => select(c.id)}>
              {isFx(c.soundId) ? <span className="pl-fx"><Icon name="bolt" size={16} /></span>
                : <SongTile name={nameOf(c.soundId)} color={colorOf(c.soundId)} size={36} />}
              <span className="bl-text">
                <span className="pl-name">{nameOf(c.soundId)}</span>
                <span className="ed-meta">{span(c.start, clipEnd(c))}</span>
              </span>
              <span className="pl-len">{dur(clipLength(c))}</span>
              <Icon name="chevron" size={16} />
            </button>
          </li>
        ))}
      </ul>}
    </section>
  );
  const overview = <div className="ed-lists">{blendList}{partList}</div>;
  const startSteps = (
    <section className="ed-start" aria-label="How to start">
      <ol>
        <li><span className="ed-step"><Icon name="music" size={18} /></span>Add songs</li>
        <li><span className="ed-step"><Icon name="trim" size={18} /></span>Pick the bits</li>
        <li><span className="ed-step"><Icon name="layers" size={18} /></span>Blend them</li>
      </ol>
    </section>
  );
  const selTrack = view === "tracks" ? mix.tracks.find(t => t.id === trackSel) : undefined;
  // Wide screens: a track's name, mute and volume in the side panel. Phones open a small row under the track instead.
  const trackPanel = wide && selTrack && (() => {
    const t = selTrack, i = mix.tracks.indexOf(t), label = trackLabel(mix, t);
    return (
      <section className="tk" aria-label={`Track ${i + 1}`}>
        <div className="pp-head">
          <span className="tl-num tl-num-lg">{i + 1}</span>
          <div className="pp-title"><strong title={label}>{label}</strong><span className="ed-meta">Track {i + 1}</span></div>
          <button className="ed-done" onClick={() => setTrackSel(null)}>Done</button>
        </div>
        <label className="ed-field">
          <span className="ed-label">Name</span>
          <input key={t.id} className="ed-input" defaultValue={label} maxLength={40}
            onBlur={e => { const v = e.currentTarget.value.trim(); if (v !== label) updateTrack(t.id, { name: v || `Track ${i + 1}` }); }}
            onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} />
        </label>
        <div className="ed-field">
          <span className="ed-label ed-label-row"><span>Volume</span><span className="ed-value">{t.muted ? "Muted" : `${Math.round(t.volume * 100)}%`}</span></span>
          <div className={`tv-row${t.muted ? " tv-muted" : ""}`}>
            <button className={`ed-icon tv-mute${t.muted ? " ed-icon-off" : ""}`} aria-pressed={t.muted}
              aria-label={t.muted ? `Turn ${label} on` : `Mute ${label}`} onClick={() => updateTrack(t.id, { muted: !t.muted })}>
              <Icon name={t.muted ? "mute" : "volume"} size={22} />
            </button>
            <VolumeRange value={t.volume} label="Track volume" onChange={v => updateTrack(t.id, { volume: v, muted: false })} />
          </div>
        </div>
      </section>
    );
  })();
  const below = selClip && !wide ? selPanel : hasParts ? overview : startSteps;

  const histBtns = (
    <div className="ed-hist">
      <button className="ed-icon" onClick={undo} disabled={!past.current.length} aria-label="Undo" title="Undo"><Icon name="undo" size={20} /></button>
      <button className="ed-icon" onClick={redo} disabled={!future.current.length} aria-label="Redo" title="Redo"><Icon name="redo" size={20} /></button>
    </div>
  );

  const status = (
    <span className={`ed-save ed-save-${save === "error" ? "error" : busy ? "busy" : "saved"}`} role="status" aria-label={saveLabel} title={saveLabel}>
      {save === "error" ? <span className="ed-save-dot" /> : busy ? <span className="ed-spin" /> : <Icon name="check" size={12} />}
      <span className="ed-save-text">{save === "error" ? "Not saved" : saveLabel}</span>
    </span>
  );

  return (
    <div className={`ed${wide ? " ed-wide" : " ed-phone"}${selClip && !wide ? " ed-has-sel" : ""}${sheetOpen ? " ed-sheet-open" : ""}`}
      onDragEnter={e => { if (e.dataTransfer.types.includes("Files")) { dragDepth.current++; setDropping(true); } }}
      onDragOver={e => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDropping(true); } }}
      onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDropping(false); }}
      onDrop={onDrop}>
      <header className="ed-head">
        <button className="ed-back" onClick={() => go("/")} aria-label="Back to mixes"><Icon name="back" size={20} />{wide && <span>Mixes</span>}</button>
        <div className={`ed-title${isCopy ? " ed-title-copy" : ""}`}>
          <input className="mix-name-input" value={shownName} maxLength={120} aria-label="Mix name" title={shownNameOf(mix.name)}
            onFocus={() => setEditingName(true)}
            onChange={e => change(m => ({ ...m, name: e.target.value + copyTag }))}
            onBlur={() => { setEditingName(false); document.title = shownNameOf(mixRef.current!.name); }} />
          {wide ? status : !editingName && (
            // Phones: the status sits on a small line under the name, so the name keeps its room.
            <span className="ed-title-meta">{status}</span>
          )}
        </div>
        {wide ? (
          <div className="ed-head-actions">
            {histBtns}
            <button className="ed-btn ed-btn-ghost" onClick={() => setExporting("download")} aria-label="Download MP3" disabled={!hasParts}>
              <Icon name="download" size={20} />Download
            </button>
            <button className="ed-btn ed-btn-secondary" onClick={() => setExporting("share")} aria-label="Share mix" disabled={!hasParts}>
              <Icon name="share" size={20} />Share
            </button>
          </div>
        ) : (
          <div className="ed-head-actions">
            {histBtns}
            <button className="ed-icon" onClick={() => setExportMenu(m => !m)} aria-label="Share or download" aria-haspopup="menu"
              aria-expanded={exportMenu} disabled={!hasParts}><Icon name="share" size={20} /></button>
            {exportMenu && <>
              <span className="ed-menu-catch" onPointerDown={() => setExportMenu(false)} />
              <div className="ed-menu ed-menu-top" role="menu" aria-label="Share or download">
                <button role="menuitem" onClick={() => { setExportMenu(false); setExporting("share"); }}><Icon name="link" size={20} />Share link</button>
                <button role="menuitem" onClick={() => { setExportMenu(false); setExporting("download"); }}><Icon name="download" size={20} />Download MP3</button>
              </div>
            </>}
          </div>
        )}
      </header>

      <div className="ed-transport">
        <button className={`ed-play${nudgePlay ? " ed-play-nudge" : ""}`} onClick={() => (playing ? pause() : play())} aria-label={playing ? "Pause" : "Play"} disabled={!hasParts}>
          <Icon name={playing ? "pause" : "play"} size={24} />
        </button>
        <span className="ed-clock">
          <span className="ed-clock-main"><strong>{fmt(now, false)}</strong><span> / {fmt(len, false)}</span></span>
        </span>
        <div className="ed-transport-end">
          {viewToggle}
          <div className="ed-zoom">
            <button className="ed-icon" onClick={() => zoom(1 / 1.5)} aria-label="Zoom out" title="Zoom out" disabled={!hasParts || pps <= minPps + 0.001}><Icon name="zoomOut" size={20} /></button>
            <button className="ed-icon" onClick={() => zoom(1.5)} aria-label="Zoom in" title="Zoom in" disabled={!hasParts}><Icon name="zoomIn" size={20} /></button>
          </div>
        </div>
      </div>

      <div className="ed-body">
        <main className="ed-main">
          <div className="ed-timeline">
            <Timeline mix={mix} pps={pps} sel={sel} now={now} playing={playing} bufVer={bufVer} compact={!wide} view={view}
              colorOf={colorOf} isFx={isFx} onSelect={select} onSeek={seek}
              onLive={setLive} onCommit={before => commit(mixRef.current!, before)}
              onTrack={updateTrack} onAddTrack={addTrack}
              onTrackOpen={tid => { select(null); setTrackSel(t => (t === tid ? null : tid)); if (wide) setPanel("part"); }} trackSel={trackSel} pulse={pulse}
              onJoin={joinParts} laneH={selClip && !fxSel ? 136 : 212}
              onViewport={onViewport} focus={focus} activeBlend={activeBlend} height={wide ? Math.round(vh * 0.5) : undefined}
              onBlend={key => { const b = blends.find(x => x.key === key); if (b) focusBlend(b); }}
              emptyLabel={songsOnly.length ? "Choose a part" : "Add a song"} onEmpty={() => openSongs()} />
          </div>
          <div className="ed-below">{below}</div>
        </main>

        {wide && partSound && (
          <aside className="ed-panel">
            <div className="ed-panel-body">
              <PartSheet key={partSound.id} inline sound={partSound} mix={mix} color={colorOf(partSound.id)} showTracks={view === "tracks"} fresh={fresh}
                grid={gridOf(partSound.id)} onClose={closePart}
                onAdd={(f, t, tr, b) => addPart(partSound, f, t, tr, b)} onRemove={() => removeSound(partSound)} />
            </div>
          </aside>
        )}
        {wide && !partSound && (
          <aside className="ed-panel">
            <div className="ed-seg ed-panel-tabs" role="tablist" aria-label="Panel">
              <button role="tab" aria-selected={panel === "songs"} className={panel === "songs" ? "ed-seg-on" : ""} onClick={() => setPanel("songs")}><Icon name="music" size={16} />Songs</button>
              <button role="tab" aria-selected={panel === "fx"} className={panel === "fx" ? "ed-seg-on" : ""} onClick={() => setPanel("fx")}><Icon name="bolt" size={16} />Sound</button>
              <button role="tab" aria-selected={panel === "part"} className={panel === "part" ? "ed-seg-on" : ""} onClick={() => setPanel("part")}>
                <Icon name="sliders" size={16} />{!selClip && selTrack ? "Track" : "Part"}
              </button>
            </div>
            <div className="ed-panel-body">
              {panel === "songs" && songs}
              {panel === "fx" && fxLib}
              {panel === "part" && (selClip ? selPanel : selTrack ? trackPanel : (
                <div className="ed-panel-empty">
                  <span className="ed-step"><Icon name="sliders" size={20} /></span>
                  <p>Select a part to edit it.</p>
                </div>
              ))}
            </div>
          </aside>
        )}
      </div>

      {!wide && (
        <nav className={`ed-bar${fxSel ? " ed-bar-hidden" : ""}`} aria-label={selClip ? "Part tools" : "Add"}>
          {selClip ? (
            <>
              <BarBtn icon="trim" label="Trim" on={tool === "trim"} onClick={() => setTool("trim")} />
              <BarBtn icon={noFades(selClip) ? "volume" : "wave"} label={noFades(selClip) ? "Volume" : "Fades"} on={tool === "fades"} onClick={() => setTool("fades")} />
              <BarBtn icon="clock" label="Speed" on={tool === "speed"} onClick={() => setTool("speed")} />
              <BarBtn icon="sliders" label="Effects" on={tool === "effects"} onClick={() => setTool("effects")} />
              <span className="ed-bar-sep" aria-hidden="true" />
              <BarBtn icon="split" label="Split" dim={!canSplit} onClick={() => splitClip(selClip)} />
              <BarBtn icon="trash" label="Delete" danger onClick={() => removeClip(selClip.id)} />
            </>
          ) : (
            <>
              <BarBtn icon="plus" label="Add" onClick={() => openSongs()} />
              <BarBtn icon="bolt" label="Sound FX" onClick={() => { setSel(null); setTrackSel(null); setSheet("fx"); }} />
            </>
          )}
        </nav>
      )}

      {!wide && sheet === "songs" && <Sheet title="Add songs" onClose={() => setSheet(null)} size="tall">{songs}</Sheet>}
      {!wide && sheet === "fx" && <Sheet title="Sound FX" onClose={() => setSheet(null)} size="tall">{fxLib}</Sheet>}
      {partSound && !wide && (
        <PartSheet key={partSound.id} sound={partSound} mix={mix} color={colorOf(partSound.id)} showTracks={view === "tracks"} fresh={fresh}
          grid={gridOf(partSound.id)} onClose={closePart}
          onAdd={(f, t, tr, b) => addPart(partSound, f, t, tr, b)} onRemove={() => removeSound(partSound)} />
      )}
      {exporting && (
        <ExportSheet mix={mix} mode={exporting} onClose={() => setExporting(null)}
          onShared={(sid, at) => { mixRef.current = { ...mixRef.current!, shareId: sid, sharedAt: at }; }} />
      )}
      {dropping && <div className="ed-drop" aria-hidden="true"><Icon name="upload" size={28} /><span>Drop to add songs</span></div>}
      <Toasts />
    </div>
  );
}

// A bottom bar button: a tool (pressed while its settings show) or an action (Split, Delete: no pressed state).
function BarBtn({ icon, label, onClick, on, dim, danger }: { icon: string; label: string; onClick: () => void; on?: boolean; dim?: boolean; danger?: boolean }) {
  return (
    <button className={`ed-bar-btn${on ? " ed-bar-on" : ""}${dim ? " ed-bar-dim" : ""}${danger ? " ed-bar-danger" : ""}`} onClick={onClick}
      aria-pressed={on === undefined ? undefined : on} aria-disabled={dim || undefined}>
      <span className="ed-bar-icon"><Icon name={icon} size={20} /></span>
      <span className="ed-bar-label">{label}</span>
    </button>
  );
}
