// A mix Claude made (/mix/<id>?v=N). The Claude connector links here, so keep that URL contract.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { lib, type Activity, type ClaudeMixFull, type RenderClip, type Track, type Transition, type Version } from "./lib";
import { api } from "./api";
import { go } from "./main";
import { Icon } from "./icons";
import { Cover, Mosaic } from "./ui/Cover";
import { AppNav } from "./ui/AppNav";
import BlendRow from "./ui/BlendRow";
import { colorForId, songColor } from "./colors";
import { toast, Toasts } from "./Toast";
import { dur, fmt } from "./time";
import "./styles/claudemix.css";

// Transition styles in plain words (the note under each one says what was done).
const STYLE: Record<string, string> = {
  bass_swap: "Bass handoff", long_blend: "Long blend", filter_fade: "Muffled fade", echo_out: "Echo out",
  drop_swap: "Swap on the drop", loop_roll_out: "Stutter out", stem_blend: "Vocal handoff", blend: "Blend",
};
const WHO: Record<string, string> = { you: "You", claude: "Claude", auto: "Auto", server: "Server" };
const PENDING = ["queued", "building", "rendering"];
const clock = (s: number | null | undefined) => (s == null || !Number.isFinite(s) ? "" : fmt(Math.floor(s), false));
const ago = (t: number) => {
  const s = Date.now() / 1000 - t;
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });
};
const statusWord = (v: Version) =>
  ({ queued: "Waiting to render", building: "Building", rendering: "Rendering", failed: "Render failed", ready: "Ready" } as Record<string, string>)[v.status] || v.status;
const wantedVersion = () => Number(new URLSearchParams(location.search).get("v")) || 0;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

type Song = { key: string; id: string; title: string; art: string | null; color: string; track: Track | null };

// A song block's loudness shape: a mirrored, smoothed envelope seeded from the clip (the render has no real loudness data).
function envelope(seed: string, n: number, amp: number) {
  let h = 2166136261; for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const rnd = () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0) / 4294967296);
  const pts: number[] = []; let v = 0.6;
  for (let i = 0; i <= n; i++) { v = Math.min(1, Math.max(0.35, v + (rnd() - 0.5) * 0.5)); pts.push(v); }
  const sm = pts.map((_, i) => (pts[Math.max(0, i - 1)] + 2 * pts[i] + pts[Math.min(n, i + 1)]) / 4);
  const x = (i: number) => ((i / n) * 100).toFixed(2), y = (i: number, sign: number) => (50 - sign * sm[i] * amp * 50).toFixed(2);
  let d = `M0 ${y(0, 1)}`;
  for (let i = 1; i <= n; i++) d += `L${x(i)} ${y(i, 1)}`;
  for (let i = n; i >= 0; i--) d += `L${x(i)} ${y(i, -1)}`;
  return d + "Z";
}

export default function ClaudeMix({ id }: { id: string }) {
  const [mix, setMix] = useState<ClaudeMixFull | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [activity, setActivity] = useState<Activity[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [want, setWant] = useState(wantedVersion);
  const [busy, setBusy] = useState<string | null>(null);
  const [slim, setSlim] = useState(false);   // phone: the hero has scrolled away, show the slim top bar

  const load = useCallback(async () => {
    const [m, t] = await Promise.all([lib.mix(id), lib.tracks().catch(() => ({ tracks: [] as Track[] }))]);
    setMix(m); setTracks(t.tracks); setErr(null);
    document.title = m.name;
    lib.activity(id).then(a => setActivity(a.activity), () => setActivity([]));
  }, [id]);

  useEffect(() => { load().catch(e => setErr(e.message)); }, [load]);
  useEffect(() => {
    const on = () => setWant(wantedVersion());
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  }, []);

  // Poll while a version is still being built.
  const pending = !!mix && (!mix.versions.length || mix.versions.some(v => PENDING.includes(v.status)));
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => load().catch(() => {}), 5000);
    return () => clearInterval(t);
  }, [pending, load]);

  // Phone: once the hero's title scrolls off the top, a slim bar keeps back + the mix name in view.
  const loaded = !!mix;
  useEffect(() => {
    const el = document.querySelector(".cm-hero .cm-title"); if (!el) return;
    const io = new IntersectionObserver(([e]) => setSlim(!e.isIntersecting && e.boundingClientRect.top < 0));
    io.observe(el);
    return () => io.disconnect();
  }, [loaded]);

  const sel = useMemo(() => {
    if (!mix) return null;
    return mix.versions.find(v => v.version === want) || mix.versions.find(v => v.version === mix.current_version) || mix.versions[mix.versions.length - 1] || null;
  }, [mix, want]);

  const pickVersion = (n: number) => {
    history.pushState(null, "", `/mix/${encodeURIComponent(id)}?v=${n}`);
    setWant(n);
  };
  const backToCurrent = () => { history.replaceState(null, "", `/mix/${encodeURIComponent(id)}`); setWant(0); };

  const useVersion = async (n: number) => {
    setBusy("use");
    try { await lib.setCurrent(id, n); backToCurrent(); toast(`Now using version ${n}`); await load(); }
    catch (e: any) { toast(e.message, undefined, true); }
    setBusy(null);
  };
  const undo = async (a: Activity) => {
    setBusy(`undo${a.id}`);
    try { const m: any = await lib.undo(a.id); backToCurrent(); toast(`Back to version ${m?.current_version ?? a.undo?.set_current}`); await load(); }
    catch (e: any) { toast(e.message, undefined, true); }
    setBusy(null);
  };
  const edit = async () => {
    if (!sel) return;
    setBusy("edit");
    try { const r = await api.editClaude(id, sel.version); go(`/m/${r.id}`); }
    catch (e: any) { toast(e.message, undefined, true); setBusy(null); }
  };

  // Songs in play order, matched to library tracks by file or OpenMixing id. Colours match each song's cover.
  const songs = useMemo<Song[]>(() => {
    const byKey = new Map<string, Track>();
    for (const t of tracks) { byKey.set(t.file, t); if (t.om_id) byKey.set(t.om_id, t); }
    const clips = [...(sel?.render?.clips || [])].sort((a, b) => a.start_sec - b.start_sec);
    const out: Song[] = [];
    const used = new Set<string>();
    for (const c of clips) {
      if (out.some(s => s.key === c.track)) continue;
      const t = byKey.get(c.track) || null;
      const sid = t?.id || c.track;
      let color = colorForId(sid);
      if (used.has(color)) color = songColor(out.length);
      used.add(color);
      out.push({ key: c.track, id: sid, title: t?.title || c.label, art: t ? lib.art(t) : null, color, track: t });
    }
    return out;
  }, [sel, tracks]);
  const songFor = (key: string) => songs.find(s => s.key === key);
  const songByTitle = (title: string) => songs.find(s => norm(s.title) === norm(title)) || songs.find(s => norm(title).includes(norm(s.title)) || norm(s.title).includes(norm(title)));

  if (err && !mix) {
    return (
      <div className="cm has-appnav">
        <AppNav current="mixes" />
        <main className="cm-page">
          <div className="cm-empty">
            <span className="cm-empty-icon"><Icon name="music" size={28} /></span>
            <h1>Could not open this mix</h1>
            <p className="muted">{err}</p>
            <div className="cm-empty-actions">
              <button className="btn btn-main" onClick={() => load().catch(e => setErr(e.message))}><Icon name="refresh" />Try again</button>
              <a className="btn btn-other" href="/" onClick={e => { e.preventDefault(); go("/"); }}>All mixes</a>
            </div>
          </div>
        </main>
        <Toasts />
      </div>
    );
  }

  if (!mix) {
    return (
      <div className="cm has-appnav">
        <AppNav current="mixes" />
        <main className="cm-page" aria-busy="true">
          <div className="cm-hero cm-skel"><span className="cm-skel-art" /><div className="cm-skel-lines"><span /><span /><span /></div></div>
          <div className="cm-card cm-skel-card" />
        </main>
      </div>
    );
  }

  const ready = sel?.status === "ready" && !!sel.render;
  const src = sel && ready ? lib.mixAudio(sel) : null;
  const heroColor = songs[0]?.color;

  return (
    <div className="cm has-appnav">
      <AppNav current="mixes" />
      <div className={`cm-topbar${slim ? " is-on" : ""}`} aria-hidden={!slim}>
        <a className="cm-topbar-back" href="/" aria-label="All mixes" tabIndex={slim ? 0 : -1} onClick={e => { e.preventDefault(); go("/"); }}><Icon name="back" /></a>
        <span className="cm-topbar-title">{mix.name}</span>
      </div>
      <main className="cm-page">
        {(() => {
          const hero = (play?: React.ReactNode) => (
            <header className="cm-hero cm-o-hero" style={heroColor ? ({ "--hero": heroColor } as React.CSSProperties) : undefined}>
              <a className="cm-back" href="/" aria-label="All mixes" onClick={e => { e.preventDefault(); go("/"); }}><Icon name="back" /></a>
              <div className="cm-hero-art"><Mosaic items={songs.map(s => ({ id: s.id, title: s.title, src: s.art, color: s.color }))} radius={16} /></div>
              <div className="cm-hero-text">
                <h1 className="cm-title">{mix.name}</h1>
                <p className="cm-sub">
                  <span className="chip chip-accent cm-claude"><Icon name="sparkle" />Claude</span>
                  {mix.brief && <span className="cm-brief">{mix.brief}</span>}
                </p>
              </div>
              {sel?.notes && <Notes key={sel.version} sel={sel} />}
              {ready && src && (
                <div className="cm-hero-actions">
                  {play}
                  <button className="btn btn-other cm-edit" onClick={edit} disabled={busy === "edit"}><Icon name="edit" />{busy === "edit" ? "Opening…" : "Edit in editor"}</button>
                  <a className="btn btn-other cm-dl" href={src} download={`${mix.name} v${sel!.version}.mp3`} aria-label="Download"><Icon name="download" /><span className="cm-dl-text">Download</span></a>
                </div>
              )}
            </header>
          );
          const history = (
            <History mix={mix} activity={activity} viewing={sel?.version ?? null} busy={busy}
              onPick={pickVersion} onUndo={undo} />
          );
          if (!sel) return (
            <div className="cm-grid">
              <div className="cm-col">{hero()}<section className="cm-card cm-state cm-o-player"><span className="cm-spin" aria-hidden="true" /><p className="cm-state-title">Building the first version…</p></section></div>
              <aside className="cm-col cm-side">{history}</aside>
            </div>
          );
          return <Player key={sel.version} mixId={id} mix={mix} sel={sel} songs={songs} songFor={songFor} songByTitle={songByTitle}
            src={src} onPick={pickVersion} onUse={useVersion} busyUse={busy === "use"} hero={hero} history={history} />;
        })()}
      </main>
      <Toasts />
    </div>
  );
}

// One line per history entry: "v5 · Stem blend at the second change", "v4 · Went back".
function actLine(a: Activity): { v: number | null; text: string } {
  const m = a.summary.match(/^v(\d+):\s*(.*)$/s);
  if (m) return { v: Number(m[1]), text: m[2] };
  const back = a.summary.match(/^Went back to v(\d+)/);
  if (back) return { v: Number(back[1]), text: "Went back" };
  if (a.action === "create") return { v: 1, text: "Started" };
  return { v: null, text: a.summary };
}

// Claude's notes for the version on screen: one quiet line under the title, More shows the rest.
function Notes({ sel }: { sel: Version }) {
  const [more, setMore] = useState(false);
  const [long, setLong] = useState(false);
  const p = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = p.current; if (!el || more) return;
    const check = () => setLong(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2);
    check();
    const ro = new ResizeObserver(check); ro.observe(el);
    return () => ro.disconnect();
  }, [sel.notes, more]);
  if (!sel.notes) return null;
  return (
    <div className="cm-notes">
      <p ref={p} className={more ? "" : "cm-clamp"}>{sel.notes}</p>
      {(long || more) && <button className="cm-more" onClick={() => setMore(!more)} aria-expanded={more}>{more ? "Less" : "More"}</button>}
    </div>
  );
}

// History: a quiet log, one line per version, newest first. Switching lives in the player's version menu; a row opens
// that version there. The last change can be undone from the top line.
function History({ mix, activity, viewing, busy, onPick, onUndo }: {
  mix: ClaudeMixFull; activity: Activity[] | null; viewing: number | null; busy: string | null;
  onPick: (n: number) => void; onUndo: (a: Activity) => void;
}) {
  const list = [...mix.versions].sort((a, b) => b.version - a.version);
  const last = activity?.find(a => !a.undone);
  const undoTo = last?.undo?.set_current;
  const canUndo = !!last && undoTo != null && undoTo !== mix.current_version && mix.versions.some(v => v.version === undoTo && v.status === "ready");
  const vWord = (a: Activity) => { const v = actLine(a).v; return v == null ? "a version" : `version ${v}`; };
  const lastText = !last ? "" : last.action === "switch" ? `Switched to ${vWord(last)}`
    : last.action === "version" ? `${WHO[last.actor] || last.actor} made ${vWord(last)}` : actLine(last).text;
  const firstLine = (v: Version) => (v.notes || (v.version === 1 ? "First version" : "")).split(/(?<=[.!?])\s/)[0];
  return (
    <section className="cm-card cm-history cm-o-history">
      <details>
        <summary><Icon name="clock" /><span>History</span><span className="cm-count">{mix.versions.length}</span><Icon name="chevron" size={18} /></summary>
        {canUndo && (
          <div className="cm-last">
            <span className="cm-last-text">{lastText} <span className="tags">{ago(last!.at)}</span></span>
            <button className="cm-undo" onClick={() => onUndo(last!)} disabled={busy === `undo${last!.id}`}><Icon name="undo" size={16} />Undo</button>
          </div>
        )}
        <ol className="cm-vers">
          {list.map(v => {
            const inUse = v.version === mix.current_version;
            return (
              <li key={v.version} className={`${inUse ? "is-current" : ""}${viewing === v.version ? " is-viewing" : ""}`}>
                <button className="cm-ver-main" onClick={() => onPick(v.version)} aria-current={viewing === v.version ? "true" : undefined}
                  aria-label={`Listen to version ${v.version}${inUse ? ", current" : ""}`}>
                  <span className="cm-ver-text">
                    <span className="cm-ver-meta">Version {v.version} · {WHO[v.by] || v.by} · {ago(v.created_at)}</span>
                    <span className="cm-ver-line">{v.status !== "ready" ? statusWord(v) : firstLine(v) || "No notes"}</span>
                  </span>
                  {inUse && <span className="cm-inuse"><Icon name="check" size={14} />Current</span>}
                </button>
              </li>
            );
          })}
        </ol>
      </details>
    </section>
  );
}

function VersionPicker({ mix, sel, onPick }: { mix: ClaudeMixFull; sel: Version; onPick: (n: number) => void }) {
  // Entry intros keep one idea per version: list them in order and name them by idea.
  const intro = mix.brief.startsWith("Entry song intro");
  const list = intro ? mix.versions : [...mix.versions].reverse();
  const cur = sel.version === mix.current_version;
  const idea = (v: Version) => (v.notes || "").match(/^([^:]{3,40}):/)?.[1];
  return (
    <label className={`cm-vselect${cur ? " is-current" : ""}`}>
      <span className="cm-sr">Version</span>
      <select value={sel.version} onChange={e => onPick(Number(e.target.value))}>
        {list.map(v => <option key={v.version} value={v.version}>{intro && idea(v) ? `Idea ${v.version}: ${idea(v)}` : `Version ${v.version}${v.version === mix.current_version ? " (current)" : ""}`}{v.status !== "ready" ? `, ${statusWord(v).toLowerCase()}` : ""}</option>)}
      </select>
      <Icon name="chevron" size={16} />
    </label>
  );
}

type PlayerProps = {
  mixId: string; mix: ClaudeMixFull; sel: Version; songs: Song[]; src: string | null;
  songFor: (k: string) => Song | undefined; songByTitle: (t: string) => Song | undefined;
  onPick: (n: number) => void; onUse: (n: number) => void; busyUse: boolean;
  hero: (play?: React.ReactNode) => React.ReactNode; history: React.ReactNode;
};

function Player({ mixId, mix, sel, songs, src, songFor, songByTitle, onPick, onUse, busyUse, hero, history }: PlayerProps) {
  const audio = useRef<HTMLAudioElement>(null);
  const prev = useRef<HTMLAudioElement>(null);
  const heroPlay = useRef<HTMLButtonElement>(null);
  const [past, setPast] = useState(false);   // the hero's play button has scrolled out of view: show the mini player
  useEffect(() => {
    const el = heroPlay.current; if (!el) return;
    const top = matchMedia("(min-width: 721px)").matches ? 60 : 0;   // the top bar on wider screens covers 60px
    const io = new IntersectionObserver(([e]) => setPast(!e.isIntersecting && e.boundingClientRect.top < top + 1), { rootMargin: `-${top}px 0px 0px 0px` });
    io.observe(el);
    return () => io.disconnect();
  }, [sel.status]);
  const tl = useRef<HTMLDivElement>(null);
  const [tlW, setTlW] = useState(0);
  useLayoutEffect(() => {
    const el = tl.current; if (!el) return;
    const ro = new ResizeObserver(() => setTlW(el.clientWidth)); ro.observe(el); setTlW(el.clientWidth);
    return () => ro.disconnect();
  }, [sel.status]);
  const textW = useMemo(() => {
    const ctx = document.createElement("canvas").getContext("2d");
    if (ctx) ctx.font = `600 12px ${getComputedStyle(document.body).fontFamily}`;
    return (s: string) => (ctx ? ctx.measureText(s).width : s.length * 7);
  }, []);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [previewing, setPreviewing] = useState<number | null>(null);
  const [pt, setPt] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const ready = sel.status === "ready" && !!sel.render;
  const isCurrent = sel.version === mix.current_version;
  const total = sel.render?.duration_sec || 1;
  // An entry intro layers songs on purpose (vocals over a beat, a quick medley): no blend list or blend bands there.
  const isIntro = mix.brief.startsWith("Entry song intro");
  const trans = isIntro ? [] : sel.transitions || [];
  const clips = useMemo(() => [...(sel.render?.clips || [])].sort((a, b) => a.start_sec - b.start_sec), [sel]);

  // Smooth playhead while either player runs.
  useEffect(() => {
    if (!playing && previewing == null) return;
    let raf = 0;
    const tick = () => {
      if (audio.current) setT(audio.current.currentTime);
      if (prev.current && previewing != null) setPt(prev.current.currentTime);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, previewing]);
  useEffect(() => () => { audio.current?.pause(); prev.current?.pause(); }, []);

  const stopPreview = () => { prev.current?.pause(); setPreviewing(null); setPt(0); };
  const seek = (s: number, play = true) => {
    const a = audio.current; if (!a) return;
    stopPreview();
    a.currentTime = Math.max(0, Math.min(total - 0.05, s)); setT(a.currentTime);
    if (play) a.play().catch(() => toast("Could not play the mix.", undefined, true));
  };
  const toggle = () => {
    const a = audio.current; if (!a) return;
    stopPreview();
    if (a.paused) a.play().catch(() => toast("Could not play the mix.", undefined, true)); else a.pause();
  };
  const hear = (i: number) => {
    const p = prev.current; if (!p) return;
    if (previewing === i) return stopPreview();
    audio.current?.pause();
    p.src = lib.transitionAudio(mixId, sel.version, i);
    setPreviewing(i); setPt(0); setOpen(i);
    p.play().catch(() => { toast("Could not play the preview.", undefined, true); stopPreview(); });
  };

  // Tap or drag on the timeline to move the playhead.
  const fromPointer = (e: React.PointerEvent) => {
    const r = tl.current!.getBoundingClientRect();
    return ((e.clientX - r.left) / r.width) * total;
  };
  const dragging = useRef(false);
  const onDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest(".cm-tbox")) return;
    dragging.current = true; tl.current!.setPointerCapture(e.pointerId);
    const s = Math.max(0, fromPointer(e)); setT(s); if (audio.current) audio.current.currentTime = s;
  };
  const onMove = (e: React.PointerEvent) => {
    if (!dragging.current) return;
    const s = Math.max(0, Math.min(total, fromPointer(e))); setT(s); if (audio.current) audio.current.currentTime = s;
  };
  const onUp = (e: React.PointerEvent) => {
    if (!dragging.current) return;
    dragging.current = false; seek(Math.max(0, fromPointer(e)));
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight") { e.preventDefault(); seek(t + 10); }
    if (e.key === "ArrowLeft") { e.preventDefault(); seek(t - 10); }
    if (e.key === " ") { e.preventDefault(); toggle(); }
  };
  const openTransition = (i: number) => {
    setOpen(i);
    requestAnimationFrame(() => document.getElementById(`cm-tr-${i}`)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" }));
  };

  // Where the transition preview is in the mix (it starts 10 s before the transition).
  const pTr = previewing != null ? trans.find(x => x.index === previewing) : null;
  const pAt = pTr ? Math.max(pTr.at_sec - 10, 0) + pt : null;
  const head = pAt ?? t;
  const pct = (s: number) => `${(Math.max(0, Math.min(total, s)) / total) * 100}%`;
  const nowClip = [...clips].reverse().find(c => head >= c.start_sec && head < c.end_sec) || clips[0];
  const nowSong = nowClip ? songFor(nowClip.track) || { title: nowClip.label, color: songColor(0) } : null;

  // Each block fades in over the transition it starts in and out over the one it ends in.
  const fadeFor = (c: RenderClip) => {
    const w = c.end_sec - c.start_sec || 1;
    const fin = clips.some(o => o !== c && o.start_sec < c.start_sec && o.end_sec > c.start_sec) ? Math.min(...clips.filter(o => o !== c && o.start_sec < c.start_sec && o.end_sec > c.start_sec).map(o => o.end_sec)) - c.start_sec : 0;
    const later = clips.filter(o => o !== c && o.start_sec > c.start_sec && o.start_sec < c.end_sec);
    const fout = later.length ? c.end_sec - Math.min(...later.map(o => o.start_sec)) : 0;
    const a = Math.min(45, (fin / w) * 100), b = Math.max(55, 100 - (fout / w) * 100);
    return `linear-gradient(90deg, ${a ? `transparent 0%, #000 ${a}%` : "#000 0%"}, ${fout ? `#000 ${b}%, transparent 100%` : "#000 100%"})`;
  };

  const player = (
      <section className="cm-card cm-player cm-o-player">
        <div className="cm-player-top">
          {ready ? (
            <div className="cm-now">
              <div className="cm-time"><span className="cm-time-now">{clock(head)}</span><span className="cm-time-total"> / {clock(total)}</span></div>
              {previewing != null && pTr ? (
                <button className="cm-now-song cm-prevchip" onClick={stopPreview} aria-label="Stop blend preview"><Icon name="stop" size={14} />Blend at {fmt(pTr.at_sec, false)}</button>
              ) : nowSong && <span className="cm-now-song"><i style={{ background: nowSong.color }} /><span>{nowSong.title}</span></span>}
            </div>
          ) : <span className="cm-flex" />}
          <VersionPicker mix={mix} sel={sel} onPick={onPick} />
        </div>
        {!isCurrent && ready && (
          <div className="cm-notcur">
            <span>Not the current version</span>
            <button className="btn btn-other cm-use" onClick={() => onUse(sel.version)} disabled={busyUse}>Use this version</button>
          </div>
        )}

        {!ready ? (
          <div className={`cm-state ${sel.status === "failed" ? "is-bad" : ""}`}>
            {sel.status === "failed" ? <span className="cm-state-icon"><Icon name="close" /></span> : <span className="cm-spin" aria-hidden="true" />}
            <div>
              <p className="cm-state-title">{statusWord(sel)}{sel.status === "failed" ? "" : "…"}</p>
              {sel.status === "failed" && sel.error && <p className="cm-state-err">{sel.error.slice(0, 300)}</p>}
              {sel.status !== "failed" && <p className="muted">About a minute per 5 minutes of mix.</p>}
            </div>
          </div>
        ) : (
          <>
            <div className="cm-tl" ref={tl} role="slider" tabIndex={0} aria-label="Position in mix" aria-valuemin={0} aria-valuemax={Math.round(total)}
              aria-valuenow={Math.round(head)} aria-valuetext={clock(head)} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => { dragging.current = false; }} onKeyDown={onKey}>
              {clips.map((c, i) => {
                const s = songFor(c.track);
                const color = s?.color || songColor(i);
                const energy = s?.track?.energy ?? 5;
                return (
                  <div key={c.clip} className="cm-blk" style={{ left: pct(c.start_sec), width: `${((c.end_sec - c.start_sec) / total) * 100}%`, "--c": color, zIndex: i + 1, WebkitMaskImage: fadeFor(c), maskImage: fadeFor(c) } as React.CSSProperties}>
                    <svg className="cm-blk-wave" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                      <path d={envelope(c.clip + c.track, Math.max(24, Math.round(((c.end_sec - c.start_sec) / total) * 160)), 0.42 + energy * 0.05)} />
                    </svg>
                  </div>
                );
              })}
              <div className="cm-unplayed" style={{ left: pct(head) }} />
              {clips.map((c, i) => {
                // A name shows only in the clear stretch between transitions, and only if it fits whole.
                const title = songFor(c.track)?.title || c.label;
                const into = trans.find(x => x.at_sec <= c.start_sec + 0.5 && x.end_sec > c.start_sec);
                const from = into ? into.end_sec : c.start_sec;
                const next = clips[i + 1];
                const to = next ? Math.max(next.start_sec, from) : c.end_sec;
                const room = ((to - from) / total) * tlW - (into ? 12 : 14) - (next ? 12 : 4);
                if (!tlW || room < Math.min(64, textW(title) + 18)) return null;
                return <span key={c.clip} className="cm-blk-label" style={{ left: `calc(${pct(from)} + ${into ? 10 : 12}px)`, maxWidth: Math.floor(room) }} title={title}>{title}</span>;
              })}
              {trans.map(x => {
                const secs = x.end_sec - x.at_sec;
                const len = dur(secs);
                return (
                  <button key={x.index} className={`cm-tbox ${open === x.index ? "is-open" : ""} ${previewing === x.index ? "is-playing" : ""}`}
                    style={{ left: `${((x.at_sec + x.end_sec) / 2 / total) * 100}%`, ["--w" as any]: `${(secs / total) * 100}cqw` }}
                    aria-label={`Blend at ${fmt(x.at_sec, false)}, ${len}`} onClick={() => openTransition(x.index)}>
                    <span className="blend-band cm-band" />
                    <span className="blend-badge cm-badge">{len}</span>
                  </button>
                );
              })}
              <div className="cm-head" style={{ left: `clamp(6px, ${pct(head)}, calc(100% - 6px))` }} />
            </div>
            <div className="cm-scale tags"><span>0:00</span><span>{clock(total / 2)}</span><span>{clock(total)}</span></div>
          </>
        )}
        {src && <audio ref={audio} src={src} preload="metadata" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)} onSeeked={() => audio.current && setT(audio.current.currentTime)} />}
        <audio ref={prev} preload="none" onEnded={stopPreview} />
      </section>
  );
  const transitions = ready && !isIntro && (
        <section className="cm-card cm-trans cm-o-trans">
          <h2 className="cm-h2">Blends <span className="cm-count">{trans.length}</span></h2>
          {!trans.length ? <p className="muted">One song, no blends.</p> : (
            <ol className="cm-tlist">
              {trans.map(x => <Blend key={x.index} x={x} from={songByTitle(x.from)} to={songByTitle(x.to)} open={open === x.index}
                playing={previewing === x.index} onToggle={() => setOpen(open === x.index ? null : x.index)} onHear={() => hear(x.index)} />)}
            </ol>
          )}
        </section>
  );
  const songList = ready && songs.length > 0 && (
        <section className="cm-card cm-songs cm-o-songs">
          <h2 className="cm-h2">Songs <span className="cm-count">{songs.length}</span></h2>
          <ul className="cm-slist">
            {clips.map(c => {
              const s = songFor(c.track);
              const on = head >= c.start_sec && head < c.end_sec && (playing || previewing != null || head > 0);
              return (
                <li key={c.clip}>
                  <button className={`cm-srow ${on ? "is-on" : ""}`} onClick={() => seek(c.start_sec)} aria-label={`Play from ${clock(c.start_sec)}: ${s?.title || c.label}`}>
                    <Cover src={s?.art} title={s?.title || c.label} id={s?.id || c.track} size={44} />
                    <span className="cm-srow-text">
                      <span className="cm-srow-title"><i style={{ background: s?.color }} />{s?.title || c.label}</span>
                      <span className="tags">{Math.round(c.bpm_native || s?.track?.bpm || 0)} BPM · {c.camelot || s?.track?.camelot || "–"}{c.stems ? " · stems" : ""}</span>
                    </span>
                    <span className="cm-srow-at tags"><Icon name="play" size={12} />{clock(c.start_sec)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
  );
  // One play state for the hero, the mini player and the blend rows: a blend preview shows Stop everywhere.
  const previewOn = previewing != null;
  const mainAct = previewOn ? stopPreview : toggle;
  const mainLabel = previewOn ? "Stop blend preview" : playing ? "Pause mix" : "Play mix";
  const mainIcon = previewOn ? "stop" : playing ? "pause" : "play";
  const play = ready && src ? (
    <button ref={heroPlay} className={`cm-play${previewOn ? " is-preview" : ""}`} onClick={mainAct} aria-label={mainLabel} aria-pressed={playing || previewOn}>
      <Icon name={mainIcon} size={previewOn ? 22 : 26} />
    </button>
  ) : undefined;
  const toPlayer = () => document.querySelector(".cm-player")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
  const mini = ready && src && past && (
    <div className="cm-mini" role="region" aria-label="Player" style={{ "--pct": `${(Math.min(head, total) / total) * 100}%` } as React.CSSProperties}>
      <button className="cm-mini-main" onClick={toPlayer} aria-label="Show the timeline">
        <span className="cm-mini-art"><Mosaic items={songs.map(x => ({ id: x.id, title: x.title, src: x.art, color: x.color }))} size={40} radius={8} /></span>
        <span className="cm-mini-text">
          <span className="cm-mini-title">{mix.name}</span>
          <span className="cm-mini-sub">{previewing != null && pTr ? <><i className="cm-mini-prev" /><span>Blend at {fmt(pTr.at_sec, false)}</span></>
            : nowSong ? <><i style={{ background: nowSong.color }} /><span>{nowSong.title}</span></> : null}</span>
        </span>
      </button>
      <button className={`cm-mini-play${previewOn ? " is-preview" : ""}`} onClick={mainAct} aria-label={mainLabel} aria-pressed={playing || previewOn}>
        <Icon name={mainIcon} size={previewOn ? 18 : 20} />
      </button>
      <span className="cm-mini-bar" aria-hidden="true" />
    </div>
  );
  return (
    <div className="cm-grid">
      <div className="cm-col">{hero(play)}{player}{songList}</div>
      <aside className="cm-col cm-side">{transitions}{history}</aside>
      {mini}
    </div>
  );
}

// One blend: the shared blend row; its style name is the small line, and a tap on the row shows Claude's note under it.
function Blend({ x, from, to, open, playing, onToggle, onHear }: {
  x: Transition; from?: Song; to?: Song; open: boolean; playing: boolean; onToggle: () => void; onHear: () => void;
}) {
  return (
    <li id={`cm-tr-${x.index}`} className={`cm-tr${open ? " is-open" : ""}`}>
      <BlendRow from={from?.title || x.from} to={to?.title || x.to} at={fmt(x.at_sec, false)} len={dur(x.end_sec - x.at_sec)}
        style={STYLE[x.style] || x.style} onPlay={onHear} playing={playing} onClick={onToggle} active={open || playing}
        colors={from && to ? [from.color, to.color] : undefined} />
      {open && x.note && <p className="cm-tr-note">{x.note}</p>}
    </li>
  );
}
