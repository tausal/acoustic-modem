"""Break v1 one impairment at a time and print the bit error rate (BER).

BER 0% is perfect; 50% is as bad as guessing.
"""
from concurrent.futures import ThreadPoolExecutor

import numpy as np

import modem

SECONDS = 20     # audio per trial, so slow bit rates don't make huge signals
TRIALS = 10
WORKERS = 3      # rows measured at once; kept low to limit memory use


def ber(impair, bit_rate=modem.BIT_RATE, seconds=SECONDS, ideal_threshold=False):
    """ideal_threshold picks the best threshold per trial by peeking at the sent
    bits. Not a real receiver: it shows what no threshold could ever fix."""
    bits = bit_rate * seconds
    errors = 0
    for seed in range(TRIALS):
        rng = np.random.default_rng(seed)
        sent = rng.integers(0, 2, bits, dtype=np.uint8)
        audio = impair(modem.modulate(sent, bit_rate), rng)
        if ideal_threshold:
            errors += fewest_errors(modem.tone_levels(audio, bit_rate), sent)
            continue
        got = modem.demodulate(audio, bit_rate)
        got = np.pad(got, (0, max(0, bits - len(got))))[:bits]
        errors += np.sum(sent != got)
    return errors / (bits * TRIALS)


def fewest_errors(levels, sent):
    bits = sent[np.argsort(levels)].astype(int)
    ones_below = np.concatenate([[0], np.cumsum(bits)])
    zeros_above = np.sum(bits == 0) - np.concatenate([[0], np.cumsum(1 - bits)])
    return np.min(ones_below + zeros_above)


def noise(snr_db):
    # SNR = power of a "1" tone / white-noise power over the full 0-24 kHz band
    sigma = np.sqrt(modem.AMPLITUDE**2 / 2 / 10 ** (snr_db / 10))
    return lambda x, rng: x + rng.normal(0, sigma, len(x))


def volume(gain):
    return lambda x, rng: x * gain


def late_start(ms):
    return lambda x, rng: np.concatenate([np.zeros(round(ms * modem.RATE / 1000)), x])


def drift(ppm):
    return lambda x, rng: np.interp(
        np.arange(len(x)) * (1 + ppm * 1e-6), np.arange(len(x)), x)


def echo(rt60, reverb_energy=1.0):
    """Direct path plus a synthetic decaying-noise room tail.

    reverb_energy is tail energy relative to the direct path.
    """
    def apply(x, rng):
        n = int(rt60 * modem.RATE)
        tail = rng.normal(size=n) * 10 ** (-3 * np.arange(n) / n)
        tail *= np.sqrt(reverb_energy / np.sum(tail**2))
        tail[0] += 1
        size = 2 ** int(np.ceil(np.log2(len(x) + n)))  # fast FFT length
        return np.fft.irfft(np.fft.rfft(x, size) * np.fft.rfft(tail, size), size)[:len(x)]
    return apply


def table(title, impairments, **options):
    """impairments: list of (label, impair, bit_rate)."""
    print(f"\n{title}", flush=True)
    with ThreadPoolExecutor(WORKERS) as pool:
        values = pool.map(lambda row: ber(row[1], row[2], **options), impairments)
        for (label, _, _), value in zip(impairments, values):
            print(f"  {label:>12}  BER {value:7.2%}", flush=True)


def clean(x, rng):
    return x


def quiet_and_noisy(gain):
    return lambda x, rng: noise(0)(x * gain, rng)


if __name__ == "__main__":
    B = modem.BIT_RATE
    table("Clean", [("-", clean, B)])
    table("Noise (SNR)", [(f"{s} dB", noise(s), B) for s in (0, -5, -10, -15, -20)])
    table("Volume (gain)", [(f"x{g}", volume(g), B) for g in (2, 1, 0.6, 0.51, 0.49, 0.1)])
    table("Quiet, plus noise at 0 dB of full volume",
          [(f"x{g}", quiet_and_noisy(g), B) for g in (1, 0.6, 0.5, 0.4)])
    table("Recording starts early by",
          [(f"{m} ms", late_start(m), B) for m in (1, 4, 4.9, 5.1, 6, 10, 500)])
    table("Clock mismatch over an 80 s message",
          [(f"{p} ppm", drift(p), B) for p in (0, 20, 50, 100, 200)], seconds=80)
    table("Echo (RT60), 100 bps", [(f"{r} s", echo(r), B) for r in (0.1, 0.3, 0.6, 1.0)])
    table("Bit rate with 0.3 s echo",
          [(f"{b} bps", echo(0.3), b) for b in (10, 20, 50, 100, 200, 500)])
    table("Same, with an ideal threshold",
          [(f"{b} bps", echo(0.3), b) for b in (10, 20, 50, 100, 200, 500)],
          ideal_threshold=True)
    table("Bit rate, no echo", [(f"{b} bps", clean, b) for b in (100, 200, 500, 1000)])
