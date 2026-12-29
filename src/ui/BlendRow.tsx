import { Icon } from "../icons";

// One blend in a list: the crossfade mark, "A into B", where it starts, its length and a play button.
// The same row in the editor and the Claude mix view. Styles: .blend-row in primitives.css.
// `style`: an optional blend style name ("Bass handoff"), shown on the small line under the names.
// `colors`: the two songs' colours for the mark (out song, then the next); accent and a grey when left out.
export default function BlendRow({ from, to, at, len, onPlay, playing, onClick, style, active, colors }: {
  from: string; to: string; at: string; len: string;
  onPlay: () => void; playing?: boolean; onClick?: () => void;
  style?: string; active?: boolean; colors?: [string, string];
}) {
  return (
    <div className={`blend-row${active ? " blend-row-on" : ""}`}>
      <button className="blend-row-main" onClick={onClick} aria-label={`${from} into ${to}, ${style ? `${style}, ` : ""}at ${at}, ${len}`}>
        <BlendMark a={colors?.[0]} b={colors?.[1]} />
        <span className="blend-row-text">
          <span className="blend-row-names">{from}<span className="blend-row-into"> into </span>{to}</span>
          <span className="blend-row-meta">{style ? `${style} at ${at}` : `Blend at ${at}`}</span>
        </span>
        <span className="blend-row-len">{len}</span>
      </button>
      <button className={`blend-row-play${playing ? " blend-row-playing" : ""}`} onClick={onPlay} aria-pressed={!!playing}
        aria-label={playing ? "Stop blend" : `Play blend at ${at}`}>
        <Icon name={playing ? "stop" : "play"} size={18} />
      </button>
    </div>
  );
}

// Two lines crossing: the out song ramps down while the next ramps up.
export function BlendMark({ a, b, size = 40 }: { a?: string; b?: string; size?: number }) {
  return (
    <svg className="blend-mark" width={size} height={Math.round(size * 0.72)} viewBox="0 0 44 32" aria-hidden="true">
      <path d="M2 6 H14 L30 26 H42" fill="none" stroke={a ?? "var(--accent)"} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2 26 H14 L30 6 H42" fill="none" stroke={b ?? "var(--ink-3)"} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
