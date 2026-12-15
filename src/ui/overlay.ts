import type * as alphaTab from '@coderline/alphatab';
import type { Judgement } from '../coach/matcher';
import { midiName } from '../score/expected';

type BoundsLookup = alphaTab.rendering.BoundsLookup;
type Beat = alphaTab.model.Beat;
type Note = alphaTab.model.Note;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const PAD = 4;

/** Draws a marker on each judged note head, on top of the rendered tab, plus a ring around the selected note. */
export class ScoreOverlay {
  private readonly layer: HTMLElement;
  private readonly markers = new Map<number, { el: HTMLElement; j: Judgement; rect: Rect | null }>();
  private bounds: BoundsLookup | null = null;
  private selection: { el: HTMLElement; beat: Beat; notes: Note[] } | null = null;

  constructor(layer: HTMLElement) {
    this.layer = layer;
  }

  setBounds(bounds: BoundsLookup | null): void {
    this.bounds = bounds;
    for (const m of this.markers.values()) m.rect = this.place(m.el, m.j.note.beat, m.j.note.notes);
    if (this.selection) this.place(this.selection.el, this.selection.beat, this.selection.notes);
  }

  clear(): void {
    this.layer.replaceChildren();
    this.markers.clear();
    this.selection = null;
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
    const rect = this.place(el, j.note.beat, j.note.notes);
    this.markers.set(id, { el, j, rect });
    this.layer.append(el);
  }

  /** Rings the selected beat (or clears the ring with null). */
  select(beat: Beat | null, notes: Note[] = []): void {
    if (!beat) {
      this.selection?.el.remove();
      this.selection = null;
      return;
    }
    const el = this.selection?.el ?? document.createElement('div');
    el.className = 'mark-select';
    this.selection = { el, beat, notes };
    this.place(el, beat, notes);
    this.layer.append(el);
  }

  /** The judged beat under overlay coordinates (x, y), if any. */
  hitTest(x: number, y: number): Judgement | null {
    for (const { j, rect } of this.markers.values()) {
      if (rect && x >= rect.x - 2 && x <= rect.x + rect.w + 2 && y >= rect.y - 2 && y <= rect.y + rect.h + 2) return j;
    }
    return null;
  }

  private place(el: HTMLElement, beat: Beat, notes: Note[]): Rect | null {
    const beatBounds = this.bounds?.findBeat(beat);
    const heads = beatBounds?.notes?.filter((n) => notes.length === 0 || notes.includes(n.note)) ?? [];
    let r: Rect;
    if (heads.length > 0) {
      const bs = heads.map((n) => n.noteHeadBounds);
      const x = Math.min(...bs.map((b) => b.x));
      const y = Math.min(...bs.map((b) => b.y));
      r = { x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y };
    } else if (beatBounds) {
      const b = beatBounds.visualBounds;
      r = { x: b.x, y: b.y, w: b.w, h: b.h };
    } else {
      el.style.display = 'none';
      return null;
    }
    const rect = { x: r.x - PAD, y: r.y - PAD, w: r.w + PAD * 2, h: r.h + PAD * 2 };
    el.style.display = '';
    el.style.left = `${rect.x}px`;
    el.style.top = `${rect.y}px`;
    el.style.width = `${rect.w}px`;
    el.style.height = `${rect.h}px`;
    return rect;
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
  const ms = j.timingMs === null ? null : Math.round(j.timingMs);
  const timing = ms === null ? '' : ms === 0 ? 'dead on' : `${Math.abs(ms)} ms ${ms < 0 ? 'early' : 'late'}`;
  const pitch =
    j.result === 'wrong' && j.playedMidi !== null
      ? `played ${midiName(j.playedMidi)} instead of ${expected}`
      : j.pitch === 'octave'
        ? `${expected} (octave off)`
        : expected;
  return [pitch, timing].filter(Boolean).join(', ');
}
