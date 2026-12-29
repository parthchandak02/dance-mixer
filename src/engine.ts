// Audio engine on the browser's Web Audio API: the same scheduling code plays the mix live
// and renders it offline for MP3 export, so what you hear is what you download.
import { Mp3Encoder } from "@breezystack/lamejs";
import { SimpleFilter, SoundTouch } from "soundtouchjs";
import type { Clip, Mix } from "./types";
import { clipLength, mixLength, tailOf, clipEnd } from "./types";

const PEAKS_PER_SEC = 100;

type Ctx = BaseAudioContext;

export class Engine {
  ctx: AudioContext | null = null;
  buffers = new Map<string, AudioBuffer>();
  peaks = new Map<string, Float32Array>();
  stretched = new Map<string, AudioBuffer>();
  private stretching = new Map<string, Promise<void>>();
  private loading = new Map<string, Promise<AudioBuffer>>();
  private nodes: AudioNode[] = [];
  private sources: AudioBufferSourceNode[] = [];
  private startedAt = 0;
  private offset = 0;
  private endAt = Infinity;
  playing = false;
  onEnd: (() => void) | null = null;
  private endTimer = 0;

  private audio(): AudioContext {
    if (!this.ctx) this.ctx = new AudioContext({ latencyHint: "interactive" });
    return this.ctx;
  }

  load(soundId: string): Promise<AudioBuffer> {
    const have = this.buffers.get(soundId);
    if (have) return Promise.resolve(have);
    let p = this.loading.get(soundId);
    if (!p) {
      p = (async () => {
        const r = await fetch(`/api/sounds/${soundId}.mp3`);
        if (!r.ok) throw new Error("Song file missing");
        const data = await r.arrayBuffer();
        const buf = await this.audio().decodeAudioData(data);
        this.buffers.set(soundId, buf);
        this.peaks.set(soundId, computePeaks(buf));
        return buf;
      })();
      this.loading.set(soundId, p);
      p.catch(() => this.loading.delete(soundId));
    }
    return p;
  }

  // Make sure every part with a changed speed has its stretched audio ready.
  async prepare(mix: Mix): Promise<void> {
    const jobs: Promise<void>[] = [];
    for (const c of mix.clips) {
      if ((c.speed ?? 1) === 1) continue;
      const k = stretchKey(c);
      if (this.stretched.has(k)) continue;
      let p = this.stretching.get(k);
      if (!p) {
        p = this.load(c.soundId).then(raw => stretch(this.audio(), raw, c.from, c.to, c.speed!)).then(b => { this.stretched.set(k, b); });
        this.stretching.set(k, p);
        p.finally(() => this.stretching.delete(k));
      }
      jobs.push(p);
    }
    await Promise.all(jobs);
  }
  needsPrep(mix: Mix) { return mix.clips.some(c => (c.speed ?? 1) !== 1 && !this.stretched.has(stretchKey(c))); }

  get time(): number {
    if (!this.playing || !this.ctx) return this.offset;
    return Math.min(this.endAt, this.offset + (this.ctx.currentTime - this.startedAt));
  }

  seek(t: number) { this.offset = Math.max(0, t); }

  play(mix: Mix, from: number, until?: number) {
    this.stop(false);
    const ctx = this.audio();
    void ctx.resume();
    const when = ctx.currentTime + 0.04;
    const end = until ?? mixLength(mix);
    this.sources = schedule(ctx, ctx.destination, mix, this.buffers, this.stretched, from, when, this.nodes, end);
    this.startedAt = when;
    this.offset = from;
    this.endAt = end;
    this.playing = true;
    clearTimeout(this.endTimer);
    this.endTimer = window.setTimeout(() => {
      if (!this.playing) return;
      this.stop(false);
      this.offset = until !== undefined ? from : 0;
      this.onEnd?.();
    }, Math.max(0, (end - from) * 1000 + 80));
  }

  // Play one part of one song (for choosing a part before adding it).
  playPart(soundId: string, from: number, to: number) {
    const mix: Mix = {
      id: "p", name: "", version: 0, updatedAt: 0, shareId: null, sharedAt: null,
      sounds: [], tracks: [{ id: "t", name: "", volume: 1, muted: false }],
      clips: [{ id: "c", trackId: "t", soundId, start: 0, from, to, fadeIn: 0, fadeOut: 0, volume: 1 }],
    };
    this.play(mix, 0);
  }

  stop(keepTime = true) {
    const t = this.time;
    for (const s of this.sources) { try { s.stop(); } catch { /* not started */ } }
    for (const n of this.nodes) { try { n.disconnect(); } catch { /* gone */ } }
    this.sources = []; this.nodes = [];
    clearTimeout(this.endTimer);
    this.playing = false;
    if (keepTime) this.offset = t;
  }

  async render(mix: Mix, onProgress: (f: number) => void): Promise<Blob> {
    await Promise.all(mix.clips.map(c => this.load(c.soundId)));
    await this.prepare(mix);
    // Let echo and reverb ring out after the last part.
    const last = mix.clips.reduce<Clip | null>((a, c) => (!a || clipEnd(c) > clipEnd(a) ? c : a), null);
    const len = mixLength(mix) + (last ? tailOf(last) : 0);
    if (len <= 0) throw new Error("The mix is empty");
    const rate = 44100;
    const off = new OfflineAudioContext(2, Math.ceil(len * rate) + 1, rate);
    schedule(off, off.destination, mix, this.buffers, this.stretched, 0, 0, [], len);
    onProgress(0.05);
    const out = await off.startRendering();
    onProgress(0.3);
    return encodeMp3(out, f => onProgress(0.3 + f * 0.7));
  }
}

// Gain for a clip at time t (seconds from the clip's start).
function envelope(c: Clip, t: number, fi: number, fo: number): number {
  const len = clipLength(c);
  let g = 1;
  if (fi > 0 && t < fi) g *= Math.max(0, t / fi);
  if (fo > 0 && t > len - fo) g *= Math.max(0, (len - t) / fo);
  return g * c.volume;
}

export const stretchKey = (c: Clip) => `${c.soundId}|${c.from}|${c.to}|${c.speed}`;

// One reverb "room" per audio context: 2.4 s of decaying noise.
const rooms = new WeakMap<BaseAudioContext, AudioBuffer>();
function room(ctx: Ctx): AudioBuffer {
  let r = rooms.get(ctx);
  if (!r) {
    const n = Math.round(ctx.sampleRate * 2.4);
    r = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = r.getChannelData(ch);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3.2);
    }
    rooms.set(ctx, r);
  }
  return r;
}

function schedule(ctx: Ctx, dest: AudioNode, mix: Mix, buffers: Map<string, AudioBuffer>, stretched: Map<string, AudioBuffer>,
  from: number, when: number, keep: AudioNode[], until: number) {
  const sources: AudioBufferSourceNode[] = [];
  const trackGains = new Map<string, GainNode>();
  // Gentle limiter so overlapping parts do not distort.
  const lim = ctx.createDynamicsCompressor();
  lim.threshold.value = -2; lim.knee.value = 2; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.2;
  lim.connect(dest);
  keep.push(lim);
  for (const t of mix.tracks) {
    if (t.muted) continue;
    const g = ctx.createGain();
    g.gain.value = t.volume;
    g.connect(lim);
    trackGains.set(t.id, g);
    keep.push(g);
  }
  for (const c of mix.clips) {
    const tg = trackGains.get(c.trackId);
    const raw = buffers.get(c.soundId);
    if (!tg || !raw) continue;
    const speed = c.speed ?? 1;
    const st = speed !== 1 ? stretched.get(stretchKey(c)) : undefined;
    if (speed !== 1 && !st) continue; // not prepared yet
    // Stretched buffers start at the part's "from"; plain ones are the whole song.
    const base = st ? 0 : c.from;
    const buf = st ?? raw;
    const len = Math.min(clipLength(c), Math.max(0, buf.duration - base));
    const end = Math.min(c.start + len, until);
    if (end <= from || c.start >= until) continue;
    const skip = Math.max(0, from - c.start);
    const play = end - c.start - skip;
    if (play <= 0.005) continue;
    const at = when + Math.max(0, c.start - from);
    const fi = Math.min(c.fadeIn, len), fo = Math.max(0, Math.min(c.fadeOut, len - fi));   // both fit in the part

    const src = ctx.createBufferSource();
    src.buffer = buf;
    keep.push(src);
    let node: AudioNode = src;
    const tone = c.tone ?? "normal";
    if (tone !== "normal") {
      const f = ctx.createBiquadFilter();
      if (tone === "muffled") { f.type = "lowpass"; f.frequency.value = 550; f.Q.value = 0.8; }
      else { f.type = "bandpass"; f.frequency.value = 1400; f.Q.value = 0.9; }
      node.connect(f); node = f; keep.push(f);
      if (tone === "radio") { const mk = ctx.createGain(); mk.gain.value = 2.2; node.connect(mk); node = mk; keep.push(mk); }
    }
    if (c.bass) {
      const b = ctx.createBiquadFilter();
      b.type = "lowshelf"; b.frequency.value = 140; b.gain.value = c.bass;
      node.connect(b); node = b; keep.push(b);
    }
    const g = ctx.createGain();
    node.connect(g).connect(tg);
    keep.push(g);
    if (c.echo) {
      const d = ctx.createDelay(2), fb = ctx.createGain(), wet = ctx.createGain(), tone2 = ctx.createBiquadFilter();
      d.delayTime.value = 0.33; fb.gain.value = 0.42; wet.gain.value = 0.75 * c.echo;
      tone2.type = "lowpass"; tone2.frequency.value = 4500;
      g.connect(d); d.connect(tone2); tone2.connect(fb); fb.connect(d); tone2.connect(wet); wet.connect(tg);
      keep.push(d, fb, wet, tone2);
    }
    if (c.reverb) {
      const cv = ctx.createConvolver(), wet = ctx.createGain();
      cv.buffer = room(ctx); wet.gain.value = 0.9 * c.reverb;
      g.connect(cv); cv.connect(wet); wet.connect(tg);
      keep.push(cv, wet);
    }
    const gp = g.gain;
    gp.setValueAtTime(envelope(c, skip, fi, fo), at);
    if (fi > 0 && skip < fi) gp.linearRampToValueAtTime(envelope(c, fi, fi, fo), at + (fi - skip));
    const foStart = len - fo;
    if (fo > 0) {
      if (skip < foStart) gp.setValueAtTime(envelope(c, foStart, fi, fo), at + (foStart - skip));
      gp.linearRampToValueAtTime(0, at + (len - skip));
    }
    if (c.stopAtEnd) {
      // Record stop: slow down to a halt over the last second, then quiet.
      const sd = Math.min(1, len / 2), sStart = len - sd;
      const r = src.playbackRate;
      if (skip < sStart) { r.setValueAtTime(1, at + (sStart - skip)); r.linearRampToValueAtTime(0.06, at + (len - skip)); }
      else { r.setValueAtTime(Math.max(0.06, 1 - (skip - sStart) / sd), at); r.linearRampToValueAtTime(0.06, at + (len - skip)); }
      if (!fo) { gp.setValueAtTime(envelope(c, Math.max(skip, len - 0.12), fi, fo), at + Math.max(0, len - 0.12 - skip)); gp.linearRampToValueAtTime(0, at + (len - skip)); }
      src.start(at, base + skip);
      src.stop(at + play);
    } else {
      src.start(at, base + skip, play);
    }
    sources.push(src);
  }
  return sources;
}

// Change speed without changing pitch (SoundTouch), for one part of a song.
async function stretch(ctx: Ctx, raw: AudioBuffer, from: number, to: number, tempo: number): Promise<AudioBuffer> {
  const sr = raw.sampleRate;
  const a = Math.floor(from * sr), b = Math.min(raw.length, Math.ceil(to * sr));
  const n = Math.max(1, b - a);
  const L = raw.getChannelData(0).subarray(a, b), R = (raw.numberOfChannels > 1 ? raw.getChannelData(1) : raw.getChannelData(0)).subarray(a, b);
  const source = {
    extract(target: Float32Array, frames: number, position: number) {
      const k = Math.max(0, Math.min(frames, n - position));
      for (let i = 0; i < k; i++) { target[i * 2] = L[position + i]; target[i * 2 + 1] = R[position + i]; }
      return k;
    },
  };
  const st = new SoundTouch();
  st.tempo = tempo;
  const filter = new SimpleFilter(source, st);
  const outLen = Math.ceil(n / tempo) + sr;
  const outL = new Float32Array(outLen), outR = new Float32Array(outLen);
  const chunk = 8192, tmp = new Float32Array(chunk * 2);
  let w = 0, steps = 0;
  for (;;) {
    const got = filter.extract(tmp, chunk);
    if (!got) break;
    for (let i = 0; i < got && w < outLen; i++, w++) { outL[w] = tmp[i * 2]; outR[w] = tmp[i * 2 + 1]; }
    if (++steps % 20 === 0) await new Promise(r => setTimeout(r));
  }
  const out = ctx.createBuffer(2, Math.max(1, Math.min(w, Math.ceil(n / tempo))), sr);
  out.copyToChannel(outL.subarray(0, out.length), 0);
  out.copyToChannel(outR.subarray(0, out.length), 1);
  return out;
}

function computePeaks(buf: AudioBuffer): Float32Array {
  const n = Math.ceil(buf.duration * PEAKS_PER_SEC);
  const out = new Float32Array(n);
  const chans = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
  const step = buf.sampleRate / PEAKS_PER_SEC;
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * step), b = Math.min(buf.length, Math.floor((i + 1) * step));
    let m = 0;
    for (const ch of chans) for (let j = a; j < b; j += 4) { const v = Math.abs(ch[j]); if (v > m) m = v; }
    out[i] = m;
  }
  return out;
}

export function drawPeaks(canvas: HTMLCanvasElement, peaks: Float32Array | undefined, from: number, to: number, color: string) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(canvas.clientWidth)), h = Math.max(1, Math.round(canvas.clientHeight));
  if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
  if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
  const g = canvas.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  if (!peaks) return;
  g.fillStyle = color;
  const a = from * PEAKS_PER_SEC, span = (to - from) * PEAKS_PER_SEC;
  const mid = h / 2;
  for (let x = 0; x < w; x++) {
    const i0 = Math.floor(a + (x / w) * span), i1 = Math.max(i0 + 1, Math.floor(a + ((x + 1) / w) * span));
    let m = 0;
    for (let i = i0; i < i1 && i < peaks.length; i++) if (peaks[i] > m) m = peaks[i];
    const y = Math.max(0.5, m * mid * 0.8);
    g.fillRect(x, mid - y, 1, y * 2);
  }
}

async function encodeMp3(buf: AudioBuffer, onProgress: (f: number) => void): Promise<Blob> {
  const enc = new Mp3Encoder(2, buf.sampleRate, 192);
  const l = buf.getChannelData(0), r = buf.numberOfChannels > 1 ? buf.getChannelData(1) : l;
  const block = 1152 * 20;
  const parts: Uint8Array[] = [];
  const L = new Int16Array(block), R = new Int16Array(block);
  for (let i = 0; i < l.length; i += block) {
    const n = Math.min(block, l.length - i);
    for (let j = 0; j < n; j++) {
      const a = Math.max(-1, Math.min(1, l[i + j])), b = Math.max(-1, Math.min(1, r[i + j]));
      L[j] = a < 0 ? a * 0x8000 : a * 0x7fff;
      R[j] = b < 0 ? b * 0x8000 : b * 0x7fff;
    }
    const out = enc.encodeBuffer(L.subarray(0, n), R.subarray(0, n));
    if (out.length) parts.push(new Uint8Array(out));
    if ((i / block) % 10 === 0) { onProgress(i / l.length); await new Promise(res => setTimeout(res)); }
  }
  const end = enc.flush();
  if (end.length) parts.push(new Uint8Array(end));
  onProgress(1);
  return new Blob(parts as BlobPart[], { type: "audio/mpeg" });
}
export const engine = new Engine();
