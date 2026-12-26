// Same idea as v1_ook/experiments.py, for v2 (./modem.js).
// Every recording starts at a random moment and arrives at 1% volume unless
// stated: both broke v1 completely. Run: node v2_preamble/experiments.mjs
// or one section: node v2_preamble/experiments.mjs echo
import { existsSync } from 'node:fs';
import { LIVE, RATE, addNoise, echo, gauss, liveNoise, random, resample, runSections, snrSigma } from '../common/channel.mjs';
import { AMPLITUDE, PREAMBLE, Receiver, modulate, toBits } from './modem.js';

const TRIALS = 20, BYTES = 40;

function run(label, impair, { gain = 0.01, rate = RATE, bytes = BYTES } = {}) {
  let found = 0, intact = 0, wrong = 0, total = 0;
  for (let seed = 1; seed <= TRIALS; seed++) {
    const r = random(seed);
    const sent = Uint8Array.from({ length: bytes }, () => Math.floor(r() * 256));
    const frame = modulate(sent, RATE), lead = Math.floor((0.2 + r()) * RATE);
    let x = new Float32Array(lead + frame.length + RATE);
    frame.forEach((v, i) => { x[lead + i] = v * gain; });
    x = impair(x, r);
    // Accept only a message whose start is right, so false starts count as misses.
    const got = [];
    new Receiver(rate, m => got.push(m)).push(x);
    const m = got.find(g => Math.abs(g.startSeconds - lead / RATE) < 0.02);
    if (!m) continue;
    found++;
    const a = toBits(sent), b = toBits(m.bytes);
    const errors = a.reduce((s, bit, i) => s + (bit !== b[i]), 0);
    wrong += errors; total += a.length;
    intact += errors === 0 && a.length === b.length;
  }
  console.log(`  ${label.padEnd(26)} received ${String(found).padStart(2)}/${TRIALS}  intact ${String(intact).padStart(2)}/${TRIALS}  bits wrong ${total ? (100 * wrong / total).toFixed(2) + '%' : '-'}`);
}

const sections = {
  preamble() {
    let side = 0;
    for (let shift = -31; shift <= 31; shift++) {
      if (!shift) continue;
      const n = 32, x = PREAMBLE.map((_, i) => PREAMBLE[i + shift] ?? 0);
      const mx = x.reduce((a, b) => a + b) / n, my = PREAMBLE.reduce((a, b) => a + b) / n;
      const c = (p, mp, q, mq) => p.reduce((s, v, i) => s + (v - mp) * (q[i] - mq), 0);
      const d = Math.sqrt(c(x, mx, x, mx) * c(PREAMBLE, my, PREAMBLE, my));
      if (d) side = Math.max(side, c(x, mx, PREAMBLE, my) / d);
    }
    console.log(`Preamble: best match at a wrong position ${side.toFixed(2)} (needs 0.75)`);
  },
  volume() {
    console.log('\nVolume, no noise');
    for (const gain of [1, 0.1, 0.01, 0.001]) run(`x${gain}`, x => x, { gain });
  },
  noise() {
    console.log('\nNoise (SNR, 0-24 kHz)');
    for (const db of [0, -5, -10, -12, -15]) run(`${db} dB`, (x, r) => addNoise(x, snrSigma(0.01, db), r));
  },
  clock() {
    console.log('\nClock mismatch, 255-byte message (20 s)');
    for (const ppm of [0, 50, 100, 200, 400]) run(`${ppm} ppm`, x => resample(x, 1 + ppm * 1e-6), { bytes: 255 });
  },
  rate() {
    console.log('\nReceiver runs at 44.1 kHz');
    run('44.1 kHz', x => resample(x, RATE / 44100), { rate: 44100 });
  },
  echo() {
    console.log('\nEcho (RT60)');
    for (const t of [0.05, 0.1, 0.3, 0.6]) run(`${t} s`, (x, r) => echo(x, t, r));
  },
  room() {
    if (existsSync(LIVE)) {
      console.log('\nLooped room noise from the live v1 recording, at the live volume and below');
      const noise = liveNoise();
      for (const f of [1, 0.5, 0.25, 0.1]) {
        run(`x${f} of live volume`, x => x.map((v, i) => v + noise[i % noise.length]), { gain: f * 0.0045 / AMPLITUDE });
      }
    }
  },
  falseStarts() {
    const r = random(99);
    let starts = 0;
    const listener = new Receiver(RATE, () => {}, () => starts++);
    for (let s = 0; s < 600; s++) listener.push(Float32Array.from({ length: RATE }, () => 0.01 * gauss(r)));
    console.log(`\nFalse starts in 10 minutes of pure white noise: ${starts}`);
  },
};

await runSections(sections, import.meta.url);
