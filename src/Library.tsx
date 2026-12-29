import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppNav } from "./ui/AppNav";
import { Cover, Mosaic } from "./ui/Cover";
import { Icon } from "./icons";
import { lib, V2, type Track } from "./lib";
import { colorForId } from "./colors";
import { dur as len, fmt } from "./time";
import { toast, Toasts } from "./Toast";
import { DropZone } from "./ui/DropZone";
import { api } from "./api";
import { clipEnd, newId, type Mix, type MixSummary } from "./types";
import "./styles/library.css";

const EXTS = [".mp3", ".m4a", ".wav", ".flac", ".aac"];
const ACCEPT = EXTS.join(",");
const PARALLEL = 2;
const clock = (s: number | null | undefined) => (s == null ? "" : fmt(Math.floor(s), false));   // a position: "1:07"
const length = (s: number | null | undefined) => (s == null ? "" : len(s));   // a length, by the shared rule
const SORTS = [["bpm", "BPM"], ["key", "Key"], ["new", "Newest"]] as const;
type Sort = "" | (typeof SORTS)[number][0];
const camelotN = (c: string | null) => { const m = c?.match(/^(\d+)([AB])$/i); return m ? Number(m[1]) * 2 + (m[2].toUpperCase() === "B" ? 1 : 0) : 99; };
const busy = (t: Track) => t.status === "queued" || t.status === "analysing";
const splitting = (t: Track) => t.stems === "queued" || t.stems === "splitting";

// Something being added: a file upload or a link download. Shown as a row above the songs until it lands.
const CLAUDE_TAG = /\s*\(Claude v\d+\)\s*$/;   // editable copies of Claude mixes are named "<mix> (Claude v5)"
const mixName = (m: { name: string }) => m.name.replace(CLAUDE_TAG, "") || m.name;
const parts = (n: number) => `${n} ${n === 1 ? "part" : "parts"}`;

type Pending = { key: string; kind: "file" | "link"; name: string; state: "waiting" | "sending" | "working" | "done" | "error"; pct?: number; msg?: string; job?: number };

function linkLabel(u: string) { try { const x = new URL(u); return x.hostname.replace(/^www\./, "") + (x.pathname.length > 1 ? x.pathname : ""); } catch { return u; } }

// Upload with progress (fetch has no upload progress). Resolves with the server's answer or throws its error text.
function sendFile(f: File, onPct: (p: number) => void): Promise<{ track: Track; duplicate: boolean }> {
  return new Promise((resolve, reject) => {
    const fd = new FormData(); fd.append("file", f, f.name);
    const x = new XMLHttpRequest();
    x.open("POST", `${V2}/upload`);
    x.upload.onprogress = e => { if (e.lengthComputable) onPct(e.loaded / e.total); };
    x.onload = () => {
      let body: any = {}; try { body = JSON.parse(x.responseText); } catch { /* not json */ }
      if (x.status === 401) { location.reload(); return reject(new Error("Signed out")); }
      if (x.status === 200) resolve(body);
      else reject(new Error(typeof body.detail === "string" ? body.detail : `Upload failed (${x.status})`));
    };
    x.onerror = () => reject(new Error("Connection lost. Add it again."));
    x.send(fd);
  });
}

export default function Library() {
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [queue, setQueue] = useState(0);
  const [loadErr, setLoadErr] = useState("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("");
  const [pending, setPending] = useState<Pending[]>([]);
  const [sheet, setSheet] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [playing, setPlaying] = useState<Track | null>(null);
  const [paused, setPaused] = useState(true);
  const [pos, setPos] = useState(0);
  const [dur, setDur] = useState(0);
  const audio = useRef<HTMLAudioElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pollT = useRef<number | undefined>(undefined);
  const linkT = useRef<number | undefined>(undefined);
  const pendingRef = useRef<Pending[]>([]);
  pendingRef.current = pending;
  const [adding, setAdding] = useState<Track | null>(null);   // the song whose "Add to a mix" picker is open
  const [mixes, setMixes] = useState<MixSummary[] | null>(null);
  const [usedIn, setUsedIn] = useState<Map<string, Set<string>>>(new Map());   // library song id -> editor mixes using it
  const [songsOf, setSongsOf] = useState<Map<string, string[]>>(new Map());   // editor mix id -> its library songs in play order (cover art)

  // Which editor mixes use each song (a handful of mixes, so one request each is cheap).
  const loadMixes = useCallback(async () => {
    try {
      const [list, songs] = await Promise.all([api.mixes(), api.library()]);
      setMixes(list);
      const songOf = new Map(songs.filter(x => x.soundId).map(x => [x.soundId!, x.id]));
      const full = await Promise.all(list.filter(m => m.parts).map(m => api.mix(m.id).catch(() => null)));
      const used = new Map<string, Set<string>>(), order = new Map<string, string[]>();
      for (const m of full) {
        if (!m) continue;
        const ids: string[] = [];
        for (const c of [...m.clips].sort((a, b) => a.start - b.start)) {
          const snd = m.sounds.find(x => x.id === c.soundId);
          const tid = snd?.trackId || songOf.get(c.soundId);
          if (!tid || snd?.kind === "fx") continue;
          if (!used.has(tid)) used.set(tid, new Set());
          used.get(tid)!.add(m.id);
          if (!ids.includes(tid)) ids.push(tid);
        }
        order.set(m.id, ids);
      }
      setUsedIn(used); setSongsOf(order);
    } catch { setMixes(xs => xs || []); }
  }, []);
  useEffect(() => { loadMixes(); }, [loadMixes]);

  const load = useCallback(async () => {
    window.clearTimeout(pollT.current);
    try {
      const d = await lib.tracks();
      setTracks(d.tracks); setQueue(d.queue); setLoadErr("");
      if (d.tracks.some(t => busy(t) || splitting(t))) pollT.current = window.setTimeout(load, 4000);
    } catch (e: any) {
      setLoadErr(e.message || "Couldn't load songs.");
      pollT.current = window.setTimeout(load, 6000);
    }
  }, []);
  useEffect(() => { document.title = "Songs"; load(); pollLinks(true); return () => { window.clearTimeout(pollT.current); window.clearTimeout(linkT.current); }; }, []);

  const patch = (key: string, p: Partial<Pending>) => setPending(xs => xs.map(x => (x.key === key ? { ...x, ...p } : x)));
  const drop = (key: string, ms = 0) => window.setTimeout(() => setPending(xs => xs.filter(x => x.key !== key)), ms);

  // ---------- uploads ----------
  async function addFiles(list: FileList | File[]) {
    const files = [...list];
    if (!files.length) return;
    setSheet(false);
    const items: Pending[] = files.map((f, i) => {
      const ok = EXTS.some(x => f.name.toLowerCase().endsWith(x));
      return { key: `f${Date.now()}-${i}`, kind: "file", name: f.name, state: ok ? "waiting" : "error", msg: ok ? undefined : "Not a song file (MP3, M4A, WAV, FLAC, AAC)" };
    });
    setPending(xs => [...items, ...xs]);
    const jobs = files.map((f, i) => ({ f, p: items[i] })).filter(j => j.p.state === "waiting");
    let i = 0;
    const lane = async () => {
      while (i < jobs.length) {
        const { f, p } = jobs[i++];
        patch(p.key, { state: "sending", pct: 0 });
        try {
          const r = await sendFile(f, pct => patch(p.key, { pct }));
          patch(p.key, { state: "done", pct: 1, msg: r.duplicate ? "Already in your songs" : "Added" });
          drop(p.key, 2500);
          load();
        } catch (e: any) { patch(p.key, { state: "error", msg: e.message }); }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, lane));
  }

  // ---------- links ----------
  async function pollLinks(first = false) {
    window.clearTimeout(linkT.current);
    let links: Awaited<ReturnType<typeof lib.links>>["links"] = [];
    try { links = (await lib.links()).links; } catch { /* try again next round */ }
    const active = (s: string) => s === "queued" || s === "running";
    let rows = pendingRef.current;
    // On open, pick up links still downloading from an earlier visit.
    if (first) for (const l of links) if (active(l.status) && !rows.some(p => p.job === l.job))
      rows = [...rows, { key: `l${l.job}`, kind: "link", name: linkLabel(l.url), state: "working", job: l.job }];
    let landed = false;
    const next = rows.map((p): Pending => {
      if (p.kind !== "link" || p.job == null || p.state === "done" || p.state === "error") return p;
      const l = links.find(x => x.job === p.job);
      if (!l || active(l.status)) return { ...p, state: l?.status === "running" ? "working" : p.state };
      if (l.status === "done") {
        landed = true; drop(p.key, 3000);
        return { ...p, state: "done", msg: l.duplicate ? "Already in your songs" : "Added", name: l.track?.title || p.name };
      }
      return { ...p, state: "error", msg: l.error || "Couldn't get this one." };
    });
    const byKey = new Map(next.map(p => [p.key, p]));
    setPending(xs => [...xs.map(x => byKey.get(x.key) || x), ...next.filter(p => !xs.some(x => x.key === p.key))]);
    if (landed) load();
    if (links.some(l => active(l.status)) || next.some(p => p.kind === "link" && p.job == null && p.state === "waiting"))
      linkT.current = window.setTimeout(() => pollLinks(), 2500);
  }
  async function addLink(u: string) {
    const url = u.trim();
    if (!url) return false;
    const key = `l${Date.now()}`;
    setPending(xs => [{ key, kind: "link", name: linkLabel(url), state: "waiting" }, ...xs]);
    setSheet(false);
    try {
      const r = await lib.addLink(url);
      setPending(xs => xs.filter(x => x.key === key || x.job !== r.job).map(x => (x.key === key ? { ...x, job: r.job } : x)));
      pendingRef.current = pendingRef.current.filter(x => x.key === key || x.job !== r.job).map(x => (x.key === key ? { ...x, job: r.job } : x));
      pollLinks();
      return true;
    } catch (e: any) { patch(key, { state: "error", msg: e.message }); return true; }
  }

  // ---------- drag and drop (desktop) ----------
  useEffect(() => {
    let depth = 0;
    const has = (e: DragEvent) => [...(e.dataTransfer?.types || [])].includes("Files");
    const enter = (e: DragEvent) => { if (!has(e)) return; e.preventDefault(); depth++; setDragging(true); };
    const over = (e: DragEvent) => { if (has(e)) e.preventDefault(); };
    const leave = () => { if (--depth <= 0) { depth = 0; setDragging(false); } };
    const dropped = (e: DragEvent) => { if (!has(e)) return; e.preventDefault(); depth = 0; setDragging(false); addFiles(e.dataTransfer!.files); };
    addEventListener("dragenter", enter); addEventListener("dragover", over); addEventListener("dragleave", leave); addEventListener("drop", dropped);
    return () => { removeEventListener("dragenter", enter); removeEventListener("dragover", over); removeEventListener("dragleave", leave); removeEventListener("drop", dropped); };
  }, []);

  // ---------- playback ----------
  function toggle(t: Track) {
    const a = audio.current!;
    if (playing?.id === t.id) { if (a.paused) a.play().catch(() => setPaused(true)); else a.pause(); return; }
    setPlaying(t); setPos(0); setDur(t.duration_sec || 0);
    a.src = lib.audio(t);
    a.play().catch(() => setPaused(true));
  }
  function stop() { const a = audio.current!; a.pause(); a.removeAttribute("src"); a.load(); setPlaying(null); setPaused(true); }

  // ---------- delete with undo ----------
  async function remove(t: Track) {
    setMenu(null);
    try {
      await lib.remove(t.id);
      if (playing?.id === t.id) stop();
      setTracks(xs => xs && xs.filter(x => x.id !== t.id));
      toast(`Deleted ${t.title}`, { label: "Undo", run: () => { lib.restore(t.id).then(load, e => toast(e.message, undefined, true)); } });
    } catch (e: any) { toast(e.message, undefined, true); }
  }
  // ---------- add to a mix ----------
  // The whole song goes in after the mix's last song part, on that part's track; trim it in the editor.
  async function addTo(t: Track, target: MixSummary | null) {
    setAdding(null);
    let created = false;
    try {
      let m: Mix;
      if (target) m = await api.mix(target.id);
      else { m = await api.createMix(t.title); created = true; }
      const sound = await api.fromLibrary(t.id);
      const isFx = (sid: string) => m.sounds.find(x => x.id === sid)?.kind === "fx";
      const last = m.clips.filter(c => !isFx(c.soundId)).reduce<Mix["clips"][number] | null>((a, c) => (!a || clipEnd(c) > clipEnd(a) ? c : a), null);
      const trackId = last?.trackId ?? m.tracks[0]?.id;
      if (!trackId) throw new Error("This mix has no tracks. Open it in the editor.");
      const had = m.sounds.some(x => x.id === sound.id);
      const clip = { id: newId(), trackId, soundId: sound.id, start: last ? clipEnd(last) : 0, from: 0, to: sound.length, fadeIn: 0, fadeOut: 0, volume: 1 };
      await api.saveMix({ ...m, sounds: had ? m.sounds : [...m.sounds, sound], clips: [...m.clips, clip] });
      const name = target ? mixName(target) : "a new mix";
      loadMixes();
      toast(`Added to ${name}`, {
        label: "Undo",
        run: async () => {
          try {
            if (created) await api.removeMix(m.id);
            else {
              const now = await api.mix(m.id);
              const clips = now.clips.filter(c => c.id !== clip.id);
              const sounds = had || clips.some(c => c.soundId === sound.id) ? now.sounds : now.sounds.filter(x => x.id !== sound.id);
              await api.saveMix({ ...now, clips, sounds });
            }
            loadMixes();
          } catch (e: any) { toast(e.message, undefined, true); }
        },
      });
    } catch (e: any) { toast(e.message, undefined, true); if (created) loadMixes(); }
  }
  function openAdd(t: Track) { setMenu(null); setAdding(t); loadMixes(); }

  async function retry(t: Track) {
    try { await lib.reanalyse(t.id); load(); } catch (e: any) { toast(e.message, undefined, true); }
  }
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => { if (!(e.target as Element).closest?.(".sl-menu, .sl-more")) setMenu(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(null); };
    document.addEventListener("pointerdown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", esc); };
  }, [menu]);
  useEffect(() => {
    if (!sheet && !adding) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setSheet(false); setAdding(null); } };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [sheet, adding]);
  // Focus the first item when a row menu or the mix picker opens.
  useEffect(() => { if (menu) document.querySelector<HTMLElement>(".sl-menu [role=menuitem]")?.focus({ preventScroll: true }); }, [menu]);
  useEffect(() => { if (adding) document.querySelector<HTMLElement>(".sl-pick-row")?.focus({ preventScroll: true }); }, [adding]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const xs = !tracks ? [] : q ? tracks.filter(t => `${t.title} ${t.artist || ""}`.toLowerCase().includes(q)) : [...tracks];
    if (sort === "bpm") xs.sort((a, b) => (a.bpm || 999) - (b.bpm || 999));
    if (sort === "key") xs.sort((a, b) => camelotN(a.camelot) - camelotN(b.camelot));
    if (sort === "new") xs.sort((a, b) => b.added_at - a.added_at);
    return xs;
  }, [tracks, query, sort]);
  const stats = useMemo(() => {
    const ts = tracks || [];
    return {
      n: ts.length, analysing: ts.filter(busy).length, splitting: ts.filter(splitting).length,
    };
  }, [tracks]);

  const working = [stats.analysing && `${stats.analysing} being analysed`, stats.splitting && `${stats.splitting} being split`].filter(Boolean).join(" · ");
  const pick = () => picker.current?.click();

  return (
    <div className={`sl has-appnav${playing ? " sl-playing" : ""}`}>
      <AppNav current="songs" />
      <main className="sl-page">
        <div className="sl-col">
          <header className="sl-head">
            <h1>Songs{tracks && tracks.length > 0 && <span className="sl-count">{tracks.length}</span>}</h1>
            <button className="btn btn-main sl-add-btn" onClick={() => setSheet(true)}><Icon name="plus" />Add songs</button>
          </header>
          {(working || queue > 0) && (
            <p className="sl-working" aria-live="polite"><span className="sl-pulse" />{working || `${queue} in the queue`}</p>
          )}
          {tracks && tracks.length > 6 && (
            <div className="sl-tools">
              <label className="sl-search">
                <Icon name="search" size={18} />
                <input type="search" placeholder="Find a song" aria-label="Find a song" value={query} onChange={e => setQuery(e.target.value)} />
              </label>
              <div className="sl-sorts" role="group" aria-label="Sort by">
                {SORTS.map(([k, label]) => (
                  <button key={k} className={`sl-sort${sort === k ? " is-on" : ""}`} aria-pressed={sort === k} onClick={() => setSort(sort === k ? "" : k)}>{label}</button>
                ))}
              </div>
            </div>
          )}
          {loadErr && <p className="sl-error">{loadErr} <button className="btn-small" onClick={load}><Icon name="refresh" />Try again</button></p>}

          {pending.length > 0 && (
            <ul className="sl-list sl-pending" aria-live="polite">
              {pending.map(p => <PendingRow key={p.key} p={p} onDismiss={() => drop(p.key)} onUpload={pick} />)}
            </ul>
          )}

          {!tracks && !loadErr && (
            <ul className="sl-list" aria-hidden="true">{[0, 1, 2].map(i => <li key={i} className="sl-row sl-skel"><span className="sl-skel-cover" /><span className="sl-skel-lines"><i /><i /></span></li>)}</ul>
          )}

          {tracks && tracks.length === 0 && pending.length === 0 && (
            <div className="sl-empty">
              <span className="sl-empty-art"><Icon name="music" size={30} /></span>
              <p className="sl-empty-title">No songs yet</p>
              <p className="muted">Upload files or paste a link<span className="sl-desk"> · or drop files here</span></p>
            </div>
          )}

          {shown.length > 0 && (
            <ul className="sl-list">
              {shown.map(t => (
                <SongRow key={t.id} t={t} on={playing?.id === t.id} playingNow={playing?.id === t.id && !paused}
                  onPlay={() => toggle(t)} onRetry={() => retry(t)} menuOpen={menu === t.id}
                  onMenu={() => setMenu(m => (m === t.id ? null : t.id))} onDelete={() => remove(t)} onAdd={() => openAdd(t)}
                />
              ))}
            </ul>
          )}
          {tracks && tracks.length > 0 && shown.length === 0 && <p className="muted sl-nomatch">No song matches that.</p>}
        </div>

      </main>

      {sheet && (
        <div className="sl-scrim" onClick={e => { if (e.target === e.currentTarget) setSheet(false); }}>
          <div className="sl-sheet" role="dialog" aria-modal="true" aria-label="Add songs">
            <span className="sl-grab" aria-hidden="true" />
            <div className="sl-sheet-head">
              <h2>Add songs</h2>
              <button className="icon-btn" onClick={() => setSheet(false)} aria-label="Close"><Icon name="close" /></button>
            </div>
            <DropZone onPick={pick} onLink={addLink} />
          </div>
        </div>
      )}

      {adding && (
        <div className="sl-scrim" onClick={e => { if (e.target === e.currentTarget) setAdding(null); }}>
          <div className="sl-sheet sl-pick" role="dialog" aria-modal="true" aria-label={`Add ${adding.title} to a mix`}>
            <span className="sl-grab" aria-hidden="true" />
            <div className="sl-sheet-head">
              <div className="sl-pick-head">
                <Cover src={lib.art(adding)} title={adding.title} id={adding.id} size={40} radius={8} />
                <span className="sl-pick-who"><h2>Add to a mix</h2><span className="sl-pick-song">{adding.title}</span></span>
              </div>
              <button className="icon-btn" onClick={() => setAdding(null)} aria-label="Close"><Icon name="close" /></button>
            </div>
            <ul className="sl-pick-list">
              {mixes && (() => {
                // One "new mix" row: the newest empty draft if there is one (so drafts don't pile up), else a fresh mix.
                const draft = [...mixes].filter(m => !m.parts).sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;
                return (
                  <li><button className="sl-pick-row" onClick={() => addTo(adding, draft)} aria-label={draft ? `Add to ${mixName(draft)}, empty` : "Start a new mix"}>
                    <span className="sl-pick-icon sl-pick-new"><Icon name="plus" size={20} /></span>
                    <span className="sl-pick-text">
                      <span className="sl-pick-name">{draft ? mixName(draft) : "Start a new mix"}</span>
                      {draft && <span className="tags">Empty</span>}
                    </span>
                  </button></li>
                );
              })()}
              {[...(mixes || [])].filter(m => m.parts).sort((a, b) => b.updatedAt - a.updatedAt).map(m => {
                const has = usedIn.get(adding.id)?.has(m.id);
                return (
                  <li key={m.id}><button className="sl-pick-row" onClick={() => addTo(adding, m)} aria-label={`Add to ${mixName(m)}${has ? ", already has this song" : ""}`}>
                    <span className="sl-pick-icon sl-pick-art">
                      <Mosaic size={44} radius={10} items={(songsOf.get(m.id) || []).map(id => tracks?.find(x => x.id === id)).filter((x): x is Track => !!x)
                        .map(x => ({ id: x.id, title: x.title, src: lib.art(x) }))} />
                    </span>
                    <span className="sl-pick-text">
                      <span className="sl-pick-name">{mixName(m)}</span>
                      <span className="tags">{`${parts(m.parts)} · ${len(m.length)}`}</span>
                    </span>
                    {has && <span className="chip sl-pick-has"><Icon name="check" size={14} />Already in</span>}
                  </button></li>
                );
              })}
              {!mixes && <li className="sl-pick-wait"><span className="sl-pulse" />Loading mixes</li>}
            </ul>
          </div>
        </div>
      )}

      {playing && (
        <MiniPlayer t={playing} paused={paused} pos={pos} dur={dur} onToggle={() => toggle(playing)} onClose={stop}
          onSeek={s => { const a = audio.current!; a.currentTime = s; setPos(s); }} />
      )}

      {dragging && <div className="sl-drop"><span><Icon name="upload" size={28} />Drop to add</span></div>}
      <input ref={picker} type="file" multiple accept={ACCEPT} hidden onChange={e => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
      <audio ref={audio} preload="none"
        onPlay={() => setPaused(false)} onPause={() => setPaused(true)} onEnded={() => { setPaused(true); setPos(0); }}
        onTimeUpdate={e => setPos(e.currentTarget.currentTime)}
        onLoadedMetadata={e => { if (Number.isFinite(e.currentTarget.duration)) setDur(e.currentTarget.duration); }} />
      <Toasts />
    </div>
  );
}

function SongRow({ t, on, playingNow, onPlay, onRetry, menuOpen, onMenu, onDelete, onAdd }:
  { t: Track; on: boolean; playingNow: boolean; onPlay: () => void; onRetry: () => void; menuOpen: boolean; onMenu: () => void; onDelete: () => void;
    onAdd: () => void }) {
  const ready = t.status === "ready";
  const bpm = ready && t.bpm ? `${Math.round(t.bpm)} BPM` : "";
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <li className={`sl-row${on ? " is-on" : ""}${playingNow ? " is-playing" : ""}${menuOpen ? " has-menu" : ""}`} onClick={onPlay} tabIndex={0}
      onKeyDown={e => { if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) { e.preventDefault(); onPlay(); } }}
      aria-label={`${playingNow ? "Pause" : "Play"} ${t.title}`} style={{ "--song": colorForId(t.id) } as React.CSSProperties}>
      <span className="sl-cover">
        <Cover src={lib.art(t)} title={t.title} id={t.id} size={48} radius={10} />
        <span className="sl-cover-play" aria-hidden="true">
          {playingNow ? <><span className="sl-eq"><i /><i /><i /></span><Icon name="pause" size={20} /></> : <Icon name="play" size={20} />}
        </span>
      </span>
      <span className="sl-who">
        <span className="sl-title">{t.title}</span>
        <span className="sl-sub">
          {t.artist && <span className="sl-artist">{t.artist}</span>}
          <span className="sl-tags">
            {bpm && <span>{bpm}</span>}
            {ready && t.camelot && <span className="sl-key" title={`Key ${t.camelot} (Camelot)`}>{t.camelot}</span>}
            {t.duration_sec != null && <span>{length(t.duration_sec)}</span>}
          </span>
        </span>
      </span>
      <span className="sl-state">
        {t.status === "failed" ? (
          <>
            <span className="chip sl-chip-bad">Couldn't read</span>
            <button className="btn-small sl-retry" onClick={e => { stop(e); onRetry(); }}><Icon name="refresh" size={16} />Try again</button>
          </>
        ) : !ready ? (
          <span className="chip"><span className="sl-pulse" />{t.status === "analysing" ? "Finding the beat" : "Waiting"}</span>
        ) : splitting(t) ? (
          <span className="chip sl-stems"><span className="sl-pulse" />Splitting</span>
        ) : null}
      </span>
      {ready && t.energy != null ? <Energy v={t.energy} /> : <span className="sl-energy-cell" aria-hidden="true" />}
      <span className="sl-menu-wrap" onClick={stop}>
        <button className="icon-btn sl-more" onClick={onMenu} aria-label={`More for ${t.title}`} aria-expanded={menuOpen} aria-haspopup="menu"><Icon name="more" /></button>
        {menuOpen && (
          <div className="sl-menu" role="menu">
            {ready && <button role="menuitem" className="sl-menu-item" onClick={onAdd}><Icon name="plus" size={18} />Add to a mix</button>}
            <button role="menuitem" className="sl-menu-item sl-menu-danger" onClick={onDelete}><Icon name="trash" size={18} />Delete song</button>
          </div>
        )}
      </span>
    </li>
  );
}

// Energy: a small meter; its level word ("High energy") shows on hover, focus or tap.
const level = (v: number) => (v >= 7 ? "High" : v >= 4 ? "Medium" : "Low");
function Energy({ v }: { v: number }) {
  const [tip, setTip] = useState(false);
  const t = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(t.current), []);
  const lit = Math.max(1, Math.round(v / 2));
  const word = `${level(v)} energy`;
  const show = (e: React.SyntheticEvent) => { e.stopPropagation(); setTip(true); window.clearTimeout(t.current); t.current = window.setTimeout(() => setTip(false), 1800); };
  return (
    <button type="button" className={`sl-energy-cell${tip ? " show-tip" : ""}`} aria-label={word} onClick={show}
      onKeyDown={e => e.stopPropagation()} onBlur={() => setTip(false)}>
      <span className="sl-energy" aria-hidden="true">
        {[1, 2, 3, 4, 5].map(i => <i key={i} className={i <= lit ? "on" : ""} style={{ height: `${20 + i * 16}%` }} />)}
      </span>
      <span className="sl-tip" role="tooltip">{word}</span>
    </button>
  );
}

function PendingRow({ p, onDismiss, onUpload }: { p: Pending; onDismiss: () => void; onUpload: () => void }) {
  const label = p.state === "error" ? p.msg
    : p.state === "done" ? p.msg
    : p.kind === "file" ? (p.state === "sending" ? `Uploading ${Math.round((p.pct || 0) * 100)}%` : "Waiting")
    : p.state === "working" ? "Getting the song" : "Waiting";
  return (
    <li className={`sl-row sl-prow is-${p.state}`}>
      <span className="sl-pcover"><Icon name={p.state === "error" ? "close" : p.state === "done" ? "check" : p.kind === "link" ? "link" : "upload"} size={20} /></span>
      <span className="sl-who">
        <span className="sl-title">{p.name}</span>
        <span className="sl-sub">{p.state !== "error" && p.state !== "done" && <span className="sl-pulse" />}<span className="sl-pmsg">{label}</span></span>
        {p.kind === "file" && p.state === "sending" && <span className="sl-bar"><i style={{ width: `${Math.round((p.pct || 0) * 100)}%` }} /></span>}
      </span>
      {p.state === "error" && (
        <span className="sl-pacts">
          {p.kind === "link" && <button className="btn-small" onClick={onUpload}><Icon name="upload" size={16} />Upload</button>}
          <button className="icon-btn" onClick={onDismiss} aria-label="Dismiss"><Icon name="close" size={18} /></button>
        </span>
      )}
    </li>
  );
}

function MiniPlayer({ t, paused, pos, dur, onToggle, onClose, onSeek }:
  { t: Track; paused: boolean; pos: number; dur: number; onToggle: () => void; onClose: () => void; onSeek: (s: number) => void }) {
  const pct = dur ? Math.min(100, (pos / dur) * 100) : 0;
  return (
    <div className="sl-mini" style={{ "--song": colorForId(t.id), "--pct": `${pct}%` } as React.CSSProperties} role="region" aria-label="Player">
      <Cover src={lib.art(t)} title={t.title} id={t.id} size={44} radius={8} />
      <span className="sl-mini-who">
        <span className="sl-title">{t.title}</span>
        <span className="sl-tags">{clock(pos)} / {clock(dur)}</span>
      </span>
      <button className="sl-play sl-mini-play" onClick={onToggle} aria-label={paused ? "Play" : "Pause"}><Icon name={paused ? "play" : "pause"} size={20} /></button>
      <button className="icon-btn sl-mini-x" onClick={onClose} aria-label="Close player"><Icon name="close" size={18} /></button>
      <span className="sl-mini-bar" aria-hidden="true" />
      <input className="sl-seek" type="range" min={0} max={dur || 1} step={0.1} value={pos} aria-label="Position" aria-valuetext={clock(pos)}
        onChange={e => onSeek(Number(e.target.value))} />
    </div>
  );
}
