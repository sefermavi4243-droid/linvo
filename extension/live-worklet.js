// Audio worklet: turns the tab's audio into 16 kHz mono 16-bit PCM, posted in 100 ms chunks.
class Pcm16 extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000; // input samples per output sample
    this.pos = 0;                   // fractional read position carried across blocks
    this.acc = 0;
    this.n = 0;
    this.out = new Int16Array(1600);
    this.len = 0;
  }

  process(inputs) {
    const ch = inputs[0];
    if (!ch || !ch.length) return true;
    const a = ch[0], b = ch[1];
    for (let i = 0; i < a.length; i++) {
      // Average every input sample that falls into one output sample (cheap anti-aliasing).
      this.acc += b ? (a[i] + b[i]) / 2 : a[i];
      this.n++;
      this.pos += 1;
      if (this.pos >= this.step) {
        this.pos -= this.step;
        const v = Math.max(-1, Math.min(1, this.acc / this.n));
        this.out[this.len++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        this.acc = 0;
        this.n = 0;
        if (this.len === this.out.length) {
          this.port.postMessage(this.out.buffer, [this.out.buffer]);
          this.out = new Int16Array(1600);
          this.len = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor("pcm16", Pcm16);
