import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { dur, fmt, parseTime } from "./time";
import { Icon } from "./icons";
import { drawWave, levelsFor } from "./Timeline";

// Time box that takes "2:19", "2:19.5" or "139". Keeps what was typed when it cannot read it.
// `bare`: just the box (its label is read out, not shown), for rows that already say what it is.
export function TimeInput({ label, value, onChange, min = 0, max = Infinity, id, bare }: {
  label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; id: string; bare?: boolean;
}) {
  const [text, setText] = useState(fmt(value));
  const [bad, setBad] = useState("");
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setText(fmt(value)); }, [value]);
  function commit() {
    const v = parseTime(text);
    if (v === null) return setBad("Use minutes:seconds, like 2:19");
    if (v < min || v > max) return setBad(`Between ${fmt(min)} and ${fmt(max)}`);
    setBad("");
    onChange(Math.round(v * 10) / 10);
    setText(fmt(Math.round(v * 10) / 10));
  }
  const input = (
    <input id={id} className={`ed-input ed-time${bad ? " ed-input-bad" : ""}`} inputMode="decimal" value={text}
      aria-label={bare ? label : undefined} aria-invalid={!!bad} title={bad || undefined}
      onFocus={e => { focused.current = true; e.currentTarget.select(); }}
      onBlur={() => { focused.current = false; commit(); }}
      onChange={e => { setText(e.target.value); if (bad) setBad(""); }}
      onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
  );
  if (bare) return <span className="ed-timebox">{input}{bad && <span className="ed-field-error ed-timebox-error" role="alert">{bad}</span>}</span>;
  return (
    <label className="ed-field" htmlFor={id}>
      <span className="ed-label">{label}</span>
      {input}
      {bad && <span className="ed-field-error">{bad}</span>}
    </label>
  );
}

// One segmented row of choices. A value set elsewhere (dragged, typed or set by Claude) shows as its own chosen
// segment, in order among the others (None, 0.3 s, 1 s, 2 s, 4 s).
export function Segmented({ label, value, options, text, onChange, disabled }: {
  label: string; value: number; options: number[]; text: (v: number) => string; onChange: (v: number) => void; disabled?: (v: number) => boolean;
}) {
  const near = (a: number, b: number) => Math.abs(a - b) < 0.05;
  const shown = options.some(o => near(o, value)) ? options : [...options, Math.round(value * 10) / 10].sort((a, b) => a - b);
  return (
    <div className="ed-field">
      <span className="ed-label">{label}</span>
      <div className="ed-seg ed-seg-fill" role="radiogroup" aria-label={label}>
        {shown.map(o => {
          const on = near(o, value), custom = !options.includes(o);
          return (
            <button key={o} role="radio" aria-checked={on} className={`${on ? "ed-seg-on" : ""}${custom ? " ed-seg-custom" : ""}`}
              disabled={!on && disabled?.(o)} onClick={() => { if (!on) onChange(o); }}>{text(o)}</button>
          );
        })}
      </div>
    </div>
  );
}

// Which bit of a song. On top, the whole song with a light frame round the chosen bit (drag it to slide, drag elsewhere
// to choose a new bit). Under it, a zoomed strip of the chosen bit with thin handles for exact ends. Then both ends as
// typed times, labelled "From song ... to ...", with arrows that move one beat (half a second without a beat grid).
export type Grid = { bpm: number; first: number };
type Mode = "from" | "to" | "slide" | "new";
export function RangePicker({ soundId, len, from, to, color, ready, now, onChange, minLen = 0.2, grid }: {
  soundId: string; len: number; from: number; to: number; color: string; ready: boolean; now?: number | null;
  onChange: (from: number, to: number, phase: "live" | "end") => void; minLen?: number; grid?: Grid | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const zCanvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const zBox = useRef<HTMLDivElement>(null);
  const drag = useRef<null | { mode: Mode; anchor: number; f0: number; t0: number; moved: boolean; last: [number, number]; zoom: boolean }>(null);
  const [active, setActive] = useState<Mode | null>(null);
  const [boxW, setBoxW] = useState(300);
  const uid = useId();

  // The zoomed window: the chosen bit with a little either side. It holds still while dragging.
  const pad = Math.max(1.5, (to - from) * 0.25);
  const calc: [number, number] = [Math.max(0, from - pad), Math.min(len, to + pad)];
  const held = useRef<[number, number] | null>(null);
  const [wa, wb] = held.current ?? calc;

  useLayoutEffect(() => {
    const draw = () => {
      if (canvas.current) drawWave(canvas.current, levelsFor(soundId), 0, len, color, { alpha: 0.95, seed: soundId });
      if (box.current) setBoxW(box.current.clientWidth);
    };
    draw();
    const ro = new ResizeObserver(draw);
    if (canvas.current) ro.observe(canvas.current);
    return () => ro.disconnect();
  }, [ready, len, color, soundId]);
  useLayoutEffect(() => {
    if (zCanvas.current) drawWave(zCanvas.current, levelsFor(soundId), wa, wb, color, { alpha: 0.95, seed: soundId });
  }, [ready, wa, wb, color, soundId, boxW]);

  const r1 = (t: number) => Math.round(t * 10) / 10;
  const beat = grid ? 60 / grid.bpm : 0;
  const snap = (t: number) => (beat ? Math.round(Math.min(len, Math.max(0, grid!.first + Math.round((t - grid!.first) / beat) * beat)) * 1000) / 1000 : r1(t));
  const at = (x: number, zoom: boolean) => {
    const r = (zoom ? zBox : box).current!.getBoundingClientRect();
    const [a, b] = zoom ? [wa, wb] : [0, len];
    return snap(Math.min(len, Math.max(0, a + ((x - r.left) / r.width) * (b - a))));
  };
  function emit(f: number, t: number, phase: "live" | "end") {
    if (drag.current) drag.current.last = [f, t];
    onChange(f, t, phase);
  }
  function down(e: React.PointerEvent, zoom: boolean) {
    if (e.button > 0) return;
    const t = at(e.clientX, zoom);
    const r = (zoom ? zBox : box).current!.getBoundingClientRect();
    const tol = (22 / r.width) * (zoom ? wb - wa : len);
    const dF = Math.abs(t - from), dT = Math.abs(t - to);
    let mode: Mode = dF < tol || dT < tol ? (dF <= dT ? "from" : "to") : t > from && t < to ? "slide" : "new";
    // In the zoomed strip a tap outside the bit moves the nearer end there.
    if (zoom && mode === "new") { mode = t < from ? "from" : "to"; emit(mode === "from" ? t : from, mode === "to" ? t : to, "live"); }
    held.current = [wa, wb];
    drag.current = { mode, anchor: t, f0: from, t0: to, moved: zoom && mode !== "slide" && (t < from || t > to), last: [from, to], zoom };
    if (drag.current.moved) drag.current.last = [mode === "from" ? t : from, mode === "to" ? t : to];
    setActive(mode);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function move(e: React.PointerEvent) {
    const d = drag.current; if (!d) return;
    const t = at(e.clientX, d.zoom);
    if (!d.moved && Math.abs(t - d.anchor) < (d.zoom ? wb - wa : len) / 300) return;
    d.moved = true;
    if (d.mode === "from") emit(Math.max(0, Math.min(t, d.t0 - minLen)), d.t0, "live");
    else if (d.mode === "to") emit(d.f0, Math.min(len, Math.max(t, d.f0 + minLen)), "live");
    else if (d.mode === "slide") {
      const span = d.t0 - d.f0, f = Math.max(0, Math.min(len - span, snap(d.f0 + (t - d.anchor))));
      emit(f, Math.round((f + span) * 1000) / 1000, "live");
    } else emit(Math.min(t, d.anchor), Math.max(t, d.anchor, Math.min(t, d.anchor) + minLen), "live");
  }
  function up() {
    const d = drag.current; drag.current = null; held.current = null; setActive(null);
    if (d?.moved) onChange(d.last[0], d.last[1], "end");
  }
  const pc = (t: number) => `${(t / len) * 100}%`;
  const zpc = (t: number) => `${((t - wa) / Math.max(0.01, wb - wa)) * 100}%`;
  const step = beat || 0.5;
  const stepText = beat ? "1 beat" : "half a second";
  const nudge = (edge: "from" | "to", dir: number) => {
    const by = dir * step;
    const r = (t: number) => (beat ? Math.round(t * 1000) / 1000 : r1(t));
    if (edge === "from") onChange(r(Math.max(0, Math.min(to - minLen, from + by))), to, "end");
    else onChange(from, r(Math.min(len, Math.max(from + minLen, to + by))), "end");
  };
  // Faint beat lines in the zoomed strip when they are far enough apart to read.
  const zW = Math.max(1, boxW);
  const pxBeat = beat ? (zW / Math.max(0.01, wb - wa)) * beat : 0;
  const beatOff = beat ? ((((grid!.first - wa) % beat) + beat) % beat) * (zW / Math.max(0.01, wb - wa)) : 0;

  return (
    <div className="rp" style={{ ["--c" as string]: color }}>
      <div className="rp-head">
        <span className="ed-label">From song</span>
        <span className="rp-len">{dur(to - from)}</span>
      </div>
      <div className={`rp-wave${ready ? "" : " rp-wait"}${active && !drag.current?.zoom ? ` rp-drag-${active}` : ""}`} ref={box}
        onPointerDown={e => down(e, false)} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <canvas ref={canvas} />
        <span className="rp-dim" style={{ left: 0, width: pc(from) }} />
        <span className="rp-dim rp-dim-r" style={{ left: pc(to), right: 0 }} />
        <span className="rp-frame" style={{ left: pc(from), width: `${((to - from) / len) * 100}%` }} />
        {now != null && <span className="rp-now" style={{ left: pc(now) }} />}
        {!ready && <span className="rp-loading"><span className="ed-spin" />Loading song</span>}
      </div>
      <div className={`rp-zoom${ready ? "" : " rp-wait"}${active && drag.current?.zoom ? ` rp-drag-${active}` : ""}`} ref={zBox}
        style={pxBeat >= 10 ? { backgroundImage: `repeating-linear-gradient(to right, var(--rp-beat) 0 1px, transparent 1px ${pxBeat}px)`, backgroundPosition: `${beatOff}px 0` } : undefined}
        onPointerDown={e => down(e, true)} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <canvas ref={zCanvas} />
        <span className="rp-dim" style={{ left: 0, width: zpc(from) }} />
        <span className="rp-dim rp-dim-r" style={{ left: zpc(to), right: 0 }} />
        <span className="rp-h rp-h-l" style={{ left: zpc(from) }}><span /></span>
        <span className="rp-h rp-h-r" style={{ left: zpc(to) }}><span /></span>
        {now != null && now >= wa && now <= wb && <span className="rp-now" style={{ left: zpc(now) }} />}
      </div>
      <div className="rp-caps">
        <span className="rp-nudge">
          <button className="ed-icon" onClick={() => nudge("from", -1)} disabled={from <= 0} aria-label={`Start ${stepText} earlier`} title={`Start ${stepText} earlier`}><Icon name="arrowLeft" size={18} /></button>
          <TimeInput bare id={`${uid}-from`} label="Starts in the song at" value={from} max={len}
            onChange={v => onChange(Math.min(v, r1(to - minLen)), to, "end")} />
          <button className="ed-icon" onClick={() => nudge("from", 1)} disabled={to - from <= minLen + 0.01} aria-label={`Start ${stepText} later`} title={`Start ${stepText} later`}><Icon name="arrowRight" size={18} /></button>
        </span>
        <span className="rp-to">to</span>
        <span className="rp-nudge">
          <button className="ed-icon" onClick={() => nudge("to", -1)} disabled={to - from <= minLen + 0.01} aria-label={`End ${stepText} earlier`} title={`End ${stepText} earlier`}><Icon name="arrowLeft" size={18} /></button>
          <TimeInput bare id={`${uid}-to`} label="Ends in the song at" value={to} max={len}
            onChange={v => onChange(from, Math.max(v, r1(from + minLen)), "end")} />
          <button className="ed-icon" onClick={() => nudge("to", 1)} disabled={to >= len} aria-label={`End ${stepText} later`} title={`End ${stepText} later`}><Icon name="arrowRight" size={18} /></button>
        </span>
      </div>
    </div>
  );
}

// Modal sheet: a centred card on wide screens, a bottom sheet on phones. One way to close it everywhere: "Done" at the
// top right, or, for a sheet with its own footer (Cancel and a main action), that footer alone.
export function Sheet({ title, onClose, children, wide, size, icon, footer }: {
  title: string; onClose: () => void; children: ReactNode; wide?: boolean; size?: "short" | "tall"; icon?: ReactNode; footer?: ReactNode;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onPointerDown={e => e.target === e.currentTarget && onClose()}>
      <div className={`sheet${wide ? " sheet-wide" : ""}${size ? ` sheet-${size}` : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <span className="sheet-grab" aria-hidden="true" />
        <div className="sheet-head">
          {icon}
          <h2>{title}</h2>
          {!footer && <button className="ed-done" onClick={onClose}>Done</button>}
        </div>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </div>
    </div>
  );
}
