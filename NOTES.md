# Acoustic modem log

Start simple, measure what breaks, fix the biggest problem, repeat.

## v1: on-off keying (`v1_ook/`)

A 1 kHz tone means 1, silence means 0, 100 bits per second. The receiver
measures the tone in each 10 ms window and compares it with a fixed threshold.

All results are simulated (`v1_ook/results.txt`); not yet tried over the air.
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

## Next: v2

Send a known pattern first. The receiver uses it to find the start and to set
the threshold. Modulation stays the same, so any change is due to that fix.
Then echo.
