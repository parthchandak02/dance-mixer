// Pass a request on to the library server and stream the answer back.
import http from "node:http";

const HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);
const NOT_FORWARDED = /^(x-mixer-key|forwarded|x-forwarded-.*|x-real-ip|via|cf-.*|true-client-ip|host)$/;

export function proxy(req, res, target, path, extra, onError) {
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && !NOT_FORWARDED.test(k)) headers[k] = v;
  if (headers.cookie) headers.cookie = headers.cookie.split(/;\s*/).filter(c => !c.startsWith("mixer_session=")).join("; ");
  if (!headers.cookie) delete headers.cookie;
  const url = new URL(target);
  const up = http.request({ hostname: url.hostname.replace(/^\[|\]$/g, ""), port: url.port || 80, method: req.method, path,
    headers: { ...headers, ...extra, host: url.host } }, r => {
    const back = {};
    for (const [k, v] of Object.entries(r.headers)) if (!HOP.has(k)) back[k] = v;
    res.writeHead(r.statusCode, back);
    r.pipe(res);
    r.on("error", () => res.destroy());
  });
  up.on("error", e => { if (res.headersSent) res.destroy(); else onError(e); });
  res.on("close", () => { if (!res.writableFinished) up.destroy(); });
  req.on("error", () => up.destroy());
  req.pipe(up);
}
