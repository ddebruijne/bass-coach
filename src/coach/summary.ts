import { midiName, type ExpectedNote } from '../score/expected';
import { barList, beatPosition } from './explain';
import type { Judgement, Pass } from './matcher';

/** Which bars are written out identically (see score/patterns.ts). */
export interface RiffInfo {
  groupOfBar: Map<number, number[]>;
  /** Same key for the same beat position in identical bars. */
  keyOf(note: ExpectedNote): string;
}

/** A riff (set of identical bars) that went wrong in more than one place this pass. */
export interface RiffTrouble {
  /** All bars with this riff, zero-based. */
  bars: number[];
  /** The ones that had mistakes this pass. */
  troubledBars: number[];
  errors: number;
  total: number;
  /** The beat inside the bar that went wrong in the most occurrences, e.g. "beat 3 &". */
  position: string | null;
  /** What went wrong there, e.g. "played A1 instead of G1". */
  detail: string | null;
}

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
  riff: RiffTrouble | null;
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

export function summarize(pass: Pass, goodMs: number, riffs?: RiffInfo): PassSummary {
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
    riff: null,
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
  if (riffs) s.riff = findRiffTrouble(js, riffs);
  s.tips = coachingTips(s, js, timed);
  return s;
}

function findRiffTrouble(js: Judgement[], riffs: RiffInfo): RiffTrouble | null {
  const byGroup = new Map<string, { group: number[]; list: Judgement[] }>();
  for (const j of js) {
    const group = riffs.groupOfBar.get(j.note.barIndex);
    if (!group) continue;
    const key = group.join(',');
    const entry = byGroup.get(key) ?? { group, list: [] };
    entry.list.push(j);
    byGroup.set(key, entry);
  }
  let best: RiffTrouble | null = null;
  for (const { group, list } of byGroup.values()) {
    if (new Set(list.map((j) => j.note.barIndex)).size < 2) continue;
    const errors = list.filter(isError);
    const troubledBars = [...new Set(errors.map((j) => j.note.barIndex))].sort((a, b) => a - b);
    if (errors.length < 3 || troubledBars.length < 2 || errors.length / list.length < 0.2) continue;
    if (best && errors.length <= best.errors) continue;

    // The beat position that went wrong in the most occurrences of the riff.
    const byKey = new Map<string, Judgement[]>();
    for (const j of errors) byKey.set(riffs.keyOf(j.note), [...(byKey.get(riffs.keyOf(j.note)) ?? []), j]);
    const barsOf = (l: Judgement[]) => new Set(l.map((j) => j.note.barIndex)).size;
    const spot = [...byKey.values()].filter((l) => barsOf(l) >= 2).sort((a, b) => barsOf(b) - barsOf(a))[0];
    best = {
      bars: group,
      troubledBars,
      errors: errors.length,
      total: list.length,
      position: spot ? beatPosition(spot[0].note.barOffset) : null,
      detail: spot ? describeSpot(spot) : null,
    };
  }
  return best;
}

/** The most common way a spot went wrong. */
function describeSpot(l: Judgement[]): string {
  const wrong = l.filter((j) => j.result === 'wrong' && j.playedMidi !== null);
  const missed = l.filter((j) => j.result === 'missed');
  const off = l.filter((j) => j.result === 'hit' && j.timingMs !== null);
  if (wrong.length >= missed.length && wrong.length >= off.length) {
    const counts = new Map<string, number>();
    for (const j of wrong) counts.set(midiName(j.playedMidi!), (counts.get(midiName(j.playedMidi!)) ?? 0) + 1);
    const played = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    return `played ${played} instead of ${midiName(wrong[0].note.midis[0])}`;
  }
  if (missed.length >= off.length) return 'missed';
  const avg = Math.round(mean(off.map((j) => j.timingMs!)));
  return `${Math.abs(avg)} ms ${avg < 0 ? 'early' : 'late'}`;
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

  if (s.riff) {
    const r = s.riff;
    const where = r.position ? `, mostly ${r.position} (${r.detail})` : '';
    tips.push(
      `Bars ${barList(r.bars)} are the same riff, and ${r.troubledBars.length} of them had mistakes${where}. ` +
        `Loop bar ${r.troubledBars[0] + 1} until it's clean; the others will follow.`,
    );
  }

  const weakInRiff = s.weakSpot && s.riff?.bars.includes(s.weakSpot.fromBar);
  if (s.weakSpot && !weakInRiff) {
    const range = s.weakSpot.fromBar === s.weakSpot.toBar ? bar(s.weakSpot.fromBar) : `bars ${s.weakSpot.fromBar + 1}-${s.weakSpot.toBar + 1}`;
    tips.push(`Most trouble in ${range} (${s.weakSpot.errors} of ${s.weakSpot.total} notes off). Loop it on its own.`);
  }

  if (s.accuracy >= 0.95 && s.onTime >= 0.85) tips.push(`Clean pass at ${pct(s.speed)} speed. Try it 5% faster.`);
  else if (s.accuracy < 0.7 && s.speed > 0.5) tips.push(`Under 70% of notes landed. Drop the speed to ${pct(Math.max(0.5, s.speed - 0.15))} and build it back up.`);

  return tips;
}
