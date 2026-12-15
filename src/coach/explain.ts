// Turns a judged note into words: where on the neck a wrong note was probably
// played, how far off the timing was in musical terms, and where the note sits.

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function pitchClass(midi: number): string {
  return NAMES[((Math.round(midi) % 12) + 12) % 12];
}

const INTERVALS: Record<number, string> = {
  1: 'a semitone',
  2: 'a whole step',
  3: 'a minor third',
  4: 'a major third',
  5: 'a fourth',
  6: 'a tritone',
  7: 'a fifth',
  8: 'a minor sixth',
  9: 'a major sixth',
  10: 'a minor seventh',
  11: 'a major seventh',
  12: 'an octave',
};

/** "a semitone low", "a fourth high", "an octave and a whole step high". */
export function intervalWords(semitones: number): string {
  const n = Math.abs(Math.round(semitones));
  if (n === 0) return 'the same pitch';
  const dir = semitones > 0 ? 'high' : 'low';
  if (n <= 12) return `${INTERVALS[n]} ${dir}`;
  const rest = n % 12;
  return rest === 0 ? `${Math.floor(n / 12)} octaves ${dir}` : `an octave and ${INTERVALS[rest]} ${dir}`;
}

export interface Position {
  /** alphaTab numbering: 1 = lowest string. */
  string: number;
  fret: number;
}

/**
 * The fret position that most plausibly produced `playedMidi` when the player
 * meant to play `expected`. Mistakes are usually a fret or two off on the same
 * string, or the right fret on a neighbouring string.
 * `tuning` lists open-string pitches lowest string first.
 */
export function likelyPosition(expected: Position, playedMidi: number, tuning: number[], maxFret = 24): Position | null {
  const target = Math.round(playedMidi);
  let best: Position | null = null;
  let bestCost = Infinity;
  tuning.forEach((open, i) => {
    const fret = target - open;
    if (fret < 0 || fret > maxFret) return;
    const string = i + 1;
    const stringJump = Math.abs(string - expected.string);
    const fretJump = Math.abs(fret - expected.fret);
    const cost = stringJump === 0 ? fretJump : stringJump * 1.5 + fretJump;
    if (cost < bestCost) {
      bestCost = cost;
      best = { string, fret };
    }
  });
  return best;
}

function fretWord(fret: number): string {
  return fret === 0 ? 'open' : `fret ${fret}`;
}

/** One sentence on what was probably played instead, e.g. "Probably fret 2 instead of 3 on the E string (one fret low)." */
export function explainPosition(expected: Position, playedMidi: number, tuning: number[]): string | null {
  const pos = likelyPosition(expected, playedMidi, tuning);
  if (!pos) return null;
  const name = (s: number) => `${pitchClass(tuning[s - 1])} string`;
  if (pos.string === expected.string) {
    const d = pos.fret - expected.fret;
    const frets = Math.abs(d) === 1 ? 'one fret' : `${Math.abs(d)} frets`;
    return `Probably ${fretWord(pos.fret)} instead of ${fretWord(expected.fret)} on the ${name(pos.string)} (${frets} ${d > 0 ? 'too high' : 'too low'}).`;
  }
  if (pos.fret === expected.fret) {
    const fret = pos.fret === 0 ? 'both open' : `same fret ${pos.fret}`;
    return `Probably the ${name(pos.string)} instead of the ${name(expected.string)}, ${fret}.`;
  }
  return `Probably ${fretWord(pos.fret)} on the ${name(pos.string)} (you wanted ${fretWord(expected.fret)} on the ${name(expected.string)}).`;
}

/** "42 ms late, about a 32nd note at this tempo" (speed scales the tempo). */
export function timingWords(ms: number, tempoBpm: number, speed: number): string {
  const a = Math.round(Math.abs(ms));
  const base = a === 0 ? 'dead on' : `${a} ms ${ms < 0 ? 'early' : 'late'}`;
  const sixteenth = 60000 / (tempoBpm * speed) / 4;
  if (a >= sixteenth * 0.75) return `${base}, about a 16th note`;
  if (a >= sixteenth * 0.375) return `${base}, about a 32nd note`;
  return base;
}

const PHASE: Record<number, string> = { 0: '', 240: ' e', 480: ' &', 720: ' a', 320: ' trip', 640: ' let' };

/** "beat 3 &" from a beat's offset inside its bar (ticks, 960 per quarter). */
export function beatPosition(playbackStart: number): string {
  const beat = Math.floor(playbackStart / 960) + 1;
  const phase = PHASE[playbackStart % 960];
  return `beat ${beat}${phase ?? '+'}`;
}

/** "bar 12, beat 3 &". */
export function beatLabel(barIndex: number, playbackStart: number): string {
  return `bar ${barIndex + 1}, ${beatPosition(playbackStart)}`;
}

/** "14, 18 and 22" from zero-based bar indexes. */
export function barList(bars: number[]): string {
  const n = bars.map((b) => String(b + 1));
  return n.length <= 1 ? (n[0] ?? '') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}
