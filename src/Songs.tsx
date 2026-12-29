import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Icon } from "./icons";
import { fmt } from "./time";
import { Cover } from "./ui/Cover";
import { DropZone } from "./ui/DropZone";
import type { LibrarySong, Mix, Sound } from "./types";
import "./styles/songs-panel.css";

// Generated cover in the song's timeline colour, so a row matches its parts.
export function SongTile({ name, color, size = 44 }: { name: string; color: string; size?: number }) {
  return <Cover id={name} title={name} size={size} color={color} />;
}

const art = (t: LibrarySong) => (t.art ? `/api/library/${t.id}/art` : null);

export default function Songs({ mix, colorOf, loaded, onAdd, onOpen, incoming, onIncoming, focusLink }: {
  mix: Mix; colorOf: (id: string) => string; loaded: (id: string) => boolean;
  onAdd: (s: Sound) => void; onOpen: (s: Sound) => void;
  incoming?: File[] | null; onIncoming?: () => void; focusLink?: boolean;
}) {
  const [work, setWork] = useState<{ text: string; t0: number }[]>([]);
  const [err, setErr] = useState("");
  const [linkErr, setLinkErr] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState(false);   // song names + Spotify links (needs YouTube sign-in on the server)
  useEffect(() => { api.health().then(h => setSearch(!!h.songSearch), () => {}); }, []);
  useEffect(() => { if (focusLink) linkRef.current?.focus(); }, [focusLink]);

  const [lib, setLib] = useState<LibrarySong[]>([]);
  const [libQ, setLibQ] = useState("");
  const loadLib = () => api.library().then(setLib, () => {});
  useEffect(() => { loadLib(); }, []);
  async function fromLibrary(t: LibrarySong) {
    setErr("");
    const done = begin(`Adding ${t.title}`);
    try { onAdd(await api.fromLibrary(t.id)); loadLib(); }
    catch (e: any) { setErr(`${t.title}: ${e.message}`); }
    finally { done(); }
  }
  const inMix = new Set(mix.sounds.map(s => s.id));
  const libLeft = lib.filter(t => !(t.soundId && inMix.has(t.soundId)) && !work.some(w => w.text === `Adding ${t.title}`));
  const libShown = libQ.trim() ? libLeft.filter(t => `${t.title} ${t.artist}`.toLowerCase().includes(libQ.trim().toLowerCase())) : libLeft;
  const libOf = (soundId: string) => lib.find(t => t.soundId === soundId);

  const begin = (text: string) => { const w = { text, t0: Date.now() }; setWork(x => [...x, w]); return () => setWork(x => x.filter(y => y !== w)); };

  async function upload(files: FileList | File[]) {
    setErr("");
    for (const f of Array.from(files)) {
      const done = begin(`Adding ${f.name}`);
      try { onAdd(await api.upload(f)); setTimeout(loadLib, 8000); }
      catch (e: any) { setErr(`${f.name}: ${e.message}`); }
      finally { done(); }
    }
  }
  // Files dropped anywhere on the editor arrive here.
  useEffect(() => { if (incoming?.length) { upload(incoming); onIncoming?.(); } }, [incoming]); // eslint-disable-line react-hooks/exhaustive-deps

  async function find(query: string) {
    setLinkErr("");
    const done = begin(/^https?:/.test(query) ? "Getting the song from the link" : `Finding ${query.length > 40 ? query.slice(0, 40) + "…" : query}`);
    let ok = false;
    try {
      const job = await api.find(query);
      for (;;) {
        await new Promise(r => setTimeout(r, 1500));
        const s = await api.findStatus(job.id);
        if (s.status === "done" && s.sound) { onAdd(s.sound); ok = true; setTimeout(loadLib, 8000); break; }
        if (s.status === "failed") { setLinkErr(s.error || "Couldn't get that song."); break; }
      }
    } catch (e: any) { setLinkErr(e.message); }
    finally { done(); }
    return ok;
  }

  const uses = (id: string) => mix.clips.filter(c => c.soundId === id).length;
  const mine = mix.sounds.filter(s => s.kind !== "fx");

  return (
    <section className="songs sp" aria-label="Songs">
      <DropZone onPick={() => fileRef.current?.click()} onLink={find} linkError={linkErr} inputRef={linkRef} textLink={search}
        placeholder={search ? "Link or song name" : "Paste a link"} compact />
      <input ref={fileRef} type="file" accept="audio/*,video/*,.mp3,.m4a,.wav,.aac,.ogg,.flac" multiple hidden
        onChange={e => { if (e.target.files?.length) upload(e.target.files); e.target.value = ""; }} />
      {work.length > 0 && (
        <ul className="sp-work" aria-live="polite">
          {work.map((w, i) => <li key={i}><span className="sp-spin" aria-hidden="true" /><span>{w.text}</span></li>)}
        </ul>
      )}
      {err && <p className="sp-error" role="alert">{err}</p>}

      {mine.length > 0 && (
        <div className="sp-group">
          <h3 className="sp-sub">In this mix</h3>
          <ul className="sp-list">
            {mine.map(s => {
              const t = libOf(s.id), n = uses(s.id);
              return (
                <li key={s.id}>
                  <button className="song-row sp-row" onClick={() => onOpen(s)} aria-label={`Add a part of ${s.name}`}>
                    {t?.art ? <Cover src={art(t)} title={s.name} id={t.id} size={44} radius={8} /> : <SongTile name={s.name} color={colorOf(s.id)} />}
                    <span className="sp-main">
                      <span className="sp-name">{s.name}</span>
                      <span className="sp-meta">{fmt(s.length, false)}{n ? ` · ${n} ${n === 1 ? "part" : "parts"}` : ""}{loaded(s.id) ? "" : " · loading"}</span>
                    </span>
                    <span className="sp-add" aria-hidden="true"><Icon name="plus" size={16} />Add</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Library songs not in this mix yet; nothing shows when there are none. */}
      {libLeft.length > 0 && <div className="sp-group">
          <h3 className="sp-sub">From your library</h3>
          {libLeft.length > 6 && (
            <label className="sp-search"><Icon name="search" size={16} />
              <input type="search" value={libQ} onChange={e => setLibQ(e.target.value)} placeholder="Find a song" aria-label="Find a library song" />
            </label>
          )}
          <ul className="sp-list">
            {libShown.map(t => (
              <li key={t.id}>
                <button className="song-row sp-row" onClick={() => fromLibrary(t)} aria-label={`Add ${t.title} to this mix`}>
                  <Cover src={art(t)} title={t.title} id={t.id} size={44} radius={8} />
                  <span className="sp-main">
                    <span className="sp-name">{t.title}</span>
                    <span className="sp-meta">{fmt(t.length, false)}{t.bpm ? ` · ${Math.round(t.bpm)} BPM` : ""}{t.artist ? ` · ${t.artist}` : ""}</span>
                  </span>
                  <span className="sp-add" aria-hidden="true"><Icon name="plus" size={16} />Add</span>
                </button>
              </li>
            ))}
          </ul>
          {libShown.length === 0 && <p className="sp-meta sp-none">No library songs match</p>}
        </div>}
    </section>
  );
}
