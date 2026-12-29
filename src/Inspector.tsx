import { RangePicker, Segmented, TimeInput, type Grid } from "./controls";
import { VolumeRange } from "./Timeline";
import { Icon } from "./icons";
import { dur, fmt } from "./time";
import type { Clip, Mix } from "./types";
import { clipEnd, clipLength, hasFx } from "./types";

export type Section = "trim" | "fades" | "speed" | "effects";
export const SECTION_TITLES: Record<Section, string> = { trim: "Trim", fades: "Fades", speed: "Speed", effects: "Effects" };
export type Phase = "live" | "end";

const TONES: { id: NonNullable<Clip["tone"]>; label: string }[] = [
  { id: "normal", label: "Normal" }, { id: "muffled", label: "Muffled" }, { id: "radio", label: "Old radio" },
];
const FADES = [0, 1, 2, 4];
const SPEEDS = [80, 90, 100, 110, 120];
const pct = (v: number) => `${Math.round(v * 100)}%`;
const r1 = (t: number) => Math.floor(t * 10) / 10;
// Parts under 2 s get no fade choices, so their Fades group is just Volume.
export const noFades = (c: Clip) => clipLength(c) < 2;

// Play, Split, Duplicate, Delete: one compact row of icons with labels under, the same on phones and wide screens.
export function PartActions({ canSplit, onPlay, onSplit, onCopy, onRemove }: {
  canSplit: boolean; onPlay: () => void; onSplit: () => void; onCopy: () => void; onRemove: () => void;
}) {
  return (
    <div className="ins-actions">
      <button className="ins-act" onClick={onPlay} aria-label="Play this part"><span className="ins-act-icon"><Icon name="play" size={18} /></span><span>Play</span></button>
      <button className={`ins-act${canSplit ? "" : " ins-act-dim"}`} onClick={onSplit} title={canSplit ? "Split at the playhead" : "Tap the time ruler over this part first"}>
        <span className="ins-act-icon"><Icon name="split" size={18} /></span><span>Split</span></button>
      <button className="ins-act" onClick={onCopy}><span className="ins-act-icon"><Icon name="copy" size={18} /></span><span>Duplicate</span></button>
      <button className="ins-act ins-act-danger" onClick={onRemove}><span className="ins-act-icon"><Icon name="trash" size={18} /></span><span>Delete</span></button>
    </div>
  );
}

// Settings for the selected part, one group at a time (Trim, Fades, Speed, Effects), the same on phones and wide screens.
export default function Inspector({ mix, clip, preparing, section, color, ready, grid, onChange }: {
  mix: Mix; clip: Clip; preparing: boolean; section: Section; color: string; ready: boolean; grid?: Grid | null;
  onChange: (patch: Partial<Clip>, phase?: Phase) => void;
}) {
  const sound = mix.sounds.find(s => s.id === clip.soundId);
  const len = clipLength(clip);
  const speed = clip.speed ?? 1;

  // Both times say which clock they are on: "From song" (in the picker) and "In mix".
  const trim = (
    <div className="ins-stack ins-trim">
      {sound && (
        <RangePicker soundId={sound.id} len={sound.length} from={clip.from} to={clip.to} color={color} ready={ready} grid={grid}
          onChange={(f, t, phase) => onChange({ from: f, to: t }, phase)} />
      )}
      <div className="ins-inline">
        <span className="ed-label">In mix</span>
        <span className="ins-mix">
          <TimeInput bare id={`clip-start-${clip.id}`} label="Starts in the mix at" value={clip.start} onChange={v => onChange({ start: v })} />
          <span className="rp-to">to</span>
          <span className="ins-mix-end">{fmt(clipEnd(clip), false)}</span>
        </span>
      </div>
    </div>
  );
  const fadeText = (f: number) => (f === 0 ? "None" : dur(f));
  const short = noFades(clip);
  const fades = (
    <div className="ins-stack">
      {!short && <>
      {/* A fade fits in the part: fade in plus fade out is never longer than the part. */}
      <Segmented label="Fade in" value={clip.fadeIn} options={FADES} text={fadeText} disabled={f => f > len - clip.fadeOut + 0.01}
        onChange={v => onChange({ fadeIn: Math.min(v, r1(len - clip.fadeOut)) })} />
      <Segmented label="Fade out" value={clip.fadeOut} options={FADES} text={fadeText} disabled={f => f > len - clip.fadeIn + 0.01}
        onChange={v => onChange({ fadeOut: Math.min(v, r1(len - clip.fadeIn)) })} />
      </>}
      <div className="ed-field">
        <span className="ed-label ed-label-row"><span>Volume</span><span className="ed-value">{pct(clip.volume)}</span></span>
        <VolumeRange value={clip.volume} label="Part volume" onChange={v => onChange({ volume: v })} />
      </div>
    </div>
  );
  const speedBox = (
    <div className="ins-stack">
      <Segmented label="Speed, same pitch" value={Math.round(speed * 100)} options={SPEEDS} text={v => `${Math.round(v)}%`}
        onChange={v => onChange({ speed: v / 100 })} />
      {preparing && <span className="ed-working"><span className="ed-spin" />Preparing the new speed</span>}
    </div>
  );
  const effects = (
    <div className="ins-stack">
      <Slider label="Echo" value={clip.echo ?? 0} min={0} max={1} step={0.05} text={clip.echo ? pct(clip.echo) : "Off"} onChange={v => onChange({ echo: v })} />
      <Slider label="Hall reverb" value={clip.reverb ?? 0} min={0} max={1} step={0.05} text={clip.reverb ? pct(clip.reverb) : "Off"} onChange={v => onChange({ reverb: v })} />
      <Slider label="Bass boost" value={clip.bass ?? 0} min={0} max={12} step={1} text={clip.bass ? `+${clip.bass} dB` : "Off"} onChange={v => onChange({ bass: v })} />
      <div className="ed-field">
        <span className="ed-label">Tone</span>
        <div className="ed-seg ed-seg-fill" role="radiogroup" aria-label="Tone">
          {TONES.map(t => (
            <button key={t.id} role="radio" aria-checked={(clip.tone ?? "normal") === t.id}
              className={(clip.tone ?? "normal") === t.id ? "ed-seg-on" : ""} onClick={() => onChange({ tone: t.id })}>{t.label}</button>
          ))}
        </div>
      </div>
      <label className="ed-switch-row">
        <span>Record stop at the end</span>
        <input type="checkbox" className="ed-switch" checked={!!clip.stopAtEnd} onChange={e => onChange({ stopAtEnd: e.target.checked })} />
      </label>
      {hasFx({ ...clip, speed: 1 }) && (
        <button className="ed-text-btn ed-text-danger" onClick={() => onChange({ echo: 0, reverb: 0, bass: 0, tone: "normal", stopAtEnd: false })}>
          <Icon name="undo" size={18} />Turn effects off
        </button>
      )}
    </div>
  );

  return (
    <div className="ins ins-section">
      {section === "trim" && trim}
      {section === "fades" && fades}
      {section === "speed" && speedBox}
      {section === "effects" && effects}
    </div>
  );
}

function Slider({ label, value, min, max, step, text, onChange }: {
  label: string; value: number; min: number; max: number; step: number; text: string; onChange: (v: number) => void;
}) {
  return (
    <label className="ed-field">
      <span className="ed-label ed-label-row"><span>{label}</span><span className="ed-value">{text}</span></span>
      <input type="range" className="ed-range" min={min} max={max} step={step} value={value} onChange={e => onChange(+e.target.value)} />
    </label>
  );
}
