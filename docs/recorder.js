// Hands raw microphone samples to the page in ~40 ms chunks.
registerProcessor('recorder', class extends AudioWorkletProcessor {
  chunk = new Float32Array(2048);
  used = 0;
  process([input]) {
    if (!input[0]) return true;
    for (const x of input[0]) {
      this.chunk[this.used++] = x;
      if (this.used === this.chunk.length) { this.port.postMessage(this.chunk.slice()); this.used = 0; }
    }
    return true;
  }
});
