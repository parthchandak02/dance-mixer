# Third-party software

Mixer's own code is under the MIT licence (see `LICENSE`). It uses the software below, each under its own licence.

**In the built web app** (installed by npm, licence texts in `node_modules/<name>/LICENSE`):

- [React and React DOM](https://github.com/facebook/react): MIT
- [@breezystack/lamejs](https://www.npmjs.com/package/@breezystack/lamejs), the MP3 encoder: LGPL-3.0
- [soundtouchjs](https://www.npmjs.com/package/soundtouchjs), tempo changes: LGPL-2.1

Both LGPL libraries are used unchanged, and `npm run build` rebuilds the app with any version you put in their place.
If you hand out a built copy, include their licences too.

**Installed separately, never included here, and run as separate programs:**

- [OpenMixing](https://github.com/CouraLabs/OpenMixing), analysis and rendering: GPL-3.0-or-later
- [FFmpeg](https://ffmpeg.org), [yt-dlp](https://github.com/yt-dlp/yt-dlp) and [spotDL](https://github.com/spotDL/spotify-downloader)

The Python packages are listed in `library/pyproject.toml`. The sound effects in `assets/sfx` are made from scratch by
`scripts/make-sfx.py`.
