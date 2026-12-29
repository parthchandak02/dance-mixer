// Client for the song library + Claude's mixes (the library server, reached at /v2/api).
// The editor's own data stays in api.ts (/api).
export const V2 = "/v2/api";
export type Track = {
  id: string; file: string; title: string; artist: string; duration_sec: number | null; bpm: number | null; key: string | null;
  camelot: string | null; energy: number | null; status: "queued" | "analysing" | "ready" | "failed" | string; error: string | null;
  added_at: number; om_id: string | null; stems: string | null; source_url: string | null; audio_url: string; art_url: string | null;
};
export type LinkJob = { job: number; url: string; status: string; error: string | null; duplicate: boolean; site: string | null; track: Track | null; created_at: number };
export type RenderClip = { clip: string; label: string; track: string; start_sec: number; end_sec: number; bars: number; bpm_native: number; camelot: string; stems: boolean };
export type Transition = { index: number; from: string; to: string; at_sec: number; end_sec: number; at: string; style: string; bars: number; note: string; [k: string]: any };
export type Version = {
  mix_id: string; version: number; status: "queued" | "building" | "rendering" | "ready" | "failed" | string; error: string | null;
  notes: string | null; by: string; created_at: number; plan: any; transitions: Transition[] | null;
  render: { duration_sec: number; clips: RenderClip[]; metrics?: any; events?: any[] } | null; audio_url: string | null;
};
export type ClaudeMixFull = { id: string; name: string; brief: string; current_version: number; created_at: number; updated_at: number; versions: Version[] };
export type Activity = { id: number; at: number; actor: string; mix_id: string | null; action: string; summary: string; undo: any; undone?: number };

const url = (u: string) => u.replace(/^\/api\//, V2 + "/");   // the server returns /api/... links
async function j<T>(u: string, opts?: RequestInit): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    let r: Response;
    try { r = await fetch(u, { cache: "no-store", ...opts }); }
    catch { if (attempt < 3) { await new Promise(res => setTimeout(res, 1000 * 2 ** attempt)); continue; } throw new Error("Can't reach the mixer. Check your connection and try again."); }
    const isJson = (r.headers.get("content-type") || "").includes("json");
    if (!isJson && r.status >= 500 && attempt < 3) { await new Promise(res => setTimeout(res, 1000 * 2 ** attempt)); continue; }
    if (r.status === 401) { location.reload(); throw new Error("Signed out"); }
    const d = isJson ? await r.json() : null;
    if (r.ok && !isJson) throw new Error("The song library isn't reachable right now.");
    if (!r.ok) throw new Error((d && (d.detail || d.error)) || "The mixer didn't answer. Try again in a moment.");
    return d as T;
  }
}
export const lib = {
  url,
  tracks: () => j<{ tracks: Track[]; queue: number }>(`${V2}/tracks`),
  upload: (f: File) => { const fd = new FormData(); fd.append("file", f); return j<{ track: Track; duplicate: boolean }>(`${V2}/upload`, { method: "POST", body: fd }); },
  addLink: (u: string) => j<{ job: number } & Record<string, any>>(`${V2}/links`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: u }) }),
  links: (limit = 20) => j<{ links: LinkJob[] }>(`${V2}/links?limit=${limit}`),
  reanalyse: (id: string) => j(`${V2}/tracks/${id}/reanalyse`, { method: "POST" }),
  makeIntro: (trackIds: string[], seconds: number) => j<{ mix_id: string; name: string; versions: { version: number; title: string; notes: string }[]; skipped: { title: string; why: string[] }[] }>(
    `${V2}/intros`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ track_ids: trackIds, seconds }) }),
  remove: (id: string) => j<{ ok: boolean }>(`${V2}/tracks/${id}`, { method: "DELETE" }),
  restore: (id: string) => j<{ ok: boolean }>(`${V2}/tracks/${id}/restore`, { method: "POST" }),
  audio: (t: Track) => url(t.audio_url),
  art: (t: Track) => (t.art_url ? url(t.art_url) : null),
  mixes: () => j<{ mixes: any[] }>(`${V2}/mixes`),
  mix: (id: string) => j<ClaudeMixFull>(`${V2}/mixes/${encodeURIComponent(id)}`),
  setCurrent: (id: string, v: number) => j(`${V2}/mixes/${encodeURIComponent(id)}/current/${v}`, { method: "POST" }),
  mixAudio: (v: Version) => (v.audio_url ? url(v.audio_url) : null),
  transitionAudio: (id: string, v: number, i: number) => `${V2}/mixes/${encodeURIComponent(id)}/v/${v}/transition/${i}`,
  activity: (id: string, limit = 12) => j<{ activity: Activity[] }>(`${V2}/activity?mix_id=${encodeURIComponent(id)}&limit=${limit}`),
  undo: (aid: number) => j(`${V2}/activity/${aid}/undo`, { method: "POST" }),
};
