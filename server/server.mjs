#!/usr/bin/env node
// Mixer server. Standard library only (plus ffmpeg on PATH).
// Mixes are JSON files, songs are MP3 files, share links point at the last MP3 a person shared.
//
//   PORT=8811 DATA_DIR=./data node server/server.mjs
//
// Everything except /s/* needs the site password (MIXER_PASSWORD, see auth.mjs).
// /s/<id> is the public "listen" page for a shared mix.
// With LIBRARY_URL set, the song library and the Claude connector (library/) are served from the same address.
import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createAuth, isLoopback, libraryKey, localPath, loginPage } from "./auth.mjs";
import { proxy } from "./proxy.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT || 8811);
const HOST = process.env.HOST || "127.0.0.1";
const PASSWORD = process.env.MIXER_PASSWORD || "";
const BASE_URL = process.env.MIXER_BASE_URL || "";
if (!PASSWORD && !isLoopback(HOST) && HOST !== "localhost") {
  console.error(`Set MIXER_PASSWORD before listening on ${HOST}: other computers could reach it.`);
  process.exit(1);
}
const DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, "data"));
const DIST = path.join(ROOT, "dist");
// Songs from links, run here on the server with yt-dlp: on for every site, no sign-in (SoundCloud, Bandcamp,
// Instagram, Facebook, X, TikTok, ... ; YouTube mostly refuses this server). Song names and Spotify links need
// YouTube search (spotDL), so those work only while a YouTube cookies file exists.
const COOKIES = process.env.YT_COOKIES || path.join(DATA, "youtube-cookies.txt");
const SPOTDL = process.env.SPOTDL || "spotdl";
const YTDLP = process.env.MIXER_YTDLP || "yt-dlp";   // keep it up to date: sites change often
const DIRS = { mixes: "mixes", trash: "trash", sounds: "sounds", shares: "shares", jobs: "jobs" };
for (const d of Object.values(DIRS)) fs.mkdirSync(path.join(DATA, d), { recursive: true });
const auth = createAuth({ password: PASSWORD, secretFile: path.join(DATA, "session.key"), secure: BASE_URL.startsWith("https://"), baseUrl: BASE_URL });
const p = (dir, file) => path.join(DATA, DIRS[dir], file);

// Built-in sound effects ship with the app (assets/sfx, made by scripts/make-sfx.py).
const SFX_DIR = path.join(ROOT, "assets", "sfx");
const EFFECTS = JSON.parse(fs.readFileSync(path.join(SFX_DIR, "effects.json"), "utf8")).map(e => ({ ...e, kind: "fx" }));
for (const e of EFFECTS) {
  const mp3 = p("sounds", `${e.id}.mp3`);
  fs.copyFileSync(path.join(SFX_DIR, `${e.id}.mp3`), mp3);
  fs.writeFileSync(p("sounds", `${e.id}.json`), JSON.stringify(e));
}

const newId = (n = 10) => crypto.randomBytes(n).toString("base64url").replace(/[-_]/g, "").slice(0, n + 2);
const validId = s => typeof s === "string" && /^[A-Za-z0-9]{6,24}$/.test(s);

// ---------- helpers ----------
function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const data = isBuf || typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": isBuf ? "application/octet-stream" : typeof body === "string" ? "text/plain; charset=utf-8" : "application/json",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(data);
}
const fail = (res, status, message) => send(res, status, { error: message });

async function readBody(req, limit) {
  const chunks = []; let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error("too big"), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
async function readJson(req) {
  const buf = await readBody(req, 2e6);
  try { return JSON.parse(buf.toString("utf8") || "{}"); } catch { throw Object.assign(new Error("bad json"), { status: 400 }); }
}
async function readJsonFile(file) { try { return JSON.parse(await fsp.readFile(file, "utf8")); } catch { return null; } }
async function writeJsonFile(file, obj) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(obj));
  await fsp.rename(tmp, file);
}

function run(cmd, args, ms = 0) {
  return new Promise((resolve, reject) => {
    const c = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    const timer = ms ? setTimeout(() => { c.kill("SIGKILL"); reject(new Error("timed out")); }, ms) : null;
    c.on("close", () => timer && clearTimeout(timer));
    let out = "", err = "";
    c.stdout.on("data", d => (out += d));
    c.stderr.on("data", d => (err += d));
    c.on("error", reject);
    c.on("close", code => (code === 0 ? resolve(out) : reject(new Error(err.slice(-400) || `exit ${code}`))));
  });
}

// Any audio or video file -> MP3 (stereo, 44.1 kHz, 256k) plus its length in seconds.
async function toMp3(input, output) {
  await run("ffmpeg", ["-y", "-loglevel", "error", "-i", input, "-vn", "-ac", "2", "-ar", "44100", "-b:a", "256k", output]);
  const d = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", output]);
  return Math.round(parseFloat(d) * 1000) / 1000;
}

function cleanName(s, fallback = "Song") {
  const n = String(s || "").replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return (n || fallback).slice(0, 120);
}

// ---------- mixes ----------
function blankMix(name) {
  const t1 = newId(6), t2 = newId(6);
  return {
    id: newId(), name: cleanName(name, "New mix"), version: 1, updatedAt: Date.now(), createdAt: Date.now(),
    sounds: [],
    tracks: [{ id: t1, name: "Track 1", volume: 1, muted: false }, { id: t2, name: "Track 2", volume: 1, muted: false }],
    clips: [],
    shareId: null, sharedAt: null,
  };
}
function mixLength(m) { return Math.max(0, ...m.clips.map(c => c.start + (c.to - c.from) / (c.speed || 1))); }

async function listMixes() {
  const files = (await fsp.readdir(path.join(DATA, DIRS.mixes))).filter(f => f.endsWith(".json"));
  const out = [];
  for (const f of files) {
    const m = await readJsonFile(path.join(DATA, DIRS.mixes, f));
    if (m) out.push({ id: m.id, name: m.name, updatedAt: m.updatedAt, length: mixLength(m), parts: m.clips.length, shareId: m.shareId });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

// Keep only fields the app knows, so a bad client cannot write junk.
function sanitizeMix(body, current) {
  const num = (v, d = 0, lo = -1e9, hi = 1e9) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
  const str = (v, d, n = 120) => (typeof v === "string" ? v.slice(0, n) : d);
  const tracks = (Array.isArray(body.tracks) ? body.tracks : []).slice(0, 12).filter(t => validId(t.id))
    .map(t => ({ id: t.id, name: str(t.name, "Track", 40), volume: num(t.volume, 1, 0, 2), muted: !!t.muted }));
  const trackIds = new Set(tracks.map(t => t.id));
  const sounds = (Array.isArray(body.sounds) ? body.sounds : []).slice(0, 200).filter(s => validId(s.id))
    .map(s => ({ id: s.id, name: str(s.name, "Song"), length: num(s.length, 0, 0, 36000), source: str(s.source, "", 400), kind: s.kind === "fx" ? "fx" : "song" }));
  const soundIds = new Set(sounds.map(s => s.id));
  const clips = (Array.isArray(body.clips) ? body.clips : []).slice(0, 500)
    .filter(c => validId(c.id) && trackIds.has(c.trackId) && soundIds.has(c.soundId))
    .map(c => ({
      id: c.id, trackId: c.trackId, soundId: c.soundId,
      start: num(c.start, 0, 0, 36000), from: num(c.from, 0, 0, 36000), to: num(c.to, 0, 0, 36000),
      fadeIn: num(c.fadeIn, 0, 0, 60), fadeOut: num(c.fadeOut, 0, 0, 60), volume: num(c.volume, 1, 0, 2),
      speed: num(c.speed, 1, 0.5, 1.5), echo: num(c.echo, 0, 0, 1), reverb: num(c.reverb, 0, 0, 1), bass: num(c.bass, 0, 0, 12),
      tone: ["muffled", "radio"].includes(c.tone) ? c.tone : "normal", stopAtEnd: !!c.stopAtEnd,
    })).filter(c => c.to > c.from);
  return {
    ...current,
    name: cleanName(body.name, current.name), sounds, tracks: tracks.length ? tracks : current.tracks, clips,
    version: current.version + 1, updatedAt: Date.now(),
  };
}

// ---------- shared song library (the library server, library/) ----------
// The library holds every song once (with BPM, key, cover art and stems). A mix in this editor plays its own MP3
// copy of a library song (sounds/<id>.mp3, sound.trackId = the library id), so mixes never change underneath you.
// Without LIBRARY_URL the editor works on its own: uploads, links and mixing by hand.
const LIB = (process.env.LIBRARY_URL || "").replace(/\/+$/, "");
const LIB_KEY = PASSWORD ? { "x-mixer-key": libraryKey(PASSWORD) } : {};
const validTrack = s => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
async function lib(pathname, opts = {}) {
  if (!LIB) throw Object.assign(new Error("no library"), { libStatus: 503 });
  const r = await fetch(LIB + pathname, { signal: AbortSignal.timeout(opts.timeout || 15000), ...opts, headers: { ...LIB_KEY, ...opts.headers } });
  if (!r.ok) throw Object.assign(new Error(`library ${r.status}`), { libStatus: r.status });
  return r;
}
async function allSounds() {
  const out = [];
  for (const f of await fsp.readdir(path.join(DATA, DIRS.sounds))) {
    if (!f.endsWith(".json") || f.startsWith("fx")) continue;
    const s = await readJsonFile(p("sounds", f));
    if (s && s.kind !== "fx") out.push(s);
  }
  return out;
}
const pending = new Map();   // trackId -> promise, so two taps make one copy
async function soundForTrack(tid) {
  const have = (await allSounds()).find(s => s.trackId === tid);
  if (have) return have;
  if (pending.has(tid)) return pending.get(tid);
  const job = (async () => {
    const t = await (await lib(`/api/tracks/${tid}`)).json();
    const id = newId(), tmp = p("sounds", `${id}.upload`);
    try {
      await fsp.writeFile(tmp, Buffer.from(await (await lib(`/api/tracks/${tid}/audio`, { timeout: 120000 })).arrayBuffer()));
      const length = await toMp3(tmp, p("sounds", `${id}.mp3`));
      const sound = { id, name: cleanName(t.title, "Song"), length, source: t.source_url || "library", kind: "song", trackId: tid };
      await writeJsonFile(p("sounds", `${id}.json`), sound);
      return sound;
    } finally { fsp.rm(tmp, { force: true }); }
  })();
  pending.set(tid, job);
  try { return await job; } finally { pending.delete(tid); }
}
// A song added in the editor (upload or link) also goes into the library. Runs in the background.
async function toLibrary(sound) {
  try {
    if (sound.trackId) return;
    const fd = new FormData();
    fd.append("file", new Blob([await fsp.readFile(p("sounds", `${sound.id}.mp3`))], { type: "audio/mpeg" }), `${sound.name}.mp3`);
    const r = await (await lib("/api/upload", { method: "POST", body: fd, timeout: 120000 })).json();
    if (r?.track?.id) await writeJsonFile(p("sounds", `${sound.id}.json`), { ...sound, trackId: r.track.id });
  } catch (e) { console.error(new Date().toISOString(), "library add failed", sound.id, e.message); }
}
// Songs added before the library existed: link each to the same song in the library (same name and length), or
// add it there. Mix files are not touched.
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
async function linkOldSongs() {
  try {
    const { tracks } = await (await lib("/api/tracks")).json();
    for (const s of await allSounds()) {
      if (s.trackId) continue;
      const t = tracks.find(t => norm(t.title) === norm(s.name) && Math.abs((t.duration_sec || 0) - s.length) < 1.5);
      if (t) await writeJsonFile(p("sounds", `${s.id}.json`), { ...s, trackId: t.id });
      else await toLibrary(s);
    }
  } catch (e) { console.error(new Date().toISOString(), "library link skipped:", e.message); }
}

// Claude's mixes (OpenMixing plans in the library server) -> an editor mix you can change by hand. The plan's
// beat-matched tempo ramps become one steady speed per part, and stem fades are left out: the Mix view keeps
// Claude's exact version, this is an editable copy of it.
async function claudeToEditor(cid, want) {
  const cm = await (await lib(`/api/mixes/${cid}`)).json();
  const v = cm.versions.find(x => x.version === (want || cm.current_version));
  if (!v || v.status !== "ready" || !v.render?.clips?.length) throw Object.assign(new Error("That version isn't ready yet."), { status: 409 });
  for (const f of (await fsp.readdir(path.join(DATA, DIRS.mixes))).filter(f => f.endsWith(".json"))) {
    const m = await readJsonFile(p("mixes", f));
    if (m?.origin?.claudeMix === cid && m.origin.version === v.version) return m;
  }
  const { tracks: lt } = await (await lib("/api/tracks")).json();
  const byOm = new Map(lt.map(t => [t.om_id, t]));
  const planClips = new Map((v.plan?.clips || []).map(c => [c.id, c]));
  const m = blankMix(`${cm.name} (Claude v${v.version})`);
  m.tracks = [];
  const lanes = [];   // end time of the last part on each track
  for (const rc of v.render.clips) {
    const pc = planClips.get(rc.clip) || {};
    const t = byOm.get(pc.track);
    if (!t) continue;
    const sound = await soundForTrack(t.id);
    if (!m.sounds.some(s => s.id === sound.id)) m.sounds.push({ id: sound.id, name: sound.name, length: sound.length, source: sound.source, kind: "song" });
    const beat = 60 / (rc.bpm_native || t.bpm || 120);
    const mixLen = rc.end_sec - rc.start_sec;
    const from = Math.max(0, (t.first_downbeat_sec || 0) + (rc.src_start_bar || 0) * 4 * beat);
    const srcLen = (rc.bars || 0) * 4 * beat || mixLen;
    const speed = Math.min(1.5, Math.max(0.5, srcLen / mixLen));
    const to = Math.min(sound.length, from + mixLen * speed);
    const len = (to - from) / speed;
    const sec = bar => (bar / (rc.bars || 1)) * mixLen;   // plan points are in bars of this part
    const pts = (pc.volume?.points || []).map(([b, l]) => [sec(b), l]);
    let fadeIn = 0, fadeOut = 0;
    if (pts.length && pts[0][1] <= 0.01) { const up = pts.find(q => q[1] >= 0.99); if (up) fadeIn = up[0] - pts[0][0]; }
    const last = pts[pts.length - 1];
    if (last && last[1] <= 0.01) { const high = [...pts].reverse().find(q => q[1] >= 0.99); if (high) fadeOut = Math.min(len, last[0]) - high[0]; }
    let lane = lanes.findIndex(end => end <= rc.start_sec + 0.01);
    if (lane < 0) { lane = lanes.length; m.tracks.push({ id: newId(6), name: `Track ${lane + 1}`, volume: 1, muted: false }); }
    lanes[lane] = rc.start_sec + len;
    m.clips.push({
      id: newId(), trackId: m.tracks[lane].id, soundId: sound.id, start: Math.round(rc.start_sec * 1000) / 1000,
      from: Math.round(from * 1000) / 1000, to: Math.round(to * 1000) / 1000,
      fadeIn: Math.min(60, Math.max(0, Math.round(fadeIn * 10) / 10), len / 2), fadeOut: Math.min(60, Math.max(0, Math.round(fadeOut * 10) / 10), len / 2),
      volume: 1, speed: Math.round(speed * 1000) / 1000, echo: 0, reverb: 0, bass: 0, tone: "normal", stopAtEnd: false,
    });
  }
  while (m.tracks.length < 2) m.tracks.push({ id: newId(6), name: `Track ${m.tracks.length + 1}`, volume: 1, muted: false });
  if (!m.clips.length) throw Object.assign(new Error("None of that mix's songs are in the library any more."), { status: 409 });
  m.origin = { claudeMix: cid, version: v.version };
  await writeJsonFile(p("mixes", `${m.id}.json`), m);
  return m;
}

// ---------- song finder ----------
const finderOn = () => fs.existsSync(COOKIES);   // song names + Spotify links (need YouTube sign-in)
const SITES = [["youtu", "YouTube"], ["instagram", "Instagram"], ["soundcloud", "SoundCloud"], ["facebook", "Facebook"],
  ["fb.watch", "Facebook"], ["twitter", "X"], ["x.com", "X"], ["tiktok", "TikTok"], ["bandcamp", "Bandcamp"],
  ["mixcloud", "Mixcloud"], ["vimeo", "Vimeo"], ["dailymotion", "Dailymotion"], ["audiomack", "Audiomack"]];
const siteOf = q => { const h = String(q).toLowerCase().replace(/^https?:\/\//, "").split("/")[0]; return (SITES.find(([k]) => h.includes(k)) || [, "This site"])[1]; };
async function jobFile(id) { return readJsonFile(p("jobs", `${id}.json`)); }
const queue = [];
let busy = false;

function friendly(err, q = "") {
  const e = String(err), site = siteOf(q);
  if (/NOT_ONE_SONG/.test(e)) return "Paste a link to one song, not a playlist or album.";
  if (/TOO_LONG/.test(e)) return "Over 20 minutes: too long for a song.";
  if (/timed out/.test(e)) return "That took too long. Try again, or upload the file.";
  if (/confirm you.re not a bot|IP address is blocked|Too Many Requests|429/i.test(e)) return `${site} blocked the server for this link. Upload the file instead.`;
  if (/VPN or a proxy|geo.?restrict|not available in your country/i.test(e)) return `${site} doesn't allow this one from the server's country. Upload the file instead.`;
  if (/logged-in|log in|Sign in|login|cookies/i.test(e)) return `${site} wants a signed-in account for this one. Upload the file instead.`;
  if (/Unsupported URL/i.test(e)) return "That site isn't supported. Upload the file instead.";
  if (/audio codec|no audio|Requested format is not available/i.test(e)) return "That post has no sound.";
  if (/Failed to parse JSON|Unable to extract/i.test(e)) return `${site} changed something; updating yt-dlp usually fixes this. Upload the file for now.`;
  if (/DRM/i.test(e)) return "That song is locked on that site. Upload the file instead.";
  if (/private/i.test(e)) return "That one is private.";
  if (/No results|not found|LookupError|Couldn't find|unavailable|not available/i.test(e)) return "Nothing to download at that link (removed or not found).";
  return "Could not get that song. Try again, or upload the file.";
}

async function runJob(job) {
  const dir = await fsp.mkdtemp(path.join(DATA, DIRS.jobs, "work-"));
  try {
    let q = job.query;
    // Phone share links (spotify.link/...) redirect to the real song link.
    if (/^https?:\/\/(spotify\.link|spotify\.app\.link)\//.test(q)) {
      const r = await fetch(q, { redirect: "follow", signal: AbortSignal.timeout(15000) });
      q = r.url;
    }
    const isSpotify = /open\.spotify\.com\/(intl-[a-z]+\/)?track\//.test(q);
    if (/open\.spotify\.com\//.test(q) && !isSpotify) throw new Error("NOT_ONE_SONG");
    let url = q, name = "";
    if (!/^https?:\/\//.test(q) || isSpotify) {
      // spotDL looks the song up on Spotify (link or words) and finds the matching YouTube Music audio.
      const save = path.join(dir, "song.spotdl");
      await run(SPOTDL, ["save", q, "--save-file", save, "--preload"], 120e3);
      const song = (await readJsonFile(save))?.[0];
      if (!song?.download_url) throw new Error("No results");
      url = song.download_url;
      name = `${song.name}${song.artist ? ` (${song.artist})` : ""}`;
    }
    await run(YTDLP, [...(finderOn() ? ["--cookies", COOKIES] : []), "--no-config", "--no-playlist", "--no-warnings",
      "--retries", "3", "--extractor-retries", "3", "--retry-sleep", "exp=1:8", "--match-filter", "duration <? 1200",
      "-f", "bestaudio/best", "-x", "--audio-format", "mp3", "--audio-quality", "0",
      "--max-filesize", "200M", "-o", path.join(dir, "%(title).120s.%(ext)s"), "--", url], 300e3);
    const files = (await fsp.readdir(dir)).filter(f => /\.(mp3|m4a|opus|webm|ogg|aac|flac|wav)$/i.test(f));
    if (!files.length) throw new Error(/^https?:/.test(url) ? "TOO_LONG" : "No results");
    const id = newId();
    const length = await toMp3(path.join(dir, files[0]), p("sounds", `${id}.mp3`));
    const sound = { id, name: cleanName(name || files[0]), length, source: job.query, kind: "song" };
    await writeJsonFile(p("sounds", `${id}.json`), sound);
    await writeJsonFile(p("jobs", `${job.id}.json`), { ...job, status: "done", sound });
    toLibrary(sound);
  } catch (e) {
    console.error(new Date().toISOString(), "finder", job.query, String(e).slice(-300));
    await writeJsonFile(p("jobs", `${job.id}.json`), { ...job, status: "failed", error: friendly(e, job.query) });
  } finally {
    fsp.rm(dir, { recursive: true, force: true });
  }
}
async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) await runJob(queue.shift());
  busy = false;
}

// ---------- static ----------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2" };
async function serveFile(req, res, file, type, cache, extra = {}) {
  let st;
  try { st = await fsp.stat(file); } catch { return false; }
  if (!st.isFile()) return false;
  const headers = { "content-type": type || TYPES[path.extname(file)] || "application/octet-stream", "cache-control": cache, "accept-ranges": "bytes", ...extra };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
  if (range) {
    let start = range[1] ? +range[1] : st.size - +range[2];
    let end = range[1] && range[2] ? +range[2] : st.size - 1;
    if (!range[1]) end = st.size - 1;
    if (start >= st.size || start < 0) { res.writeHead(416, { "content-range": `bytes */${st.size}` }); return res.end(), true; }
    end = Math.min(end, st.size - 1);
    res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${st.size}`, "content-length": end - start + 1 });
    fs.createReadStream(file, { start, end }).pipe(res);
    return true;
  }
  res.writeHead(200, { ...headers, "content-length": st.size });
  if (req.method === "HEAD") return res.end(), true;
  fs.createReadStream(file).pipe(res);
  return true;
}

const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
function listenPage(share) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark"><title>${esc(share.name)}</title>
<meta property="og:title" content="${esc(share.name)}"><meta property="og:description" content="Mix, ${clock(share.length)}">
<link rel="icon" href="/favicon.svg">
<style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#15171a;--muted:#555b64;--line:#dde1e7;--accent:#d9480f;--on:#fff}
@media(prefers-color-scheme:dark){:root{--bg:#101215;--card:#181b20;--ink:#eef1f5;--muted:#a8b0bb;--line:#2b3038;--accent:#ff7a3d;--on:#1d0d03}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:24px}
main{width:100%;max-width:480px;background:var(--card);border:1px solid var(--line);border-radius:20px;padding:28px}
h1{font-size:24px;line-height:1.25;margin:0 0 4px}p{margin:0 0 20px;color:var(--muted)}
audio{width:100%;margin:0 0 20px}
a.btn{display:inline-flex;align-items:center;gap:8px;min-height:48px;padding:0 20px;border-radius:999px;background:var(--accent);color:var(--on);text-decoration:none;font-weight:600}
svg{width:20px;height:20px}
</style></head><body><main>
<h1>${esc(share.name)}</h1><p>${clock(share.length)}</p>
<audio controls preload="metadata" src="/s/${share.id}/audio.mp3?v=${share.sharedAt}"></audio>
<a class="btn" href="/s/${share.id}/audio.mp3?download=1&v=${share.sharedAt}" download="${esc(share.name)}.mp3"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v12m0 0-5-5m5 5 5-5M5 20h14"/></svg>Download MP3</a>
</main></body></html>`;
}

// ---------- routes ----------
const LIBRARY_PATHS = /^\/(v2\/api\/.*|mcp|oauth\/.*|\.well-known\/.*)$/;
const CONNECTOR = /^\/(mcp|oauth\/(token|register|revoke|consent\.css)|\.well-known\/.*)$/;
async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  const parts = url.pathname.split("/").filter(Boolean);
  const M = req.method;

  // Public listen page
  if (parts[0] === "s" && validId(parts[1])) {
    const share = await readJsonFile(p("shares", `${parts[1]}.json`));
    if (!share) return send(res, 404, "This link no longer works.", { "content-type": "text/plain; charset=utf-8" });
    if (parts.length === 2 && M === "GET") return send(res, 200, listenPage(share), { "content-type": "text/html; charset=utf-8" });
    if (parts[2] === "audio.mp3") {
      const extra = url.searchParams.get("download") ? { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(share.name)}.mp3` } : {};
      if (await serveFile(req, res, p("shares", `${share.id}.mp3`), "audio/mpeg", "public, max-age=300", extra)) return;
    }
    return fail(res, 404, "Not found");
  }
  if (url.pathname === "/favicon.svg" && await serveFile(req, res, path.join(DIST, "favicon.svg"), null, "public, max-age=3600")) return;

  // Sign in
  if (url.pathname === "/login" && auth.on) {
    const html = { "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY" };
    if (M === "GET" || M === "HEAD") {
      const next = localPath(url.searchParams.get("next"));
      return auth.signedIn(req) ? send(res, 303, "", { location: next }) : send(res, 200, loginPage(next), html);
    }
    if (M !== "POST") return fail(res, 405, "Method not allowed");
    if (!auth.sameSite(req)) return fail(res, 403, "Sign in from Mixer's own page");
    const form = new URLSearchParams((await readBody(req, 1e4)).toString("utf8"));
    const got = auth.signIn(req, form.get("password") || "");
    if (got.error) return send(res, got.status, loginPage(form.get("next"), got.error), html);
    return send(res, 303, "", { location: localPath(form.get("next")), "set-cookie": got.cookie });
  }
  if (url.pathname === "/logout" && auth.on) return send(res, 303, "", { location: "/login", "set-cookie": auth.signOut() });

  // The Claude connector signs apps in itself (OAuth), so these paths are open once there is a password. The page
  // where a person allows an app (/oauth/authorize) is not one of them: it needs the password first.
  const connector = auth.on && !!LIB && CONNECTOR.test(url.pathname);
  if (!connector) {
    if (!auth.signedIn(req)) {
      if (!auth.on) return fail(res, 403, "Set MIXER_PASSWORD to use Mixer from anywhere but the computer it runs on.");
      if (parts[0] === "api" || parts[0] === "v2" || (M !== "GET" && M !== "HEAD")) return fail(res, 401, "Sign in first");
      return send(res, 303, "", { location: `/login?next=${encodeURIComponent(localPath(req.url))}` });
    }
    if (!auth.sameSite(req)) return fail(res, 403, "That change came from another site");
  }
  if (LIBRARY_PATHS.test(url.pathname)) {
    if (!LIB) return fail(res, 404, "The song library isn't set up (LIBRARY_URL)");
    return proxy(req, res, LIB, url.pathname + url.search, { ...LIB_KEY, ...(auth.on ? { "x-forwarded-for": auth.clientIp(req) } : {}) },
      () => fail(res, 503, "The song library isn't answering right now."));
  }

  if (parts[0] === "api") {
    const [, a, b, c] = parts;

    if (a === "health") return send(res, 200, { ok: true, songLinks: true, songSearch: finderOn() });
    if (a === "effects" && M === "GET") return send(res, 200, EFFECTS);

    // Mixes
    if (a === "mixes" && !b && M === "GET") return send(res, 200, await listMixes());
    if (a === "mixes" && !b && M === "POST") {
      const body = await readJson(req);
      const m = blankMix(body.name);
      await writeJsonFile(p("mixes", `${m.id}.json`), m);
      return send(res, 201, m);
    }
    if (a === "mixes" && validId(b)) {
      const file = p("mixes", `${b}.json`);
      if (c === "restore" && M === "POST") {
        try { await fsp.rename(p("trash", `${b}.json`), file); } catch { return fail(res, 404, "Not in the bin"); }
        return send(res, 200, { ok: true });
      }
      const m = await readJsonFile(file);
      if (!m) return fail(res, 404, "Mix not found");
      if (!c && M === "GET") return send(res, 200, m);
      if (!c && M === "PUT") {
        const body = await readJson(req);
        if (body.version !== m.version) return send(res, 409, { error: "Changed on another device", mix: m });
        const next = sanitizeMix(body, m);
        await writeJsonFile(file, next);
        return send(res, 200, { version: next.version, updatedAt: next.updatedAt });
      }
      if (!c && M === "DELETE") { await fsp.rename(file, p("trash", `${b}.json`)); return send(res, 200, { ok: true }); }
      if (c === "share" && M === "POST") {
        const buf = await readBody(req, 80e6);
        if (buf.length < 1000) return fail(res, 400, "Empty mix");
        const id = m.shareId && validId(m.shareId) ? m.shareId : newId();
        await fsp.writeFile(p("shares", `${id}.mp3`), buf);
        const share = { id, mixId: m.id, name: m.name, length: Number(url.searchParams.get("length")) || mixLength(m), sharedAt: Date.now() };
        await writeJsonFile(p("shares", `${id}.json`), share);
        // Store the share id without bumping the version, so an open editor keeps saving.
        await writeJsonFile(file, { ...m, shareId: id, sharedAt: share.sharedAt });
        return send(res, 200, { shareId: id, url: `/s/${id}`, sharedAt: share.sharedAt });
      }
    }

    // Songs: upload any audio or video file
    if (a === "sounds" && !b && M === "POST") {
      const buf = await readBody(req, 300e6);
      if (buf.length < 1000) return fail(res, 400, "That file is empty");
      const id = newId();
      const tmp = p("sounds", `${id}.upload`);
      await fsp.writeFile(tmp, buf);
      try {
        const length = await toMp3(tmp, p("sounds", `${id}.mp3`));
        const name = cleanName(url.searchParams.get("name"));
        const sound = { id, name, length, source: "upload", kind: "song" };
        await writeJsonFile(p("sounds", `${id}.json`), sound);
        toLibrary(sound);
        return send(res, 201, sound);
      } catch {
        return fail(res, 415, "That file is not audio this app can read. Try an MP3, M4A or WAV.");
      } finally { fsp.rm(tmp, { force: true }); }
    }
    if (a === "sounds" && b && /^[A-Za-z0-9]{6,24}\.mp3$/.test(b) && (M === "GET" || M === "HEAD")) {
      if (await serveFile(req, res, p("sounds", b), "audio/mpeg", "private, max-age=31536000, immutable")) return;
      return fail(res, 404, "Song file missing");
    }

    // Shared song library: list it, copy a song into this editor, show its cover
    if (a === "library" && !b && M === "GET") {
      if (!LIB) return send(res, 200, []);
      let tracks;
      try { tracks = (await (await lib("/api/tracks")).json()).tracks; } catch { return fail(res, 503, "The song library isn't answering right now."); }
      const have = new Map((await allSounds()).filter(s => s.trackId).map(s => [s.trackId, s.id]));
      return send(res, 200, tracks.map(t => ({ id: t.id, title: t.title, artist: t.artist || "", length: t.duration_sec || 0,
        bpm: t.bpm || null, camelot: t.camelot || null, art: !!t.art_url, soundId: have.get(t.id) || null, ready: t.status === "ready" })));
    }
    if (a === "library" && validTrack(b) && c === "sound" && M === "POST") {
      try { return send(res, 200, await soundForTrack(b)); }
      catch (e) { return fail(res, e.libStatus === 404 ? 404 : 503, e.libStatus === 404 ? "That song is no longer in the library." : "Could not copy that song from the library. Try again."); }
    }
    if (a === "library" && validTrack(b) && c === "art" && M === "GET") {
      try {
        const r = await lib(`/api/tracks/${b}/art`);
        return send(res, 200, Buffer.from(await r.arrayBuffer()), { "content-type": r.headers.get("content-type") || "image/jpeg", "cache-control": "private, max-age=86400" });
      } catch { return fail(res, 404, "No cover"); }
    }
    // Claude's mixes: list them, open one in the editor (an editable copy of one version)
    if (a === "claude" && !b && M === "GET") {
      try { return send(res, 200, (await (await lib("/api/mixes")).json()).mixes); } catch { return send(res, 200, []); }
    }
    if (a === "claude" && validId(b) && c === "edit" && M === "POST") {
      try { const m = await claudeToEditor(b, Number(url.searchParams.get("v")) || 0); return send(res, 200, { id: m.id }); }
      catch (e) { return fail(res, e.status || (e.libStatus === 404 ? 404 : 503), e.status ? e.message : e.libStatus === 404 ? "Mix not found" : "Could not open that mix in the editor. Try again."); }
    }

    // Song by Spotify link, YouTube link or name
    if (a === "fetch" && !b && M === "POST") {
      const { q } = await readJson(req);
      const query = String(q || "").trim().slice(0, 400);
      if (!query) return fail(res, 400, "Paste a link to the song");
      const needsSearch = !/^https?:\/\//i.test(query) || /spotify\.(com|link|app\.link)\//i.test(query);
      if (needsSearch && !finderOn()) return fail(res, 400, "Paste a link to the song (SoundCloud, Instagram, YouTube…). Song names and Spotify links are off.");
      if (queue.length > 10) return fail(res, 429, "Lots of songs are being fetched. Try again in a minute.");
      const job = { id: newId(), query, status: "working", createdAt: Date.now() };
      await writeJsonFile(p("jobs", `${job.id}.json`), job);
      queue.push(job); pump();
      return send(res, 201, job);
    }
    if (a === "fetch" && validId(b) && M === "GET") {
      const job = await jobFile(b);
      if (!job) return fail(res, 404, "Not found");
      if (job.status === "working" && Date.now() - job.createdAt > 600e3) job.status = "failed", job.error = "Took too long. Try again or upload the file.";
      return send(res, 200, job);
    }

    return fail(res, 404, "Not found");
  }

  // App files; anything else is the app page (client routing)
  if (M !== "GET" && M !== "HEAD") return fail(res, 405, "Method not allowed");
  const rel = path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, "");
  if (rel.startsWith("/assets/") && (await serveFile(req, res, path.join(DIST, rel), null, "public, max-age=31536000, immutable"))) return;
  if (rel !== "/" && !rel.startsWith("/assets/") && (await serveFile(req, res, path.join(DIST, rel), null, "public, max-age=3600"))) return;
  if (await serveFile(req, res, path.join(DIST, "index.html"), "text/html; charset=utf-8", "no-cache")) return;
  return fail(res, 404, "Build the app first (npm run build)");
}

http.createServer((req, res) => {
  handle(req, res).catch(e => {
    if (!res.headersSent) fail(res, e.status || 500, e.status ? e.message : "Something failed on the server");
    if (!e.status) console.error(new Date().toISOString(), req.method, req.url, e);
  });
}).listen(PORT, HOST, () => {
  console.log(`mixer on http://${HOST}:${PORT} data=${DATA}${PASSWORD ? "" : " (no password: this computer only)"}`);
  if (LIB) linkOldSongs();
});
