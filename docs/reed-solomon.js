// Reed-Solomon over bytes: PARITY extra bytes repair any PARITY / 2 wrong bytes,
// however many bits are wrong inside each. That suits bangs, which wreck a run
// of neighbouring bits.

export const PARITY = 16;

const EXP = new Uint8Array(510), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const div = (a, b) => (a ? EXP[LOG[a] + 255 - LOG[b]] : 0);

// Generator polynomial, highest power first: (x - a^0)(x - a^1)...
let GENERATOR = [1];
for (let i = 0; i < PARITY; i++) {
  const next = [...GENERATOR, 0];
  GENERATOR.forEach((g, j) => { next[j + 1] ^= mul(g, EXP[i]); });
  GENERATOR = next;
}

export function protect(data) {
  const out = new Uint8Array(data.length + PARITY);
  out.set(data);
  for (let i = 0; i < data.length; i++) {
    const lead = out[i];
    if (lead) for (let j = 1; j <= PARITY; j++) out[i + j] ^= mul(GENERATOR[j], lead);
  }
  out.set(data);
  return out;
}

const syndromes = code => Array.from({ length: PARITY }, (_, j) => code.reduce((s, c) => mul(s, EXP[j]) ^ c, 0));
const evaluate = (poly, x) => poly.reduceRight((s, c) => mul(s, x) ^ c, 0);   // lowest power first

// Returns {data, fixed} or null if there is too much damage.
export function repair(received) {
  const code = Uint8Array.from(received), n = code.length;
  const S = syndromes(code);
  if (S.every(s => !s)) return { data: code.subarray(0, n - PARITY), fixed: 0 };

  // Berlekamp-Massey: find the polynomial whose roots mark the wrong bytes.
  let locator = [1], previous = [1], errors = 0, gap = 1, last = 1;
  for (let k = 0; k < PARITY; k++) {
    let d = S[k];
    for (let i = 1; i <= errors; i++) d ^= mul(locator[i] ?? 0, S[k - i]);
    if (!d) { gap++; continue; }
    const before = locator, scale = div(d, last);
    locator = Array.from({ length: Math.max(before.length, previous.length + gap) },
      (_, i) => (before[i] ?? 0) ^ mul(scale, previous[i - gap] ?? 0));
    if (2 * errors <= k) { errors = k + 1 - errors; previous = before; last = d; gap = 1; } else gap++;
  }
  if (errors > PARITY / 2) return null;

  const evaluator = S.map((_, k) => S.reduce((s, v, i) => (i <= k ? s ^ mul(v, locator[k - i] ?? 0) : s), 0));
  const slope = locator.slice(1).map((c, i) => (i % 2 ? 0 : c));
  let fixed = 0;
  for (let i = 0; i < n; i++) {
    const power = n - 1 - i, inverse = EXP[(255 - power) % 255];
    if (evaluate(locator, inverse)) continue;
    const bottom = evaluate(slope, inverse);
    if (!bottom) return null;
    code[i] ^= mul(EXP[power], div(evaluate(evaluator, inverse), bottom));
    fixed++;
  }
  if (fixed !== errors || syndromes(code).some(s => s)) return null;
  return { data: code.subarray(0, n - PARITY), fixed };
}
