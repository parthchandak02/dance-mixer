// Who may use Mixer.
//
// With MIXER_PASSWORD set, people sign in at /login and keep a signed cookie. Without it, only this computer gets in:
// a direct request to a loopback name, never one that came through a proxy or tunnel. So a server put on the internet
// before a password is chosen stays closed.
import crypto from "node:crypto";
import fs from "node:fs";

const COOKIE = "mixer_session";
const DAYS = 30;
const PROXY_HEADERS = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "via",
  "cf-connecting-ip", "cf-ray", "true-client-ip"];
const LOCAL_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const WINDOW = 10 * 60e3, PER_ADDRESS = 10, EVERYONE = 100;   // wrong passwords allowed in 10 minutes

const hmac = (key, text) => crypto.createHmac("sha256", key).update(text).digest("hex");
export function same(a, b) {   // constant time, whatever the lengths
  const h = s => crypto.createHash("sha256").update(String(s)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}
export const isLoopback = ip => /^(::ffff:)?127\./.test(ip || "") || ip === "::1";
// The key the library server asks for (library/mixer_library/guard.py makes the same one).
export const libraryKey = password => hmac(password, "mixer-library");

// Only a path on this site: "//host", "/\host" and full addresses go home instead.
export function localPath(next) {
  const s = String(next || "");
  if (!/^\/(?![/\\])[^\\\x00-\x1f\x7f]*$/.test(s)) return "/";
  try { return new URL(s, "http://x").origin === "http://x" ? s : "/"; } catch { return "/"; }
}

const hostName = value => { try { return new URL(`http://${value}`).hostname; } catch { return ""; } };

export function createAuth({ password = "", secretFile, secure = false, baseUrl = "" }) {
  let secret;
  try { secret = fs.readFileSync(secretFile, "utf8"); } catch {
    secret = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(secretFile, secret, { mode: 0o600 });
  }
  const key = hmac(secret, password);   // a new password ends every session
  const origin = baseUrl ? new URL(baseUrl).origin : "";
  const wrong = new Map();   // address -> times of wrong passwords
  const recent = who => (wrong.get(who) || []).filter(t => Date.now() - t < WINDOW);

  // The nearest proxy adds the visitor's address at the end of x-forwarded-for; anything before it is their own claim.
  const clientIp = req => String(req.headers["x-forwarded-for"] || "").split(",").pop().trim() || req.socket.remoteAddress || "?";
  const cookie = req => (String(req.headers.cookie || "").split(/;\s*/).find(c => c.startsWith(`${COOKIE}=`)) || "").slice(COOKIE.length + 1);
  const setCookie = (value, age) => `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? "; Secure" : ""}`;

  function direct(req) {
    return isLoopback(req.socket.remoteAddress) && !PROXY_HEADERS.some(h => h in req.headers) && LOCAL_NAMES.has(hostName(req.headers.host));
  }
  function signedIn(req) {
    if (!password) return direct(req);
    const [until, mark] = cookie(req).split(".");
    return Number(until) > Date.now() && same(mark, hmac(key, until));
  }
  // A page on another site must not be able to make changes with this browser's sign-in.
  function sameSite(req) {
    const from = req.headers.origin;
    if (["GET", "HEAD"].includes(req.method) || !from) return true;
    if (from === origin) return true;
    try {
      const u = new URL(from);
      return u.host === req.headers.host || (!password && LOCAL_NAMES.has(u.hostname));
    } catch { return false; }
  }
  // Returns the cookie to set, or the reason it was refused.
  function signIn(req, tried) {
    const ip = clientIp(req);
    for (const who of wrong.keys()) if (!recent(who).length) wrong.delete(who);
    if (recent(ip).length >= PER_ADDRESS || recent("*").length >= EVERYONE) return { status: 429, error: "Too many tries. Wait 10 minutes." };
    if (!password || !same(tried, password)) {
      for (const who of [ip, "*"]) wrong.set(who, [...recent(who), Date.now()]);
      return { status: 401, error: "That password isn't right." };
    }
    const until = Date.now() + DAYS * 86400e3;
    return { cookie: setCookie(`${until}.${hmac(key, String(until))}`, DAYS * 86400) };
  }
  return { on: !!password, direct, signedIn, sameSite, signIn, clientIp, signOut: () => setCookie("", 0) };
}

const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export function loginPage(next, error = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark"><title>Sign in to Mixer</title><link rel="icon" href="/favicon.svg">
<style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#15171a;--muted:#555b64;--line:#8a919c;--accent:#c23f0c;--on:#fff;--bad:#b3261e}
@media(prefers-color-scheme:dark){:root{--bg:#101215;--card:#181b20;--ink:#eef1f5;--muted:#a8b0bb;--line:#6b7380;--accent:#ff7a3d;--on:#1d0d03;--bad:#ff8a80}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:24px}
main{width:100%;max-width:380px;background:var(--card);border-radius:20px;padding:28px}
h1{font-size:24px;line-height:1.25;margin:0 0 20px}label{display:block;margin:0 0 6px;color:var(--muted)}
input{width:100%;min-height:48px;padding:0 14px;border:1px solid var(--line);border-radius:12px;background:var(--bg);color:var(--ink);font:inherit}
button{width:100%;min-height:48px;margin-top:16px;border:0;border-radius:999px;background:var(--accent);color:var(--on);font:inherit;font-weight:600;cursor:pointer}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}.bad{margin:12px 0 0;color:var(--bad)}
</style></head><body><main><h1>Mixer</h1>
<form method="post" action="/login"><input type="hidden" name="next" value="${esc(localPath(next))}">
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
${error ? `<p class="bad" role="alert">${esc(error)}</p>` : ""}<button>Sign in</button></form></main></body></html>`;
}
