import { useEffect, useState } from "react";
import { api } from "./api";
import { engine } from "./engine";
import { Icon } from "./icons";
import { dur } from "./time";
import type { Sound } from "./types";

export default function FxLibrary({ onAdd, atLabel }: { onAdd: (s: Sound) => void; atLabel: string }) {
  const [list, setList] = useState<Sound[] | null>(null);
  const [err, setErr] = useState("");
  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(() => { api.effects().then(setList, e => setErr(e.message)); }, []);
  useEffect(() => () => { if (playing) engine.stop(); }, [playing]);

  async function preview(s: Sound) {
    if (playing === s.id) { engine.stop(); setPlaying(null); return; }
    await engine.load(s.id);
    engine.onEnd = () => setPlaying(null);
    engine.playPart(s.id, 0, s.length);
    setPlaying(s.id);
  }
  return (
    <section className="fx" aria-label="Sound effects">
      <p className="ed-meta fx-where"><Icon name="clock" size={16} />Adds at the playhead, {atLabel}</p>
      {err && <p className="ed-error">{err}</p>}
      {!list && !err && <p className="ed-working"><span className="ed-pulse" />Loading effects</p>}
      <ul className="fx-list">
        {list?.map(s => (
          <li key={s.id} className={`fx-row${playing === s.id ? " fx-row-on" : ""}`}>
            <button className="fx-play" onClick={() => preview(s)} aria-label={playing === s.id ? `Stop ${s.name}` : `Play ${s.name}`}>
              <Icon name={playing === s.id ? "stop" : "play"} size={16} />
            </button>
            <span className="fx-main">
              <span className="fx-name">{s.name}</span>
              <span className="ed-meta">{dur(s.length)}</span>
            </span>
            <button className="ed-btn ed-btn-secondary fx-add" onClick={() => { if (playing) { engine.stop(); setPlaying(null); } onAdd(s); }}>
              <Icon name="plus" size={16} />Add
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
