# Acoustic modem log

Start simple, measure what breaks, fix the biggest problem, repeat.

## v1: on-off keying (`v1_ook/`)

A 1 kHz tone means 1, silence means 0, 100 bits per second. The receiver
measures the tone in each 10 ms window and compares it with a fixed threshold.

These results are simulated (`v1_ook/results.txt`); the live run is below.
BER = share of bits wrong; 50% is guessing.

| Problem | Measured | Why |
|---|---|---|
| Unknown start | 4.9 ms early: 0%. 5.1 ms: 50% | No way to find the first bit |
| Unknown volume | x0.51: 0%. x0.49: 50% | Threshold is fixed at half the sent volume |
| Echo | 26% at 0.3 s echo | The tone rings on into the bits after it |
| Clock mismatch | 80 s message: 0% at 50 ppm, 19% at 100 ppm | Bit windows slowly slide off the bits |
| White noise | 0% at -5 dB, 0.2% at -10 dB, 8% at -15 dB | Averaging over 10 ms rejects most of it |

Also: a wrong bit goes unnoticed, since nothing checks the message.

Echo is two problems. With an ideal threshold, 10-20 bps falls from about 6% to
0%, so those errors were volume. 100 bps still has 16%, which is smearing that
no threshold can fix.

Limits: echo is a synthetic decaying tail with as much energy as the direct
sound, over 10 random rooms, so small differences between echo rows mean little.
Noise is white and measured over 0-24 kHz; real rooms are not like that.

## v1 live, 2026-12-25 (`v1_ook/live.py`)

One 10 s run (1,000 bits), PC output to PC microphone. Placement not recorded.

| Receiver | Bits wrong |
|---|---|
| v1 as it is | 49.4% (it read every bit as 0) |
| + start supplied | 49.4% |
| + start and volume supplied | 0.0% |

- Volume: a 1 arrived at 0.0045; v1 needs 0.25, so about 55 times too quiet.
- Start: the pattern began 0.567 s into the recording.
- Margin: weakest 1 was 0.0035, strongest 0 was 0.0010.
- Mains hum (40-70 Hz) was about 72% of the recorded power, louder than the
  tone. The 1 kHz tone detector ignores it, but a start detector based on
  overall loudness would not.
- Echo was small: a 0 read 0.0005 after a 1 and 0.0004 after a 0.
- Clock mismatch was not tested: the same PC played and recorded.

## v2: opening pattern (`docs/modem.js`, tests in `v2_preamble/`)

Same tone and speed as v1. Each message now starts with 32 known bits and a
length byte. The receiver finds the pattern in the 1 kHz level and sets its
threshold from it. The web app in `docs/` runs this same file.

Simulated, 20 messages of 40 bytes per row, random start, 1% volume unless the
row says otherwise (`v2_preamble/results.txt`):

| Condition | Received intact |
|---|---|
| Volume from 100% down to 0.1% | 20/20 |
| Noise at -5 dB / -10 dB / -12 dB | 20 / 12 / 1 of 20 |
| Clock mismatch over 20 s, 200 ppm / 400 ppm | 20 / 0 of 20 |
| Echo 0.05 s / 0.1 s / 0.3 s / 0.6 s | 18 / 14 / 6 / 2 of 20 |
| Room noise from the live v1 run, at live volume / half / quarter | 20 / 16 / 1 of 20 |

- Start and volume are fixed. Echo is now the biggest problem.
- One wrong bit still spoils a message, and the receiver cannot tell. A wrong
  length byte loses or garbles the whole message.
- The echo model differs from v1's, so do not compare the two sets of rows.
- The threshold is set once, so a volume change mid-message would hurt.

The app was tested in one desktop browser with its output wired to its input:
0 of 344 bits wrong. Not yet tried on phones or through air.
