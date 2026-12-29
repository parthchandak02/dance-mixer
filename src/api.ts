import type { ClaudeMix, LibrarySong, Mix, MixSummary, Sound } from "./types";

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: any) { super(message); }
}
// Retries when the connection or the tunnel in front of the server drops a request (fetch fails, or a 5xx page that
// is not the app's own JSON). The app's own errors are JSON and are shown as they are.
async function req<T>(method: string, url: string, body?: any, raw = false): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    let r: Response;
    try {
      r = await fetch(url, {
        method,
        headers: raw ? {} : body !== undefined ? { "content-type": "application/json" } : {},
        body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      if (attempt < 3) { await new Promise(res => setTimeout(res, 1000 * 2 ** attempt)); continue; }
      throw new ApiError(0, "Can't reach the mixer. Check your connection and try again.");
    }
    const isJson = (r.headers.get("content-type") || "").includes("json");
    if (!isJson && r.status >= 500 && attempt < 3) { await new Promise(res => setTimeout(res, 1000 * 2 ** attempt)); continue; }
    const data = isJson ? await r.json() : null;
    if (r.status === 401 || (r.redirected && !isJson)) { location.reload(); throw new ApiError(401, "Signed out"); }
    if (!r.ok) throw new ApiError(r.status, data?.error || "The mixer didn't answer. Try again in a moment.", data);
    return data as T;
  }
}
export const api = {
  health: () => req<{ ok: boolean; songLinks: boolean; songSearch?: boolean }>("GET", "/api/health"),
  effects: () => req<Sound[]>("GET", "/api/effects"),
  mixes: () => req<MixSummary[]>("GET", "/api/mixes"),
  createMix: (name: string) => req<Mix>("POST", "/api/mixes", { name }),
  mix: (id: string) => req<Mix>("GET", `/api/mixes/${id}`),
  saveMix: (m: Mix) => req<{ version: number; updatedAt: number }>("PUT", `/api/mixes/${m.id}`, m),
  removeMix: (id: string) => req("DELETE", `/api/mixes/${id}`),
  restoreMix: (id: string) => req("POST", `/api/mixes/${id}/restore`),
  upload: (file: File) => req<Sound>("POST", `/api/sounds?name=${encodeURIComponent(file.name)}`, file, true),
  share: (id: string, mp3: Blob, length: number) =>
    req<{ shareId: string; url: string; sharedAt: number }>("POST", `/api/mixes/${id}/share?length=${length.toFixed(1)}`, mp3, true),
  library: () => req<LibrarySong[]>("GET", "/api/library"),
  fromLibrary: (tid: string) => req<Sound>("POST", `/api/library/${tid}/sound`),
  claudeMixes: () => req<ClaudeMix[]>("GET", "/api/claude"),
  editClaude: (id: string, v?: number) => req<{ id: string }>("POST", `/api/claude/${id}/edit${v ? `?v=${v}` : ""}`),
  find: (q: string) => req<{ id: string }>("POST", "/api/fetch", { q }),
  findStatus: (id: string) => req<{ id: string; status: string; error?: string; sound?: Sound }>("GET", `/api/fetch/${id}`),
};
