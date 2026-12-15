import type { ExpectedNote } from '../score/expected';

export interface PlayedNote {
  /** Attack time on the performance.now() clock, latency-compensated. */
  perfMs: number;
  midi: number | null;
  kind: 'pluck' | 'legato';
  /** Time back-dated from a slow pitch change: count the note, not its timing. */
  approx: boolean;
}

export type TimingClass = 'perfect' | 'good' | 'early' | 'late';
export type PitchResult = 'ok' | 'octave' | 'wrong' | 'unknown' | 'ignored';

export interface Judgement {
  note: ExpectedNote;
  passId: number;
  /** Playback speed of the pass (1 = 100%). */
  speed: number;
  result: 'hit' | 'wrong' | 'missed';
  /** Played minus expected, in real ms (positive = late). Null when missed or approximate. */
  timingMs: number | null;
  timingClass: TimingClass | null;
  playedMidi: number | null;
  pitch: PitchResult | null;
}

export interface MatchSettings {
  perfectMs: number;
  goodMs: number;
  /** Upper bound of the window around each note in which a played note can count for it. */
  maxWindowMs: number;
  /** Calibration mode: any pitch counts. */
  ignorePitch: boolean;
}

export const STRICTNESS: Record<'relaxed' | 'normal' | 'strict', Pick<MatchSettings, 'perfectMs' | 'goodMs'>> = {
  relaxed: { perfectMs: 40, goodMs: 80 },
  normal: { perfectMs: 30, goodMs: 60 },
  strict: { perfectMs: 20, goodMs: 40 },
};

export const DEFAULT_MATCH: MatchSettings = { ...STRICTNESS.normal, maxWindowMs: 150, ignorePitch: false };

/** How long after a note's window closes we still wait for its detection (pitch settling takes up to ~180 ms). */
const DETECTION_GRACE_MS = 250;

export interface Pass {
  id: number;
  speed: number;
  fromSongMs: number;
  toSongMs: number | null;
  /** performance.now() at which song position 0 (at this pass's speed) is heard. */
  offset: number;
  frozen: boolean;
  startedAt: number;
  judgements: Judgement[];
  extras: number;
  open: number;
}

interface Instance {
  note: ExpectedNote;
  pass: Pass;
  /** Real-time ms into the song at the pass's speed. */
  pos: number;
  window: number;
  judged: boolean;
}

/**
 * Pairs played notes with expected ones. Each run through the song (or each
 * loop repetition) is a pass. A pass that ended keeps its expected times, so
 * a note played at the very end of a loop still counts after playback has
 * jumped back to the loop start.
 */
export class Matcher {
  settings: MatchSettings;
  private readonly notes: ExpectedNote[];
  private instances: Instance[] = [];
  private current: Pass | null = null;
  private readonly passes: Pass[] = [];
  private nextPassId = 1;

  constructor(notes: ExpectedNote[], settings: MatchSettings = DEFAULT_MATCH) {
    this.notes = notes;
    this.settings = settings;
  }

  get currentPass(): Pass | null {
    return this.current;
  }

  /** Starts a pass covering song positions [fromSongMs, toSongMs) at the given speed. */
  beginPass(fromSongMs: number, toSongMs: number | null, speed: number, offset: number, now: number): Pass {
    if (this.current) this.endPass(now);
    const pass: Pass = {
      id: this.nextPassId++,
      speed,
      fromSongMs,
      toSongMs,
      offset,
      frozen: false,
      startedAt: now,
      judgements: [],
      extras: 0,
      open: 0,
    };
    const selected = this.notes.filter((n) => n.songMs >= fromSongMs - 20 && (toSongMs === null || n.songMs < toSongMs - 1));
    const created: Instance[] = selected.map((note) => ({ note, pass, pos: note.songMs / speed, window: 0, judged: false }));
    created.forEach((inst, i) => {
      const gapPrev = i > 0 ? inst.pos - created[i - 1].pos : Infinity;
      const gapNext = i + 1 < created.length ? created[i + 1].pos - inst.pos : Infinity;
      // Same-tick notes (other voice) don't shrink the window.
      const gap = Math.min(gapPrev > 1 ? gapPrev : Infinity, gapNext > 1 ? gapNext : Infinity);
      inst.window = Math.max(45, Math.min(this.settings.maxWindowMs, gap * 0.6));
    });
    pass.open = created.length;
    this.instances.push(...created);
    this.passes.push(pass);
    this.current = pass;
    return pass;
  }

  /** Keeps the running pass aligned with the playback clock. */
  setOffset(offset: number): void {
    if (this.current) this.current.offset = offset;
  }

  /** Freezes the running pass; notes playback never reached are dropped. */
  endPass(now: number): void {
    const pass = this.current;
    if (!pass) return;
    pass.frozen = true;
    this.current = null;
    this.instances = this.instances.filter((inst) => {
      if (inst.pass !== pass || inst.judged) return true;
      if (this.expectedAt(inst) - inst.window <= now) return true;
      pass.open--;
      return false;
    });
  }

  private expectedAt(inst: Instance): number {
    return inst.pass.offset + inst.pos;
  }

  /**
   * Pairs a played note with the best open expected note. Returns null when
   * nothing fits; that counts as an extra note unless `countExtra` is false.
   */
  play(played: PlayedNote, countExtra = true): Judgement | null {
    let best: Instance | null = null;
    let bestCost = Infinity;
    for (const inst of this.instances) {
      if (inst.judged) continue;
      const diff = played.perfMs - this.expectedAt(inst);
      if (Math.abs(diff) > inst.window) continue;
      const pitch = this.pitchOf(inst.note, played.midi);
      const cost = Math.abs(diff) + (pitch === 'wrong' ? inst.window * 0.5 : 0);
      if (cost < bestCost) {
        bestCost = cost;
        best = inst;
      }
    }
    if (!best) {
      if (this.current && countExtra) this.current.extras++;
      return null;
    }
    const timing = played.perfMs - this.expectedAt(best);
    const pitch = this.pitchOf(best.note, played.midi);
    const j: Judgement = {
      note: best.note,
      passId: best.pass.id,
      speed: best.pass.speed,
      result: pitch === 'wrong' ? 'wrong' : 'hit',
      timingMs: played.approx ? null : timing,
      timingClass: this.classify(timing),
      playedMidi: played.midi,
      pitch,
    };
    this.resolve(best, j);
    return j;
  }

  /** Marks notes whose window (plus detection grace) closed before `now` as missed. */
  expire(now: number): Judgement[] {
    const out: Judgement[] = [];
    this.instances = this.instances.filter((inst) => {
      if (inst.judged) return false;
      if (this.expectedAt(inst) + inst.window + DETECTION_GRACE_MS > now) return true;
      if (inst.note.optional) {
        inst.pass.open--;
      } else {
        const j: Judgement = {
          note: inst.note,
          passId: inst.pass.id,
          speed: inst.pass.speed,
          result: 'missed',
          timingMs: null,
          timingClass: null,
          playedMidi: null,
          pitch: null,
        };
        this.resolve(inst, j);
        out.push(j);
      }
      return false;
    });
    return out;
  }

  /** Passes that are frozen and fully judged, removed from the matcher. */
  takeFinishedPasses(): Pass[] {
    const done = this.passes.filter((p) => p.frozen && p.open <= 0);
    for (const p of done) this.passes.splice(this.passes.indexOf(p), 1);
    return done;
  }

  private resolve(inst: Instance, j: Judgement): void {
    inst.judged = true;
    inst.pass.judgements.push(j);
    inst.pass.open--;
  }

  private classify(timing: number): TimingClass {
    const a = Math.abs(timing);
    if (a <= this.settings.perfectMs) return 'perfect';
    if (a <= this.settings.goodMs) return 'good';
    return timing < 0 ? 'early' : 'late';
  }

  private pitchOf(note: ExpectedNote, midi: number | null): PitchResult {
    if (this.settings.ignorePitch || note.kind === 'dead' || note.kind === 'harmonic') return 'ignored';
    if (midi === null) return 'unknown';
    let bestExact = Infinity;
    let bestOctave = Infinity;
    for (const m of note.midis) {
      const d = midi - m;
      bestExact = Math.min(bestExact, Math.abs(d));
      bestOctave = Math.min(bestOctave, Math.abs(d - 12 * Math.round(d / 12)));
    }
    if (bestExact < 0.5) return 'ok';
    // Bass pitch trackers do slip an octave on some notes; don't punish that.
    if (bestOctave < 0.5) return 'octave';
    return 'wrong';
  }
}
