import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { Matcher, type PlayedNote } from '../src/coach/matcher';
import { summarize, type RiffInfo } from '../src/coach/summary';
import type { ExpectedNote } from '../src/score/expected';
import { findBarPatterns } from '../src/score/patterns';

describe('findBarPatterns', () => {
  const riff = ':8 0.4 0.4 3.4 5.4 0.3 0.3 2.3 3.3';
  const tex = `\\track "Bass" \\staff {tabs} \\tuning (G2 D2 A1 E1)
    ${riff} | :4 0.4 3.4 5.4 3.4 | ${riff} | :4 0.4 0.4 3.4 5.4 |
    :8 0.4 0.4 3.4 5.4 0.3 0.3 2.3 4.3 | ${riff} | r.1 | r.1 | :4 0.4 3.4 5.4 3.4`;

  it('groups bars written out identically, ignoring rest bars', () => {
    const score = alphaTab.importer.ScoreLoader.loadAlphaTex(tex);
    const p = findBarPatterns(score.tracks[0]);
    // Bar 4 has the riff's frets in a different rhythm, bar 5 one different fret.
    expect(p.groups).toEqual([
      [0, 2, 5],
      [1, 8],
    ]);
    expect(p.groupOfBar.get(5)).toEqual([0, 2, 5]);
    expect(p.groupOfBar.has(4)).toBe(false);

    const bars = score.tracks[0].staves[0].bars;
    const beat = (bar: number, i: number) => bars[bar].voices[0].beats[i];
    expect(p.keyOf(beat(0, 3))).toBe(p.keyOf(beat(5, 3)));
    expect(p.keyOf(beat(0, 3))).not.toBe(p.keyOf(beat(0, 2)));
    expect(p.keyOf(beat(4, 3))).toBe(`beat${beat(4, 3).id}`);
  });
});

describe('riff trouble in the run summary', () => {
  // Four bars of four quarter notes at 120 BPM; bars 0 and 2 are the same riff, so are 1 and 3.
  const notes: ExpectedNote[] = Array.from({ length: 16 }, (_, i) => ({
    index: i,
    tick: i * 960,
    songMs: i * 500,
    beat: null as never,
    notes: [],
    midis: [i % 4 === 2 ? 31 : 28],
    kind: 'pluck',
    optional: false,
    barIndex: Math.floor(i / 4),
    occurrence: 0,
    beatPhase: 0,
    barOffset: (i % 4) * 960,
  }));
  const riffs: RiffInfo = {
    groupOfBar: new Map([
      [0, [0, 2]],
      [2, [0, 2]],
      [1, [1, 3]],
      [3, [1, 3]],
    ]),
    keyOf: (n) => `${n.barIndex % 2}:${n.barOffset}`,
  };
  const play = (perfMs: number, midi: number): PlayedNote => ({ perfMs, midi, kind: 'pluck', approx: false });

  it('points at the beat that goes wrong in every copy of the riff', () => {
    const m = new Matcher(notes);
    m.beginPass(0, null, 1, 0, 0);
    notes.forEach((n) => {
      // Beat 3 of bars 1 and 3 (the riff) gets an F#1 instead of G1; one late note in bar 1 too.
      const wrong = n.barIndex % 2 === 0 && n.barOffset === 1920;
      m.play(play(n.songMs + (n.index === 1 ? 90 : 0), wrong ? 30 : n.midis[0]));
    });
    m.endPass(20_000);
    m.expire(20_000);
    const s = summarize(m.takeFinishedPasses()[0], 60, riffs);
    expect(s.riff).toMatchObject({ bars: [0, 2], troubledBars: [0, 2], errors: 3, position: 'beat 3', detail: 'played F#1 instead of G1' });
    expect(s.tips.join('\n')).toContain('Bars 1 and 3 are the same riff, and 2 of them had mistakes, mostly beat 3 (played F#1 instead of G1). Loop bar 1');
  });

  it('stays quiet when only one copy has trouble', () => {
    const m = new Matcher(notes);
    m.beginPass(0, null, 1, 0, 0);
    notes.forEach((n) => m.play(play(n.songMs, n.barIndex === 0 && n.barOffset > 0 ? 40 : n.midis[0])));
    m.endPass(20_000);
    m.expire(20_000);
    expect(summarize(m.takeFinishedPasses()[0], 60, riffs).riff).toBeNull();
  });
});
