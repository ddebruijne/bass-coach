/**
 * Maps the player's song position to the performance.now() clock.
 *
 * alphaTab reports its position from the audio thread through a worker, so
 * each report reaches us a few ms late, by a varying amount. Delays only ever
 * make a report late, so a low percentile of (arrival time - position) over
 * the last few seconds is a stable estimate of the true offset.
 */
export class PlaybackClock {
  private readonly samples: { offset: number; at: number }[] = [];
  private cached: number | null = null;

  /** Extra delay from the player's audio output to your ears (ms). */
  outputLatencyMs = 0;

  reset(): void {
    this.samples.length = 0;
    this.cached = null;
  }

  get ready(): boolean {
    return this.samples.length > 0;
  }

  /**
   * Feeds a position report: `positionMs` is real-time ms into the song at the
   * current speed, `now` is performance.now() when it arrived. Returns true if
   * the position jumped (seek, loop restart, speed change) and the estimate was reset.
   */
  update(positionMs: number, now: number): boolean {
    const offset = now - positionMs;
    let jumped = false;
    if (this.samples.length > 0 && Math.abs(offset - this.offset()) > 150) {
      this.reset();
      jumped = true;
    }
    this.samples.push({ offset, at: now });
    while (this.samples.length > 1 && now - this.samples[0].at > 3000) this.samples.shift();
    this.cached = null;
    return jumped;
  }

  /** performance.now() minus song position, in ms. */
  offset(): number {
    if (this.cached !== null) return this.cached;
    const sorted = this.samples.map((s) => s.offset).sort((a, b) => a - b);
    this.cached = sorted[Math.floor((sorted.length - 1) * 0.1)] ?? 0;
    return this.cached;
  }

  /** When audio at `positionMs` (real-time ms into the song) reaches your ears, on the performance.now() clock. */
  heardAt(positionMs: number): number {
    return this.offset() + positionMs + this.outputLatencyMs;
  }

  /** Song position (real-time ms) heard at performance.now() time `t`. */
  positionAt(t: number): number {
    return t - this.offset() - this.outputLatencyMs;
  }
}
