import { describe, expect, it } from 'vitest';
import { BassDetector, type NoteEvent } from '../src/audio/dsp/detector';
import { inQuanta, renderBass, type SynthNote } from './synth';

function detect(notes: SynthNote[], seconds: number, sampleRate = 48000, noiseDb = -75): NoteEvent[] {
  const signal = renderBass(notes, sampleRate, seconds, noiseDb);
  const det = new BassDetector(sampleRate);
  const events: NoteEvent[] = [];
  inQuanta(signal, (block, frame) => {
    det.process(block, frame);
    events.push(...det.drainEvents());
  });
  return events;
}

function expectMatches(notes: SynthNote[], events: NoteEvent[], maxTimingMs: number, minPitchHits = notes.length) {
  expect(events.length).toBe(notes.length);
  let pitchHits = 0;
  notes.forEach((n, i) => {
    const e = events[i];
    expect(Math.abs(e.time - n.time) * 1000, `note ${i} timing`).toBeLessThan(maxTimingMs);
    if (e.midi !== null && Math.abs(e.midi - n.midi) < 0.5) pitchHits++;
  });
  expect(pitchHits).toBeGreaterThanOrEqual(minPitchHits);
}

describe('BassDetector', () => {
  it('detects separated plucks across the whole bass range', () => {
    const midis = [28, 33, 38, 43, 48, 23, 55, 40, 31, 67];
    const notes = midis.map((midi, i) => ({ time: 0.3 + i * 0.4, midi, dur: 0.37 }));
    const events = detect(notes, 4.6);
    expectMatches(notes, events, 6);
    expect(events.every((e) => e.kind === 'pluck' && !e.approx)).toBe(true);
  });

  it('keeps up with 16th notes at 120 BPM on the low strings', () => {
    const seq = [28, 31, 33, 31, 28, 35, 33, 31, 28, 28, 33, 33, 35, 36, 35, 33];
    const notes = seq.map((midi, i) => ({ time: 0.3 + i * 0.125, midi, dur: 0.11 }));
    const events = detect(notes, 2.5);
    expectMatches(notes, events, 6, 15);
  });

  it('detects re-plucks of a ringing note without damping', () => {
    const notes = Array.from({ length: 8 }, (_, i) => ({ time: 0.3 + i * 0.214, midi: 33, dur: 0.214 }));
    const events = detect(notes, 2.3);
    expectMatches(notes, events, 6);
  });

  it('reports a hammer-on as a legato pitch change', () => {
    const notes: SynthNote[] = [
      { time: 0.3, midi: 33, dur: 0.3 },
      { time: 0.6, midi: 35, dur: 0.3, legato: true },
    ];
    const events = detect(notes, 1.2);
    expect(events.length).toBe(2);
    expect(events[0]).toMatchObject({ kind: 'pluck' });
    expect(Math.abs(events[0].midi! - 33)).toBeLessThan(0.5);
    expect(events[1]).toMatchObject({ kind: 'legato' });
    expect(Math.abs(events[1].midi! - 35)).toBeLessThan(0.5);
    expect(Math.abs(events[1].time - 0.6) * 1000).toBeLessThan(15);
  });

  it('finds soft plucks that have no pick transient', () => {
    const seq = [28, 31, 33, 31, 28, 35, 33, 31, 28, 28, 33, 33, 35, 36, 35, 33];
    const sixteenths = seq.map((midi, i) => ({ time: 0.3 + i * 0.125, midi, dur: 0.11, click: 0 }));
    expectMatches(sixteenths, detect(sixteenths, 2.5), 12);
    const replucks = Array.from({ length: 8 }, (_, i) => ({ time: 0.3 + i * 0.214, midi: 33, dur: 0.214, click: 0 }));
    expectMatches(replucks, detect(replucks, 2.3), 10);
  });

  it('works at 44.1 kHz and at a low input level', () => {
    const notes = [28, 35, 40, 45].map((midi, i) => ({ time: 0.3 + i * 0.35, midi, dur: 0.3, amp: 0.03 }));
    const events = detect(notes, 1.9, 44100);
    expectMatches(notes, events, 6);
  });

  it('stays silent on background noise', () => {
    expect(detect([], 2, 48000, -60)).toEqual([]);
  });
});
