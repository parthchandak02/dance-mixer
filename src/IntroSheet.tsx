// Entry song intro maker: pick 1 to 3 songs and a length; the library makes one mix with a version per idea
// (vocals over a beat, riser into the drop, hook medley) and the Claude mix view plays them.
import { useState } from "react";
import { lib, type Track } from "./lib";
import { Icon } from "./icons";
import { Sheet } from "./controls";
import { Cover } from "./ui/Cover";
import { go } from "./main";
import { dur } from "./time";
import "./styles/intro.css";

const LENGTHS = [12, 16, 20];

export default function IntroSheet({ tracks, onClose }: { tracks: Track[]; onClose: () => void }) {
  const ready = tracks.filter(t => t.status === "ready");
  // Start with songs whose stems are split (the vocals-over-a-beat idea needs them).
  const [picked, setPicked] = useState<string[]>(() => [...ready].sort((a, b) => Number(b.stems === "ready") - Number(a.stems === "ready")).slice(0, 3).map(t => t.id));
  const [secs, setSecs] = useState(16);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const toggle = (id: string) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : p.length >= 3 ? p : [...p, id]);
  async function make() {
    setBusy(true); setErr("");
    try { const r = await lib.makeIntro(picked, secs); go(`/mix/${r.mix_id}`); }
    catch (e: any) { setErr(e.message); setBusy(false); }
  }

  return (
    <Sheet title="Entry intro" onClose={onClose} icon={<span className="in-icon"><Icon name="sparkle" size={18} /></span>}
      footer={
        <div className="in-foot">
          <button className="btn btn-other" onClick={onClose}>Cancel</button>
          <button className="btn btn-main" onClick={make} disabled={busy || picked.length === 0}>
            {busy ? "Making…" : <><Icon name="sparkle" />Make intros</>}
          </button>
        </div>}>
      <p className="in-lead">A short walk-in piece from your songs. Each idea becomes a version you can play and compare.</p>
      <section>
        <h3 className="in-h">Songs <span className="in-count">{picked.length} of 3</span></h3>
        {ready.length === 0 && <p className="in-empty">Add songs on the Songs page first.</p>}
        <ul className="in-songs">
          {ready.map(t => {
            const on = picked.includes(t.id);
            const n = picked.indexOf(t.id) + 1;
            return (
              <li key={t.id}>
                <button className={`in-song${on ? " is-on" : ""}`} onClick={() => toggle(t.id)} aria-pressed={on}
                  disabled={!on && picked.length >= 3}>
                  <Cover src={lib.art(t)} title={t.title} id={t.id} size={44} radius={10} />
                  <span className="in-song-text">
                    <span className="in-song-name">{t.title}</span>
                    <span className="in-song-meta">{[t.bpm ? `${Math.round(t.bpm)} BPM` : "", t.duration_sec ? dur(t.duration_sec) : ""].filter(Boolean).join(" · ")}</span>
                  </span>
                  <span className="in-tick" aria-hidden="true">{on ? n : ""}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
      <section>
        <h3 className="in-h">Length</h3>
        <div className="in-lengths" role="radiogroup" aria-label="Length">
          {LENGTHS.map(s => (
            <button key={s} role="radio" aria-checked={secs === s} className={`in-len${secs === s ? " is-on" : ""}`} onClick={() => setSecs(s)}>
              {s} s
            </button>
          ))}
        </div>
      </section>
      {err && <p className="error-line">{err}</p>}
    </Sheet>
  );
}
