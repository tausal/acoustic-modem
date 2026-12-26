// Simulated trouble for the modem experiments, shared by every version.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

export const RATE = 48000;
export const LIVE = new URL('../v1_ook/recording.wav', import.meta.url);
const AMPLITUDE = 0.5;                  // sent level of a 1, same in every version

export function random(seed) {                 // mulberry32
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
export const gauss = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

export function addNoise(x, sigma, r) { return x.map(v => v + sigma * gauss(r)); }
export const snrSigma = (gain, db) => gain * AMPLITUDE / Math.SQRT2 / 10 ** (db / 20);

export function resample(x, ratio) {           // ratio: input samples per output sample
  return Float32Array.from({ length: Math.floor((x.length - 1) / ratio) }, (_, i) => {
    const p = i * ratio, k = Math.floor(p);
    return x[k] + (p - k) * (x[k + 1] - x[k]);
  });
}

// Echo only matters at 1 kHz, so filter through sparse random reflections.
export function echo(x, rt60, r) {
  const taps = Array.from({ length: 200 }, () => {
    const t = r() * rt60;
    return [Math.round(t * RATE), gauss(r) * 10 ** (-3 * t / rt60)];
  });
  const norm = Math.sqrt(taps.reduce((s, [, g]) => s + g * g, 0));
  const out = Float32Array.from(x);     // tail energy equals the direct path
  for (const [d, g] of taps) for (let i = d; i < x.length; i++) out[i] += g / norm * x[i - d];
  return out;
}

export function liveNoise() {                  // room noise after the v1 pattern ended
  const buf = readFileSync(LIVE);
  const data = buf.indexOf('data', 12, 'latin1') + 8;
  const pcm = new Int16Array(buf.buffer.slice(buf.byteOffset + data, buf.byteOffset + data + ((buf.length - data) & ~1)));
  return Float32Array.from(pcm.subarray(Math.round(10.8 * RATE)), v => v / 32768);
}

// A bang: loud white noise that dies away by 60 dB over `seconds`.
export function bang(x, at, seconds, peak, r) {
  const out = Float32Array.from(x), n = Math.round(seconds * RATE);
  for (let i = 0; i < n && at + i < out.length; i++) out[at + i] += peak * gauss(r) * 10 ** (-3 * i / n);
  return out;
}

// Runs one section if named on the command line, otherwise all of them, each in
// its own process, 4 at a time, printed in order.
export async function runSections(sections, url) {
  const chosen = process.argv[2];
  if (chosen) return sections[chosen]();
  const names = Object.keys(sections), output = {}, queue = [...names], exec = promisify(execFile);
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let name; (name = queue.shift());) {
      output[name] = (await exec(process.execPath, [fileURLToPath(url), name])).stdout;
    }
  }));
  process.stdout.write(names.map(n => output[n]).join(''));
}
