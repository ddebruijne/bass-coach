import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { CALIBRATION_TEX, DEMO_TEX } from '../src/score/exercises';
import { TempoMap, extractExpected, findBassTrack } from '../src/score/expected';

function expected(tex: string) {
  const score = alphaTab.importer.ScoreLoader.loadAlphaTex(tex);
  const gen = new alphaTab.midi.MidiFileGenerator(score, new alphaTab.Settings(), new alphaTab.midi.AlphaSynthMidiFileHandler(new alphaTab.midi.MidiFile()));
  gen.generate();
  const bass = findBassTrack(score);
  return { score, bass, notes: extractExpected(score.tracks[bass], gen.tickLookup, TempoMap.fromLookup(gen.tickLookup)), lookup: gen.tickLookup };
}

describe('built-in exercises', () => {
  it('demo parses into full bars with the repeat unrolled', () => {
    const { score, bass, notes, lookup } = expected(DEMO_TEX);
    expect(score.tracks.map((t) => t.name)).toEqual(['Bass', 'Drums']);
    expect(bass).toBe(0);
    expect(lookup.masterBars.map((m) => m.masterBar.index)).toEqual([0, 1, 2, 3, 0, 1, 2, 3, 4, 5]);
    for (const track of score.tracks) {
      for (const bar of track.staves[0].bars) expect(bar.calculateDuration(), `${track.name} bar ${bar.index + 1}`).toBe(3840);
    }
    expect(notes.some((n) => n.kind === 'legato')).toBe(true);
    expect(notes.some((n) => n.kind === 'dead')).toBe(true);
  });

  it('calibration is 32 quarter notes on A1', () => {
    const { notes } = expected(CALIBRATION_TEX);
    expect(notes.length).toBe(32);
    expect(new Set(notes.map((n) => n.midis[0]))).toEqual(new Set([33]));
    expect(notes[1].songMs).toBeCloseTo(60000 / 90);
  });
});
