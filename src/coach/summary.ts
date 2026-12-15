import { midiName } from '../score/expected';
import type { Judgement, Pass } from './matcher';

export interface BarStat {
  barIndex: number;
  total: number;
  errors: number;
}

export interface PassSummary {
  passId: number;
  speed: number;
  fromSongMs: number;
  toSongMs: number | null;
  total: number;
  hits: number;
  wrong: number;
  missed: number;
  extras: number;
  perfect: number;
  good: number;
  early: number;
  late: number;
  /** Hits / total, 0..1. */
  accuracy: number;
  /** Perfect + good among timed hits, 0..1. */
  onTime: number;
  meanMs: number | null;
  sdMs: number | null;
  bars: BarStat[];
  /** Two-bar stretch with the most trouble, as zero-based master bar indexes. */
  weakSpot: { fromBar: number; toBar: number; errors: number; total: number } | null;
  tips: string[];
}

const PHASES: { name: string; match: (phase: number) => boolean }[] = [
  { name: 'on the beat', match: (p) => p === 0 },
  { name: 'on the "and" (8th offbeats)', match: (p) => p === 480 },
  { name: 'on 16th offbeats ("e" and "a")', match: (p) => p === 240 || p === 720 },
  { name: 'on triplet offbeats', match: (p) => p === 320 || p === 640 },
];

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function sd(xs: number[]): number {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / xs.length);
}

function isError(j: Judgement): boolean {
  return j.result !== 'hit' || j.timingClass === 'early' || j.timingClass === 'late';
}

export function summarize(pass: Pass, goodMs: number): PassSummary {
  const js = pass.judgements;
  const count = (f: (j: Judgement) => boolean) => js.filter(f).length;
  const hits = count((j) => j.result === 'hit');
  const timed = js.filter((j) => j.result !== 'missed' && j.timingMs !== null);
  const timings = timed.map((j) => j.timingMs!);
  const s: PassSummary = {
    passId: pass.id,
    speed: pass.speed,
    fromSongMs: pass.fromSongMs,
    toSongMs: pass.toSongMs,
    total: js.length,
    hits,
    wrong: count((j) => j.result === 'wrong'),
    missed: count((j) => j.result === 'missed'),
    extras: pass.extras,
    perfect: count((j) => j.result !== 'missed' && j.timingClass === 'perfect'),
    good: count((j) => j.result !== 'missed' && j.timingClass === 'good'),
    early: count((j) => j.result !== 'missed' && j.timingClass === 'early'),
    late: count((j) => j.result !== 'missed' && j.timingClass === 'late'),
    accuracy: js.length ? hits / js.length : 0,
    onTime: timed.length ? timed.filter((j) => Math.abs(j.timingMs!) <= goodMs).length / timed.length : 0,
    meanMs: timings.length ? mean(timings) : null,
    sdMs: timings.length > 1 ? sd(timings) : null,
    bars: [],
    weakSpot: null,
    tips: [],
  };

  const bars = new Map<number, BarStat>();
  for (const j of js) {
    const b = bars.get(j.note.barIndex) ?? { barIndex: j.note.barIndex, total: 0, errors: 0 };
    b.total++;
    if (isError(j)) b.errors++;
    bars.set(j.note.barIndex, b);
  }
  s.bars = [...bars.values()].sort((a, b) => a.barIndex - b.barIndex);
  // Single bars and adjacent pairs; most errors wins, then the higher error rate.
  const rate = (w: { errors: number; total: number }) => w.errors / w.total;
  for (let i = 0; i < s.bars.length; i++) {
    const a = s.bars[i];
    const b = s.bars[i + 1]?.barIndex === a.barIndex + 1 ? s.bars[i + 1] : null;
    const windows = [{ fromBar: a.barIndex, toBar: a.barIndex, errors: a.errors, total: a.total }];
    if (b && a.errors > 0 && b.errors > 0) {
      windows.push({ fromBar: a.barIndex, toBar: b.barIndex, errors: a.errors + b.errors, total: a.total + b.total });
    }
    for (const w of windows) {
      if (w.errors < 3 || rate(w) < 0.25) continue;
      const cur = s.weakSpot;
      if (!cur || w.errors > cur.errors || (w.errors === cur.errors && rate(w) > rate(cur))) s.weakSpot = w;
    }
  }
  s.tips = coachingTips(s, js, timed);
  return s;
}

function coachingTips(s: PassSummary, js: Judgement[], timed: Judgement[]): string[] {
  const tips: string[] = [];
  if (s.total < 4) return tips;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const bar = (i: number) => `bar ${i + 1}`;

  if (s.meanMs !== null && timed.length >= 6) {
    const m = Math.round(Math.abs(s.meanMs));
    if (s.meanMs <= -12) tips.push(`You're rushing: on average ${m} ms ahead of the beat. Lean back and let the drums lead.`);
    else if (s.meanMs >= 12) tips.push(`You're dragging: on average ${m} ms behind the beat. Anticipate the attack slightly.`);

    // Subdivision tendencies relative to the player's own average.
    for (const phase of PHASES) {
      const xs = timed.filter((j) => phase.match(j.note.beatPhase)).map((j) => j.timingMs!);
      if (xs.length < 4) continue;
      const d = mean(xs) - s.meanMs;
      if (Math.abs(d) >= 15) {
        tips.push(`Notes ${phase.name} land ${Math.round(Math.abs(d))} ms ${d > 0 ? 'later' : 'earlier'} than the rest. Count the subdivision out loud.`);
      }
    }
    if (s.sdMs !== null && s.sdMs > 30) {
      tips.push(`Timing spread is ±${Math.round(s.sdMs)} ms. Loop a short section slower with the metronome on until it tightens up.`);
    }
  }

  const wrong = js.filter((j) => j.result === 'wrong' && j.playedMidi !== null);
  if (wrong.length >= 2) {
    const pairs = new Map<string, Judgement[]>();
    for (const j of wrong) {
      const key = `${midiName(j.playedMidi!)} instead of ${midiName(j.note.midis[0])}`;
      pairs.set(key, [...(pairs.get(key) ?? []), j]);
    }
    const [key, list] = [...pairs.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    const where = [...new Set(list.map((j) => j.note.barIndex))].slice(0, 3).map(bar).join(', ');
    tips.push(
      list.length >= 2
        ? `Most common wrong note: ${key} (${list.length}x, ${where}). Check the fret and string in the tab.`
        : `${wrong.length} wrong notes (${pct(wrong.length / s.total)}). Watch the fretting hand on position shifts.`,
    );
  }

  const missed = js.filter((j) => j.result === 'missed');
  if (missed.length / s.total >= 0.1) {
    const legato = missed.filter((j) => j.note.kind === 'legato').length;
    if (legato >= 2 && legato >= missed.length / 2) {
      tips.push(`${legato} hammer-ons, pull-offs or slides didn't come through. Fret them firmly enough to keep the note ringing.`);
    } else {
      tips.push(`Missed ${missed.length} of ${s.total} notes (${pct(missed.length / s.total)}).`);
    }
  }

  if (s.weakSpot) {
    const range = s.weakSpot.fromBar === s.weakSpot.toBar ? bar(s.weakSpot.fromBar) : `bars ${s.weakSpot.fromBar + 1}-${s.weakSpot.toBar + 1}`;
    tips.push(`Most trouble in ${range} (${s.weakSpot.errors} of ${s.weakSpot.total} notes off). Loop it on its own.`);
  }

  if (s.accuracy >= 0.95 && s.onTime >= 0.85) tips.push(`Clean pass at ${pct(s.speed)} speed. Try it 5% faster.`);
  else if (s.accuracy < 0.7 && s.speed > 0.5) tips.push(`Under 70% of notes landed. Drop the speed to ${pct(Math.max(0.5, s.speed - 0.15))} and build it back up.`);

  return tips;
}
