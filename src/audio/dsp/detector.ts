import { Biquad } from './biquad';
import { freqToMidi, midiToFreq, yin } from './yin';

export interface DetectorParams {
  /** Signal below this level (dBFS, peak envelope) is treated as silence. */
  gateDb: number;
  /** 0..1. Higher values detect softer re-plucks but risk false onsets. */
  sensitivity: number;
}

export const DEFAULT_DETECTOR_PARAMS: DetectorParams = { gateDb: -50, sensitivity: 0.5 };

export interface NoteEvent {
  /** 'pluck' = new attack; 'legato' = new pitch without an attack (hammer-on, pull-off, slide). */
  kind: 'pluck' | 'legato';
  /** Seconds on the input sample clock. */
  time: number;
  /** Fractional MIDI pitch, or null when no stable pitch was found (dead notes, noise). */
  midi: number | null;
  /** 0..1 periodicity of the pitch estimate. */
  clarity: number;
  levelDb: number;
  /** True when the time was back-dated from a slow pitch change rather than measured. */
  approx: boolean;
}

interface PitchEstimate {
  midi: number;
  aperiodicity: number;
  tauMax: number;
}

interface PendingNote {
  kind: NoteEvent['kind'];
  sample: number;
  onsetD: number;
  startD: number;
  levelDb: number;
  estimates: PitchEstimate[];
}

const MIN_FREQ = 28; // below low B (30.9 Hz)
const MAX_FREQ = 700; // above the 24th fret of a high C string (523 Hz)
const HISTORY = 64; // onset frames kept (~128 ms)
const LF_LOOKBACK = 20; // frames (~40 ms)
const HF_LOOKBACK = 20; // frames (~40 ms, longer than the low B period)
const PB_HISTORY = 32;

/**
 * Turns a mono bass signal into note events. Three attack cues share one
 * refractory period:
 *  - LF: the peak envelope rises above its recent minimum (pluck after damping);
 *  - HF: a pick/finger transient above 1.5 kHz rises above its recent maximum;
 *  - periodicity break: the latest cycle stops matching the one before it
 *    (re-pluck of a ringing string, or a new note without a level jump).
 * Pitch comes from YIN on a ~8 kHz decimated copy. Pure computation, so it runs
 * the same in the AudioWorklet and in tests.
 */
export class BassDetector {
  readonly sampleRate: number;
  readonly decim: number;
  readonly pitchRate: number;
  params: DetectorParams;

  // Live status for the UI.
  levelDb = -120;
  peak = 0;
  pitchHz: number | null = null;
  clarity = 0;

  private readonly events: NoteEvent[] = [];
  private frameOffset = -1;
  private sampleIndex = 0;
  private lastTriggerSample = -1e12;
  private readonly refractory: number;

  private readonly dcHp: Biquad;
  private readonly hfHp1: Biquad;
  private readonly hfHp2: Biquad;
  private readonly aa1: Biquad;
  private readonly aa2: Biquad;

  private readonly frameLen: number;
  private frameFill = 0;
  private frameIndex = 0;
  private hfAcc = 0;
  private lfEnv = 0;
  private readonly lfDecay: number;
  private readonly lfHist = new Float32Array(HISTORY);
  private readonly hfHist = new Float32Array(HISTORY);

  private readonly ring: Float32Array;
  private readonly ringMask: number;
  private ringPos = 0;
  private decimCounter = 0;
  private readonly hop: number;
  private sinceHop = 0;
  private readonly tauMin: number;
  private readonly tauMax: number;
  private readonly lMax: number;
  private readonly lMin: number;
  private readonly work: Float32Array;
  private readonly scratch: Float32Array;

  private readonly pbHop: number;
  private sincePb = 0;
  private trustedPeriod: number | null = null;
  private readonly pbErr = new Float32Array(PB_HISTORY);
  private readonly pbRms = new Float32Array(PB_HISTORY);
  private readonly pbPos = new Float64Array(PB_HISTORY);
  /** A periodicity break waiting one more cycle to rule out a damp. */
  private pbCandidate: { onsetPos: number; confirmAt: number; window: number; rmsDb: number; lfBefore: number } | null = null;
  private pbCount = 0;

  private pending: PendingNote | null = null;
  private lastMidi: number | null = null;
  private lastOnsetD = -1e9;
  private quietSinceD = -1;
  private run: { midi: number; count: number; firstD: number } | null = null;

  constructor(sampleRate: number, params: DetectorParams = DEFAULT_DETECTOR_PARAMS) {
    this.sampleRate = sampleRate;
    this.params = { ...params };
    this.decim = Math.max(1, Math.floor(sampleRate / 8000));
    this.pitchRate = sampleRate / this.decim;
    this.refractory = Math.round(0.055 * sampleRate);

    this.dcHp = Biquad.highpass(sampleRate, 18);
    this.hfHp1 = Biquad.highpass(sampleRate, 1500);
    this.hfHp2 = Biquad.highpass(sampleRate, 1500);
    const aaCutoff = Math.min(1800, this.pitchRate * 0.22);
    this.aa1 = Biquad.lowpass(sampleRate, aaCutoff, 0.5412);
    this.aa2 = Biquad.lowpass(sampleRate, aaCutoff, 1.3066);

    this.frameLen = Math.max(16, Math.round(sampleRate * 0.002));
    this.lfDecay = Math.exp(-1 / (0.08 * sampleRate));
    this.lfHist.fill(-120);
    this.hfHist.fill(-120);

    this.tauMin = Math.floor(this.pitchRate / MAX_FREQ);
    this.tauMax = Math.ceil(this.pitchRate / MIN_FREQ);
    this.lMax = 2 * this.tauMax;
    this.lMin = Math.max(2 * this.tauMin + 8, Math.round(0.008 * this.pitchRate));
    this.hop = Math.max(8, Math.round(0.005 * this.pitchRate));
    this.pbHop = Math.max(4, Math.round(0.002 * this.pitchRate));
    let size = 1;
    while (size < this.lMax * 4) size <<= 1;
    this.ring = new Float32Array(size);
    this.ringMask = size - 1;
    this.work = new Float32Array(this.lMax);
    this.scratch = new Float32Array(this.tauMax + 2);
  }

  /** Feed the next block. `startFrame` is the absolute frame of block[0] (AudioWorklet currentFrame). */
  process(block: Float32Array, startFrame = 0): void {
    if (this.frameOffset < 0) this.frameOffset = startFrame - this.sampleIndex;
    for (let i = 0; i < block.length; i++) {
      const raw = block[i];
      const ar = raw < 0 ? -raw : raw;
      if (ar > this.peak) this.peak = ar;
      const x = this.dcHp.process(raw);

      const ax = x < 0 ? -x : x;
      this.lfEnv = ax > this.lfEnv ? ax : this.lfEnv * this.lfDecay;
      const h = this.hfHp2.process(this.hfHp1.process(x));
      this.hfAcc += h * h;
      if (++this.frameFill === this.frameLen) this.endFrame();

      const y = this.aa2.process(this.aa1.process(x));
      if (++this.decimCounter === this.decim) {
        this.decimCounter = 0;
        this.ring[this.ringPos & this.ringMask] = y;
        this.ringPos++;
        if (++this.sincePb >= this.pbHop) {
          this.sincePb = 0;
          this.checkPeriodicity();
        }
        if (++this.sinceHop >= this.hop) {
          this.sinceHop = 0;
          this.analyze();
        }
      }
      this.sampleIndex++;
    }
  }

  drainEvents(): NoteEvent[] {
    return this.events.splice(0, this.events.length);
  }

  /** Reads and resets the peak sample value since the last call. */
  takePeak(): number {
    const p = this.peak;
    this.peak = 0;
    return p;
  }

  private sampleTime(sample: number): number {
    return (this.frameOffset + sample) / this.sampleRate;
  }

  private canTrigger(): boolean {
    return this.levelDb > this.params.gateDb && this.sampleIndex - this.lastTriggerSample > this.refractory;
  }

  // ---- LF / HF attack cues (2 ms frames at the input rate) ----

  private endFrame(): void {
    const n = this.frameIndex;
    const lfDb = 20 * Math.log10(this.lfEnv + 1e-9);
    const hfDb = 10 * Math.log10(this.hfAcc / this.frameLen + 1e-12);
    this.hfAcc = 0;
    this.frameFill = 0;
    this.levelDb = lfDb;

    if (n >= HISTORY && this.canTrigger()) {
      const { gateDb, sensitivity } = this.params;
      const tLf = 9 - 4 * sensitivity;
      const tHf = 12 - 6 * sensitivity;
      // HF compares to the recent maximum, skipping the last two frames so a
      // multi-frame attack still counts; that ignores the periodic ripple the
      // harmonics of a low note put into this band.
      const lf = this.extremeOver(this.lfHist, n, LF_LOOKBACK, 0, false);
      const hf = this.extremeOver(this.hfHist, n, HF_LOOKBACK, 2, true);
      const scoreLf = (lfDb - lf.value) / tLf;
      const hfLoudEnough = hfDb > lfDb - 30 && hfDb > gateDb - 10;
      const scoreHf = hfLoudEnough ? (hfDb - hf.value) / tHf : 0;
      if (scoreLf > 1 || scoreHf > 1) {
        // Back up to the first frame that climbed a third of the way from the
        // reference level to the current one.
        const useHf = scoreHf > scoreLf;
        const hist = useHf ? this.hfHist : this.lfHist;
        const base = useHf ? hf.value : lf.value;
        const target = base + 0.3 * ((useHf ? hfDb : lfDb) - base);
        let onsetFrame = n;
        for (let k = useHf ? n - 2 : lf.index + 1; k < n; k++) {
          if (hist[k % HISTORY] > target) {
            onsetFrame = k;
            break;
          }
        }
        this.onset(onsetFrame * this.frameLen, lfDb, 'pluck');
      }
    }

    this.lfHist[n % HISTORY] = lfDb;
    this.hfHist[n % HISTORY] = hfDb;
    this.frameIndex++;
  }

  /** Min or max of hist over frames [n - lookback, n - skip). */
  private extremeOver(hist: Float32Array, n: number, lookback: number, skip: number, max: boolean): { value: number; index: number } {
    let value = max ? -Infinity : Infinity;
    let index = n - 1;
    for (let k = n - lookback; k < n - skip; k++) {
      const v = hist[k % HISTORY];
      if (max ? v > value : v < value) {
        value = v;
        index = k;
      }
    }
    return { value, index };
  }

  // ---- Periodicity-break cue (2 ms hops at the decimated rate) ----

  /**
   * Compares the latest cycle with the one before it. `error` is their
   * normalized difference (0 = identical); `energyRatio` is latest / previous.
   */
  private periodicityError(period: number): { error: number; energyRatio: number; rmsDb: number } {
    const w = Math.max(16, Math.round(period));
    const ip = Math.floor(period);
    const frac = period - ip;
    const end = this.ringPos;
    let num = 0;
    let ea = 0;
    let eb = 0;
    for (let i = 1; i <= w; i++) {
      const n = end - i;
      const a = this.ring[n & this.ringMask];
      const b0 = this.ring[(n - ip) & this.ringMask];
      const b1 = this.ring[(n - ip - 1) & this.ringMask];
      const b = b0 + (b1 - b0) * frac;
      num += (a - b) * (a - b);
      ea += a * a;
      eb += b * b;
    }
    const den = ea + eb;
    return {
      error: den > 1e-12 ? num / den : 0,
      energyRatio: eb > 1e-12 ? ea / eb : 1,
      rmsDb: 10 * Math.log10(ea / w + 1e-12),
    };
  }

  private checkPeriodicity(): void {
    const c = this.pbCandidate;
    if (c) {
      if (this.ringPos < c.confirmAt) return;
      // A damped string goes quiet within a cycle; a new note keeps sounding.
      this.pbCandidate = null;
      if (this.rmsDb(c.window) > c.rmsDb - 9) {
        const lfNow = this.lfHist[(this.frameIndex - 1) % HISTORY];
        const kind = lfNow - c.lfBefore > 1.5 ? 'pluck' : 'legato';
        this.onset(Math.round(c.onsetPos * this.decim), this.levelDb, kind);
      }
      return;
    }

    const period = this.trustedPeriod;
    if (period === null || this.pending || this.ringPos < 2 * this.lMax) {
      this.pbCount = 0;
      return;
    }
    const { error: err, energyRatio, rmsDb } = this.periodicityError(period);
    const slot = this.pbCount % PB_HISTORY;
    this.pbErr[slot] = err;
    this.pbRms[slot] = rmsDb;
    this.pbPos[slot] = this.ringPos;
    this.pbCount++;
    const gate = this.params.gateDb - 6;
    if (this.pbCount < 6 || !this.canTrigger() || rmsDb < gate) return;
    const span = Math.min(this.pbCount - 1, Math.ceil(period / this.pbHop) + 1);

    if (energyRatio > 3) {
      // The cycle got much louder than the last one: a pluck right after a
      // damp. Onset = first hop that rose 3 dB above the quietest recent one.
      let minRms = Infinity;
      let minK = span;
      for (let k = span; k >= 1; k--) {
        const v = this.pbRms[(this.pbCount - 1 - k) % PB_HISTORY];
        if (v < minRms) {
          minRms = v;
          minK = k;
        }
      }
      let onsetPos = this.ringPos;
      for (let k = minK - 1; k >= 0; k--) {
        const idx = (this.pbCount - 1 - k) % PB_HISTORY;
        if (this.pbRms[idx] > minRms + 3) {
          onsetPos = this.pbPos[idx];
          break;
        }
      }
      this.onset(Math.round((onsetPos - this.pbHop / 2) * this.decim), this.levelDb, 'pluck');
      return;
    }

    // Baseline: the steadiest hop over the last cycle and a bit. On a low note
    // the error only grows across a whole cycle, so a shorter look-back would
    // see the rise itself as the baseline.
    let base = Infinity;
    const back = Math.min(this.pbCount - 1, span + 4, PB_HISTORY - 1);
    for (let k = 2; k <= back; k++) base = Math.min(base, this.pbErr[(this.pbCount - k) % PB_HISTORY]);
    if (base > 0.1) return;
    const threshold = Math.max(0.3 - 0.15 * this.params.sensitivity, 3 * base + 0.05);
    if (err < threshold || energyRatio < 0.35) return;

    // The new material entered the comparison window at the first hop that
    // moved clearly off the baseline.
    const target = base + 0.15 * (err - base);
    let onsetPos = this.ringPos;
    for (let k = span; k >= 1; k--) {
      const idx = (this.pbCount - 1 - k) % PB_HISTORY;
      if (this.pbErr[idx] > target) {
        onsetPos = this.pbPos[idx];
        break;
      }
    }
    const window = Math.max(16, Math.round(period));
    this.pbCandidate = {
      onsetPos: onsetPos - this.pbHop / 2,
      confirmAt: this.ringPos + Math.max(window, Math.round(0.012 * this.pitchRate)),
      window,
      rmsDb,
      lfBefore: this.lfHist[(this.frameIndex - 12) % HISTORY],
    };
  }

  private rmsDb(length: number): number {
    let e = 0;
    for (let i = 1; i <= length; i++) {
      const a = this.ring[(this.ringPos - i) & this.ringMask];
      e += a * a;
    }
    return 10 * Math.log10(e / length + 1e-12);
  }

  // ---- Notes and pitch ----

  private onset(sample: number, levelDb: number, kind: NoteEvent['kind']): void {
    if (this.pending) this.finalizePending();
    this.pbCandidate = null;
    this.lastTriggerSample = this.sampleIndex;
    this.trustedPeriod = null;
    const onsetD = Math.floor(sample / this.decim);
    this.pending = {
      kind,
      sample,
      onsetD,
      startD: onsetD + Math.round(0.012 * this.pitchRate),
      levelDb,
      estimates: [],
    };
    this.lastOnsetD = onsetD;
  }

  private estimate(length: number, tauMax: number, threshold: number): PitchEstimate | null {
    const start = this.ringPos - length;
    for (let i = 0; i < length; i++) this.work[i] = this.ring[(start + i) & this.ringMask];
    const r = yin(this.work, length, this.tauMin, tauMax, threshold, this.scratch);
    if (!r) return null;
    return { midi: freqToMidi(this.pitchRate / r.period), aperiodicity: r.aperiodicity, tauMax };
  }

  private analyze(): void {
    const now = this.ringPos;
    const p = this.pending;
    if (p) {
      const length = Math.min(this.lMax, now - p.startD);
      if (length >= this.lMin) {
        const tauMax = Math.min(this.tauMax, length >> 1);
        const e = this.estimate(length, tauMax, 0.15);
        if (e && e.aperiodicity < 0.3) {
          p.estimates.push(e);
          this.publishPitch(e);
        }
        if (this.isSettled(p)) {
          this.finalizePending();
          return;
        }
      }
      if ((now - p.onsetD) / this.pitchRate > 0.18) this.finalizePending();
      return;
    }

    if (this.levelDb < this.params.gateDb) {
      if (this.quietSinceD < 0) this.quietSinceD = now;
      if ((now - this.quietSinceD) / this.pitchRate > 0.04) {
        this.lastMidi = null;
        this.run = null;
        this.trustedPeriod = null;
        this.pitchHz = null;
        this.clarity = 0;
      }
      return;
    }
    this.quietSinceD = -1;
    if (now < this.lMax) return;

    const e = this.estimate(this.lMax, this.tauMax, 0.15);
    if (!e || e.aperiodicity > 0.25) {
      this.run = null;
      this.trustedPeriod = null;
      return;
    }
    this.publishPitch(e);
    if (this.run && Math.abs(e.midi - this.run.midi) < 0.4) {
      this.run.count++;
      this.run.midi += (e.midi - this.run.midi) * 0.3;
      this.trustedPeriod = this.pitchRate / midiToFreq(e.midi);
    } else {
      this.run = { midi: e.midi, count: 1, firstD: now };
      this.trustedPeriod = null;
    }
    if (this.run.count !== 3) return;

    // A stable pitch none of the attack cues announced (slow slide, very soft
    // note). The YIN window spans lMax samples, so the change happened about
    // half a window before it showed.
    const time = this.sampleTime((this.run.firstD - this.lMax / 2) * this.decim);
    const sinceOnset = (now - this.lastOnsetD) / this.pitchRate;
    if (this.lastMidi === null) {
      if (sinceOnset > 0.15) this.emit('pluck', time, this.run.midi, 1 - e.aperiodicity, this.levelDb, true);
      this.lastMidi = this.run.midi;
    } else {
      const delta = Math.abs(this.run.midi - this.lastMidi);
      const octaveError = Math.abs(delta - 12 * Math.round(delta / 12)) < 0.6;
      if (delta >= 0.6 && !octaveError) {
        this.emit('legato', time, this.run.midi, 1 - e.aperiodicity, this.levelDb, true);
        this.lastMidi = this.run.midi;
      }
    }
  }

  /** Three consecutive estimates agree, and the window was long enough to have seen a period one octave lower. */
  private isSettled(p: PendingNote): boolean {
    const e = p.estimates;
    if (e.length < 3) return false;
    const a = e[e.length - 3].midi;
    const b = e[e.length - 2].midi;
    const c = e[e.length - 1].midi;
    if (Math.max(a, b, c) - Math.min(a, b, c) > 0.4) return false;
    const period = this.pitchRate / midiToFreq(c);
    return e[e.length - 1].tauMax >= Math.min(this.tauMax, 1.9 * period);
  }

  private finalizePending(): void {
    const p = this.pending!;
    this.pending = null;
    let midi: number | null = null;
    let clarity = 0;
    const e = p.estimates;
    if (this.isSettled(p)) {
      const last = e.slice(-3).map((x) => x.midi).sort((x, y) => x - y);
      midi = last[1];
      clarity = 1 - e[e.length - 1].aperiodicity;
      this.trustedPeriod = this.pitchRate / midiToFreq(e[e.length - 1].midi);
    } else if (e.length > 0) {
      // Not settled (next note came too soon): trust the longest window, then the cleanest.
      const best = [...e].sort((x, y) => y.tauMax - x.tauMax || x.aperiodicity - y.aperiodicity)[0];
      midi = best.midi;
      clarity = (1 - best.aperiodicity) * 0.7;
    }
    this.emit(p.kind, this.sampleTime(p.sample), midi, clarity, p.levelDb, false);
    this.lastMidi = midi;
    this.run = null;
  }

  private publishPitch(e: PitchEstimate): void {
    this.pitchHz = midiToFreq(e.midi);
    this.clarity = 1 - e.aperiodicity;
  }

  private emit(kind: NoteEvent['kind'], time: number, midi: number | null, clarity: number, levelDb: number, approx: boolean): void {
    this.events.push({ kind, time, midi, clarity, levelDb, approx });
  }
}
