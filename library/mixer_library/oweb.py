"""The two web helpers oauth.py uses: who is signed in, and the consent page."""
from html import escape

from fastapi import Request
from fastapi.responses import HTMLResponse


def signed_in(request: Request) -> bool:
    # The editor server asks for the password before it passes /oauth/authorize here, and guard.py lets nothing else in.
    return True


def page(name: str, error: str | None = None, rid: str = "", who: str = "") -> HTMLResponse:
    if error:
        body = f'<p class="bad" role="alert">{escape(error)}</p>'
    else:
        body = (f'<p><b>{escape(who)}</b> wants to use your Mixer.</p>'
                '<p class="muted">It can see your songs and mixes, build and revise mixes, and render them. '
                'Every change is a new version you can go back from.</p>'
                f'<form method="post" action="/oauth/authorize"><input type="hidden" name="rid" value="{escape(rid)}">'
                '<div class="row"><button class="btn btn-main" name="decision" value="allow">Allow</button>'
                '<button class="btn btn-line" name="decision" value="deny">Deny</button></div></form>')
    return HTMLResponse(f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex"><title>Allow access · Mixer</title><link rel="stylesheet" href="/oauth/consent.css"></head><body><main class="consent"><h1>Mixer</h1>{body}</main></body></html>""")
