"""v1: on-off keying. Tone = 1, silence = 0. Nothing else.

Deliberately missing: start detection, volume adaptation, clock tracking,
error detection/correction. The receiver assumes the audio starts exactly at
the first bit and that a "1" arrives at the volume it was sent.

    python modem.py send "hello" out.wav
    python modem.py recv out.wav
"""
import sys
import wave

import numpy as np

RATE = 48_000        # samples per second
FREQ = 1_000         # tone, Hz
BIT_RATE = 100       # bits per second
AMPLITUDE = 0.5      # full scale is 1.0
THRESHOLD = AMPLITUDE / 2


def modulate(bits, bit_rate=BIT_RATE):
    n = RATE // bit_rate
    gate = np.repeat(np.asarray(bits, dtype=float), n)
    t = np.arange(len(gate)) / RATE
    return AMPLITUDE * gate * np.sin(2 * np.pi * FREQ * t)


def tone_levels(audio, bit_rate=BIT_RATE):
    """Amplitude of the tone within each bit-long window."""
    n = RATE // bit_rate
    windows = audio[: len(audio) // n * n].reshape(-1, n)
    probe = np.exp(-2j * np.pi * FREQ * np.arange(n) / RATE)
    return 2 * np.abs(windows @ probe) / n


def demodulate(audio, bit_rate=BIT_RATE):
    return (tone_levels(audio, bit_rate) > THRESHOLD).astype(np.uint8)


def encode(data):
    return modulate(np.unpackbits(np.frombuffer(data, dtype=np.uint8)))


def decode(audio):
    return np.packbits(demodulate(audio)).tobytes()


def write_wav(path, audio):
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes((np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes())


def read_wav(path):
    with wave.open(path, "rb") as w:
        if (w.getnchannels(), w.getsampwidth(), w.getframerate()) != (1, 2, RATE):
            raise SystemExit(f"need a mono 16-bit {RATE} Hz WAV")
        return np.frombuffer(w.readframes(w.getnframes()), dtype="<i2") / 32767


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "send":
        write_wav(sys.argv[3], encode(sys.argv[2].encode()))
    elif len(sys.argv) == 3 and sys.argv[1] == "recv":
        print(decode(read_wav(sys.argv[2])).decode("utf-8", errors="replace"))
    else:
        raise SystemExit(__doc__)
