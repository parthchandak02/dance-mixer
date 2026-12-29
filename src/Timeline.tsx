import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Clip, Mix } from "./types";
import { clipEnd, clipLength, mixLength } from "./types";
import { engine } from "./engine";
import { dur, fmt } from "./time";
import { Icon } from "./icons";

export type View = "simple" | "tracks";
type DragKind = "move" | "trimL" | "trimR" | "fadeIn" | "fadeOut";

export const RULER = 28;  // ruler height
export const PAD = 20;    // space before 0:00 so the left handle of a part at the start stays reachable
export const TAIL = 28;   // room after the last part when the whole mix fits
const OV = 28;            // overview strip height
const PEAKS_PER_SEC = 100;

const TROW = 64;          // phones: the open track's name and volume row
// Fades shortened so fade in plus fade out fits in the part (after a trim or speed change made it shorter).
export function fitFades(c: Clip): Clip {
  const len = clipLength(c);
  if (c.fadeIn + c.fadeOut <= len + 0.001) return c;
  const fi = Math.min(c.fadeIn, len), fo = Math.max(0, Math.min(c.fadeOut, len - fi));
  return { ...c, fadeIn: Math.floor(fi * 1000) / 1000, fadeOut: Math.floor(fo * 1000) / 1000 };
}

// Zoom that fits the whole mix into a timeline this wide.
export const fitPps = (w: number, len: number) => (len > 0 ? Math.max(0.2, Math.min(60, (w - PAD * 2 - TAIL) / len)) : 14);

// Loudness per 10 ms (RMS, scaled to the song's loudest moment) for drawing. Peaks alone sit at full scale
// for most mastered songs, so the waveform would be a flat block.
const levelCache = new WeakMap<AudioBuffer, Float32Array>();
export function levelsFor(soundId: string): Float32Array | undefined {
  const buf = engine.buffers.get(soundId);
  if (!buf) return undefined;
  let out = levelCache.get(buf);
  if (out) return out;
  const n = Math.ceil(buf.duration * PEAKS_PER_SEC);
  out = new Float32Array(n);
  const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
  const step = buf.sampleRate / PEAKS_PER_SEC;
  let max = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * step), b = Math.min(buf.length, Math.floor((i + 1) * step));
    let sum = 0, k = 0;
    for (let j = a; j < b; j += 3) { sum += L[j] * L[j] + R[j] * R[j]; k += 2; }
    const v = k ? Math.sqrt(sum / k) : 0;
    out[i] = v;
    if (v > max) max = v;
  }
  if (max > 0) for (let i = 0; i < n; i++) out[i] /= max;
  levelCache.set(buf, out);
  return out;
}

// Where a part's one-line name goes: clear of blend bands at either end when that leaves room for it.
// A part too narrow for a readable name shows none (the Parts list names it).
function labelFit(w: number, lead: number, trail: number, h: number) {
  const ox = lead > 0 && w - lead > 64 ? lead : 0;
  const cut = trail > 0 && w - ox - trail > 64 ? trail : 0;
  const room = w - ox - cut - 16;
  return { ox, cut, room, inside: h >= 26 && room >= 40 };
}

function seeded(id: string) { let h = 2166136261; for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0) / 4294967296; }

// Waveform as a mirrored, filled loudness envelope in the song's colour. Fades shape the envelope, so a fade
// reads as a ramp. Without levels yet, a faint placeholder shape (the part shimmers over it while the song loads).
export function drawWave(canvas: HTMLCanvasElement, levels: Float32Array | undefined, from: number, to: number, color: string,
  opt: { alpha?: number; fadeIn?: number; fadeOut?: number; len?: number; seed?: string } = {}) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(canvas.clientWidth)), h = Math.max(1, Math.round(canvas.clientHeight));
  if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
  if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
  const g = canvas.getContext("2d");
  if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  if (to <= from) return;
  const step = 2, n = Math.max(2, Math.ceil(w / step) + 1), mid = h / 2;
  const vals = new Float32Array(n);
  if (levels) {
    const a = from * PEAKS_PER_SEC, span = (to - from) * PEAKS_PER_SEC;
    for (let i = 0; i < n; i++) {
      const i0 = Math.floor(a + (i / n) * span), i1 = Math.max(i0 + 1, Math.floor(a + ((i + 1) / n) * span));
      let m = 0, s = 0, k = 0;
      for (let j = i0; j < i1 && j < levels.length; j++) { const v = levels[j]; if (v > m) m = v; s += v; k++; }
      vals[i] = Math.min(1, 0.65 * m + 0.35 * (k ? s / k : 0));
    }
  } else {
    const r = seeded(opt.seed ?? "x") * 40;
    for (let i = 0; i < n; i++) vals[i] = 0.42 + 0.2 * Math.sin(i / 7 + r) * Math.sin(i / 19 + r * 2) + 0.08 * Math.sin(i / 3 + r);
  }
  // Light smoothing so the edge reads as a shape, not noise.
  const sm = new Float32Array(n);
  for (let i = 0; i < n; i++) sm[i] = (vals[Math.max(0, i - 1)] + 2 * vals[i] + vals[Math.min(n - 1, i + 1)]) / 4;
  const len = opt.len ?? (to - from), fi = opt.fadeIn ?? 0, fo = opt.fadeOut ?? 0;
  const gain = (x: number) => {
    const t = (x / w) * len;
    let gn = 1;
    if (fi > 0) gn = Math.min(gn, t / fi);
    if (fo > 0) gn = Math.min(gn, (len - t) / fo);
    return Math.max(0, Math.min(1, gn));
  };
  const half = (i: number) => Math.max(0.75, Math.pow(sm[i], 0.85) * gain(i * step) * (mid - 1));
  g.beginPath();
  g.moveTo(0, mid);
  for (let i = 0; i < n; i++) g.lineTo(Math.min(w, i * step), mid - half(i));
  for (let i = n - 1; i >= 0; i--) g.lineTo(Math.min(w, i * step), mid + half(i));
  g.closePath();
  g.fillStyle = color;
  g.globalAlpha = levels ? (opt.alpha ?? 0.9) : 0.16;
  g.fill();
  g.globalAlpha = 1;
}

// A track's shown name: the name someone gave it, else its first song's name ("Track 2" until it has a song).
const DEFAULT_NAME = /^(Track \d+|Sound FX)$/;
export const userNamed = (t: Mix["tracks"][number]) => !DEFAULT_NAME.test(t.name.trim()) && t.name.trim() !== "";
export function trackLabel(mix: Mix, t: Mix["tracks"][number]) {
  if (userNamed(t)) return t.name;
  const first = [...mix.clips].filter(c => c.trackId === t.id).sort((a, b) => a.start - b.start)[0];
  return (first && mix.sounds.find(s => s.id === first.soundId)?.name) || t.name;
}

// Where song parts overlap: one blend per pair, in time order.
export type Blend = { key: string; a: number; b: number; out: Clip; into: Clip };
export function blendsOf(mix: Mix, isFx: (soundId: string) => boolean): Blend[] {
  const songs = mix.clips.filter(c => !isFx(c.soundId)).sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  const out: Blend[] = [];
  for (let i = 0; i < songs.length; i++) for (let j = i + 1; j < songs.length; j++) {
    const s = songs[j].start, e = Math.min(clipEnd(songs[i]), clipEnd(songs[j]));
    if (e - s > 0.05) out.push({ key: `${songs[i].id}-${songs[j].id}`, a: s, b: e, out: songs[i], into: songs[j] });
  }
  return out.sort((x, y) => x.a - y.a);
}

// Where one song part meets the next without a blend: a cut (end to start) or a gap. Each gets a "+" that blends it.
export type Junction = { key: string; at: number; gap: number; out: Clip; into: Clip };
export function junctionsOf(mix: Mix, isFx: (soundId: string) => boolean): Junction[] {
  const songs = mix.clips.filter(c => !isFx(c.soundId)).sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  const out: Junction[] = [];
  let last: Clip | null = null;
  for (const c of songs) {
    if (last) {
      const end = clipEnd(last);
      if (c.start >= end - 0.05) out.push({ key: `j-${last.id}-${c.id}`, at: end, gap: Math.max(0, c.start - end), out: last, into: c });
    }
    if (!last || clipEnd(c) > clipEnd(last)) last = c;
  }
  return out;
}

export default function Timeline(props: {
  mix: Mix; pps: number; sel: string | null; now: number; playing: boolean; bufVer: number; compact: boolean; view: View;
  colorOf: (soundId: string) => string; isFx: (soundId: string) => boolean;
  onSelect: (id: string | null) => void; onSeek: (t: number) => void;
  onLive: (m: Mix) => void; onCommit: (before: Mix) => void;
  onTrack: (id: string, patch: Partial<Mix["tracks"][number]>) => void; onAddTrack: () => void;
  onTrackOpen?: (id: string) => void; trackSel?: string | null;
  pulse?: string | null;   // a part that pulses gently once (the first part, the first time the editor opens)
  onJoin?: (j: Junction) => void;
  laneH?: number;    // phones: the Simple lane's height (shorter while a part is open under the timeline)
  onViewport?: (w: number) => void;
  focus?: { a: number; b: number; key: number } | null; activeBlend?: string | null; onBlend?: (key: string) => void;
  emptyLabel?: string; onEmpty?: () => void;
  height?: number;   // wide screens: the timeline grows to about this tall
}) {
  const { mix, pps, sel, now, playing, compact, view } = props;
  const simple = view === "simple";
  const scroller = useRef<HTMLDivElement>(null);
  const lanes = useRef<HTMLDivElement>(null);
  const ovRef = useRef<HTMLDivElement>(null);
  const drag = useRef<null | { kind: DragKind; id: string; x0: number; before: Mix; orig: Clip; moved: boolean; pointer: number }>(null);
  // The part whose fade is being dragged (shows a small time pill at the ramp's top end).
  const [fading, setFading] = useState<null | { id: string; kind: "fadeIn" | "fadeOut" }>(null);

  const [win, setWin] = useState({ l: 0, w: 0 });
  const len = mixLength(mix);
  // Room after the last part, and always at least the visible width so the grid never stops halfway.
  const total = Math.max(len + TAIL / pps, (win.w - PAD * 2) / pps, 1);
  const inner = total * pps + PAD * 2;
  const showOv = mix.clips.length > 0 && win.w > 0 && len * pps + PAD * 2 + TAIL > win.w + 4;
  const onViewport = props.onViewport;

  // Measure the visible width (for fit-to-screen and the overview window).
  useLayoutEffect(() => {
    const sc = scroller.current;
    if (!sc) return;
    const on = () => { setWin({ l: sc.scrollLeft, w: sc.clientWidth }); onViewport?.(sc.clientWidth); };
    on();
    const ro = new ResizeObserver(on);
    ro.observe(sc);
    return () => ro.disconnect();
  }, [view, onViewport]);

  // Simple view: one lane, capped so the space under it stays useful; sound effects get a labelled row under the songs.
  const fxClips = simple ? mix.clips.filter(c => props.isFx(c.soundId)) : [];
  const hasFxRow = fxClips.length > 0;
  const FXH = compact ? 62 : 68;      // "Sound FX" caption + chips
  const room = props.height ? props.height - RULER - OV - 12 : 0;   // lanes' share of the wanted height
  const laneH = compact ? props.laneH ?? 212 : Math.max(280, room);
  // Tracks view: lanes share the height (within limits), with one "+ Track" button under the last.
  const n = mix.tracks.length;
  const ADD = 60;
  const TRACK = compact ? 96 : Math.max(112, Math.min(168, Math.floor((room - ADD) / Math.max(1, n))));
  const nameOf = (id: string) => mix.sounds.find(s => s.id === id)?.name ?? "Song";
  const trackIdx = (id: string) => mix.tracks.findIndex(t => t.id === id);
  // Phones: an open track gets a small row under it (name and volume); the tracks under it move down to make room.
  const openIdx = !simple && compact ? mix.tracks.findIndex(t => t.id === props.trackSel) : -1;
  const ROW = openIdx >= 0 ? TROW : 0;
  const tTop = (i: number) => i * TRACK + (openIdx >= 0 && i > openIdx ? ROW : 0);
  const lanesH = simple ? laneH : n * TRACK + ROW + ADD;

  // Keep the playhead in view while playing.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !playing) return;
    const x = PAD + now * pps;
    if (x > el.scrollLeft + el.clientWidth - 48 || x < el.scrollLeft) el.scrollLeft = Math.max(0, x - 96);
  }, [now, playing, pps]);

  // A newly selected part scrolls into view.
  useEffect(() => {
    const el = scroller.current, c = mix.clips.find(x => x.id === sel);
    if (!el || !c) return;
    const x0 = PAD + c.start * pps, x1 = x0 + clipLength(c) * pps;
    if (x1 < el.scrollLeft + 40 || x0 > el.scrollLeft + el.clientWidth - 40) {
      const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollTo({ left: Math.max(0, x0 - 48), behavior: reduce ? "auto" : "smooth" });
    }
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  // Zooming keeps the playhead where it was on screen.
  const lastPps = useRef(pps);
  useLayoutEffect(() => {
    const el = scroller.current, prev = lastPps.current;
    lastPps.current = pps;
    if (!el || prev === pps) return;
    const screenX = PAD + now * prev - el.scrollLeft;
    el.scrollLeft = Math.max(0, PAD + now * pps - screenX);
    setWin({ l: el.scrollLeft, w: el.clientWidth });
  }, [pps]); // eslint-disable-line react-hooks/exhaustive-deps

  // Zoom to a blend: centre it once the new zoom has applied.
  const focusKey = props.focus?.key;
  useLayoutEffect(() => {
    const el = scroller.current, f = props.focus;
    if (!el || !f) return;
    el.scrollLeft = Math.max(0, PAD + ((f.a + f.b) / 2) * pps - el.clientWidth / 2);
    setWin({ l: el.scrollLeft, w: el.clientWidth });
  }, [focusKey, pps]); // eslint-disable-line react-hooks/exhaustive-deps

  const soundLen = (id: string) => mix.sounds.find(s => s.id === id)?.length ?? Infinity;

  function snap(t: number, self: string): number {
    const pts = [0, now];
    for (const c of mix.clips) if (c.id !== self) pts.push(c.start, clipEnd(c));
    const lim = 10 / pps;
    let best = t, d = lim;
    for (const p of pts) if (Math.abs(p - t) < d) { d = Math.abs(p - t); best = p; }
    return best === t ? Math.round(t * 10) / 10 : best;
  }

  function down(e: React.PointerEvent, c: Clip, kind: DragKind) {
    if (e.button > 0) return;
    e.stopPropagation();
    // On touch, the first tap only selects, so a swipe over parts still scrolls the timeline.
    if (kind === "move" && e.pointerType !== "mouse" && sel !== c.id) { props.onSelect(c.id); return; }
    props.onSelect(c.id);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { kind, id: c.id, x0: e.clientX, before: mix, orig: c, moved: false, pointer: e.pointerId };
    if (kind === "fadeIn" || kind === "fadeOut") setFading({ id: c.id, kind });
  }
  function move(e: React.PointerEvent) {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    const px = e.clientX - d.x0;
    if (!d.moved && Math.abs(px) < 4 && d.kind !== "move") return;
    const dx = px / pps;
    const o = d.orig;
    let c: Clip = o;
    if (d.kind === "move") {
      let trackId = o.trackId;
      if (!simple) {
        const rect = lanes.current!.getBoundingClientRect();
        const y = e.clientY - rect.top;
        const idx = Math.max(0, Math.min(d.before.tracks.length - 1, Math.floor((openIdx >= 0 && y >= tTop(openIdx) + TRACK ? y - ROW : y) / TRACK)));
        trackId = d.before.tracks[idx].id;
      }
      if (!d.moved && Math.abs(px) < 4 && trackId === o.trackId) return;
      let start = Math.max(0, o.start + dx);
      const l = clipLength(o);
      const s1 = snap(start, o.id), s2 = snap(start + l, o.id) - l;
      start = Math.abs(s1 - start) <= Math.abs(s2 - start) ? s1 : s2;
      c = { ...o, start: Math.max(0, start), trackId };
    } else if (d.kind === "trimL") {
      // Mix time moves by dx; song time moves by dx * speed.
      const sp = o.speed ?? 1;
      let start = Math.max(0, o.start + dx);
      start = snap(start, o.id);
      let from = o.from + (start - o.start) * sp;
      from = Math.min(o.to - 0.2, Math.max(0, from));
      c = fitFades({ ...o, from, start: o.start + (from - o.from) / sp });
    } else if (d.kind === "trimR") {
      const sp = o.speed ?? 1;
      const end = snap(o.start + (o.to - o.from) / sp + dx, o.id);
      let to = o.from + (end - o.start) * sp;
      to = Math.max(o.from + 0.2, Math.min(soundLen(o.soundId), to));
      c = fitFades({ ...o, to });
    } else if (d.kind === "fadeIn" || d.kind === "fadeOut") {
      // A fade fits in the part: fade in plus fade out is never longer than the part.
      const v = d.kind === "fadeIn" ? o.fadeIn + dx : o.fadeOut - dx;
      const room = clipLength(o) - (d.kind === "fadeIn" ? o.fadeOut : o.fadeIn);
      c = { ...o, [d.kind]: Math.floor(Math.min(room, Math.max(0, v)) * 10) / 10 };
    }
    d.moved = true;
    props.onLive({ ...d.before, clips: d.before.clips.map(x => (x.id === o.id ? c : x)) });
  }
  function up(e: React.PointerEvent) {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    drag.current = null;
    setFading(null);
    if (d.moved) props.onCommit(d.before);
  }
  // A tap on an empty lane moves the playhead and lets go of the part; a tap on the ruler only moves the playhead,
  // so the selected part stays open (to split it there).
  function seekAt(e: React.MouseEvent, keep = false) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    props.onSeek(Math.max(0, (e.clientX - rect.left - PAD) / pps));
    if (!keep) props.onSelect(null);
  }
  function ovTo(e: React.PointerEvent) {
    const r = ovRef.current!.getBoundingClientRect(), el = scroller.current!;
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    el.scrollLeft = Math.max(0, f * inner - el.clientWidth / 2);
  }

  // Ruler ticks: at least 64 px apart.
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300].find(s => s * pps >= 64) ?? 600;
  const ticks: number[] = [];
  for (let t = 0; t <= total; t += step) ticks.push(t);

  const blends = useMemo(() => blendsOf(mix, props.isFx), [mix.clips]); // eslint-disable-line react-hooks/exhaustive-deps
  const joins = useMemo(() => junctionsOf(mix, props.isFx), [mix.clips]); // eslint-disable-line react-hooks/exhaustive-deps
  // The later part's name starts after its blend, so the band never covers it.
  // ...and the earlier part's name stops before it.
  const { lead, trail } = useMemo(() => {
    const lead = new Map<string, number>(), trail = new Map<string, number>();
    if (simple) for (const b of blends) {
      lead.set(b.into.id, Math.max(lead.get(b.into.id) ?? 0, b.b - b.a));
      trail.set(b.out.id, Math.max(trail.get(b.out.id) ?? 0, clipEnd(b.out) - b.a));
    }
    return { lead, trail };
  }, [blends, simple]);
  // Later parts draw on top of earlier ones.
  const ordered = useMemo(() => [...mix.clips].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id)), [mix.clips]);

  const fits = new Map<string, ReturnType<typeof labelFit>>();
  const songTop = 10;
  const songH = laneH - songTop - 10 - (hasFxRow ? FXH + 8 : 0);
  const fxTop = songTop + songH + 8;   // the "Sound FX" caption; chips sit under it
  const place = (c: Clip) => {
    if (simple) return props.isFx(c.soundId) ? { top: fxTop + 22, h: FXH - 22 } : { top: songTop, h: songH };
    return { top: tTop(trackIdx(c.trackId)) + 8, h: TRACK - 16 };
  };
  for (const c of mix.clips) {
    fits.set(c.id, labelFit(Math.max(6, clipLength(c) * pps), (lead.get(c.id) ?? 0) * pps, (trail.get(c.id) ?? 0) * pps, place(c).h));
  }

  const empty = mix.clips.length === 0;
  const slotW = Math.max(180, Math.min(560, (win.w || 360) - PAD * 2 - 8));
  const visH = RULER + lanesH;

  return (
    <div className={`tl tl-${view}${compact ? " tl-compact" : ""}`} style={{ ["--tl-h" as string]: `${visH + (showOv ? OV + 10 : 0)}px` }}>
      {showOv && (
        <div className="tl-ov" ref={ovRef} aria-hidden="true"
          onPointerDown={e => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); ovTo(e); }}
          onPointerMove={e => { if (e.buttons) ovTo(e); }}>
          {mix.clips.map(c => (
            <span key={c.id} className="tl-ov-clip" style={{
              left: `${((PAD + c.start * pps) / inner) * 100}%`, width: `${((clipLength(c) * pps) / inner) * 100}%`,
              background: props.colorOf(c.soundId),
              ...(simple ? ovSlot(props.isFx(c.soundId) ? 1 : 0, hasFxRow ? 2 : 1) : ovSlot(trackIdx(c.trackId), n)),
            }} />
          ))}
          <span className="tl-ov-win" style={{ left: `${(win.l / inner) * 100}%`, width: `${(win.w / inner) * 100}%` }} />
          <span className="tl-ov-now" style={{ left: `${((PAD + now * pps) / inner) * 100}%` }} />
        </div>
      )}
      <div className="tl-body" onClick={e => { if (e.target === e.currentTarget) props.onSelect(null); }}>
        {!simple && (
          <div className="tl-heads" style={{ paddingTop: RULER }}>
            {mix.tracks.map((t, i) => (
              <Fragment key={t.id}>
                <TrackHead mix={mix} t={t} i={i} h={TRACK} compact={compact} open={props.trackSel === t.id}
                  color={(() => { const f = ordered.find(c => c.trackId === t.id && !props.isFx(c.soundId)) ?? ordered.find(c => c.trackId === t.id); return f ? props.colorOf(f.soundId) : undefined; })()}
                  onOpen={() => props.onTrackOpen?.(t.id)} onTrack={patch => props.onTrack(t.id, patch)} />
                {i === openIdx && <div className="tl-heads-gap" style={{ height: ROW }} />}
              </Fragment>
            ))}
          </div>
        )}
        {openIdx >= 0 && (
          <TrackRow mix={mix} t={mix.tracks[openIdx]} i={openIdx} top={RULER + tTop(openIdx) + TRACK}
            onTrack={patch => props.onTrack(mix.tracks[openIdx].id, patch)} onClose={() => props.onTrackOpen?.(mix.tracks[openIdx].id)} />
        )}

        <div className="tl-scroll" ref={scroller} onScroll={e => setWin({ l: e.currentTarget.scrollLeft, w: e.currentTarget.clientWidth })}>
          <div className="tl-inner" onClick={e => { if (e.target === e.currentTarget) seekAt(e); }} style={{
            width: inner, height: visH,
            backgroundImage: `repeating-linear-gradient(to right, var(--tl-grid) 0 1px, transparent 1px ${step * pps}px)`,
            backgroundPosition: `${PAD}px ${RULER}px`, backgroundRepeat: "repeat-x",
          }}>
            <div className="tl-ruler" style={{ height: RULER }} onClick={e => { e.stopPropagation(); seekAt(e, true); }}>
              {ticks.map(t => (
                <span key={t} className="tl-tick" style={{ left: PAD + t * pps }}>{fmt(t, false)}</span>
              ))}
            </div>
            <div className="tl-lanes" ref={lanes} style={{ height: lanesH }} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
              {simple ? (
                <div className="tl-lane" style={{ top: 0, height: laneH }} onClick={e => seekAt(e)} />
              ) : <>
                {mix.tracks.map((t, i) => (
                  <div key={t.id} className={`tl-lane${t.muted ? " tl-lane-muted" : ""}`} style={{ top: tTop(i), height: TRACK }} onClick={e => seekAt(e)} />
                ))}
                <button className="tl-add" style={{ top: n * TRACK + ROW + 8, left: win.l + 12 }} onClick={props.onAddTrack}>
                  <Icon name="plus" size={18} />Track
                </button>
              </>}
              {hasFxRow && <>
                <span className="tl-fx-row" style={{ top: fxTop - 4, height: FXH + 8 }} aria-hidden="true" />
                <span className="tl-fx-cap" style={{ top: fxTop, left: win.l + 12 }}><Icon name="bolt" size={12} />Sound FX</span>
              </>}
              {empty && props.onEmpty && (
                <button className="tl-slot" style={{ left: win.l + PAD, top: 10, width: slotW, height: (simple ? laneH : TRACK) - 20 }}
                  onClick={e => { e.stopPropagation(); props.onEmpty!(); }}>
                  <span className="tl-slot-icon"><Icon name="plus" size={22} /></span>
                  <span>{props.emptyLabel ?? "Add a song"}</span>
                </button>
              )}
              {ordered.map(c => {
                const ti = trackIdx(c.trackId);
                if (ti < 0) return null;
                const { top, h } = place(c);
                return (
                  <ClipView key={c.id} c={c} top={top} h={h} pps={pps} selected={sel === c.id} bufVer={props.bufVer}
                    color={props.colorOf(c.soundId)} name={nameOf(c.soundId)} fit={fits.get(c.id)!} fx={props.isFx(c.soundId)}
                    muted={mix.tracks[ti].muted} onDown={down} pulse={props.pulse === c.id}
                    fading={fading?.id === c.id ? fading.kind : null} />
                );
              })}
              {(() => {
                // Blend tags that would land on the one before them move up a row, so both stay readable and tappable.
                let lastX = -1e9, lastRow = 0;
                const rowOf = new Map<string, number>();
                for (const b of [...blends].sort((x, y) => x.a + x.b - (y.a + y.b))) {
                  const x = Math.max(PAD - 8, PAD + ((b.a + b.b) / 2) * pps - 28);
                  const row = x - lastX < 58 ? (lastRow === 0 ? 1 : 0) : 0;
                  rowOf.set(b.key, row); lastX = x; lastRow = row;
                }
                return blends.map(b => {
                const bw = (b.b - b.a) * pps, w = Math.max(8, bw);
                let top = songTop, h = songH;
                if (!simple) {
                  const i1 = trackIdx(b.out.trackId), i2 = trackIdx(b.into.trackId);
                  top = tTop(Math.min(i1, i2)) + 8; h = tTop(Math.max(i1, i2)) + TRACK - 8 - top;
                }
                const mid = PAD + ((b.a + b.b) / 2) * pps;
                const secs = dur(b.b - b.a);
                return (
                  <span key={b.key}>
                    <span className={`blend-band tl-blend${props.activeBlend === b.key ? " tl-blend-on" : ""}`} aria-hidden="true"
                      style={{ left: mid - w / 2, width: w, top, height: h }} />
                    <button className="tl-blend-hit" style={{ left: Math.max(PAD - 8, mid - 28), top: (simple ? top + h - 44 : top + h - TRACK / 2 + 8 - 22) - 44 * (rowOf.get(b.key) ?? 0) }}
                      onClick={e => { e.stopPropagation(); props.onBlend?.(b.key); }}
                      aria-label={`Blend ${nameOf(b.out.soundId)} into ${nameOf(b.into.soundId)}, ${secs}`}>
                      <span className="blend-badge">{secs}</span>
                    </button>
                  </span>
                );
                });
              })()}
              {joins.map((j, k) => {
                // A "+" that would sit on a blend's pill (or the "+" before it) waits until the timeline is zoomed in.
                const jx = PAD + (j.at + j.gap / 2) * pps;
                const near = (x: number) => Math.abs(x - jx) < 52;
                if (blends.some(b => near(PAD + ((b.a + b.b) / 2) * pps)) || joins.slice(0, k).some(p => near(PAD + (p.at + p.gap / 2) * pps))) return null;
                let top = songTop, h = songH;
                if (!simple) {
                  const i1 = trackIdx(j.out.trackId), i2 = trackIdx(j.into.trackId);
                  top = tTop(Math.min(i1, i2)) + 8; h = tTop(Math.max(i1, i2)) + TRACK - 8 - top;
                }
                const x = PAD + (j.at + j.gap / 2) * pps;
                const label = `${j.gap > 0.05 ? "Gap" : "Cut"} at ${fmt(j.at, false)}`;
                return (
                  <span key={j.key}>
                    <span className={`tl-cut${j.gap > 0.05 ? " tl-cut-gap" : ""}`} aria-hidden="true"
                      style={j.gap > 0.05 ? { left: PAD + j.at * pps, width: j.gap * pps, top, height: h } : { left: x - 1, top, height: h }} />
                    <button className="tl-join" style={{ left: x - 22, top: simple ? top + h - 44 : top + h - TRACK / 2 + 8 - 22 }}
                      onClick={e => { e.stopPropagation(); props.onJoin?.(j); }} aria-label={`${label}. Blend these parts`} title="Blend these parts">
                      <span className="tl-join-dot"><Icon name="plus" size={16} /></span>
                    </button>
                  </span>
                );
              })}
            </div>
            <div className="tl-playhead" style={{ transform: `translateX(${PAD + now * pps}px)`, height: RULER + (simple ? laneH : n * TRACK + ROW) }} />
          </div>
        </div>
      </div>
    </div>
  );
}

// Overview strip: one thin band per row (simple: songs, then sound FX) or track, inside 28 px.
function ovSlot(i: number, n: number) {
  const h = Math.max(3, Math.min(12, Math.floor((20 - (n - 1) * 2) / n)));
  const used = n * h + (n - 1) * 2;
  return { top: Math.round((OV - used) / 2 + i * (h + 2)), height: h };
}

// Volume from 0 to 100%, full at the right end like a phone's volume. Older parts set above 100% show as full
// and keep their level until the slider is moved.
export function VolumeRange({ value, label, onChange, readout }: { value: number; label: string; onChange: (v: number) => void; readout?: boolean }) {
  const [active, setActive] = useState(false);
  return (
    <span className={`ed-vol${readout ? " ed-vol-read" : ""}${active ? " ed-vol-active" : ""}`}>
      <input type="range" className="ed-range" min={0} max={100} step={1} value={Math.min(100, Math.round(value * 100))} aria-label={label}
        aria-valuetext={`${Math.round(value * 100)}%`} onChange={e => onChange(+e.target.value / 100)}
        style={{ ["--fill" as string]: `${Math.min(100, value * 100)}%` }}
        onPointerDown={() => setActive(true)} onPointerUp={() => setActive(false)} onPointerCancel={() => setActive(false)} onBlur={() => setActive(false)} />
      {readout && <span className="ed-vol-pct" aria-hidden="true">{Math.round(value * 100)}%</span>}
    </span>
  );
}

function ClipView({ c, top, h, pps, selected, color, name, muted, fit, fx, bufVer, onDown, pulse, fading }: {
  c: Clip; top: number; h: number; pps: number; selected: boolean; color: string; name: string; muted: boolean; fit: ReturnType<typeof labelFit>; fx: boolean; bufVer: number;
  pulse?: boolean; fading?: "fadeIn" | "fadeOut" | null;
  onDown: (e: React.PointerEvent, c: Clip, k: DragKind) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const len = clipLength(c);
  // Sound effects are short: at least 28 px wide, with a bolt in the middle when there is no room for the name.
  const w = Math.max(fx ? 28 : 6, len * pps);
  // One line of name, after a blend band when there is room; the waveform fills the rest (behind the name in a short part).
  const { ox, cut } = fit;
  const labelled = fit.inside && !(fx && w < 72);
  const under = labelled && h >= 64;
  const wTop = under ? 30 : 4;
  const wh = Math.max(8, h - wTop - (under ? 6 : 4));
  const levels = levelsFor(c.soundId);
  void bufVer;
  useLayoutEffect(() => {
    if (canvas.current) drawWave(canvas.current, levels, c.from, c.to, color, { fadeIn: c.fadeIn, fadeOut: c.fadeOut, len, seed: c.soundId + c.id, alpha: 0.92 });
  }, [levels, c.from, c.to, c.fadeIn, c.fadeOut, w, wh, color, len, c.soundId, c.id]);
  const fiS = Math.min(c.fadeIn, len), fi = fiS * pps, fo = Math.max(0, Math.min(c.fadeOut, len - fiS)) * pps;
  return (
    <div className={`tl-clip${selected ? " tl-clip-sel" : ""}${muted ? " tl-clip-muted" : ""}${fx ? " tl-clip-fx" : ""}${levels ? "" : " tl-clip-wait"}${pulse ? " tl-clip-pulse" : ""}`}
      style={{ left: PAD + c.start * pps, top, width: w, height: h, ["--c" as string]: color }}
      onPointerDown={e => onDown(e, c, "move")}>
      <div className="tl-clip-body">
        {fx && !labelled ? <span className="tl-fx-bolt" aria-hidden="true"><Icon name="bolt" size={14} /></span>
          : <canvas ref={canvas} className="tl-wave" style={{ top: wTop, height: wh }} />}
        {/* Every part with fades shows a thin ramp over each fade (accent when selected). */}
        {(fi > 6 || fo > 6 || fading) && (
          <svg className="tl-fades" width={w} height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
            {fi > 6 && <line x1={0} y1={h} x2={fi} y2={0} />}
            {fo > 6 && <line x1={w - fo} y1={0} x2={w} y2={h} />}
          </svg>
        )}
        {labelled && (
          <span className={`tl-clip-name${under ? "" : " tl-clip-name-over"}${fx ? " tl-clip-name-fx" : ""}`} style={{ left: ox + 9, right: cut + 7 }}>{name}</span>
        )}
      </div>
      {selected && (
        <>
          <span className="tl-trim tl-trim-l" onPointerDown={e => onDown(e, c, "trimL")} aria-hidden="true" />
          <span className="tl-trim tl-trim-r" onPointerDown={e => onDown(e, c, "trimR")} aria-hidden="true" />
          {/* Drag the top end of a fade ramp (or a top corner when there is no fade) to set any fade length. Invisible:
              the ramp is the handle. Hit areas sit only in the top 28 px, under the trim bars. */}
          {w >= 40 && <>
            <span className="tl-fade-hit tl-fade-hit-l" style={{ ["--x" as string]: `${fi}px` }} onPointerDown={e => onDown(e, c, "fadeIn")} aria-hidden="true" />
            <span className="tl-fade-hit tl-fade-hit-r" style={{ ["--x" as string]: `${fo}px` }} onPointerDown={e => onDown(e, c, "fadeOut")} aria-hidden="true" />
          </>}
          {/* While a fade is dragged, its length shows in a pill inside the part, just past the ramp's top end. */}
          {fading && (
            <span className="tl-fade-pill" aria-live="polite"
              style={{ top: h >= 72 ? 34 : Math.max(2, h - 24), ...(fading === "fadeIn" ? { left: Math.max(4, Math.min(w - 56, fi + 6)) } : { right: Math.max(4, Math.min(w - 56, fo + 6)) }) }}>
              {dur(fading === "fadeIn" ? c.fadeIn : c.fadeOut)}
            </span>
          )}
        </>
      )}
    </div>
  );
}

// A short name for a phone track header: the first 6 letters ("Rewrit"), whole when it is 7 or fewer.
const shortName = (s: string) => (s.length <= 7 ? s : s.slice(0, 6).trimEnd());

// Track header. Phones: a strip in its first part's colour, a short name (tap, or hold the header, to open its name
// and volume row under it) and a mute button. Wide screens: number, name (double click to rename; a click opens the
// track in the side panel), mute, and a small volume slider.
function TrackHead({ mix, t, i, h, compact, open, color, onOpen, onTrack }: {
  mix: Mix; t: Mix["tracks"][number]; i: number; h: number; compact: boolean; open: boolean; color?: string;
  onOpen: () => void; onTrack: (patch: Partial<Mix["tracks"][number]>) => void;
}) {
  const [editing, setEditing] = useState(false);
  const hold = useRef<{ timer: number; fired: boolean } | null>(null);
  const label = trackLabel(mix, t);
  const cls = `tl-head${t.muted ? " tl-head-muted" : ""}${open ? " tl-head-on" : ""}`;
  const style = { height: h, ...(color ? { ["--c" as string]: color } : {}) };
  const mute = (size: number) => (
    <button className={`ed-icon tl-mute${t.muted ? " ed-icon-off" : ""}`} aria-pressed={t.muted}
      aria-label={t.muted ? `Turn ${label} on` : `Mute ${label}`} title={t.muted ? "Muted" : "Mute"}
      onClick={() => { if (!hold.current?.fired) onTrack({ muted: !t.muted }); }}>
      <Icon name={t.muted ? "mute" : "volume"} size={size} />
    </button>
  );
  if (compact) {
    // Hold anywhere on the header (half a second) to open the row, like a tap on the name.
    const down = () => {
      if (hold.current) clearTimeout(hold.current.timer);
      const hd = { timer: 0, fired: false };
      hd.timer = window.setTimeout(() => { hd.fired = true; if (!open) onOpen(); }, 500);
      hold.current = hd;
    };
    const stop = () => { if (hold.current) clearTimeout(hold.current.timer); };
    const after = () => window.setTimeout(() => { hold.current = null; }, 0);
    return (
      <div className={cls} style={style} onPointerDown={down} onPointerUp={() => { stop(); after(); }} onPointerCancel={stop} onPointerLeave={stop}
        onContextMenu={e => e.preventDefault()}>
        <span className="tl-strip" aria-hidden="true" />
        <button className="tl-head-btn" onClick={() => { if (!hold.current?.fired) onOpen(); }} aria-expanded={open}
          aria-label={`${label}${t.muted ? ", muted" : ""}: name and volume`} title={label}>
          <span className="tl-head-short">{shortName(label)}</span>
        </button>
        {mute(20)}
      </div>
    );
  }
  const save = (v: string) => {
    setEditing(false);
    const name = v.trim();
    if (name && name !== label && name !== t.name) onTrack({ name });
  };
  return (
    <div className={cls} style={{ ...style, ["--i" as string]: i }}>
      <span className="tl-strip" aria-hidden="true" />
      <div className="tl-head-top">
        {editing ? (
          <input className="ed-input tl-head-input" defaultValue={label} maxLength={40} aria-label="Track name" autoFocus
            onFocus={e => e.currentTarget.select()} onBlur={e => save(e.currentTarget.value)}
            onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.stopPropagation(); setEditing(false); } }} />
        ) : (
          <button className="tl-head-name" onClick={onOpen} onDoubleClick={() => setEditing(true)} title={`${label}. Double click to rename`}
            aria-label={`Track ${i + 1}, ${label}: settings`}>{label}</button>
        )}
        {mute(18)}
      </div>
      <VolumeRange value={t.volume} label={`${label} volume`} onChange={v => onTrack({ volume: v, muted: false })} />
    </div>
  );
}

// Phones: the open track's row under its header, across the timeline: its name (type to rename) and volume.
function TrackRow({ mix, t, i, top, onTrack, onClose }: {
  mix: Mix; t: Mix["tracks"][number]; i: number; top: number;
  onTrack: (patch: Partial<Mix["tracks"][number]>) => void; onClose: () => void;
}) {
  const label = trackLabel(mix, t);
  return (
    <div className="tl-trow" style={{ top, height: TROW }} role="group" aria-label={`${label} settings`}>
      <input key={t.id} className="ed-input tl-trow-name" defaultValue={label} maxLength={40} aria-label="Track name"
        onBlur={e => { const v = e.currentTarget.value.trim(); if (v !== label) onTrack({ name: v || `Track ${i + 1}` }); }}
        onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} />
      <VolumeRange value={t.volume} label="Track volume" readout onChange={v => onTrack({ volume: v, muted: false })} />
      <button className="ed-done" onClick={onClose}>Done</button>
    </div>
  );
}
