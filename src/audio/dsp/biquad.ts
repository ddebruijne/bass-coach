/** Direct form I biquad (RBJ cookbook coefficients). */
export class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  static lowpass(sampleRate: number, freq: number, q = Math.SQRT1_2): Biquad {
    return new Biquad().set('lowpass', sampleRate, freq, q);
  }

  static highpass(sampleRate: number, freq: number, q = Math.SQRT1_2): Biquad {
    return new Biquad().set('highpass', sampleRate, freq, q);
  }

  set(type: 'lowpass' | 'highpass', sampleRate: number, freq: number, q: number): this {
    const w0 = (2 * Math.PI * freq) / sampleRate;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    if (type === 'lowpass') {
      this.b0 = (1 - cos) / 2 / a0;
      this.b1 = (1 - cos) / a0;
      this.b2 = (1 - cos) / 2 / a0;
    } else {
      this.b0 = (1 + cos) / 2 / a0;
      this.b1 = -(1 + cos) / a0;
      this.b2 = (1 + cos) / 2 / a0;
    }
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
    return this;
  }

  process(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    // Flush denormals so a silent input doesn't slow the worklet down.
    this.y1 = Math.abs(y) < 1e-25 ? 0 : y;
    return this.y1;
  }
}
