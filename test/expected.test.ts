import { existsSync, readFileSync } from 'node:fs';
import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { TempoMap, extractExpected, findBassTrack } from '../src/score/expected';

function prepare(score: alphaTab.model.Score) {
  const gen = new alphaTab.midi.MidiFileGenerator(score, new alphaTab.Settings(), new alphaTab.midi.AlphaSynthMidiFileHandler(new alphaTab.midi.MidiFile()));
  gen.generate();
  const tempo = TempoMap.fromLookup(gen.tickLookup);
  return { lookup: gen.tickLookup, tempo };
}

describe('TempoMap', () => {
  it('converts ticks to ms across tempo changes and back', () => {
    const map = new TempoMap([
      { tick: 0, tempo: 120 },
      { tick: 3840, tempo: 60 },
    ]);
    expect(map.tickToMs(960)).toBeCloseTo(500);
    expect(map.tickToMs(3840)).toBeCloseTo(2000);
    expect(map.tickToMs(4800)).toBeCloseTo(3000);
    expect(map.msToTick(3000)).toBeCloseTo(4800);
  });
});

describe('extractExpected', () => {
  const tex = `\\title "Test" \\tempo 100
    \\track "Guitar" \\staff {tabs} \\instrument 27 :4 0.6 0.6 0.6 0.6
    \\track "Bass" \\staff {tabs} \\tuning (G2 D2 A1 E1) \\instrument 33
    \\ro \\rc 2 :8 0.4 0.4 3.4 5.4 5.3 7.3{h} 9.3 x.4 | \\tempo 150 :4 3.2 3.2{t} 0.4 0.4`;

  it('unrolls repeats, skips tie targets and classifies notes', () => {
    const score = alphaTab.importer.ScoreLoader.loadAlphaTex(tex);
    expect(findBassTrack(score)).toBe(1);
    const { lookup, tempo } = prepare(score);
    const notes = extractExpected(score.tracks[1], lookup, tempo);

    // 8 notes x 2 passes, then 3 (the tied note is not a new attack).
    expect(notes.length).toBe(19);
    expect(notes.map((n) => n.occurrence).slice(0, 16)).toEqual([...Array(8).fill(0), ...Array(8).fill(1)]);
    expect(notes[5].kind).toBe('pluck'); // hammer-on origin
    expect(notes[6].kind).toBe('legato');
    expect(notes[7].kind).toBe('dead');
    expect(notes[0].midis).toEqual([28]);
    expect(notes[3].midis).toEqual([33]);

    // 8ths at 100 BPM = 300 ms apart; second pass starts at bar 2 = 2400 ms.
    expect(notes[1].songMs).toBeCloseTo(300);
    expect(notes[8].songMs).toBeCloseTo(2400);
    // Bar 3 at 150 BPM: quarters 400 ms apart, tied note skipped.
    expect(notes[16].songMs).toBeCloseTo(4800);
    expect(notes[17].songMs - notes[16].songMs).toBeCloseTo(800);
    expect(notes.every((n, i) => i === 0 || n.tick >= notes[i - 1].tick)).toBe(true);
  });

  const sample = '/Volumes/DockerContainerData/itsmytabs/tabs/21/tab.gp';
  it.skipIf(!existsSync(sample))('handles a real Guitar Pro 7 file', () => {
    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(readFileSync(sample)));
    const bass = findBassTrack(score);
    expect(score.tracks[bass].name).toMatch(/bass/i);
    const { lookup, tempo } = prepare(score);
    const notes = extractExpected(score.tracks[bass], lookup, tempo);
    expect(notes.length).toBe(737 - 37); // notes minus tie targets
    expect(notes.every((n) => n.midis.every((m) => m >= 28 && m <= 70))).toBe(true);
    const last = notes[notes.length - 1];
    expect(last.songMs / 1000).toBeGreaterThan(60);
  });
});
