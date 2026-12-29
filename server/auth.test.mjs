// Sign-in, the public paths and the pass-through to the library, against a real editor server and a stand-in library.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { libraryKey, localPath } from "./auth.mjs";

const SERVER = fileURLToPath(new URL("./server.mjs", import.meta.url));
const stop = [];
after(() => { for (const f of stop) f(); });

const freePort = () => new Promise(done => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });

async function library() {   // answers with what it was sent
  const s = http.createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ url: req.url, method: req.method, headers: req.headers, body, tracks: [] }));
  });
  await new Promise(done => s.listen(0, "127.0.0.1", done));
  stop.push(() => { s.closeAllConnections(); s.close(); });
  return `http://127.0.0.1:${s.address().port}`;
}

async function start(env = {}) {
  const port = await freePort(), dir = fs.mkdtempSync(path.join(os.tmpdir(), "mixer-test-"));
  const child = spawn(process.execPath, [SERVER], { env: { PATH: process.env.PATH, PORT: port, DATA_DIR: dir, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  stop.push(() => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  await new Promise((done, bad) => { child.stdout.once("data", done); child.once("exit", code => bad(new Error(`server stopped: ${code}`))); });
  // node:http and not fetch, so a test can send any Host, Origin or Cookie header and an unnormalised path.
  return (url, { method = "GET", headers = {}, body } = {}) => new Promise((done, bad) => {
    const r = http.request({ port, host: "127.0.0.1", path: url, method, headers }, async res => {
      let text = ""; for await (const c of res) text += c;
      done({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) });
    });
    r.on("error", bad); r.end(body);
  });
}
const signIn = (ask, password, headers = {}, next = "/") => ask("/login", { method: "POST", body: new URLSearchParams({ password, next }).toString(),
  headers: { "content-type": "application/x-www-form-urlencoded", ...headers } });

test("without a password, only direct requests from this computer get in", async () => {
  const ask = await start();
  assert.equal((await ask("/api/health")).status, 200);
  assert.equal((await ask("/api/health", { headers: { host: "mixer.example.com" } })).status, 403);
  for (const h of ["x-forwarded-for", "cf-connecting-ip", "forwarded", "via"]) assert.equal((await ask("/api/health", { headers: { [h]: "127.0.0.1" } })).status, 403, h);
  assert.equal((await ask("/api/mixes", { method: "POST", body: "{}", headers: { origin: "https://evil.example" } })).status, 403);
  assert.equal((await ask("/api/mixes", { method: "POST", body: "{}", headers: { origin: "http://localhost:5173" } })).status, 201);
  assert.equal((await ask("/v2/api/tracks")).status, 404);   // no library set up
});

test("it will not listen on the network without a password", async () => {
  await assert.rejects(start({ HOST: "0.0.0.0" }), /server stopped: 1/);
});

test("with a password, everything but shared mixes needs a sign-in", async () => {
  const ask = await start({ MIXER_PASSWORD: "secret", LIBRARY_URL: await library() });
  for (const u of ["/api/health", "/api/mixes", "/v2/api/tracks"]) assert.equal((await ask(u)).status, 401, u);
  const home = await ask("/m/abc123?play=1");
  assert.deepEqual([home.status, home.headers.location], [303, "/login?next=%2Fm%2Fabc123%3Fplay%3D1"]);
  assert.equal((await ask("/oauth/authorize?client_id=x")).headers.location, "/login?next=%2Foauth%2Fauthorize%3Fclient_id%3Dx");
  assert.equal((await ask("/s/abcdef12")).text, "This link no longer works.");

  assert.equal((await signIn(ask, "wrong")).status, 401);
  assert.equal((await signIn(ask, "secret", { origin: "https://evil.example" })).status, 403);
  const ok = await signIn(ask, "secret", {}, "/library");
  assert.deepEqual([ok.status, ok.headers.location], [303, "/library"]);
  assert.match(ok.headers["set-cookie"][0], /HttpOnly; SameSite=Lax/);
  const cookie = ok.headers["set-cookie"][0].split(";")[0];
  assert.equal((await ask("/api/mixes", { headers: { cookie } })).status, 200);
  assert.equal((await ask("/api/mixes", { headers: { cookie: cookie.replace(/=\d/, "=9") } })).status, 401);   // a later end date
  assert.equal((await ask("/api/mixes", { method: "POST", body: "{}", headers: { cookie, origin: "https://evil.example" } })).status, 403);
  assert.equal((await signIn(ask, "secret", {}, "//evil.example")).headers.location, "/");
});

test("wrong passwords run out, for that address only", async () => {
  const ask = await start({ MIXER_PASSWORD: "secret" });
  for (let i = 0; i < 10; i++) assert.equal((await signIn(ask, "no", { "x-forwarded-for": `9.9.9.${i}, 1.2.3.4` })).status, 401);
  assert.equal((await signIn(ask, "secret", { "x-forwarded-for": "8.8.8.8, 1.2.3.4" })).status, 429);
  assert.equal((await signIn(ask, "secret", { "x-forwarded-for": "5.6.7.8" })).status, 303);
});

test("the library gets the key and the visitor's address, never the session or a forged header", async () => {
  const ask = await start({ MIXER_PASSWORD: "secret", LIBRARY_URL: await library() });
  const cookie = (await signIn(ask, "secret")).headers["set-cookie"][0].split(";")[0];
  const got = (await ask("/v2/api/links?x=1", { method: "POST", body: "hello", headers: { cookie: `${cookie}; mixer_consent=c`, "x-mixer-key": "forged",
    "cf-connecting-ip": "6.6.6.6", "x-forwarded-for": "6.6.6.6, 1.2.3.4" } })).json();
  assert.deepEqual([got.url, got.method, got.body], ["/v2/api/links?x=1", "POST", "hello"]);
  assert.equal(got.headers["x-mixer-key"], libraryKey("secret"));
  assert.equal(got.headers["x-forwarded-for"], "1.2.3.4");
  assert.equal(got.headers["cf-connecting-ip"], undefined);
  assert.equal(got.headers.cookie, "mixer_consent=c");
});

test("the connector's own paths are open, and only those", async () => {
  const ask = await start({ MIXER_PASSWORD: "secret", LIBRARY_URL: await library() });
  for (const u of ["/mcp", "/oauth/token", "/oauth/register", "/.well-known/oauth-protected-resource"]) assert.equal((await ask(u, { method: "POST", body: "{}" })).status, 200, u);
  for (const u of ["/oauth/token/../authorize", "/mcp/../v2/api/tracks", "/.well-known/%2e%2e/v2/api/tracks", "/oauth/other"]) assert.notEqual((await ask(u)).status, 200, u);
});

test("the key and local paths", () => {
  assert.ok(libraryKey("secret").startsWith("95e6c67116ea"));   // library/tests/test_guard.py checks the same value
  for (const bad of ["//evil.example", "/\\evil.example", "https://evil.example", "", "/a\nb", "javascript:x"]) assert.equal(localPath(bad), "/", bad);
  assert.equal(localPath("/oauth/authorize?a=1&b=//x"), "/oauth/authorize?a=1&b=//x");
});
