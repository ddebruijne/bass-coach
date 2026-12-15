import { describe, expect, it } from 'vitest';
import { Matcher, type PlayedNote } from '../src/coach/matcher';
import { summarize } from '../src/coach/summary';
import type { ExpectedNote } from '../src/score/expected';

/** Eighth notes at 120 BPM (250 ms apart), 4 per bar... ish: barIndex = floor(i / 8). */
function notes(midis: number[], gapMs = 250): ExpectedNote[] {
  return midis.map((midi, i) => ({
    index: i,
    tick: i * 480,
    songMs: i * gapMs,
    beat: null as never,
    notes: [],
    midis: [midi],
    kind: 'pluck',
    optional: false,
    barIndex: Math.floor(i / 8),
    occurrence: 0,
    beatPhase: (i * 480) % 960,
    barOffset: (i * 480) % 3840,
  }));
}

const play = (perfMs: number, midi: number | null, extra: Partial<PlayedNote> = {}): PlayedNote => ({
  perfMs,
  midi,
  kind: 'pluck',
  approx: false,
  ...extra,
});

describe('Matcher', () => {
  it('judges timing and pitch, expires missed notes', () => {
    const m = new Matcher(notes([28, 31, 33, 35]));
    m.beginPass(0, null, 1, 1000, 1000); // song position 0 is heard at t=1000
    expect(m.play(play(1005, 28.1))).toMatchObject({ result: 'hit', timingClass: 'perfect', pitch: 'ok' });
    expect(m.play(play(1250 + 45, 31))).toMatchObject({ result: 'hit', timingClass: 'good' });
    expect(m.play(play(1500 - 80, 34))).toMatchObject({ result: 'wrong', timingClass: 'early' });
    expect(m.play(play(3000, 28))).toBeNull(); // nothing near: extra
    const missed = m.expire(1750 + 150 + 251);
    expect(missed.map((j) => j.note.index)).toEqual([3]);
    m.endPass(3000);
    const [pass] = m.takeFinishedPasses();
    expect(pass.extras).toBe(1);
    const s = summarize(pass, 60);
    expect(s).toMatchObject({ total: 4, hits: 2, wrong: 1, missed: 1, perfect: 1, good: 1, early: 1 });
  });

  it('accepts octave slips and prefers the right pitch between close notes', () => {
    const m = new Matcher(notes([28, 40, 33], 100));
    m.beginPass(0, null, 1, 0, 0);
    expect(m.play(play(2, 40))).toMatchObject({ note: { index: 0 }, pitch: 'octave', result: 'hit' });
    // 55 ms after note 1 and 45 ms before note 2, but pitch matches note 2.
    expect(m.play(play(155, 33))).toMatchObject({ note: { index: 2 }, result: 'hit' });
  });

  it('scales expected times with playback speed', () => {
    const m = new Matcher(notes([28, 31, 33, 35]));
    m.beginPass(0, null, 0.5, 0, 0); // half speed: notes 500 ms apart
    expect(m.play(play(500, 31))).toMatchObject({ note: { index: 1 }, timingClass: 'perfect' });
    expect(m.play(play(1010, 33))).toMatchObject({ note: { index: 2 }, timingClass: 'perfect' });
  });

  it('keeps a finished loop pass open for late detections', () => {
    const m = new Matcher(notes([28, 31, 33, 35, 36, 38, 40, 41]));
    // Loop over notes 4..7 (1000..2000 ms).
    m.beginPass(1000, 2000, 1, 0, 0);
    expect(m.play(play(1000, 36))).not.toBeNull();
    expect(m.play(play(1250, 38))).not.toBeNull();
    expect(m.play(play(1500, 40))).not.toBeNull();
    // Playback jumps back at t=2000 before the last note's detection arrives.
    m.beginPass(1000, 2000, 1, 1000, 2000);
    expect(m.play(play(1752, 41))).toMatchObject({ passId: 1, result: 'hit' });
    expect(m.play(play(2003, 36))).toMatchObject({ passId: 2, result: 'hit' });
    m.expire(2000 + 250 + 150 + 251);
    const finished = m.takeFinishedPasses();
    expect(finished.map((p) => p.id)).toEqual([1]);
    expect(summarize(finished[0], 60)).toMatchObject({ total: 4, hits: 4 });
  });

  it('drops notes that playback never reached when paused', () => {
    const m = new Matcher(notes([28, 31, 33, 35]));
    m.beginPass(0, null, 1, 0, 0);
    m.play(play(0, 28));
    m.endPass(300); // paused just after note 1
    m.expire(10_000);
    const [pass] = m.takeFinishedPasses();
    expect(summarize(pass, 60)).toMatchObject({ total: 2, hits: 1, missed: 1 });
  });
});

describe('summarize tips', () => {
  it('spots rushing, wrong-note patterns and a weak spot', () => {
    const midis = Array.from({ length: 16 }, (_, i) => (i % 2 ? 33 : 28));
    const m = new Matcher(notes(midis));
    m.beginPass(0, null, 1, 0, 0);
    midis.forEach((midi, i) => {
      const inBar2 = i >= 8;
      // Rush everything by 25 ms; in bar 2 play F1 (29) instead of E1 (28).
      m.play(play(i * 250 - 25, inBar2 && midi === 28 ? 29 : midi));
    });
    m.endPass(10_000);
    m.expire(10_000);
    const s = summarize(m.takeFinishedPasses()[0], 60);
    expect(s.meanMs).toBeCloseTo(-25);
    expect(s.tips.join('\n')).toMatch(/rushing/);
    expect(s.tips.join('\n')).toMatch(/F1 instead of E1 \(4x, bar 2\)/);
    expect(s.weakSpot).toMatchObject({ fromBar: 1, toBar: 1 });
  });
});
