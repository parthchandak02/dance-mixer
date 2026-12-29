import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { lib, type Track } from "./lib";
import { Icon } from "./icons";
import { dur } from "./time";
import { colorForId, songColor } from "./colors";
import { go } from "./main";
import { toast, Toasts } from "./Toast";
import { AppNav } from "./ui/AppNav";
import { Cover, Mosaic } from "./ui/Cover";
import type { ClaudeMix, MixSummary } from "./types";
import IntroSheet from "./IntroSheet";
import "./styles/home.css";

type Art = { id: string; title: string; src?: string | null; color?: string };
// One card in the grid: an editor mix or one of Claude's mixes. `at` is ms for sorting.
type Card = { kind: "editor"; id: string; at: number; m: MixSummary } | { kind: "claude"; id: string; at: number; c: ClaudeMix };

const nav = (to: string) => (e: React.MouseEvent) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); go(to); };
const CLAUDE_TAG = /\s*\(Claude v\d+\)\s*$/;   // editable copies are named "<mix> (Claude v5)"; shown as "<mix> (my edit)"
const parts = (n: number) => `${n} ${n === 1 ? "part" : "parts"}`;

export default function Home() {
  const [mixes, setMixes] = useState<MixSummary[] | null>(null);
  const [claude, setClaude] = useState<ClaudeMix[]>([]);
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [songOf, setSongOf] = useState<Map<string, string> | null>(null);   // editor sound id -> library song id
  const [art, setArt] = useState<Record<string, Art[]>>({});
  const [origin, setOrigin] = useState<Record<string, string>>({});   // editor mix made from one of Claude's mixes -> that Claude mix
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [intro, setIntro] = useState(false);
  const [opening, setOpening] = useState("");
  const [menu, setMenu] = useState("");
  const [audioOf, setAudioOf] = useState<Record<string, string>>({});   // Claude mix id -> its current version's audio
  const [playing, setPlaying] = useState("");   // what plays here: a Claude mix id (from its cover) or "s:<song id>" (recent songs)
  const player = useRef<HTMLAudioElement>(null);

  const load = () => {
    setError("");
    Promise.all([api.mixes(), api.claudeMixes().catch(() => [] as ClaudeMix[])])
      .then(([m, c]) => { setMixes(m); setClaude(c); }, e => setError(e.message));
  };
  useEffect(() => {
    document.title = "Mixes";
    load();
    lib.tracks().then(r => setTracks(r.tracks), () => setTracks([]));
    api.library().then(l => setSongOf(new Map(l.filter(x => x.soundId).map(x => [x.soundId!, x.id]))), () => setSongOf(new Map()));
  }, []);

  // Cover art for each card, filled in as each mix's details arrive (all requests in parallel).
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!mixes || !tracks || !songOf) return;
    const byId = new Map(tracks.map(t => [t.id, t]));
    const byFile = new Map(tracks.map(t => [t.file, t]));
    const put = (key: string, items: Art[]) => setArt(a => ({ ...a, [key]: items }));
    for (const m of mixes) {
      const key = "e:" + m.id;
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      if (!m.parts) { put(key, []); continue; }
      api.mix(m.id).then(full => {
        const from = (full as { origin?: { claudeMix?: string } }).origin?.claudeMix;
        if (from) setOrigin(o => ({ ...o, [m.id]: from }));
        const sounds = new Map(full.sounds.map(s => [s.id, s]));
        const seen = new Set<string>(), items: Art[] = [];
        for (const c of [...full.clips].sort((a, b) => a.start - b.start)) {
          const s = sounds.get(c.soundId);
          if (!s || s.kind === "fx" || seen.has(s.id)) continue;
          seen.add(s.id);
          const tid = s.trackId || songOf.get(s.id);
          const t = tid ? byId.get(tid) : undefined;
          items.push({ id: t?.id || s.id, title: t?.title || s.name, src: t ? lib.art(t) : null });
        }
        put(key, items);
      }, () => put(key, []));
    }
    for (const c of claude) {
      const key = "c:" + c.id;
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      lib.mix(c.id).then(full => {
        const v = full.versions.find(x => x.version === full.current_version) || full.versions[full.versions.length - 1];
        const src = v && v.status === "ready" ? lib.mixAudio(v) : null;
        if (src) setAudioOf(a => ({ ...a, [c.id]: src }));
        // Songs in play order, coloured the way the mix view colours them.
        const seen = new Set<string>(), used = new Set<string>(), items: Art[] = [];
        for (const x of [...(v?.render?.clips || [])].sort((a, b) => a.start_sec - b.start_sec)) {
          if (seen.has(x.track)) continue;
          seen.add(x.track);
          const t = byFile.get(x.track) || byId.get(x.track);
          const id = t?.id || x.track;
          let color = colorForId(id);
          if (used.has(color)) color = songColor(items.length);
          used.add(color);
          items.push({ id, title: t?.title || x.label || "Song", src: t ? lib.art(t) : null, color });
        }
        put(key, items);
      }, () => put(key, []));
    }
  }, [mixes, claude, tracks, songOf]);

  // Focus the first menu item when a card menu opens (keyboard users land inside it).
  useEffect(() => { if (menu) document.querySelector<HTMLElement>(".hm-menu [role=menuitem]")?.focus({ preventScroll: true }); }, [menu]);

  // Close the card menu on outside tap or Escape.
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target as Element).closest?.(".hm-menu, .hm-more")) setMenu("");
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", close); };
  }, [menu]);

  // Play a Claude mix from its cover or a recent song from its row; one thing at a time.
  function play(id: string, src = audioOf[id]) {
    const a = player.current;
    if (!a || !src) return;
    if (playing === id) { if (a.paused) a.play().catch(() => fail(id)); else a.pause(); return; }
    a.src = src; setPlaying(id);
    a.play().catch(() => fail(id));
  }
  function fail(id: string) { setPlaying(""); toast(id.startsWith("s:") ? "Could not play the song." : "Could not play the mix.", undefined, true); }
  const [paused, setPaused] = useState(true);
  useEffect(() => () => player.current?.pause(), []);

  async function create() {
    setBusy(true);
    try { const m = await api.createMix("New mix"); go(`/m/${m.id}`); }
    catch (e: any) { toast(e.message, undefined, true); setBusy(false); }
  }
  async function edit(c: ClaudeMix) {
    setMenu(""); setOpening(c.id);
    try { const { id } = await api.editClaude(c.id); go(`/m/${id}`); }
    catch (e: any) { toast(e.message, undefined, true); setOpening(""); }
  }
  async function remove(m: MixSummary) {
    setMenu("");
    try { await api.removeMix(m.id); }
    catch (e: any) { toast(e.message, undefined, true); return; }
    setMixes(xs => xs!.filter(x => x.id !== m.id));
    toast(`Removed ${m.name}`, { label: "Undo", run: () => api.restoreMix(m.id).then(() => api.mixes()).then(setMixes) });
  }

  // The Claude mix an editor mix was copied from: its saved origin, else its "(Claude vN)" name.
  const sourceOf = (m: MixSummary) => origin[m.id] || (CLAUDE_TAG.test(m.name) ? claude.find(c => c.name === m.name.replace(CLAUDE_TAG, ""))?.id : undefined);
  const isCopy = (m: MixSummary) => !!sourceOf(m) || CLAUDE_TAG.test(m.name);
  // Last edited first, empty drafts last; a copy of a Claude mix sits right after the mix it came from.
  const cards: Card[] = (() => {
    if (!mixes) return [];
    const byAt = (a: Card, b: Card) => {
      const da = a.kind === "editor" && !a.m.parts ? 1 : 0, db = b.kind === "editor" && !b.m.parts ? 1 : 0;
      return da - db || b.at - a.at;
    };
    const all: Card[] = [
      ...mixes.map(m => ({ kind: "editor" as const, id: m.id, at: m.updatedAt, m })),
      ...claude.map(c => ({ kind: "claude" as const, id: c.id, at: c.updated_at * 1000, c })),
    ];
    const ids = new Set(claude.map(c => c.id));
    const follows = (c: Card) => (c.kind === "editor" && c.m.parts ? sourceOf(c.m) : undefined);
    const out: Card[] = [];
    for (const c of all.filter(c => !ids.has(follows(c) || "")).sort(byAt)) {
      out.push(c);
      if (c.kind === "claude") out.push(...all.filter(x => follows(x) === c.id).sort(byAt));
    }
    return out;
  })();
  const isDraft = (c: Card) => c.kind === "editor" && !c.m.parts;
  const grid = cards.filter(c => !isDraft(c));
  const drafts = cards.filter(isDraft).map(c => (c as Extract<Card, { kind: "editor" }>).m);
  const recent = (tracks || []).filter(t => t.status !== "failed").sort((a, b) => b.added_at - a.added_at).slice(0, 8);
  const empty = !!mixes && cards.length === 0;
  const songMeta = (t: Track) => [t.bpm ? `${Math.round(t.bpm)} BPM` : t.status === "ready" ? "" : "Analysing", t.duration_sec ? dur(t.duration_sec) : ""].filter(Boolean).join(" · ");

  return (
    <div className="hm has-appnav">
      <AppNav current="mixes" />
      <main className="hm-main">
        <header className="hm-head">
          <h1>Mixes</h1>
          {!empty && (
            <span className="hm-actions">
              {(tracks || []).some(t => t.status === "ready") && (
                <button className="btn btn-other hm-new" onClick={() => setIntro(true)}><Icon name="sparkle" />Intro</button>
              )}
              <button className="btn btn-main hm-new" onClick={create} disabled={busy}><Icon name="plus" />New mix</button>
            </span>
          )}
        </header>
        {intro && tracks && <IntroSheet tracks={tracks} onClose={() => setIntro(false)} />}

        {error && <p className="error-line">{error} <button className="btn-small" onClick={load}><Icon name="refresh" />Try again</button></p>}

        {!mixes && !error && (
          <ul className="hm-grid" aria-hidden="true">
            {Array.from({ length: 4 }, (_, i) => (
              <li key={i} className="hm-card hm-skel"><span className="hm-art hm-shimmer" /><span className="hm-skel-line hm-shimmer" /><span className="hm-skel-line hm-skel-short hm-shimmer" /></li>
            ))}
          </ul>
        )}

        {empty && (
          <div className="hm-empty">
            <span className="hm-empty-art"><Icon name="layers" size={30} /></span>
            <p>No mixes yet. Start one from your songs.</p>
            <button className="btn btn-main" onClick={create} disabled={busy}><Icon name="plus" />New mix</button>
          </div>
        )}

        {grid.length > 0 && (
          <ul className="hm-grid">
            {grid.map(card => {
              const key = (card.kind === "editor" ? "e:" : "c:") + card.id;
              const items = art[key];
              const href = card.kind === "editor" ? `/m/${card.id}` : `/mix/${card.id}`;
              const copy = card.kind === "editor" && isCopy(card.m);
              // A copy of a Claude mix shows as "<name> (my edit)"; the stored name is unchanged.
              const name = card.kind === "editor" ? (copy ? `${card.m.name.replace(CLAUDE_TAG, "") || card.m.name} (my edit)` : card.m.name) : card.c.name;
              const isOpen = menu === key;
              const meta = card.kind === "editor"
                ? `${parts(card.m.parts)} · ${dur(card.m.length)}`
                : opening === card.id ? "Opening…"
                  : card.c.status !== "ready" ? "Rendering…" : card.c.duration_sec ? dur(card.c.duration_sec) : "";
              const audio = card.kind === "claude" ? audioOf[card.id] : undefined;
              const on = card.kind === "claude" && playing === card.id && !paused;
              return (
                <li key={key} className={`hm-card${isOpen ? " hm-card-open" : ""}${on ? " is-playing" : ""}`}>
                  <a className="hm-link" href={href} onClick={nav(href)}>
                    <span className="hm-art">
                      {items ? <MixArt id={card.id} items={items} /> : <span className="hm-shimmer hm-fill" />}
                    </span>
                    <span className="hm-name" title={name}>{name}</span>
                  </a>
                  <span className="hm-over">
                      {card.kind === "claude" ? (
                        <button className="hm-play" onClick={() => play(card.id)} disabled={!audio} aria-label={`${on ? "Pause" : "Play"} ${name}`} aria-pressed={on}>
                          <Icon name={on ? "pause" : "play"} size={22} />
                        </button>
                      ) : (
                        <a className="hm-play" href={`${href}?play=1`} onClick={nav(`${href}?play=1`)} aria-label={`Play ${name}`}>
                          <Icon name="play" size={22} />
                        </a>
                      )}
                  </span>
                  <div className="hm-foot">
                    <span className="hm-meta">
                      {card.kind === "claude" && <span className="hm-chip"><Icon name="sparkle" />Claude</span>}
                      <span className="tags">{meta}</span>
                    </span>
                    <button className="hm-more" aria-label={`More for ${name}`} aria-haspopup="menu" aria-expanded={isOpen}
                      onClick={() => setMenu(isOpen ? "" : key)}><Icon name="more" /></button>
                  </div>
                  {isOpen && (
                    <div className="hm-menu" role="menu">
                      {card.kind === "editor" ? <>
                        <a role="menuitem" href={href} onClick={nav(href)}><Icon name="edit" />Open</a>
                        <button role="menuitem" className="hm-danger" onClick={() => remove(card.m)}><Icon name="trash" />Remove mix</button>
                      </> : <>
                        <a role="menuitem" href={href} onClick={nav(href)}><Icon name="play" />Listen</a>
                        <button role="menuitem" onClick={() => edit(card.c)} disabled={!!opening || card.c.status !== "ready"}><Icon name="edit" />Edit in editor</button>
                      </>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {drafts.length > 0 && (
          <section className="hm-drafts" aria-labelledby="hm-drafts-h">
            <h2 id="hm-drafts-h" className="hm-drafts-h">Drafts</h2>
            <ul className="hm-drows">
              {drafts.map(m => {
                const key = "e:" + m.id, href = `/m/${m.id}`, isOpen = menu === key;
                return (
                  <li key={m.id} className={`hm-drow${isOpen ? " hm-card-open" : ""}`}>
                    <a className="hm-drow-link" href={href} onClick={nav(href)} aria-label={`${m.name}, empty`}>
                      <span className="hm-drow-icon" aria-hidden="true"><Icon name="music" size={18} /></span>
                      <span className="hm-drow-name">{m.name}</span>
                      <span className="tags">Empty</span>
                    </a>
                    <button className="hm-more" aria-label={`More for ${m.name}`} aria-haspopup="menu" aria-expanded={isOpen}
                      onClick={() => setMenu(isOpen ? "" : key)}><Icon name="more" /></button>
                    {isOpen && (
                      <div className="hm-menu" role="menu">
                        <a role="menuitem" href={href} onClick={nav(href)}><Icon name="edit" />Open</a>
                        <button role="menuitem" className="hm-danger" onClick={() => remove(m)}><Icon name="trash" />Remove mix</button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {recent.length > 0 && (
          <section className="hm-recent" aria-labelledby="hm-recent-h">
            <div className="hm-sec-head">
              <h2 id="hm-recent-h">Recent songs</h2>
              <a className="hm-see" href="/library" onClick={nav("/library")}>All songs<Icon name="chevron" size={16} /></a>
            </div>
            <ul className="hm-rows">
              {recent.slice(0, 6).map(t => {
                const key = "s:" + t.id, on = playing === key && !paused;
                return (
                  <li key={t.id} className={on ? "is-playing" : playing === key ? "is-on" : ""}>
                    <a className="hm-row" href="/library" onClick={nav("/library")}>
                      <Cover src={lib.art(t)} title={t.title} id={t.id} size={48} radius={10} />
                      <span className="hm-row-text">
                        <span className="hm-row-title">{t.title}</span>
                        <span className="tags">{songMeta(t)}</span>
                      </span>
                    </a>
                    <button className="hm-row-play" onClick={() => play(key, lib.audio(t))} disabled={t.status !== "ready"}
                      aria-label={`${on ? "Pause" : "Play"} ${t.title}`} aria-pressed={on}>
                      <Icon name={on ? "pause" : "play"} size={18} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </main>
      <audio ref={player} preload="none" onPlay={() => setPaused(false)} onPause={() => setPaused(true)} onEnded={() => { setPaused(true); setPlaying(""); }} />
      <Toasts />
    </div>
  );
}

// A mix's cover: its first song leads (that song's colour, a waveform drawn from the mix's own id), the other songs sit
// beside it. The layout is picked from the mix id, so two mixes of the same songs still look different.
function MixArt({ id, items }: { id: string; items: Art[] }) {
  if (!items.length) return <Mosaic items={[]} radius={0} />;
  const [lead, ...rest] = items;
  let h = 0; for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const layout = rest.length ? (["side", "base", "inset"] as const)[h % 3] : "solo";
  const color = lead.color || colorForId(lead.id);
  return (
    <span className={`hm-mart hm-mart-${layout} hm-mart-n${Math.min(rest.length, 3)}`}>
      <Cover src={lead.src} title={lead.title} id={lead.src ? lead.id : id + lead.id} color={color} size="100%" radius={0} className="hm-mart-lead" />
      {rest.slice(0, 3).map((it, i) => (
        <Cover key={i} src={it.src} title={it.title} id={it.id} color={it.color} size="100%" radius={0} className="hm-mart-tile" />
      ))}
    </span>
  );
}
