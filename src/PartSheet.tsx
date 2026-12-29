import { useEffect, useMemo, useState } from "react";
import { RangePicker, Sheet, type Grid } from "./controls";
import { engine } from "./engine";
import { Icon } from "./icons";
import { SongTile } from "./Songs";
import { levelsFor, trackLabel } from "./Timeline";
import { fmt } from "./time";
import type { Mix, Sound } from "./types";

// Sections of a song from its loudness, cut on 8-bar phrases when the beat grid is known (16 s blocks otherwise).
// Neighbouring phrases of about the same energy merge, down to at most six sections, named by energy:
// Intro and Outro (quieter ends), Peak (the loudest), Calm (well below it), Groove (the rest).
type Part = { label: string; a: number; b: number; e: number };
export function sectionsOf(levels: Float32Array, len: number, grid?: Grid | null): Part[] {
  const ph = grid ? (8 * 4 * 60) / grid.bpm : 16;
  const first = grid ? Math.max(0, grid.first) : 0;
  const cuts = [0];
  for (let t = first + ph; t < len - ph / 2; t += ph) cuts.push(t);
  cuts.push(len);
  const mean = (a: number, b: number) => {
    const i0 = Math.floor(a * 100), i1 = Math.min(levels.length, Math.ceil(b * 100));
    let s = 0; for (let i = i0; i < i1; i++) s += levels[i];
    return i1 > i0 ? s / (i1 - i0) : 0;
  };
  let parts: Part[] = cuts.slice(0, -1).map((a, i) => ({ label: "", a, b: cuts[i + 1], e: mean(a, cuts[i + 1]) }));
  const top = Math.max(1e-6, ...parts.map(p => p.e));
  for (;;) {
    let best = -1, d = Infinity;
    for (let i = 0; i < parts.length - 1; i++) {
      const x = Math.abs(parts[i].e - parts[i + 1].e) / top;
      if (x < d) { d = x; best = i; }
    }
    if (best < 0 || (d >= 0.07 && parts.length <= 6)) break;
    const p = parts[best], q = parts[best + 1];
    const e = (p.e * (p.b - p.a) + q.e * (q.b - q.a)) / (q.b - p.a);
    parts = [...parts.slice(0, best), { label: "", a: p.a, b: q.b, e }, ...parts.slice(best + 2)];
  }
  const max = Math.max(...parts.map(p => p.e));
  return parts.map((p, i) => ({
    ...p,
    label: i === 0 && p.e < 0.88 * max && parts.length > 1 ? "Intro"
      : i === parts.length - 1 && p.e < 0.88 * max && parts.length > 1 ? "Outro"
      : p.e >= 0.95 * max ? "Peak" : p.e < 0.8 * max ? "Calm" : "Groove",
  }));
}

// About 24 s, in whole bars when the tempo is known (8, 12 or 16 bars, whichever lands nearest 24 s within 20 to 30 s).
function partLen(grid?: Grid | null) {
  if (!grid) return 24;
  const bar = 240 / grid.bpm;
  const fits = [8, 12, 16].map(n => n * bar).filter(s => s >= 20 && s <= 30);
  return fits.length ? fits.reduce((a, b) => (Math.abs(b - 24) < Math.abs(a - 24) ? b : a)) : Math.round(24 / bar) * bar;
}
const r3 = (t: number) => Math.round(t * 1000) / 1000;
function rangeAt(a: number, len: number, grid?: Grid | null): [number, number] {
  const want = Math.min(len, partLen(grid));
  const start = grid && a < grid.first ? grid.first : a;
  const from = Math.max(0, Math.min(start, len - want));
  return [r3(from), r3(Math.min(len, from + want))];
}

// Choose which bit of a song to add to the mix: a sheet on phones, the side panel on wide screens (`inline`).
// It opens on the song's loudest section, about 24 s long; section chips jump to the others.
// `fresh`: the song was just added to the mix for this, so Cancel takes it out again.
export default function PartSheet({ sound, mix, color, showTracks, fresh, grid, inline, onClose, onAdd, onRemove }: {
  sound: Sound; mix: Mix; color: string; showTracks: boolean; fresh?: boolean; grid?: Grid | null; inline?: boolean; onClose: () => void;
  onAdd: (from: number, to: number, trackId: string, blend: boolean) => void; onRemove: () => void;
}) {
  const len = sound.length;
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(Math.min(len, 24));
  const [touched, setTouched] = useState(false);
  const [track, setTrack] = useState(mix.tracks[0].id);
  const [blend, setBlend] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [now, setNow] = useState<number | null>(null);
  const [ready, setReady] = useState(engine.buffers.has(sound.id));
  const hasParts = mix.clips.some(c => mix.sounds.find(s => s.id === c.soundId)?.kind !== "fx");

  useEffect(() => { engine.load(sound.id).then(() => setReady(true), () => {}); }, [sound.id]);
  useEffect(() => () => { if (engine.playing) engine.stop(); }, []);
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => { setNow(from + engine.time); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    engine.onEnd = () => { setPlaying(false); setNow(null); };
    return () => cancelAnimationFrame(raf);
  }, [playing, from]);
  useEffect(() => {
    if (!inline) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { stopPreview(); onClose(); } };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  const sections = useMemo(() => {
    const lv = ready ? levelsFor(sound.id) : undefined;
    return lv ? sectionsOf(lv, len, grid) : [];
  }, [ready, sound.id, len, grid]);
  // Start on the loudest section (a later one when two tie, so not the intro).
  useEffect(() => {
    if (touched || !sections.length) return;
    const peak = sections.reduce((a, b) => (b.e > a.e + 0.01 ? b : a));
    const [f, t] = rangeAt(peak.a, len, grid);
    setFrom(f); setTo(t);
  }, [sections]); // eslint-disable-line react-hooks/exhaustive-deps

  function stopPreview() { engine.stop(); setPlaying(false); setNow(null); }
  function preview() {
    if (playing) return stopPreview();
    if (!ready) return;
    engine.playPart(sound.id, from, to);
    setPlaying(true);
  }
  function pick(i: number) {
    const [f, t] = rangeAt(sections[i].a, len, grid);
    setTouched(true); setFrom(f); setTo(t);
    if (playing) { engine.playPart(sound.id, f, t); }
  }
  const uses = mix.clips.filter(c => c.soundId === sound.id).length;
  const close = () => { stopPreview(); onClose(); };
  // Names that repeat get numbers ("Calm 1", "Calm 2"); a tiny bar icon shows how loud each section is.
  const chips = useMemo(() => {
    const total = new Map<string, number>(), seen = new Map<string, number>();
    for (const p of sections) total.set(p.label, (total.get(p.label) ?? 0) + 1);
    const es = sections.map(p => p.e), lo = Math.min(...es), hi = Math.max(...es);
    return sections.map(p => {
      const n = (seen.get(p.label) ?? 0) + 1; seen.set(p.label, n);
      return { ...p, name: (total.get(p.label) ?? 0) > 1 ? `${p.label} ${n}` : p.label, level: hi > lo ? (p.e - lo) / (hi - lo) : 1 };
    });
  }, [sections]);
  // A chip is lit only while the chosen bit is exactly that section's bit (any hand edit, typed time or nudge unlights it).
  const picked = chips.findIndex(c => { const [f, t] = rangeAt(c.a, len, grid); return Math.abs(f - from) < 0.02 && Math.abs(t - to) < 0.02; });

  const body = (
    <div className="ps" style={{ ["--c" as string]: color }}>
      {chips.length > 1 && (
        <div className="ps-sections" role="group" aria-label="Sections">
          {chips.map((s, i) => (
            <button key={i} className={`ps-chip${picked === i ? " ps-chip-on" : ""}`} aria-pressed={picked === i} onClick={() => pick(i)}
              aria-label={`${s.name} at ${fmt(s.a, false)}`}>
              <span className="ps-chip-bars" aria-hidden="true">{[0, 1, 2].map(k => <i key={k} className={s.level >= k / 2.5 ? "on" : ""} />)}</span>
              <span>{s.name}</span><span className="ps-chip-at">{fmt(rangeAt(s.a, len, grid)[0], false)}</span>
            </button>
          ))}
        </div>
      )}
      <RangePicker soundId={sound.id} len={len} from={from} to={to} color={color} ready={ready} now={now} grid={grid}
        onChange={(f, t) => { setTouched(true); setFrom(f); setTo(t); }} />
      <button className="ed-btn ed-btn-secondary ps-play" onClick={preview} disabled={!ready}>
        <Icon name={playing ? "stop" : "play"} size={16} />{playing ? "Stop" : "Play this bit"}
      </button>

      {showTracks && mix.tracks.length > 1 && (
        <div className="ed-field">
          <span className="ed-label">Put it on</span>
          {mix.tracks.length > 3 ? (
            <select className="ed-input" value={track} onChange={e => setTrack(e.target.value)} aria-label="Track">
              {mix.tracks.map(t => <option key={t.id} value={t.id}>{trackLabel(mix, t)}</option>)}
            </select>
          ) : (
            <div className="ed-seg ed-seg-fill" role="radiogroup" aria-label="Track">
              {mix.tracks.map(t => (
                <button key={t.id} role="radio" aria-checked={track === t.id} className={track === t.id ? "ed-seg-on" : ""} onClick={() => setTrack(t.id)}>{trackLabel(mix, t)}</button>
              ))}
            </div>
          )}
        </div>
      )}
      {!fresh && uses === 0 && (
        <button className="ed-text-btn ed-text-danger ps-remove" onClick={() => { stopPreview(); onRemove(); }}><Icon name="trash" size={18} />Remove song from this mix</button>
      )}
    </div>
  );
  // The same footer in the phone sheet and the side panel: the blend switch when there is a part to blend into,
  // then Cancel and Add to mix.
  const footer = (
    <div className="ps-foot">
      {hasParts && (
        <label className="ed-switch-row ps-blend">
          <span>Blend into the part before</span>
          <input type="checkbox" className="ed-switch" checked={blend} onChange={e => setBlend(e.target.checked)} />
        </label>
      )}
      <div className="ps-actions">
        <button className="ed-btn ed-btn-secondary" onClick={close}>Cancel</button>
        <button className="ed-btn ed-btn-primary" onClick={() => { stopPreview(); onAdd(from, to, track, blend); }}><Icon name="plus" size={18} />Add to mix</button>
      </div>
    </div>
  );

  if (inline) return (
    <section className="ps-panel" aria-label={`Add a part of ${sound.name}`}>
      <div className="ps-head">
        <SongTile name={sound.name} color={color} size={36} />
        <h2>{sound.name}</h2>
      </div>
      {body}
      {footer}
    </section>
  );
  return (
    <Sheet title={sound.name} onClose={close} wide icon={<SongTile name={sound.name} color={color} size={36} />} footer={footer}>
      {body}
    </Sheet>
  );
}
