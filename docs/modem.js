// v3: v2 plus error repair and checking.
//
// Frame: PREAMBLE (32 bits) | length, message, checksum (2 bytes) | 16 repair bytes
//
// v2 trusted its length byte, so one wrong bit there lost the message. v3 never
// needs it early: after every byte it tries to repair what it has so far, and
// accepts only if the length and checksum both agree.
// Still missing: clock tracking, echo handling.

import { PARITY, protect, repair } from './reed-solomon.js?v=3';

export const FREQ = 1000;
export const BIT_RATE = 100;
export const AMPLITUDE = 0.5;
const EXTRA = 3 + PARITY;               // length, checksum, repair bytes
export const MAX_BYTES = 255 - EXTRA;
export const PREAMBLE = [...'10101110110001111100110100100000'].map(Number);
export const MIN_MATCH = 0.75;

const STEPS = 10;                       // level measurements per bit
export const STEP_RATE = BIT_RATE * STEPS;

export function toBits(bytes) {
  return [...bytes].flatMap(b => [7, 6, 5, 4, 3, 2, 1, 0].map(i => (b >> i) & 1));
}

function toBytes(bits) {
  const out = new Uint8Array(bits.length >> 3);
  bits.forEach((bit, i) => { out[i >> 3] |= bit << (7 - (i & 7)); });
  return out;
}

function checksum(bytes) {              // CRC-16/CCITT
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  return [crc >> 8, crc & 255];
}

export function encode(message) {
  const body = [message.length, ...message];
  return protect([...body, ...checksum(body)]);
}

function decode(received) {
  const result = repair(received);
  if (!result) return null;
  const { data, fixed } = result, body = data.subarray(0, -2), sum = checksum(body);
  if (body[0] !== body.length - 1 || sum[0] !== data.at(-2) || sum[1] !== data.at(-1)) return null;
  return { bytes: body.slice(1), fixed };
}

export const frameBits = bytes => PREAMBLE.length + 8 * (bytes + EXTRA);

export function modulate(bytes, rate) {
  if (!bytes.length || bytes.length > MAX_BYTES) throw new RangeError(`Message must be 1-${MAX_BYTES} bytes`);
  const bits = [...PREAMBLE, ...toBits(encode(bytes))];
  const audio = new Float32Array(Math.round(bits.length * rate / BIT_RATE));
  for (let i = 0; i < audio.length; i++) {
    const bit = bits[Math.min(bits.length - 1, Math.floor(i * BIT_RATE / rate))];
    audio[i] = bit * AMPLITUDE * Math.sin(2 * Math.PI * FREQ * i / rate);
  }
  return audio;
}

export class Receiver {
  // onMessage gets {bytes, fixed, match, one, zero, threshold, startSeconds}.
  // onDamaged gets the same without bytes and fixed, but with raw: the unrepaired
  // bytes. It fires when a message seems to have ended but can't be repaired.
  constructor(rate, onMessage, onStart = () => {}, onDamaged = () => {}) {
    Object.assign(this, { rate, onMessage, onStart, onDamaged });
    this.sample = 0;
    this.re = this.im = 0;
    this.blocks = [];                   // last STEPS partial sums, 1 ms each
    this.levels = [];                   // levels[k]: tone level over the bit starting at step k
    this.best = null;
    this.frames = [];                   // messages being read; a false start can't block a real one
  }

  push(audio) {
    const w = 2 * Math.PI * FREQ / this.rate;
    for (const x of audio) {
      this.re += x * Math.cos(w * this.sample);
      this.im -= x * Math.sin(w * this.sample);
      this.sample++;
      const step = this.levels.length + this.blocks.length + 1;
      if (this.sample >= Math.round(step * this.rate / STEP_RATE)) this.#endBlock();
    }
  }

  #endBlock() {
    this.blocks.push([this.re, this.im]);
    this.re = this.im = 0;
    if (this.blocks.length < STEPS) return;
    let re = 0, im = 0;
    for (const [r, i] of this.blocks) { re += r; im += i; }
    this.blocks.shift();
    this.levels.push(2 * Math.hypot(re, im) * BIT_RATE / this.rate);
    this.#search();
    this.frames = this.frames.filter(f => this.#read(f));
  }

  #search() {
    const start = this.levels.length - 1 - (PREAMBLE.length - 1) * STEPS;
    if (start < 0) return;
    const match = this.#match(start);
    if (match >= MIN_MATCH && match > (this.best?.match ?? 0)) this.best = { start, match };
    // Accept once a whole bit has passed without a better position.
    if (!this.best || start < this.best.start + STEPS) return;
    let one = 0, zero = 0, ones = 0;
    PREAMBLE.forEach((bit, i) => {
      const level = this.levels[this.best.start + i * STEPS];
      if (bit) { one += level; ones++; } else zero += level;
    });
    one /= ones;
    zero /= PREAMBLE.length - ones;
    const frame = {
      ...this.best, one, zero, threshold: (one + zero) / 2,
      next: this.best.start + PREAMBLE.length * STEPS, bits: [],
    };
    this.best = null;
    this.frames.push(frame);
    this.onStart(frame);
  }

  // Pearson correlation of the levels with the preamble: 1 is a perfect match
  // at any volume, 0 is unrelated.
  #match(start) {
    const n = PREAMBLE.length;
    let sx = 0, sxx = 0, sy = 0, sxy = 0;
    for (let i = 0; i < n; i++) {
      const x = this.levels[start + i * STEPS];
      sx += x; sxx += x * x;
      if (PREAMBLE[i]) { sy++; sxy += x; }
    }
    const spread = (n * sxx - sx * sx) * (n * sy - sy * sy);
    return spread > 1e-18 ? (n * sxy - sx * sy) / Math.sqrt(spread) : 0;
  }

  // Returns whether to keep reading this message.
  #read(f) {
    while (f.next < this.levels.length) {
      f.bits.push(this.levels[f.next] > f.threshold ? 1 : 0);
      f.next += STEPS;
      if (f.bits.length % 8) continue;
      const raw = toBytes(f.bits);
      if (raw.length <= EXTRA) continue;
      const info = {
        match: f.match, one: f.one, zero: f.zero, threshold: f.threshold, startSeconds: f.start / STEP_RATE,
      };
      const message = decode(raw);
      if (message) { this.onMessage({ ...message, ...info }); return false; }
      // The unrepaired length is only a hint, so report damage but keep trying.
      if (raw.length === raw[0] + EXTRA) this.onDamaged({ raw, ...info });
      if (raw.length === 255) return false;
    }
    return true;
  }
}
