import { describe, expect, it } from 'vitest';
import { beatLabel, explainPosition, intervalWords, likelyPosition, timingWords } from '../src/coach/explain';

const BASS4 = [28, 33, 38, 43]; // E A D G, lowest first

describe('explain', () => {
  it('names intervals', () => {
    expect(intervalWords(-1)).toBe('a semitone low');
    expect(intervalWords(5)).toBe('a fourth high');
    expect(intervalWords(14)).toBe('an octave and a whole step high');
  });

  it('prefers a fret slip on the same string', () => {
    // Wanted G1 = E string fret 3, played F#1.
    expect(likelyPosition({ string: 1, fret: 3 }, 30, BASS4)).toEqual({ string: 1, fret: 2 });
    expect(explainPosition({ string: 1, fret: 3 }, 30.2, BASS4)).toBe('Probably fret 2 instead of fret 3 on the E string (one fret too low).');
  });

  it('spots the right fret on the neighbouring string', () => {
    // Wanted G1 (E string fret 3), played C2 = A string fret 3.
    expect(explainPosition({ string: 1, fret: 3 }, 36, BASS4)).toBe('Probably the A string instead of the E string, same fret 3.');
    expect(explainPosition({ string: 2, fret: 0 }, 28, BASS4)).toBe('Probably the E string instead of the A string, both open.');
  });

  it('falls back to the nearest other position', () => {
    // Wanted A1 open, played D#2: one string over and one fret up beats 6 frets up the A string.
    expect(explainPosition({ string: 2, fret: 0 }, 39, BASS4)).toBe('Probably fret 1 on the D string (you wanted open on the A string).');
    // Wanted A1 open, played B1: two frets up the same string.
    expect(explainPosition({ string: 2, fret: 0 }, 35, BASS4)).toBe('Probably fret 2 instead of open on the A string (2 frets too high).');
  });

  it('describes timing in note values', () => {
    // 120 BPM: a 16th is 125 ms, a 32nd 62.5 ms.
    expect(timingWords(-10, 120, 1)).toBe('10 ms early');
    expect(timingWords(50, 120, 1)).toBe('50 ms late, about a 32nd note');
    expect(timingWords(110, 120, 1)).toBe('110 ms late, about a 16th note');
    // Half speed: the same 50 ms is under a 64th.
    expect(timingWords(50, 120, 0.5)).toBe('50 ms late');
  });

  it('labels beat positions', () => {
    expect(beatLabel(0, 0)).toBe('bar 1, beat 1');
    expect(beatLabel(11, 2 * 960 + 480)).toBe('bar 12, beat 3 &');
    expect(beatLabel(3, 720)).toBe('bar 4, beat 1 a');
  });
});
