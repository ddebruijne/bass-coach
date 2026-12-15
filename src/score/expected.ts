import * as alphaTab from '@coderline/alphatab';

type Score = alphaTab.model.Score;
type Track = alphaTab.model.Track;
type Beat = alphaTab.model.Beat;
type Note = alphaTab.model.Note;
type MidiTickLookup = alphaTab.midi.MidiTickLookup;

/**
 * pluck: needs an attack at the right pitch.
 * legato: hammer-on, pull-off or legato slide target; sounds without a new attack.
 * dead / harmonic: only the timing is judged.
 */
export type NoteKind = 'pluck' | 'legato' | 'dead' | 'harmonic';

export interface ExpectedNote {
  /** Position in playback order (repeats unrolled). */
  index: number;
  /** Absolute playback tick. */
  tick: number;
  /** Milliseconds from the song start at 100% speed. */
  songMs: number;
  beat: Beat;
  notes: Note[];
  /** Sounding MIDI pitch of each note in the beat. */
  midis: number[];
  kind: NoteKind;
  /** Ghost and grace notes: credited when played, not counted when skipped. */
  optional: boolean;
  /** Zero-based master bar index. */
  barIndex: number;
  /** Which time through this bar (repeats). */
  occurrence: number;
  /** Tick offset within the quarter note (0 = on the beat, 480 = offbeat 8th...). */
  beatPhase: number;
  /** Tick offset of the beat within its bar. */
  barOffset: number;
}

const QUARTER = 960;

export class TempoMap {
  private readonly ticks: number[] = [];
  private readonly tempos: number[] = [];
  private readonly ms: number[] = [];

  constructor(points: { tick: number; tempo: number }[]) {
    const sorted = [...points].sort((a, b) => a.tick - b.tick);
    if (sorted.length === 0 || sorted[0].tick > 0) sorted.unshift({ tick: 0, tempo: sorted[0]?.tempo ?? 120 });
    for (const p of sorted) {
      const n = this.ticks.length;
      if (n > 0 && this.ticks[n - 1] === p.tick) {
        this.tempos[n - 1] = p.tempo;
        continue;
      }
      if (n > 0 && this.tempos[n - 1] === p.tempo) continue;
      const ms = n === 0 ? 0 : this.ms[n - 1] + this.span(p.tick - this.ticks[n - 1], this.tempos[n - 1]);
      this.ticks.push(p.tick);
      this.tempos.push(p.tempo);
      this.ms.push(ms);
    }
  }

  static fromLookup(lookup: MidiTickLookup): TempoMap {
    return new TempoMap(lookup.masterBars.flatMap((mb) => mb.tempoChanges.map((c) => ({ tick: c.tick, tempo: c.tempo }))));
  }

  tickToMs(tick: number): number {
    const i = this.find(this.ticks, tick);
    return this.ms[i] + this.span(tick - this.ticks[i], this.tempos[i]);
  }

  msToTick(ms: number): number {
    const i = this.find(this.ms, ms);
    return this.ticks[i] + ((ms - this.ms[i]) * this.tempos[i] * QUARTER) / 60000;
  }

  tempoAt(tick: number): number {
    return this.tempos[this.find(this.ticks, tick)];
  }

  private span(ticks: number, tempo: number): number {
    return (ticks * 60000) / (tempo * QUARTER);
  }

  private find(arr: number[], value: number): number {
    let lo = 0;
    let hi = arr.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (arr[mid] <= value) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
}

/** Index of the track that most looks like a bass part, or -1. */
export function findBassTrack(score: Score): number {
  let best = -1;
  let bestScore = 0;
  for (const track of score.tracks) {
    const staff = track.staves[0];
    if (!staff || track.isPercussion || staff.isPercussion || staff.tuning.length === 0) continue;
    let s = 0;
    if (/bass/i.test(track.name) && !/drum|kick/i.test(track.name)) s += 4;
    const program = track.playbackInfo.program;
    if (program >= 32 && program <= 39) s += 3;
    const lowest = Math.min(...staff.tuning);
    if (lowest <= 31) s += 3; // G1 or lower: no guitar goes there
    if (staff.tuning.length >= 4 && staff.tuning.length <= 6 && lowest <= 33) s += 1;
    if (s > bestScore) {
      bestScore = s;
      best = track.index;
    }
  }
  return best;
}

function kindOf(note: Note): NoteKind {
  if (note.isDead) return 'dead';
  if (note.harmonicType !== alphaTab.model.HarmonicType.None) return 'harmonic';
  if (note.isHammerPullDestination) return 'legato';
  const origin = note.slideOrigin;
  if (origin && origin.slideOutType === alphaTab.model.SlideOutType.Legato) return 'legato';
  return 'pluck';
}

/** Every attack the player should make on `track`, in playback order. */
export function extractExpected(track: Track, lookup: MidiTickLookup, tempo: TempoMap): ExpectedNote[] {
  const staff = track.staves[0];
  const occurrences = new Map<number, number>();
  const out: ExpectedNote[] = [];
  for (const mb of lookup.masterBars) {
    const barIndex = mb.masterBar.index;
    const occurrence = occurrences.get(barIndex) ?? 0;
    occurrences.set(barIndex, occurrence + 1);
    const bar = staff.bars[barIndex];
    if (!bar) continue;
    for (const voice of bar.voices) {
      for (const beat of voice.beats) {
        if (beat.isRest || beat.isEmpty) continue;
        const notes = beat.notes.filter((n) => !n.isTieDestination && n.isVisible);
        if (notes.length === 0) continue;
        const lowest = notes.reduce((a, b) => (b.realValue < a.realValue ? b : a));
        const tick = mb.start + beat.playbackStart;
        out.push({
          index: 0,
          tick,
          songMs: tempo.tickToMs(tick),
          beat,
          notes,
          midis: notes.map((n) => n.realValue),
          kind: kindOf(lowest),
          optional: beat.graceType !== alphaTab.model.GraceType.None || notes.every((n) => n.isGhost),
          barIndex,
          occurrence,
          beatPhase: beat.playbackStart % QUARTER,
          barOffset: beat.playbackStart,
        });
      }
    }
  }
  out.sort((a, b) => a.tick - b.tick);
  out.forEach((n, i) => (n.index = i));
  return out;
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiName(midi: number): string {
  const m = Math.round(midi);
  return `${NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
}
