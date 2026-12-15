import { midiToFreq } from '../src/audio/dsp/yin';

export interface SynthNote {
  time: number;
  midi: number;
  dur: number;
  amp?: number;
  /** Hammer-on/pull-off: no pick transient and no fresh attack energy. */
  legato?: boolean;
  /** Pluck transient level relative to amp (default 0.25; 0 = no transient). */
  click?: number;
}

/** Deterministic PRNG so tests are reproducible. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Renders a DI-bass-like signal: inharmonic partials with per-partial decay,
 * a short noise transient for each pluck, and a fast damp at note end.
 */
export function renderBass(notes: SynthNote[], sampleRate: number, seconds: number, noiseDb = -75): Float32Array {
  const out = new Float32Array(Math.ceil(seconds * sampleRate));
  const rand = rng(1234);
  const noiseAmp = Math.pow(10, noiseDb / 20);
  for (let i = 0; i < out.length; i++) out[i] = (rand() * 2 - 1) * noiseAmp;

  for (const n of notes) {
    const amp = n.amp ?? 0.3;
    const f0 = midiToFreq(n.midi);
    const start = Math.round(n.time * sampleRate);
    const end = Math.min(out.length, Math.round((n.time + n.dur) * sampleRate));
    const attack = (n.legato ? 0.004 : 0.002) * sampleRate;
    const damp = 0.01 * sampleRate;
    const partials: { f: number; a: number; tau: number; phase: number }[] = [];
    for (let k = 1; k <= 14; k++) {
      const f = k * f0 * Math.sqrt(1 + 0.0002 * k * k);
      if (f > sampleRate * 0.45) break;
      const a = (1 / k) * (k === 2 ? 1.3 : 1) * Math.exp(-0.08 * k);
      partials.push({ f, a, tau: 1.5 / (1 + 0.3 * k), phase: rand() * Math.PI * 2 });
    }
    const level = n.legato ? amp * 0.6 : amp;
    for (let i = start; i < end + damp && i < out.length; i++) {
      const t = (i - start) / sampleRate;
      let env = Math.min(1, (i - start) / attack);
      if (i >= end) env *= 1 - (i - end) / damp;
      let s = 0;
      for (const p of partials) s += p.a * Math.exp(-t / p.tau) * Math.sin(2 * Math.PI * p.f * t + p.phase);
      out[i] += level * env * s;
    }
    if (!n.legato) {
      // Pick/finger transient: 3 ms of differentiated (high-passed) noise.
      let prev = 0;
      const clickLen = Math.round(0.003 * sampleRate);
      for (let i = 0; i < clickLen && start + i < out.length; i++) {
        const w = rand() * 2 - 1;
        out[start + i] += amp * (n.click ?? 0.25) * (w - prev) * (1 - i / clickLen);
        prev = w;
      }
    }
  }
  return out;
}

/** Runs the signal through `fn` in 128-frame render quanta, like an AudioWorklet. */
export function inQuanta(signal: Float32Array, fn: (block: Float32Array, startFrame: number) => void): void {
  for (let i = 0; i < signal.length; i += 128) fn(signal.subarray(i, Math.min(signal.length, i + 128)), i);
}
