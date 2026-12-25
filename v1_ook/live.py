"""Try v1 through real air.

With a microphone on this PC:
    python v1_ook/live.py run               play and record together, then score

With a phone as the microphone:
    python v1_ook/live.py play              start the phone recording, then run this
    python v1_ook/live.py check phone.wav   score the recording (WAV only)

The test pattern is 10 s of known bits, so the score can say what went wrong.
"""
import ctypes
import sys
import time
import winsound
from math import gcd
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from scipy.signal import correlate, resample_poly

import modem

BITS = np.random.default_rng(2024).integers(0, 2, 1_000, dtype=np.uint8)
HERE = Path(__file__).resolve().parent
PATTERN = HERE / "pattern.wav"
RECORDING = HERE / "recording.wav"
STEPS = 10           # start positions tried per bit
MIN_MATCH = 0.3      # chance matches stay well below this


def microphones():
    return ctypes.windll.winmm.waveInGetNumDevs()


def mci(command):
    winmm = ctypes.windll.winmm
    code = winmm.mciSendStringW(command, None, 0, None)
    if code:
        text = ctypes.create_unicode_buffer(256)
        winmm.mciGetErrorStringW(code, text, 256)
        raise SystemExit(f"Recording failed: {text.value}")


def play(wait=True):
    modem.write_wav(str(PATTERN), modem.modulate(BITS))
    winsound.PlaySound(str(PATTERN), winsound.SND_FILENAME | (0 if wait else winsound.SND_ASYNC))


def play_and_record():
    if not microphones():
        raise SystemExit("Windows sees no microphone. Plug one in, or use a phone:\n" + __doc__)
    mci("open new type waveaudio alias rec")
    try:
        mci(f"set rec bitspersample 16 channels 1 samplespersec {modem.RATE} "
            f"bytespersec {modem.RATE * 2} alignment 2")
        mci("record rec")
        time.sleep(0.5)
        play(wait=False)
        time.sleep(len(BITS) / modem.BIT_RATE + 1.5)
        mci("stop rec")
        mci(f'save rec "{RECORDING}"')
    finally:
        mci("close rec")


def load(path):
    """Any PCM/float WAV -> mono at the modem's sample rate, full scale 1.0."""
    try:
        rate, x = wavfile.read(path)
    except ValueError as e:
        raise SystemExit(f"Can't read {path} as a WAV file ({e}). Convert it to WAV first.")
    if x.dtype == np.uint8:
        x = (x.astype(float) - 128) / 128
    elif np.issubdtype(x.dtype, np.integer):
        x = x / -float(np.iinfo(x.dtype).min)
    if x.ndim == 2:
        x = x.mean(axis=1)
    g = gcd(rate, modem.RATE)
    return resample_poly(x, modem.RATE // g, rate // g) if rate != modem.RATE else x


def find_start(audio):
    """Best match of the known bits against the tone level: (sample, match 0-1)."""
    hop = modem.RATE // modem.BIT_RATE // STEPS
    pattern = BITS - BITS.mean()
    best = (0, -1.0)
    for step in range(STEPS):
        levels = modem.tone_levels(audio[step * hop:])
        if len(levels) < len(BITS):
            continue
        ones = np.ones(len(BITS))
        total = correlate(levels, ones, "valid")
        spread = correlate(levels**2, ones, "valid") - total**2 / len(BITS)
        match = correlate(levels, pattern, "valid") / np.sqrt(
            np.maximum(spread, 1e-12) * np.sum(pattern**2))
        i = int(np.argmax(match))
        if match[i] > best[1]:
            best = ((i * STEPS + step) * hop, float(match[i]))
    return best


def score(audio):
    need = len(BITS) * modem.RATE // modem.BIT_RATE
    print(f"Recording: {len(audio) / modem.RATE:.1f} s, peak {np.max(np.abs(audio)):.0%} of full scale")
    if len(audio) < need:
        raise SystemExit("Too short: the pattern alone lasts 10 s.")

    def show(label, bits):
        print(f"  {label:<36} {np.mean(bits != BITS):6.1%} of bits wrong")

    show("v1 as it is", modem.demodulate(audio)[:len(BITS)])
    start, match = find_start(audio)
    if match < MIN_MATCH:
        raise SystemExit(f"Pattern not found (best match {match:.2f}). Try louder or closer.")
    levels = modem.tone_levels(audio[start:start + need])
    ones, zeros = np.median(levels[BITS == 1]), np.median(levels[BITS == 0])
    show("+ start supplied", (levels > modem.THRESHOLD).astype(np.uint8))
    show("+ start and volume supplied", (levels > (ones + zeros) / 2).astype(np.uint8))
    print(f"Pattern starts at {start / modem.RATE:.3f} s (match {match:.2f})")
    print(f"Tone level: 1s {ones:.4f}, 0s {zeros:.4f}; v1 expects 1s above {modem.THRESHOLD}")
    after_one = levels[1:][(BITS[1:] == 0) & (BITS[:-1] == 1)]
    after_zero = levels[1:][(BITS[1:] == 0) & (BITS[:-1] == 0)]
    print(f"Level of a 0 after a 1: {np.median(after_one):.4f}, after a 0: "
          f"{np.median(after_zero):.4f} (a gap means ringing or echo)")


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["run"]:
            play_and_record()
            score(load(RECORDING))
        case ["play"]:
            play()
        case ["check", path]:
            score(load(path))
        case _:
            raise SystemExit(__doc__)
