import type * as alphaTab from '@coderline/alphatab';
import type { Judgement } from '../coach/matcher';
import { midiName } from '../score/expected';

type BoundsLookup = alphaTab.rendering.BoundsLookup;

/** Draws a marker on each judged note head, on top of the rendered tab. */
export class ScoreOverlay {
  private readonly layer: HTMLElement;
  private readonly markers = new Map<number, { el: HTMLElement; j: Judgement }>();
  private bounds: BoundsLookup | null = null;

  constructor(layer: HTMLElement) {
    this.layer = layer;
  }

  setBounds(bounds: BoundsLookup | null): void {
    this.bounds = bounds;
    for (const { el, j } of this.markers.values()) this.place(el, j);
  }

  clear(): void {
    this.layer.replaceChildren();
    this.markers.clear();
  }

  /** Removes markers of notes in [fromSongMs, toSongMs) before a pass replays them. */
  clearRange(fromSongMs: number, toSongMs: number | null): void {
    for (const [id, { el, j }] of this.markers) {
      if (j.note.songMs >= fromSongMs - 20 && (toSongMs === null || j.note.songMs < toSongMs)) {
        el.remove();
        this.markers.delete(id);
      }
    }
  }

  show(j: Judgement): void {
    const id = j.note.beat.id;
    this.markers.get(id)?.el.remove();
    const el = document.createElement('div');
    el.className = `mark ${markClass(j)}`;
    el.title = describe(j);
    if (j.result === 'wrong' && j.playedMidi !== null) {
      const label = document.createElement('span');
      label.textContent = midiName(j.playedMidi);
      el.append(label);
    }
    if (j.timingMs !== null && j.result !== 'missed') {
      // A tick shows where the attack landed: left = early, right = late (1 px per 4 ms).
      const tick = document.createElement('i');
      tick.style.left = `calc(50% + ${Math.max(-25, Math.min(25, j.timingMs / 4))}px)`;
      el.append(tick);
    }
    this.markers.set(id, { el, j });
    this.place(el, j);
    this.layer.append(el);
  }

  private place(el: HTMLElement, j: Judgement): void {
    const beatBounds = this.bounds?.findBeat(j.note.beat);
    const heads = beatBounds?.notes?.filter((n) => j.note.notes.includes(n.note)) ?? [];
    let x: number, y: number, w: number, h: number;
    if (heads.length > 0) {
      const xs = heads.map((n) => n.noteHeadBounds);
      x = Math.min(...xs.map((b) => b.x));
      y = Math.min(...xs.map((b) => b.y));
      w = Math.max(...xs.map((b) => b.x + b.w)) - x;
      h = Math.max(...xs.map((b) => b.y + b.h)) - y;
    } else if (beatBounds) {
      const b = beatBounds.visualBounds;
      ({ x, y, w, h } = b);
    } else {
      el.style.display = 'none';
      return;
    }
    const pad = 4;
    el.style.display = '';
    el.style.left = `${x - pad}px`;
    el.style.top = `${y - pad}px`;
    el.style.width = `${w + pad * 2}px`;
    el.style.height = `${h + pad * 2}px`;
  }
}

export function markClass(j: Judgement): string {
  if (j.result === 'missed') return 'missed';
  if (j.result === 'wrong') return 'wrong';
  if (j.timingClass === 'early' || j.timingClass === 'late') return 'off';
  return j.timingClass ?? 'good';
}

export function describe(j: Judgement): string {
  const expected = j.note.kind === 'dead' ? 'dead note' : j.note.midis.map(midiName).join('+');
  if (j.result === 'missed') return `Missed ${expected} (bar ${j.note.barIndex + 1})`;
  const timing = j.timingMs === null ? '' : `${Math.abs(Math.round(j.timingMs))} ms ${j.timingMs < 0 ? 'early' : 'late'}`;
  const pitch =
    j.result === 'wrong' && j.playedMidi !== null
      ? `played ${midiName(j.playedMidi)} instead of ${expected}`
      : j.pitch === 'octave'
        ? `${expected} (octave off)`
        : expected;
  return [pitch, timing].filter(Boolean).join(', ');
}
