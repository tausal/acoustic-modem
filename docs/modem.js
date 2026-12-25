// v2: v1's on-off keying plus a known opening pattern (preamble).
//
// Frame: PREAMBLE (32 bits) | length in bytes (8 bits) | message bytes
//
// The receiver slides the preamble over the 1 kHz tone level. The best match
// gives the start; the levels of its known 1s and 0s give the threshold.
// Still missing: clock tracking, echo handling, error detection/correction.

export const FREQ = 1000;
export const BIT_RATE = 100;
export const AMPLITUDE = 0.5;
export const MAX_BYTES = 255;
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

export function modulate(bytes, rate) {
  if (!bytes.length || bytes.length > MAX_BYTES) throw new RangeError(`Message must be 1-${MAX_BYTES} bytes`);
  const bits = [...PREAMBLE, ...toBits([bytes.length]), ...toBits(bytes)];
  const audio = new Float32Array(Math.round(bits.length * rate / BIT_RATE));
  for (let i = 0; i < audio.length; i++) {
    const bit = bits[Math.min(bits.length - 1, Math.floor(i * BIT_RATE / rate))];
    audio[i] = bit * AMPLITUDE * Math.sin(2 * Math.PI * FREQ * i / rate);
  }
  return audio;
}

export class Receiver {
  // onMessage gets {bytes, match, one, zero, threshold, startSeconds}
  constructor(rate, onMessage, onStart = () => {}) {
    Object.assign(this, { rate, onMessage, onStart });
    this.sample = 0;
    this.re = this.im = 0;
    this.blocks = [];                   // last STEPS partial sums, 1 ms each
    this.levels = [];                   // levels[k]: tone level over the bit starting at step k
    this.best = null;
    this.frame = null;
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
    if (this.frame) this.#read(); else this.#search();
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
    this.frame = {
      ...this.best, one, zero, threshold: (one + zero) / 2,
      next: this.best.start + PREAMBLE.length * STEPS, bits: [], length: 0,
    };
    this.best = null;
    this.onStart(this.frame);
    this.#read();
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

  #read() {
    const f = this.frame;
    while (f.next < this.levels.length) {
      f.bits.push(this.levels[f.next] > f.threshold ? 1 : 0);
      f.next += STEPS;
      if (f.bits.length === 8) f.length = toBytes(f.bits)[0];
      if (f.bits.length < 8 || f.bits.length < 8 + 8 * f.length) continue;
      this.frame = null;
      if (f.length) {
        this.onMessage({
          bytes: toBytes(f.bits.slice(8)), match: f.match, one: f.one, zero: f.zero,
          threshold: f.threshold, startSeconds: f.start / STEP_RATE,
        });
      }
      return;
    }
  }
}
