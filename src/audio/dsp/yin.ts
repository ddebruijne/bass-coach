export interface YinResult {
  /** Period in samples (sub-sample accurate). */
  period: number;
  /** Cumulative mean normalized difference at the chosen period; 0 = perfectly periodic. */
  aperiodicity: number;
}

/**
 * YIN pitch estimator (de Cheveigné & Kawahara, 2002) on `x[0..length)`.
 * Uses window W = length - tauMax, so callers should pass length >= 2 * tauMax.
 * `scratch` must hold at least tauMax + 1 values.
 */
export function yin(
  x: Float32Array,
  length: number,
  tauMin: number,
  tauMax: number,
  threshold: number,
  scratch: Float32Array,
): YinResult | null {
  tauMax = Math.min(tauMax, length >> 1);
  if (tauMax <= tauMin + 2) return null;
  const w = length - tauMax;
  const d = scratch;

  d[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0;
    for (let j = 0; j < w; j++) {
      const diff = x[j] - x[j + tau];
      sum += diff * diff;
    }
    runningSum += sum;
    d[tau] = runningSum > 0 ? (sum * tau) / runningSum : 1;
  }

  // First dip below the absolute threshold, then walk down to its local minimum.
  let tau = -1;
  for (let t = Math.max(2, tauMin); t < tauMax; t++) {
    if (d[t] < threshold) {
      while (t + 1 < tauMax && d[t + 1] < d[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) {
    // No dip below threshold: fall back to the global minimum and let the caller judge it.
    let best = Math.max(2, tauMin);
    for (let t = best + 1; t < tauMax; t++) if (d[t] < d[best]) best = t;
    tau = best;
  }
  if (tau <= 1 || tau >= tauMax) return null;

  // Parabolic interpolation around the minimum.
  const s0 = d[tau - 1];
  const s1 = d[tau];
  const s2 = d[tau + 1];
  const denom = s0 + s2 - 2 * s1;
  const shift = denom !== 0 ? (0.5 * (s0 - s2)) / denom : 0;
  return { period: tau + Math.max(-1, Math.min(1, shift)), aperiodicity: s1 };
}

export function freqToMidi(freq: number): number {
  return 69 + 12 * Math.log2(freq / 440);
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}
