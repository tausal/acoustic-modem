// v2 against v3 on identical messages and trouble. The outcome that matters most
// is "wrong": damaged text shown as if it were fine.
// Run: node v3_error_correction/experiments.mjs   (or add one section's name)
import { existsSync } from 'node:fs';
import { LIVE, RATE, addNoise, bang, echo, gauss, liveNoise, random, resample, runSections, snrSigma } from '../common/channel.mjs';
import * as v3 from '../docs/modem.js';
import { PARITY, protect, repair } from '../docs/reed-solomon.js';
import * as v2 from '../v2_preamble/modem.js';

const TRIALS = 40, BYTES = 40, GAIN = 0.01, TONE = GAIN * v3.AMPLITUDE;

function run(label, impair, { gain = GAIN, bytes = BYTES } = {}) {
  const cells = [v2, v3].map(modem => {
    let intact = 0, wrong = 0;
    for (let seed = 1; seed <= TRIALS; seed++) {
      const r = random(seed);
      const sent = Uint8Array.from({ length: bytes }, () => Math.floor(r() * 256));
      const frame = modem.modulate(sent, RATE), lead = Math.floor((0.2 + r()) * RATE);
      let x = new Float32Array(lead + frame.length + RATE);
      frame.forEach((v, i) => { x[lead + i] = v * gain; });
      x = impair(x, r, lead, frame.length);
      const got = [];
      new modem.Receiver(RATE, m => got.push(m.bytes)).push(x);
      const same = b => b.length === sent.length && b.every((v, i) => v === sent[i]);
      if (got.some(same)) intact++;
      if (got.some(b => !same(b))) wrong++;
    }
    return `intact ${String(intact).padStart(2)}  wrong ${String(wrong).padStart(2)}`;
  });
  console.log(`  ${label.padEnd(24)} v2: ${cells[0]}   v3: ${cells[1]}   of ${TRIALS}`);
}

await runSections({
  code() {
    const r = random(5), int = n => Math.floor(r() * n);
    let repaired = 0, accepted = 0;
    for (let t = 0; t < 4000; t++) {
      const data = Uint8Array.from({ length: 1 + int(255 - PARITY) }, () => int(256)), code = protect(data);
      const damage = count => {
        const out = Uint8Array.from(code), places = new Set();
        while (places.size < count) places.add(int(out.length));
        for (const p of places) out[p] ^= 1 + int(255);
        return repair(out);
      };
      const count = int(PARITY / 2 + 1), fixed = damage(count);
      repaired += Boolean(fixed) && fixed.fixed === count && fixed.data.every((v, i) => v === data[i]);
      accepted += damage(PARITY / 2 + 1) !== null;
    }
    console.log(`Repair code: ${repaired}/4000 fixed with 0-8 wrong bytes; ${accepted}/4000 wrongly accepted with 9 (before the checksum)`);
  },
  oneBang() {
    console.log('\nOne bang at a random moment, 100x louder than the tone; length is the time to fade by 60 dB');
    for (const s of [0.1, 0.3, 0.6, 1, 2]) {
      run(`${s} s`, (x, r, lead, n) => bang(x, lead + Math.floor(r() * n), s, 100 * TONE, r));
    }
  },
  manyBangs() {
    console.log('\nSeveral 0.3 s bangs');
    for (const count of [2, 3, 5]) {
      run(`${count} bangs`, (x, r, lead, n) => {
        for (let i = 0; i < count; i++) x = bang(x, lead + Math.floor(r() * n), 0.3, 100 * TONE, r);
        return x;
      });
    }
  },
  noise() {
    console.log('\nSteady noise (SNR, 0-24 kHz)');
    for (const db of [-5, -10, -12, -15]) run(`${db} dB`, (x, r) => addNoise(x, snrSigma(GAIN, db), r));
  },
  echo() {
    console.log('\nEcho (RT60)');
    for (const t of [0.05, 0.1, 0.3, 0.6]) run(`${t} s`, (x, r) => echo(x, t, r));
  },
  clock() {
    console.log('\nClock mismatch, 230-byte message (18-20 s)');
    for (const ppm of [0, 100, 200, 300]) run(`${ppm} ppm`, x => resample(x, 1 + ppm * 1e-6), { bytes: 230 });
  },
  room() {
    if (!existsSync(LIVE)) return;
    console.log('\nLooped room noise from the live v1 recording');
    const noise = liveNoise();
    for (const f of [1, 0.5, 0.25]) {
      run(`x${f} of live volume`, x => x.map((v, i) => v + noise[i % noise.length]), { gain: f * 0.0045 / v3.AMPLITUDE });
    }
  },
  nothing() {
    const r = random(99), made = { messages: 0, starts: 0, damaged: 0 };
    const listener = new v3.Receiver(RATE, () => made.messages++, () => made.starts++, () => made.damaged++);
    for (let s = 0; s < 300; s++) {
      let x = Float32Array.from({ length: RATE }, () => 0.0001 * gauss(r));
      if (s % 2) x = bang(x, 0, 0.6, 0.5, r);
      listener.push(x);
    }
    console.log(`\n5 minutes of bangs with nobody sending: ${made.starts} false starts, ${made.damaged} damage reports, ${made.messages} messages`);
  },
}, import.meta.url);
