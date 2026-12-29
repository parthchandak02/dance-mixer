# Mixer

Make dance mixes in the browser. Add songs, pick parts by time ("0:07 to 0:32"), place them on tracks, blend, fade and
trim, then download an MP3 or share a listen link. Connect Claude and it can build and revise whole mixes from a sentence.

You run your own copy, with your own password and your own songs.

| Part | What it does | Needed? |
| --- | --- | --- |
| **Editor** (`server/`, `src/`) | Mixes, uploads, sign-in, sharing. Node, no server dependencies. | Yes |
| **Library** (`library/`) | Every song once, with tempo, key and cover. Claude's mixes and the Claude connector. Python. | Optional |
| **[OpenMixing](https://github.com/CouraLabs/OpenMixing)** | Finds tempo and key, splits songs into parts, renders Claude's mixes. A separate GPL program. | Optional, for the library |

## 1. Run the editor

You need [Node](https://nodejs.org) 22 or newer and [FFmpeg](https://ffmpeg.org) on your PATH.

```bash
git clone https://github.com/parthchandak02/dance-mixer.git && cd dance-mixer
npm ci
npm run build
npm start
```

Open http://127.0.0.1:8811. With no password set, Mixer only answers the computer it runs on.

## 2. Add the song library

You need [uv](https://docs.astral.sh/uv/) and Python 3.11 or newer.

```bash
cd library && uv sync && cd ..
npm start
```

`npm start` runs the library too once `library/.venv` exists. You can now add songs on the Songs page.

## 3. Add OpenMixing

This is what fills in tempo and key, and what renders the mixes Claude makes. Install it in its own folder, outside this one:

```bash
git clone https://github.com/CouraLabs/OpenMixing.git ../OpenMixing
git -C ../OpenMixing checkout a3758933bd814c2d656dd066c0a6dfe67a8b3485   # the version Mixer was built with
uv venv ../OpenMixing/.venv
uv pip install --python ../OpenMixing/.venv/bin/python "../OpenMixing[stems]"
```

`[stems]` splits songs into vocals, drums, bass and the rest. It downloads PyTorch, which is several gigabytes. Leave it
out if you don't need that.

Then copy the settings file and put the **full path** to that Python in `MIXER_OPENMIXING_PY`:

```bash
cp .env.example .env
```

## 4. Put it online

Do this to use Mixer from your phone, or to connect Claude.

1. In `.env`, set `MIXER_PASSWORD` to a long password and `MIXER_BASE_URL` to the address people will open, such as
   `https://mixer.example.com`.
2. Send that address to `http://127.0.0.1:8811` over HTTPS, with a
   [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/),
   [Caddy](https://caddyserver.com) or anything similar. Only the editor's port needs to be reachable.
3. Restart. `deploy/mixer.service` is a systemd example.

Your proxy must add the visitor's address to the end of `X-Forwarded-For`, which both of those do by default. Mixer uses
it to slow down password guessing.

What people can reach without the password: the listen links you share (`/s/...`), the sign-in page, and the addresses
Claude needs to connect, which have their own sign-in. Changing the password signs everyone out, Claude included.
`/logout` signs out one browser.

## 5. Connect Claude

You need steps 2 to 4. In Claude, open Settings, then Connectors, add a custom connector, and enter
`https://mixer.example.com/mcp`. Claude sends you to your Mixer to sign in and press Allow.

Then ask for what you want: "Make a 6 minute mix from these four songs, build the energy, drop on the last chorus."
Every change is a new version, so nothing is overwritten.

## Songs from links

Install [yt-dlp](https://github.com/yt-dlp/yt-dlp) to paste links from SoundCloud, Instagram and other sites. Keep it up
to date, because sites change often. YouTube blocks many servers; upload the file instead.

Song names and Spotify links also need [spotDL](https://github.com/spotDL/spotify-downloader) and a `youtube-cookies.txt`
in the data folder. That file is a signed-in session, so use a spare account and never share it.

Only add music you have the right to use, and follow the terms of the sites you take it from.

## Where things are kept

Everything is in `data/`, which git ignores. Back up that folder.

- `mixes/`, `trash/`: one JSON file per mix, and removed mixes
- `sounds/`: the songs used in mixes
- `shares/`: the MP3 behind each listen link
- `library/`: the song library, Claude's mixes and renders
- `session.key`, `library/secret.key`: made on first start; keep them private

## Working on it

```bash
npm run dev                            # hot reload; needs `npm start` running, with no password set
npm test                               # sign-in and the pass-through to the library
cd library && uv run pytest            # the library; set TEST_SONG=/path/to/song.mp3 to test OpenMixing too
```

The browser plays and renders a mix with the same Web Audio code, so the download is what you heard.
[docs/DESIGN.md](docs/DESIGN.md) says how it should look and behave.

## Licence

MIT, see [LICENSE](LICENSE). Other people's software keeps its own licence:
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
