#!/usr/bin/env python3
"""Make the built-in sound effects (synthesised, so there are no licence questions).
Writes assets/sfx/<id>.mp3 and assets/sfx/effects.json. Run: python3 scripts/make-sfx.py"""
import json, os, subprocess, tempfile, wave
import numpy as np

SR = 44100
OUT = os.path.join(os.path.dirname(__file__), "..", "assets", "sfx")
rng = np.random.default_rng(7)


def t(sec):
    return np.arange(int(sec * SR)) / SR


def noise(sec):
    return rng.standard_normal(int(sec * SR))


def onepole_lp(x, fc):
    """Low-pass with a cutoff that can change over time (fc: number or array)."""
    fc = np.broadcast_to(np.asarray(fc, float), x.shape)
    a = np.exp(-2 * np.pi * fc / SR)
    y = np.empty_like(x)
    acc = 0.0
    for i in range(len(x)):
        acc = (1 - a[i]) * x[i] + a[i] * acc
        y[i] = acc
    return y


def bandpass(x, fc, q=2.0):
    """State-variable band-pass, cutoff can sweep."""
    fc = np.broadcast_to(np.asarray(fc, float), x.shape)
    f = 2 * np.sin(np.pi * np.minimum(fc, SR / 6) / SR)
    damp = 1 / q
    low = band = 0.0
    y = np.empty_like(x)
    for i in range(len(x)):
        high = x[i] - low - damp * band
        band += f[i] * high
        low += f[i] * band
        y[i] = band
    return y


def hp(x, fc):
    return x - onepole_lp(x, fc)


def env_exp(sec, decay):
    return np.exp(-t(sec) / decay)


def norm(x, peak=0.89):
    m = np.max(np.abs(x)) or 1
    return x / m * peak


def stereo(l, r=None):
    return np.stack([l, l if r is None else r], axis=1)


def fade(x, a=0.005, b=0.02):
    n = len(x)
    e = np.ones(n)
    na, nb = int(a * SR), int(b * SR)
    e[:na] = np.linspace(0, 1, na)
    e[n - nb:] = np.linspace(1, 0, nb)
    return x * (e[:, None] if x.ndim == 2 else e)


def whoosh():
    d = 1.3
    tt = t(d)
    shape = np.sin(np.pi * tt / d) ** 2
    fc = 300 + 3500 * shape
    x = bandpass(noise(d), fc, q=1.6) * shape
    pan = tt / d
    return stereo(x * (1 - 0.6 * pan), x * (0.4 + 0.6 * pan))


def riser():
    d = 4.0
    tt = t(d)
    p = tt / d
    nz = hp(noise(d), 200 + 7000 * p ** 2) * p ** 2
    f = 180 * (2 ** (3 * p))
    saw = 2 * ((np.cumsum(f) / SR) % 1) - 1
    saw = onepole_lp(saw, 800 + 6000 * p) * p ** 1.5 * 0.5
    x = nz + saw
    return stereo(x, np.roll(x, 300))


def downlifter():
    d = 2.6
    tt = t(d)
    p = tt / d
    e = (1 - p) ** 2
    x = onepole_lp(noise(d), 9000 * (1 - p) ** 2 + 150) * e
    f = 900 * (2 ** (-3 * p))
    x = x + np.sin(2 * np.pi * np.cumsum(f) / SR) * e * 0.4
    return stereo(x, np.roll(x, 200))


def boom():
    d = 2.2
    tt = t(d)
    f = 40 + 90 * np.exp(-tt / 0.08)
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * env_exp(d, 0.55)
    click = hp(noise(d), 1500) * env_exp(d, 0.012) * 0.6
    tail = onepole_lp(noise(d), 300) * env_exp(d, 0.5) * 2.0
    x = np.tanh(1.6 * (body + click + tail))
    return stereo(x)


def crash():
    d = 3.2
    tt = t(d)
    nz = hp(noise(d), 4500)
    metal = sum(np.sin(2 * np.pi * f * tt + rng.uniform(0, 6)) for f in [3127, 4219, 5411, 6703, 7919, 9277]) / 6
    x = (nz * 0.8 + metal * 0.5) * env_exp(d, 0.9)
    x = x + hp(noise(d), 1200) * env_exp(d, 0.05) * 0.8
    return stereo(x, np.roll(x, 400))


def snare(d=0.22, amp=1.0):
    tt = t(d)
    tone = np.sin(2 * np.pi * 185 * tt) * env_exp(d, 0.05) * 0.6
    nz = bandpass(noise(d), 3500, q=0.8) * env_exp(d, 0.07)
    return (tone + nz) * amp


def drum_roll():
    d = 2.8
    x = np.zeros(int(d * SR))
    pos, gap = 0.0, 0.16
    while pos < 2.2:
        hit = snare(0.18, 0.25 + 0.6 * pos / 2.2)
        i = int(pos * SR)
        x[i:i + len(hit)] += hit[: len(x) - i]
        pos += gap
        gap = max(0.045, gap * 0.9)
    big = snare(0.5, 1.4)
    crash_tail = hp(noise(0.6), 4000) * env_exp(0.6, 0.25) * 0.5
    i = int(2.25 * SR)
    x[i:i + len(big)] += big[: len(x) - i]
    x[i:i + len(crash_tail)] += crash_tail[: len(x) - i]
    return stereo(x, np.roll(x, 150))


def air_horn():
    def blast(d):
        tt = t(d)
        x = 0
        for f, det in [(466, 0), (587, 1.5), (698, -1.2), (233, 0.7)]:
            ph = (f + det) * tt
            x = x + (2 * (ph % 1) - 1)
        x = np.tanh(2.5 * x / 4)
        x = bandpass(x, 1400, q=0.9) * 2 + x * 0.3
        e = np.minimum(1, tt / 0.02) * np.minimum(1, (d - tt) / 0.04)
        return x * e
    parts = [blast(0.16), np.zeros(int(0.07 * SR)), blast(0.16), np.zeros(int(0.07 * SR)), blast(0.75)]
    x = np.concatenate(parts)
    return stereo(x)


def clap(d=0.25):
    x = np.zeros(int(d * SR))
    for k, off in enumerate([0, 0.011, 0.022, 0.035]):
        b = bandpass(noise(d), 1300, q=1.2) * env_exp(d, 0.01 if k < 3 else 0.08)
        i = int(off * SR)
        x[i:] += b[: len(x) - i]
    return x


def claps():
    beat = 60 / 120
    x = np.zeros(int(4 * beat * SR + 0.3 * SR))
    for k in range(4):
        c = clap()
        i = int(k * beat * SR)
        x[i:i + len(c)] += c
    return stereo(x, np.roll(x, 120))


def tape_stop():
    # A chord that slows to a stop, for the end of a part.
    d = 1.4
    tt = t(d)
    rate = np.clip(1 - tt / d, 0, 1) ** 1.6
    ph = np.cumsum(rate) / SR
    x = sum(np.sin(2 * np.pi * f * ph) for f in [220, 277, 330, 440]) / 4
    x = onepole_lp(x, 300 + 4000 * rate) * rate ** 0.5
    return stereo(x)


EFFECTS = [
    ("fxWhooshA", "Whoosh", whoosh),
    ("fxRiserAA", "Riser (build up)", riser),
    ("fxDownLftr", "Drop down", downlifter),
    ("fxBoomAAA", "Boom", boom),
    ("fxCrashAA", "Cymbal crash", crash),
    ("fxDrumRoll", "Drum roll", drum_roll),
    ("fxAirHorn", "Air horn", air_horn),
    ("fxClapsAA", "Four claps", claps),
    ("fxTapeStop", "Record stop", tape_stop),
]


def main():
    os.makedirs(OUT, exist_ok=True)
    meta = []
    for fid, name, fn in EFFECTS:
        x = fade(norm(fn()))
        pcm = (x * 32767).astype("<i2")
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
            path = f.name
        with wave.open(path, "wb") as w:
            w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())
        mp3 = os.path.join(OUT, f"{fid}.mp3")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", path, "-b:a", "192k", mp3], check=True)
        os.unlink(path)
        meta.append({"id": fid, "name": name, "length": round(len(x) / SR, 3)})
        print(fid, name, round(len(x) / SR, 2), "s")
    with open(os.path.join(OUT, "effects.json"), "w") as f:
        json.dump(meta, f, indent=1)


if __name__ == "__main__":
    main()
