// Same idea as v1_ook/experiments.py, for the modem the web app uses.
// Every recording starts at a random moment and arrives at 1% volume unless
// stated: both broke v1 completely. Run: node v2_preamble/experiments.mjs
// or one section: node v2_preamble/experiments.mjs echo
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { AMPLITUDE, PREAMBLE, Receiver, modulate, toBits } from '../docs/modem.js';

const RATE = 48000, TRIALS = 20, BYTES = 40;
const LIVE = new URL('../v1_ook/recording.wav', import.meta.url);

function random(seed) {                 // mulberry32
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
const gauss = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

function addNoise(x, sigma, r) { return x.map(v => v + sigma * gauss(r)); }
const snrSigma = (gain, db) => gain * AMPLITUDE / Math.SQRT2 / 10 ** (db / 20);

function resample(x, ratio) {           // ratio: input samples per output sample
  return Float32Array.from({ length: Math.floor((x.length - 1) / ratio) }, (_, i) => {
    const p = i * ratio, k = Math.floor(p);
    return x[k] + (p - k) * (x[k + 1] - x[k]);
  });
}

// Echo only matters at 1 kHz, so filter through sparse random reflections.
function echo(x, rt60, r) {
  const taps = Array.from({ length: 200 }, () => {
    const t = r() * rt60;
    return [Math.round(t * RATE), gauss(r) * 10 ** (-3 * t / rt60)];
  });
  const norm = Math.sqrt(taps.reduce((s, [, g]) => s + g * g, 0));
  const out = Float32Array.from(x);     // tail energy equals the direct path
  for (const [d, g] of taps) for (let i = d; i < x.length; i++) out[i] += g / norm * x[i - d];
  return out;
}

function liveNoise() {                  // room noise after the v1 pattern ended
  const buf = readFileSync(LIVE);
  const data = buf.indexOf('data', 12, 'latin1') + 8;
  const pcm = new Int16Array(buf.buffer.slice(buf.byteOffset + data, buf.byteOffset + data + ((buf.length - data) & ~1)));
  return Float32Array.from(pcm.subarray(Math.round(10.8 * RATE)), v => v / 32768);
}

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

const chosen = process.argv[2];
if (chosen) {
  sections[chosen]();
} else {                                // each section in its own process, 4 at a time
  const names = Object.keys(sections), output = {};
  const exec = promisify(execFile), queue = [...names];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let name; (name = queue.shift());) {
      output[name] = (await exec(process.execPath, [fileURLToPath(import.meta.url), name])).stdout;
    }
  }));
  process.stdout.write(names.map(n => output[n]).join(''));
}
