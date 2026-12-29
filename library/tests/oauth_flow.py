"""Live check of the connector against a running server: register, approve, token, tools. usage: oauth_flow.py BASE
With a site password, put it in MIXER_PASSWORD; add --no-songs when the library is empty."""
import base64, hashlib, json, os, re, secrets, sys
import httpx
B = sys.argv[1].rstrip("/")
c = httpx.Client(base_url=B, follow_redirects=False, timeout=600)
redir = "http://127.0.0.1:33418/callback"
if os.environ.get("MIXER_PASSWORD"):   # the page that allows an app must ask for the password first
    r = c.get("/oauth/authorize", params={"client_id": "x"})
    assert r.status_code == 303 and r.headers["location"].startswith("/login?next="), (r.status_code, r.headers)
    assert c.post("/login", data={"password": os.environ["MIXER_PASSWORD"]}).status_code == 303
reg = c.post("/oauth/register", json={"client_name": "flow test", "redirect_uris": [redir], "token_endpoint_auth_method": "none",
                                      "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"]}).json()
cid = reg["client_id"]
ver = secrets.token_urlsafe(48); ch = base64.urlsafe_b64encode(hashlib.sha256(ver.encode()).digest()).rstrip(b"=").decode()
r = c.get("/oauth/authorize", params={"client_id": cid, "redirect_uri": redir, "response_type": "code", "state": "s1",
                                      "code_challenge": ch, "code_challenge_method": "S256", "resource": B + "/mcp"})
assert r.status_code == 200, (r.status_code, r.text[:300])
rid = re.search(r'name="rid" value="([^"]+)"', r.text).group(1)
# without the consent cookie the approval must be refused
bad = httpx.post(B + "/oauth/authorize", data={"rid": rid, "decision": "allow"}, cookies={k: v for k, v in c.cookies.items() if k != "mixer_consent"})
assert bad.status_code == 403 and "did not come from" in bad.text, (bad.status_code, bad.text[-300:])
r = c.get("/oauth/authorize", params={"client_id": cid, "redirect_uri": redir, "response_type": "code", "state": "s1",
                                      "code_challenge": ch, "code_challenge_method": "S256", "resource": B + "/mcp"})
rid = re.search(r'name="rid" value="([^"]+)"', r.text).group(1)
r = c.post("/oauth/authorize", data={"rid": rid, "decision": "allow"})
loc = r.headers["location"]; code = re.search(r"code=([^&]+)", loc).group(1)
tok = c.post("/oauth/token", data={"grant_type": "authorization_code", "code": code, "redirect_uri": redir, "client_id": cid,
                                   "code_verifier": ver, "resource": B + "/mcp"}).json()
assert "access_token" in tok, tok
# code reuse refused
again = c.post("/oauth/token", data={"grant_type": "authorization_code", "code": code, "redirect_uri": redir, "client_id": cid,
                                     "code_verifier": ver, "resource": B + "/mcp"})
assert again.status_code == 400, again.text
H = {"authorization": f"Bearer {tok['access_token']}", "accept": "application/json, text/event-stream", "content-type": "application/json"}
def rpc(method, params=None, i=[0]):
    i[0] += 1
    r = c.post("/mcp", headers=H, json={"jsonrpc": "2.0", "id": i[0], "method": method, "params": params or {}})
    assert r.status_code == 200, (r.status_code, r.text[:300])
    return r.json()["result"]
rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}})
tools = [t["name"] for t in rpc("tools/list")["tools"]]
print("tools:", tools)
def call(name, **args):
    res = rpc("tools/call", {"name": name, "arguments": args})
    return json.loads(res["content"][0]["text"])
songs = call("list_songs")["songs"]
print("songs:", [(s["title"], s["bpm"], s["camelot"]) for s in songs])
if "--no-songs" not in sys.argv:
    d = call("song_details", song_id=songs[0]["song_id"])
    print("details:", d["title"], len(d["analysis"]["sections"]), "sections", [s["label"] for s in d["analysis"]["sections"]][:8])
    mx = call("list_mixes")["mixes"]
    print("mixes:", [(m["name"], m["current_version"], m["view_url"]) for m in mx])
    g = call("get_mix", mix_id=mx[0]["id"], include_plan=True)
    print("get_mix:", g["current_version"], g["selected"]["status"], len(g["selected"]["transitions"] or []), "transitions")
    chk = call("check_plan", plan=g["selected"]["plan"])
    print("check_plan ok:", chk.get("ok"), chk.get("n_errors"))
print("bad song:", call("song_details", song_id="zzzz"))
# refresh works and rotates
ref = c.post("/oauth/token", data={"grant_type": "refresh_token", "refresh_token": tok["refresh_token"], "client_id": cid}).json()
assert "access_token" in ref and ref["refresh_token"] != tok["refresh_token"], ref
print("refresh ok; ALL PASSED")
