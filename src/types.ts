export type Sound = { id: string; name: string; length: number; source?: string; kind?: "song" | "fx"; trackId?: string };
// A song in the shared library; soundId is its copy in this editor, if it has one.
export type LibrarySong = { id: string; title: string; artist: string; length: number; bpm: number | null; camelot: string | null; art: boolean; soundId: string | null; ready: boolean };
export type ClaudeMix = { id: string; name: string; brief?: string; current_version: number; status: string; duration_sec: number | null; updated_at: number };
export type Track = { id: string; name: string; volume: number; muted: boolean };
export type Clip = {
  id: string; trackId: string; soundId: string;
  start: number; // where it sits in the mix (seconds)
  from: number; to: number; // which part of the song (seconds)
  fadeIn: number; fadeOut: number; volume: number;
  // Effects (all optional; missing = off)
  speed?: number; // 0.5 to 1.5, keeps the pitch
  echo?: number; // 0 to 1
  reverb?: number; // 0 to 1
  bass?: number; // dB boost, 0 to 12
  tone?: "normal" | "muffled" | "radio";
  stopAtEnd?: boolean; // record-stop slow down over the last second
};
export const hasFx = (c: Clip) => (c.speed ?? 1) !== 1 || !!c.echo || !!c.reverb || !!c.bass || (c.tone ?? "normal") !== "normal" || !!c.stopAtEnd;
export const tailOf = (c: Clip) => (c.echo ? 2.5 : 0) || (c.reverb ? 2.5 : 0);
export type Mix = {
  id: string; name: string; version: number; updatedAt: number;
  sounds: Sound[]; tracks: Track[]; clips: Clip[];
  shareId: string | null; sharedAt: number | null;
};
export type MixSummary = { id: string; name: string; updatedAt: number; length: number; parts: number; shareId: string | null };

export const clipLength = (c: Clip) => (c.to - c.from) / (c.speed ?? 1);
export const clipEnd = (c: Clip) => c.start + clipLength(c);
export const mixLength = (m: Mix) => Math.max(0, ...m.clips.map(clipEnd));
export const newId = (n = 10) => {
  const a = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  return Array.from(crypto.getRandomValues(new Uint8Array(n)), b => a[b % a.length]).join("");
};
