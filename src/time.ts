// "2:19", "2:19.5", "139", "1:02:03" -> seconds. null when it cannot be read.
export function parseTime(s: string): number | null {
  const t = s.trim().replace(",", ".");
  if (!t) return null;
  if (!/^\d+(\.\d+)?$|^\d+:\d{1,2}(\.\d+)?$|^\d+:\d{1,2}:\d{1,2}(\.\d+)?$/.test(t)) return null;
  return t.split(":").reduce((acc, part) => acc * 60 + parseFloat(part), 0);
}
// 139.5 -> "2:19.5"; whole seconds drop the decimal.
export function fmt(sec: number, tenths = true): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const r = Math.round(sec * 10) / 10;
  const m = Math.floor(r / 60);
  const s = r - m * 60;
  const whole = Math.floor(s);
  const dec = Math.round((s - whole) * 10);
  const base = `${m}:${String(whole).padStart(2, "0")}`;
  return tenths && dec ? `${base}.${dec}` : base;
}
// One way to show a length across the app: "3.7 s" under 10 s, "46 s" under a minute, else "2:19".
export function dur(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  if (sec < 10) { const t = Math.round(sec * 10) / 10; return `${t % 1 ? t.toFixed(1) : t} s`; }
  if (sec < 60) return `${Math.round(sec)} s`;
  return fmt(sec, false);
}
// A stretch of mix time: "0:34 to 1:20".
export const span = (a: number, b: number) => `${fmt(a, false)} to ${fmt(b, false)}`;
