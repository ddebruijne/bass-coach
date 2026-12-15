import type * as alphaTab from '@coderline/alphatab';

type Track = alphaTab.model.Track;
type Bar = alphaTab.model.Bar;
type Beat = alphaTab.model.Beat;

/**
 * Bars of one track that are written out identically (same rhythm, strings,
 * frets and techniques). Repeat signs already reuse the same bar; this finds
 * riffs that the tab spells out again.
 */
export interface BarPatterns {
  /** Groups of two or more identical bars, zero-based bar indexes in order. */
  groups: number[][];
  /** Bar index -> its group, for bars that have twins. */
  groupOfBar: Map<number, number[]>;
  /** Same key for the same beat position in identical bars; the beat's own id otherwise. */
  keyOf(beat: Beat): string;
}

function barSignature(bar: Bar): string | null {
  if (bar.isEmpty || bar.isRestOnly) return null;
  return bar.voices
    .map((voice) =>
      voice.beats
        .map((b) => {
          const head = `${b.playbackStart}/${b.playbackDuration}/${b.graceType}`;
          if (b.isRest || b.notes.length === 0) return `${head}r`;
          const notes = [...b.notes]
            .sort((x, y) => x.string - y.string)
            .map(
              (n) =>
                `${n.string}.${n.fret}` +
                `${n.isDead ? 'x' : ''}${n.isTieDestination ? 't' : ''}${n.isHammerPullDestination ? 'h' : ''}` +
                `${n.isGhost ? 'g' : ''}${n.harmonicType ? `n${n.harmonicType}` : ''}${n.slideOutType ? `s${n.slideOutType}` : ''}`,
            );
          return `${head}${notes.join(',')}`;
        })
        .join(' '),
    )
    .join(' | ');
}

export function findBarPatterns(track: Track): BarPatterns {
  const bars = track.staves[0]?.bars ?? [];
  const bySignature = new Map<string, number[]>();
  const signatureOf = new Map<number, string>();
  for (const bar of bars) {
    const sig = barSignature(bar);
    if (sig === null) continue;
    signatureOf.set(bar.index, sig);
    bySignature.set(sig, [...(bySignature.get(sig) ?? []), bar.index]);
  }
  const groups = [...bySignature.values()].filter((g) => g.length > 1).sort((a, b) => a[0] - b[0]);
  const groupOfBar = new Map<number, number[]>();
  const groupId = new Map<number, number>();
  groups.forEach((g, i) => g.forEach((b) => (groupOfBar.set(b, g), groupId.set(b, i))));
  return {
    groups,
    groupOfBar,
    keyOf(beat: Beat): string {
      const bar = beat.voice.bar.index;
      const g = groupId.get(bar);
      return g === undefined ? `beat${beat.id}` : `riff${g}:${beat.voice.index}:${beat.index}`;
    },
  };
}
