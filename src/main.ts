import * as alphaTab from '@coderline/alphatab';
import './style.css';
import type { ChannelChoice } from './audio/detector-worklet';
import { freqToMidi } from './audio/dsp/yin';
import { AudioInput, type HeardNote, type InputStatus } from './audio/input';
import { PlaybackClock } from './coach/clock';
import { DEFAULT_MATCH, Matcher, STRICTNESS, type Judgement, type MatchSettings, type Pass, type PlayedNote } from './coach/matcher';
import { barList, beatLabel, explainPosition, intervalWords, pitchClass, timingWords } from './coach/explain';
import { summarize, type PassSummary, type RiffInfo } from './coach/summary';
import { addHistory, loadHistory, loadSettings, saveSettings, type BassMix, type HistoryEntry, type Strictness } from './app/storage';
import { TempoMap, extractExpected, findBassTrack, midiName, type ExpectedNote } from './score/expected';
import { CALIBRATION_TEX, DEMO_TEX } from './score/exercises';
import { findBarPatterns, type BarPatterns } from './score/patterns';
import { ScoreOverlay, describe, markClass } from './ui/overlay';

type Score = alphaTab.model.Score;
type Track = alphaTab.model.Track;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const pct = (x: number) => `${Math.round(x * 100)}%`;

const settings = loadSettings();
const input = new AudioInput();
const clock = new PlaybackClock();
const overlay = new ScoreOverlay($('overlay'));

interface Song {
  score: Score;
  track: Track;
  key: string;
  tempo: TempoMap;
  notes: ExpectedNote[];
  /** Bars the tab writes out identically. */
  patterns: BarPatterns;
  riffs: RiffInfo;
}

let song: Song | null = null;
let matcher: Matcher | null = null;
let playing = false;
let mode: 'practice' | 'calibrate' = 'practice';
let saved: { score: Score; trackIndex: number; speed: number; looping: boolean } | null = null;
/** Message to show once the next score has loaded (loading replaces the status line). */
let afterLoad: { msg: string; error: boolean } | null = null;

// ---------------------------------------------------------------- alphaTab

// The alphaTab Vite plugin copies the music font and soundfont to /font and
// /soundfont. Say so explicitly: in a production build alphaTab would otherwise
// look for the font next to its own script (/assets/font) and never render.
const BASE = import.meta.env.BASE_URL;

const api = new alphaTab.AlphaTabApi($('alphaTab'), {
  core: { includeNoteBounds: true, fontDirectory: `${BASE}font/` },
  display: { staveProfile: settings.notation ? 'ScoreTab' : 'Tab', layoutMode: 'Page' },
  player: {
    enablePlayer: true,
    playerMode: 'EnabledSynthesizer',
    soundFont: `${BASE}soundfont/sonivox.sf2`,
    scrollElement: $('score'),
    enableCursor: true,
    enableAnimatedBeatCursor: true,
    enableUserInteraction: true,
    positionUpdateIntervalInMilliseconds: 15,
  },
});

function status(msg: string, error = false): void {
  const el = $('status');
  el.textContent = msg;
  el.classList.toggle('error', error);
}

function banner(msg: string | null): void {
  const el = $('banner');
  el.hidden = !msg;
  el.textContent = msg ?? '';
}

api.error.on((e) => status(`alphaTab: ${e.message}`, true));
api.soundFontLoaded.on(() => status('Sound loaded. Open a tab or play the demo.'));
api.renderFinished.on(() => overlay.setBounds(api.boundsLookup));
api.postRenderFinished.on(() => overlay.setBounds(api.boundsLookup));

function showScore(score: Score, trackIndex?: number): void {
  const bass = trackIndex ?? findBassTrack(score);
  const index = bass >= 0 ? bass : 0;
  song = null;
  matcher = null;
  overlay.clear();
  api.renderScore(score, [index]);
}

/** Called once the player has generated MIDI for the score, so the tick lookup exists. */
function buildSong(): void {
  const score = api.score;
  const lookup = api.tickCache;
  if (!score || !lookup) return;
  const track = api.tracks[0] ?? score.tracks[0];
  const tempo = TempoMap.fromLookup(lookup);
  const previous = song;
  song = {
    score,
    track,
    key: `${score.title}|${score.artist}|${track.name}`,
    tempo,
    notes: extractExpected(track, lookup, tempo),
    patterns: findBarPatterns(track),
    riffs: { groupOfBar: new Map(), keyOf: () => '' },
  };
  const patterns = song.patterns;
  song.riffs = { groupOfBar: patterns.groupOfBar, keyOf: (n) => patterns.keyOf(n.beat) };
  matcher = new Matcher(song.notes, matchSettings());
  attempts.clear();
  riffAttempts.clear();
  selectBeat(null);
  if (previous && previous.score === score && previous.track !== track) applyBassMix(previous.track, 'full');
  applyBassMix(track, mode === 'calibrate' ? 'quiet' : settings.bassMix);
  renderSongInfo();
  renderHistory();
  $('play-btn').toggleAttribute('disabled', false);
  $('stop-btn').toggleAttribute('disabled', false);
  if (afterLoad) status(afterLoad.msg, afterLoad.error);
  else status(`${song.notes.length} notes to play on "${track.name}".${input.running ? '' : ' Click "Start listening" to get feedback.'}`);
  afterLoad = null;
}

api.midiLoaded.on(() => buildSong());

function matchSettings(): MatchSettings {
  if (mode === 'calibrate') return { ...DEFAULT_MATCH, maxWindowMs: 300, ignorePitch: true };
  return { ...DEFAULT_MATCH, ...STRICTNESS[settings.strictness] };
}

function applyBassMix(track: Track, mix: BassMix): void {
  api.changeTrackMute([track], mix === 'off');
  api.changeTrackVolume([track], mix === 'quiet' ? 0.35 : 1);
}

function renderSongInfo(): void {
  if (!song) return;
  const { score, track } = song;
  $('song-title').textContent = [score.title || 'Untitled', score.artist].filter(Boolean).join(' – ');
  const select = $<HTMLSelectElement>('track-select');
  select.replaceChildren(
    ...score.tracks
      .filter((t) => !t.isPercussion && t.staves[0]?.tuning.length > 0)
      .map((t) => {
        const tuning = t.staves[0].tuning.map((m) => midiName(m).replace(/-?\d+$/, '')).reverse().join('');
        return new Option(`${t.name} (${t.staves[0].tuning.length}-string ${tuning})`, String(t.index), false, t === track);
      }),
  );
  select.disabled = mode === 'calibrate';
}

$<HTMLSelectElement>('track-select').addEventListener('change', (e) => {
  if (!song) return;
  const t = song.score.tracks[Number((e.target as HTMLSelectElement).value)];
  overlay.clear();
  api.renderTracks([t]);
  // renderTracks keeps the MIDI, so rebuild the expected notes right away.
  queueMicrotask(buildSong);
});

// ---------------------------------------------------------------- loading

async function loadBytes(data: Uint8Array, name: string): Promise<void> {
  try {
    if (mode === 'calibrate') cancelCalibration();
    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(data, api.settings);
    showScore(score);
    status(`Loaded ${name}`);
  } catch (e) {
    status(`Could not open ${name}: ${(e as Error).message}`, true);
  }
}

function loadTex(tex: string): void {
  showScore(alphaTab.importer.ScoreLoader.loadAlphaTex(tex, api.settings));
}

$('open-btn').addEventListener('click', () => $('file-input').click());
$<HTMLInputElement>('file-input').addEventListener('change', async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (file) await loadBytes(new Uint8Array(await file.arrayBuffer()), file.name);
});
$('demo-btn').addEventListener('click', () => {
  if (mode === 'calibrate') cancelCalibration();
  loadTex(DEMO_TEX);
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files[0];
  if (file) await loadBytes(new Uint8Array(await file.arrayBuffer()), file.name);
});

interface LibraryEntry {
  id: string;
  title: string;
  artist: string;
  fav: boolean;
  lastAccessAt: string | null;
}
let library: LibraryEntry[] = [];

async function initLibrary(): Promise<void> {
  try {
    const res = await fetch('/library/index.json');
    const data = (await res.json()) as { root: string; available: boolean; error?: string; tabs: LibraryEntry[] };
    library = data.tabs.sort((a, b) => Number(b.fav) - Number(a.fav) || (b.lastAccessAt ?? '').localeCompare(a.lastAccessAt ?? ''));
    $('library-btn').hidden = library.length === 0;
    if (data.error && (data.available || data.root !== '/Volumes/DockerContainerData/itsmytabs/tabs')) {
      status(`Library ${data.root}: ${data.error}`, true);
    }
  } catch {
    $('library-btn').hidden = true;
  }
}

function renderLibrary(): void {
  const q = $<HTMLInputElement>('library-filter').value.toLowerCase();
  const items = library
    .filter((t) => `${t.title} ${t.artist}`.toLowerCase().includes(q))
    .map((t) => {
      const li = document.createElement('li');
      const title = document.createElement('span');
      title.textContent = `${t.fav ? '★ ' : ''}${t.title}`;
      const artist = document.createElement('span');
      artist.className = 'artist';
      artist.textContent = t.artist;
      li.append(title, artist);
      li.addEventListener('click', async () => {
        $<HTMLDialogElement>('library-dialog').close();
        status(`Opening ${t.title}…`);
        const res = await fetch(`/library/${t.id}/tab`);
        if (!res.ok) return status(`Could not open ${t.title}`, true);
        await loadBytes(new Uint8Array(await res.arrayBuffer()), t.title);
      });
      return li;
    });
  $('library-list').replaceChildren(...items);
}

$('library-btn').addEventListener('click', () => {
  renderLibrary();
  $<HTMLDialogElement>('library-dialog').showModal();
  $('library-filter').focus();
});
$('library-filter').addEventListener('input', renderLibrary);

// ---------------------------------------------------------------- transport

function setSpeed(speed: number): void {
  speed = Math.round(Math.max(0.25, Math.min(1.5, speed)) * 100) / 100;
  if (Math.abs(api.playbackSpeed - speed) > 1e-6) {
    // Expected note times scale with speed: close the running pass and resync.
    matcher?.endPass(performance.now());
    clock.reset();
    api.playbackSpeed = speed;
  }
  $<HTMLInputElement>('speed').value = String(Math.round(speed * 100));
  $('speed-value').textContent = pct(speed);
}

$('play-btn').addEventListener('click', () => api.playPause());
$('stop-btn').addEventListener('click', () => api.stop());
$<HTMLInputElement>('speed').addEventListener('input', (e) => setSpeed(Number((e.target as HTMLInputElement).value) / 100));
$('speed-down').addEventListener('click', () => setSpeed(api.playbackSpeed - 0.05));
$('speed-up').addEventListener('click', () => setSpeed(api.playbackSpeed + 0.05));

function setToggle(id: string, on: boolean): void {
  $(id).classList.toggle('on', on);
}

function toggleLoop(): void {
  api.isLooping = !api.isLooping;
  setToggle('loop-btn', api.isLooping);
}
$('loop-btn').addEventListener('click', toggleLoop);

function barAtTick(tick: number): number {
  const mbs = api.tickCache?.masterBars ?? [];
  const mb = mbs.find((m) => tick >= m.start && tick < m.end) ?? mbs[mbs.length - 1];
  return mb ? mb.masterBar.index : 0;
}

api.playbackRangeChanged.on((e) => {
  const r = e.playbackRange;
  $('clear-range-btn').hidden = !r;
  const from = r ? barAtTick(r.startTick) + 1 : 0;
  const to = r ? barAtTick(Math.max(r.startTick, r.endTick - 1)) + 1 : 0;
  $('loop-btn').textContent = !r ? 'Loop' : from === to ? `Loop bar ${from}` : `Loop bars ${from}–${to}`;
});

$('clear-range-btn').addEventListener('click', () => {
  api.clearPlaybackRangeHighlight();
  api.playbackRange = null;
  $('clear-range-btn').hidden = true;
  $('loop-btn').textContent = 'Loop';
});

/** Selects bars [from, to] (zero-based) for looping. */
function selectBars(from: number, to: number): void {
  if (!song) return;
  const bars = song.track.staves[0].bars;
  const first = bars[from]?.voices[0]?.beats[0];
  const lastVoice = bars[to]?.voices[0];
  const last = lastVoice?.beats[lastVoice.beats.length - 1];
  if (!first || !last) return;
  api.highlightPlaybackRange(first, last);
  api.applyPlaybackRangeFromHighlight();
  if (!api.isLooping) toggleLoop();
}

function applyClickSettings(): void {
  api.countInVolume = settings.countIn || mode === 'calibrate' ? 1 : 0;
  api.metronomeVolume = settings.metronome || mode === 'calibrate' ? 1 : 0;
  setToggle('countin-btn', settings.countIn);
  setToggle('metronome-btn', settings.metronome);
}

$('countin-btn').addEventListener('click', () => {
  settings.countIn = !settings.countIn;
  saveSettings(settings);
  applyClickSettings();
});
$('metronome-btn').addEventListener('click', () => {
  settings.metronome = !settings.metronome;
  saveSettings(settings);
  applyClickSettings();
});
$<HTMLSelectElement>('bassmix-select').addEventListener('change', (e) => {
  settings.bassMix = (e.target as HTMLSelectElement).value as BassMix;
  saveSettings(settings);
  if (song && mode === 'practice') applyBassMix(song.track, settings.bassMix);
});
$('notation-btn').addEventListener('click', () => {
  settings.notation = !settings.notation;
  saveSettings(settings);
  setToggle('notation-btn', settings.notation);
  api.settings.display.staveProfile = settings.notation ? alphaTab.StaveProfile.ScoreTab : alphaTab.StaveProfile.Tab;
  api.updateSettings();
  api.render();
});

window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement;
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName) || e.metaKey || e.ctrlKey) return;
  if (e.code === 'Space') {
    e.preventDefault();
    if (song) api.playPause();
  } else if (e.key === 'l' || e.key === 'L') {
    toggleLoop();
  }
});

// ---------------------------------------------------------------- playback sync

function alphaTabOutputLatencyMs(): number {
  const ctx = (api.player as unknown as { output?: { context?: AudioContext } } | null)?.output?.context;
  return ctx ? (ctx.baseLatency + (ctx.outputLatency || 0)) * 1000 : 0;
}

/**
 * Tick where the next pass starts. Set when playback starts or seeks; the pass
 * itself starts on the next regular position report, because alphaTab's stop()
 * reports its jump back to the start before it reports being paused.
 */
let passStartTick: number | null = null;
/** Loop passes finished since Play was pressed; the first one is a warm-up for the speed trainer. */
let passesSincePlay = 0;

api.playerStateChanged.on((e) => {
  const now = performance.now();
  playing = e.state === alphaTab.synth.PlayerState.Playing;
  $('play-btn').textContent = playing ? '❚❚' : '▶';
  clock.reset();
  clock.outputLatencyMs = alphaTabOutputLatencyMs();
  passStartTick = playing ? api.tickPosition : null;
  if (playing) passesSincePlay = 0;
  if (!playing) matcher?.endPass(now);
});

function startPass(tick: number, now: number): void {
  if (!song || !matcher) return;
  const from = song.tempo.tickToMs(tick);
  const range = api.playbackRange;
  const to = range ? song.tempo.tickToMs(range.endTick) : null;
  matcher.beginPass(from, to, api.playbackSpeed, clock.offset() + clock.outputLatencyMs, now);
  overlay.clearRange(from, to);
  live.reset();
  // A note played just before the pass opened (first note slightly early, its
  // pitch still settling when playback started) gets another chance.
  for (const r of recent) {
    if (r.matched || now - r.at > 800) continue;
    const j = matcher.play(r.played, false);
    if (j) {
      r.matched = true;
      if (r.extraIn) r.extraIn.extras--; // it wasn't extra after all
      onJudgement(j);
    }
  }
}

api.playerPositionChanged.on((e) => {
  if (!playing || !song || !matcher) return;
  const now = performance.now();
  if (e.isSeek) {
    // Loop restart, click-to-seek or stop: close the pass, open the next one on the next report.
    clock.reset();
    matcher.endPass(now);
    passStartTick = e.currentTick;
    return;
  }
  const pos = song.tempo.tickToMs(e.currentTick) / api.playbackSpeed;
  const jumped = clock.update(pos, now);
  if (passStartTick !== null || !matcher.currentPass || jumped) {
    startPass(passStartTick ?? e.currentTick, now);
    passStartTick = null;
  }
  matcher.setOffset(clock.offset() + clock.outputLatencyMs);
});

// ---------------------------------------------------------------- judging

const live = {
  judged: 0,
  hits: 0,
  timed: 0,
  onTime: 0,
  streak: 0,
  timings: [] as number[],
  reset() {
    this.judged = this.hits = this.timed = this.onTime = this.streak = 0;
    this.timings = [];
    this.render();
  },
  add(j: Judgement) {
    this.judged++;
    const good = j.result === 'hit' && (j.timingClass === 'perfect' || j.timingClass === 'good');
    if (j.result === 'hit') this.hits++;
    if (j.timingMs !== null) {
      this.timed++;
      if (Math.abs(j.timingMs) <= (matcher?.settings.goodMs ?? 60)) this.onTime++;
      this.timings = [...this.timings.slice(-29), j.timingMs];
    }
    this.streak = good ? this.streak + 1 : 0;
    const el = $('last-note');
    el.className = `last-note ${markClass(j)}`;
    el.textContent = describe(j);
    this.render();
  },
  render() {
    $('live-accuracy').textContent = this.judged ? pct(this.hits / this.judged) : '–';
    $('live-ontime').textContent = this.timed ? pct(this.onTime / this.timed) : '–';
    $('live-streak').textContent = String(this.streak);
    const goodMs = matcher?.settings.goodMs ?? 60;
    const zone = $('strip-zone');
    zone.style.left = `${50 - (goodMs / 120) * 50}%`;
    zone.style.width = `${(goodMs / 120) * 100}%`;
    const dots = this.timings.map((t, i) => {
      const d = document.createElement('div');
      d.className = 'strip-dot';
      const a = Math.abs(t);
      d.style.left = `${50 + (Math.max(-120, Math.min(120, t)) / 120) * 50}%`;
      d.style.background = a <= (matcher?.settings.perfectMs ?? 30) ? 'var(--perfect)' : a <= goodMs ? 'var(--good)' : 'var(--off)';
      d.style.opacity = String(0.25 + (0.75 * (i + 1)) / this.timings.length);
      return d;
    });
    $('strip-dots').replaceChildren(...dots);
  },
};

function onJudgement(j: Judgement): void {
  overlay.show(j);
  if (j.passId === matcher?.currentPass?.id || !matcher?.currentPass) live.add(j);
  const list = attempts.get(j.note.beat.id) ?? [];
  list.push(j);
  if (list.length > 12) list.shift();
  attempts.set(j.note.beat.id, list);
  if (song) {
    const key = song.patterns.keyOf(j.note.beat);
    const all = riffAttempts.get(key) ?? [];
    all.push(j);
    if (all.length > 30) all.shift();
    riffAttempts.set(key, all);
  }
  if (selectedBeat && song && song.patterns.keyOf(selectedBeat) === song.patterns.keyOf(j.note.beat)) renderDetails();
}

// ---------------------------------------------------------------- note details

/** Every judgement per beat (keyed by beat id) since the song loaded. */
const attempts = new Map<number, Judgement[]>();
/** The same, pooled across identical bars (keyed by BarPatterns.keyOf). */
const riffAttempts = new Map<string, Judgement[]>();
let selectedBeat: alphaTab.model.Beat | null = null;

function selectBeat(beat: alphaTab.model.Beat | null): void {
  selectedBeat = beat;
  overlay.select(beat);
  $('detail-panel').hidden = !beat;
  if (beat) renderDetails();
}

api.beatMouseDown.on((beat) => {
  if (song && beat.voice.bar.staff.track === song.track && !beat.isRest) selectBeat(beat);
});
$('detail-close').addEventListener('click', () => selectBeat(null));

function li(text: string, className = ''): HTMLLIElement {
  const el = document.createElement('li');
  el.textContent = text;
  if (className) el.className = className;
  return el;
}

function renderDetails(): void {
  const beat = selectedBeat;
  if (!beat || !song) return;
  const staff = song.track.staves[0];
  const tuning = [...staff.tuning].reverse(); // lowest string first
  const expected = song.notes.find((n) => n.beat === beat);
  const notes = expected?.notes ?? beat.notes;
  const where = notes
    .map((n) => `${midiName(n.realValue)} · ${pitchClass(n.stringTuning)} string, ${n.fret === 0 ? 'open' : `fret ${n.fret}`}`)
    .join(' + ');
  $('detail-where').textContent = where;
  const kinds: Record<string, string> = {
    legato: 'Hammer-on, pull-off or slide: no new pluck expected.',
    dead: 'Dead note: only the timing counts.',
    harmonic: 'Harmonic: only the timing counts.',
  };
  const extra = [beatLabel(beat.voice.bar.index, beat.playbackStart)];
  if (expected?.kind && kinds[expected.kind]) extra.push(kinds[expected.kind]);
  if (expected?.optional) extra.push('Ghost or grace note: optional.');
  $('detail-kind').textContent = extra.join(' · ');

  const list = attempts.get(beat.id) ?? [];
  const j = list[list.length - 1];
  const result = $('detail-result');
  const facts: HTMLLIElement[] = [];
  if (!j) {
    const twinsPlayed = (riffAttempts.get(song.patterns.keyOf(beat))?.length ?? 0) > 0;
    result.className = 'detail-result muted';
    result.textContent = !expected ? 'Not part of the scored notes.' : twinsPlayed ? 'Not played in this bar yet.' : 'Not played yet.';
  } else {
    result.className = `detail-result ${markClass(j)}`;
    const tempo = song.tempo.tempoAt(j.note.tick);
    if (j.result === 'missed') {
      result.textContent = 'Missed';
      facts.push(li('Nothing was detected close enough to this note. If you did play it, check the input level or raise Sensitivity.'));
    } else {
      const exp = j.note.notes.reduce((a, b) => (b.realValue < a.realValue ? b : a));
      if (j.result === 'wrong' && j.playedMidi !== null) {
        const diff = Math.round(j.playedMidi) - exp.realValue;
        result.textContent = `Wrong note: you played ${midiName(j.playedMidi)}, ${intervalWords(diff)}`;
        const pos = explainPosition({ string: exp.string, fret: exp.fret }, j.playedMidi, tuning);
        if (pos) facts.push(li(pos));
      } else {
        const label: Record<string, string> = { perfect: 'Spot on', good: 'Good', early: 'Right note, early', late: 'Right note, late' };
        result.textContent = label[j.timingClass ?? 'good'] ?? 'Hit';
        if (j.pitch === 'octave' && j.playedMidi !== null) {
          facts.push(li(`Heard ${midiName(j.playedMidi)}, ${intervalWords(Math.round(j.playedMidi) - exp.realValue)}; octave slips count as right.`));
        } else if (j.pitch === 'unknown') {
          facts.push(li("The pitch couldn't be read, so only the timing was judged."));
        }
      }
      if (j.timingMs !== null) facts.push(li(`Timing: ${timingWords(j.timingMs, tempo, j.speed)} (at ${Math.round(j.speed * 100)}% speed).`));
      else facts.push(li('Timing not measured for this note (no clear attack).'));
      if (j.playedMidi !== null) {
        const cents = Math.round((j.playedMidi - Math.round(j.playedMidi)) * 100);
        if (Math.abs(cents) >= 25) facts.push(li(`Your note was ${Math.abs(cents)}¢ ${cents > 0 ? 'sharp' : 'flat'}. Check your tuning.`));
      }
    }
  }
  $('detail-facts').replaceChildren(...facts);

  // Attempts at this note, pooled across bars the tab writes out identically.
  const twins = song.patterns.groupOfBar.get(beat.voice.bar.index);
  const pooled = twins ? (riffAttempts.get(song.patterns.keyOf(beat)) ?? []) : list;
  const chips = pooled.map((a) => {
    const chip = document.createElement('span');
    chip.className = `chip ${markClass(a)}`;
    chip.textContent =
      a.result === 'missed'
        ? 'missed'
        : a.result === 'wrong' && a.playedMidi !== null
          ? midiName(a.playedMidi)
          : a.timingMs === null
            ? 'hit'
            : `${a.timingMs > 0 ? '+' : ''}${Math.round(a.timingMs)}`;
    chip.title = `${twins ? `Bar ${a.note.barIndex + 1}: ` : ''}${describe(a)} at ${Math.round(a.speed * 100)}%`;
    return chip;
  });
  const hits = pooled.filter((a) => a.result === 'hit');
  const timed = hits.filter((a) => a.timingMs !== null).map((a) => a.timingMs!);
  const avg = timed.length ? Math.round(timed.reduce((x, y) => x + y, 0) / timed.length) : null;
  const tally = `${pooled.length} attempt${pooled.length === 1 ? '' : 's'}${twins ? ' across them' : ''}: ${hits.length} hit${avg === null ? '' : `, average ${avg > 0 ? '+' : ''}${avg} ms`}.`;
  const wrongCounts = new Map<string, number>();
  for (const a of pooled) if (a.result === 'wrong' && a.playedMidi !== null) wrongCounts.set(midiName(a.playedMidi), (wrongCounts.get(midiName(a.playedMidi)) ?? 0) + 1);
  const habit = [...wrongCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  $('detail-attempts-summary').textContent = [
    twins ? `Same riff in bars ${barList(twins)}.` : '',
    pooled.length ? tally : '',
    habit && habit[1] >= 2 ? `You tend to play ${habit[0]} here (${habit[1]}x).` : '',
  ]
    .filter(Boolean)
    .join(' ');
  $('detail-attempts').replaceChildren(...chips);
  const bar = beat.voice.bar.index;
  const loop = $('detail-loop');
  loop.textContent = `Loop bar ${bar + 1}`;
  loop.onclick = () => selectBars(bar, bar);
}

// Hover: a quick summary of the judged note under the pointer.
let hoverFrame = 0;
$('score-host').addEventListener('mousemove', (e) => {
  if (hoverFrame) return;
  hoverFrame = requestAnimationFrame(() => {
    hoverFrame = 0;
    const box = $('overlay').getBoundingClientRect();
    const j = overlay.hitTest(e.clientX - box.left, e.clientY - box.top);
    const tip = $('tooltip');
    if (!j) {
      tip.hidden = true;
      return;
    }
    const n = attempts.get(j.note.beat.id)?.length ?? 1;
    tip.textContent = `${describe(j)}${n > 1 ? ` · ${n} attempts` : ''} · click for details`;
    tip.className = `tooltip ${markClass(j)}`;
    tip.hidden = false;
    tip.style.left = `${Math.min(window.innerWidth - tip.offsetWidth - 8, e.clientX + 14)}px`;
    tip.style.top = `${e.clientY + 16}px`;
  });
});
$('score-host').addEventListener('mouseleave', () => ($('tooltip').hidden = true));

/** Notes heard in the last second, so a pass that opens late can still claim them. */
const recent: { played: PlayedNote; at: number; matched: boolean; extraIn: Pass | null }[] = [];

input.onNotes = (notes: HeardNote[]) => {
  const now = performance.now();
  while (recent.length > 0 && now - recent[0].at > 1000) recent.shift();
  for (const h of notes) {
    if (!matcher) continue;
    const played: PlayedNote = {
      perfMs: h.perfMs - (mode === 'calibrate' ? 0 : settings.latencyMs),
      midi: h.midi,
      kind: h.kind,
      approx: h.approx,
    };
    const j = matcher.play(played);
    recent.push({ played, at: now, matched: j !== null, extraIn: j ? null : matcher.currentPass });
    if (j) onJudgement(j);
  }
};

let lastFrameError = '';

function frame(): void {
  // Schedule first: an error below must not stop runs from finishing.
  requestAnimationFrame(frame);
  if (!matcher) return;
  try {
    const now = performance.now();
    for (const j of matcher.expire(now)) onJudgement(j);
    for (const p of matcher.takeFinishedPasses()) onPassFinished(p);
  } catch (e) {
    const msg = (e as Error).message;
    if (msg !== lastFrameError) {
      lastFrameError = msg;
      console.error(e);
      status(`Something went wrong while scoring: ${msg}`, true);
    }
  }
}
requestAnimationFrame(frame);

function onPassFinished(pass: Pass): void {
  if (!song || !matcher) return;
  if (mode === 'calibrate') return finishCalibration(pass);
  const s = summarize(pass, matcher.settings.goodMs, song.riffs);
  if (s.total === 0) return;
  renderSummary(s);
  if (s.total >= 4) {
    const fromBar = Math.min(...pass.judgements.map((j) => j.note.barIndex)) + 1;
    const toBar = Math.max(...pass.judgements.map((j) => j.note.barIndex)) + 1;
    addHistory(song.key, {
      at: Date.now(),
      speed: s.speed,
      fromBar,
      toBar,
      total: s.total,
      accuracy: s.accuracy,
      onTime: s.onTime,
      meanMs: s.meanMs,
    });
    renderHistory();
  }
  runSpeedTrainer(pass, s);
}

function runSpeedTrainer(pass: Pass, s: PassSummary): void {
  const t = settings.trainer;
  if (!song || !t.enabled || !api.isLooping || !playing || s.total < 4) return;
  // Only judge passes that covered the whole loop.
  const range = api.playbackRange;
  const loopStart = range ? song.tempo.tickToMs(range.startTick) : 0;
  if (Math.abs(pass.fromSongMs - loopStart) > 50) return;
  if (++passesSincePlay === 1) return;
  const speed = api.playbackSpeed;
  if (s.accuracy >= t.target && s.onTime >= 0.8 && speed < t.max - 1e-6) {
    setSpeed(Math.min(t.max, speed + t.step));
    status(`Clean pass (${pct(s.accuracy)}). Speed up to ${pct(api.playbackSpeed)}.`);
  } else if (s.accuracy < 0.6 && speed > 0.4 + 1e-6) {
    setSpeed(Math.max(0.4, speed - t.step));
    status(`Rough pass (${pct(s.accuracy)}). Back to ${pct(api.playbackSpeed)}.`);
  }
}

function renderSummary(s: PassSummary): void {
  const panel = $('summary-panel');
  panel.hidden = false;
  panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  const bars = (ms: number | null) => (ms === null ? 'end' : String(barAtTick(song!.tempo.msToTick(ms - 1)) + 1));
  const from = barAtTick(song!.tempo.msToTick(s.fromSongMs)) + 1;
  const to = bars(s.toSongMs);
  $('summary-title').textContent = `Last run: ${to === String(from) ? `bar ${from}` : `bars ${from}–${to}`} at ${pct(s.speed)}`;
  $('sum-accuracy').textContent = pct(s.accuracy);
  $('sum-ontime').textContent = s.hits ? pct(s.onTime) : '–';
  $('sum-mean').textContent = s.meanMs === null ? '–' : `${s.meanMs > 0 ? '+' : ''}${Math.round(s.meanMs)}ms`;
  $('sum-spread').textContent = s.sdMs === null ? '–' : `±${Math.round(s.sdMs)}ms`;
  $('sum-counts').textContent =
    `${s.total} notes: ${s.perfect} perfect, ${s.good} good, ${s.early} early, ${s.late} late, ` +
    `${s.wrong} wrong, ${s.missed} missed, ${s.extras} extra`;
  const tips = s.tips.length ? s.tips : ['Solid run. Nothing stood out.'];
  $('sum-tips').replaceChildren(
    ...tips.map((t) => {
      const li = document.createElement('li');
      li.textContent = t;
      return li;
    }),
  );
  // One loop button: the repeated riff if it caused at least as much trouble, else the weak spot.
  const btn = $('weakspot-btn');
  const riff = s.riff && s.riff.errors >= (s.weakSpot?.errors ?? 0) ? s.riff : null;
  btn.hidden = !riff && !s.weakSpot;
  if (riff) {
    const bar = riff.troubledBars[0];
    const others = riff.bars.filter((b) => b !== bar);
    btn.textContent = `Loop bar ${bar + 1} (same riff as ${others.length === 1 ? 'bar' : 'bars'} ${barList(others)})`;
    btn.onclick = () => selectBars(bar, bar);
  } else if (s.weakSpot) {
    const { fromBar, toBar } = s.weakSpot;
    btn.textContent = fromBar === toBar ? `Loop bar ${fromBar + 1}` : `Loop bars ${fromBar + 1}–${toBar + 1}`;
    btn.onclick = () => selectBars(fromBar, toBar);
  }
}

function renderHistory(): void {
  const list: HistoryEntry[] = song ? loadHistory(song.key) : [];
  const rows = list.slice(0, 12).map((h) => {
    const tr = document.createElement('tr');
    const when = new Date(h.at);
    const cells = [
      when.toLocaleDateString() === new Date().toLocaleDateString() ? when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : when.toLocaleDateString(),
      h.fromBar === h.toBar ? `bar ${h.fromBar}` : `bars ${h.fromBar}–${h.toBar}`,
      pct(h.speed),
      pct(h.accuracy),
      h.meanMs === null ? '' : `${h.meanMs > 0 ? '+' : ''}${Math.round(h.meanMs)}ms`,
    ];
    cells.forEach((c, i) => {
      const td = document.createElement('td');
      td.textContent = c;
      if (i >= 2) td.className = 'num';
      tr.append(td);
    });
    return tr;
  });
  $('history').querySelector('tbody')!.replaceChildren(...rows);
  $('history-empty').hidden = rows.length > 0;
}

// ---------------------------------------------------------------- calibration

function startCalibration(): void {
  if (!input.running) {
    status('Start listening first, then calibrate.', true);
    return;
  }
  if (song && mode === 'practice') saved = { score: song.score, trackIndex: song.track.index, speed: api.playbackSpeed, looping: api.isLooping };
  api.stop();
  mode = 'calibrate';
  api.isLooping = false;
  setToggle('loop-btn', false);
  api.playbackRange = null;
  setSpeed(1);
  applyClickSettings();
  banner('Calibration: pluck the open A string on every click, 8 bars. Starts after a one-bar count-in.');
  loadTex(CALIBRATION_TEX);
  const autoplay = () => {
    api.midiLoaded.off(autoplay);
    setTimeout(() => api.play(), 300);
  };
  api.midiLoaded.on(autoplay);
}

function finishCalibration(pass: Pass): void {
  const timings = pass.judgements
    .filter((j) => j.result !== 'missed' && j.timingMs !== null && j.note.index >= 4)
    .map((j) => j.timingMs!)
    .sort((a, b) => a - b);
  if (timings.length < 12) {
    afterLoad = {
      msg: `Calibration needs at least 12 detected notes after the first bar, got ${timings.length}. Check the input level and try again.`,
      error: true,
    };
    endCalibration();
    return;
  }
  const median = timings[Math.floor(timings.length / 2)];
  const spread = Math.sqrt(timings.reduce((a, t) => a + (t - median) ** 2, 0) / timings.length);
  settings.latencyMs = Math.round(median);
  settings.calibrated = true;
  saveSettings(settings);
  renderLatency();
  afterLoad = {
    msg:
      `Latency offset set to ${settings.latencyMs} ms from ${timings.length} notes (spread ±${Math.round(spread)} ms).` +
      (spread > 35 ? ' That spread is large; run it again for a steadier value.' : ''),
    error: spread > 35,
  };
  endCalibration();
}

function cancelCalibration(): void {
  afterLoad = { msg: 'Calibration cancelled.', error: false };
  endCalibration();
}

function endCalibration(): void {
  mode = 'practice';
  banner(null);
  applyClickSettings();
  const s = saved;
  saved = null;
  if (s) {
    showScore(s.score, s.trackIndex);
    setSpeed(s.speed);
    api.isLooping = s.looping;
    setToggle('loop-btn', s.looping);
  } else {
    loadTex(DEMO_TEX);
  }
}

$('calibrate-btn').addEventListener('click', () => (mode === 'calibrate' ? cancelCalibration() : startCalibration()));

function renderLatency(): void {
  $<HTMLInputElement>('latency').value = String(settings.latencyMs);
  const known = input.running ? `browser reports ${Math.round(input.knownLatencyMs + alphaTabOutputLatencyMs())} ms; ` : '';
  $('latency-info').textContent = settings.calibrated ? `${known}calibrated` : `${known}not calibrated yet`;
}

$<HTMLInputElement>('latency').addEventListener('change', (e) => {
  settings.latencyMs = Number((e.target as HTMLInputElement).value) || 0;
  saveSettings(settings);
  renderLatency();
});

// ---------------------------------------------------------------- input UI

async function refreshDevices(): Promise<void> {
  const devices = await AudioInput.listInputs();
  const select = $<HTMLSelectElement>('device-select');
  select.replaceChildren(...devices.map((d) => new Option(d.label || 'Input', d.deviceId, false, d.deviceId === input.deviceId)));
  select.hidden = devices.length === 0;
}

async function startListening(deviceId: string | null): Promise<void> {
  try {
    await input.start(deviceId, { gateDb: settings.gateDb, sensitivity: settings.sensitivity }, settings.channel);
  } catch (e) {
    status(`Could not open the audio input: ${(e as Error).message}`, true);
    return;
  }
  // First run: prefer the Scarlett (or any interface) over the built-in mic.
  if (!deviceId) {
    const devices = await AudioInput.listInputs();
    const preferred = devices.find((d) => /scarlett|focusrite/i.test(d.label));
    if (preferred && preferred.deviceId !== input.deviceId) return startListening(preferred.deviceId);
  }
  settings.deviceId = input.deviceId;
  saveSettings(settings);
  await refreshDevices();
  $('listen-btn').textContent = 'Stop listening';
  $('listen-btn').classList.remove('primary');
  status(`Listening on ${input.deviceLabel} (${input.sampleRate} Hz).`);
  renderLatency();
  if (!settings.calibrated) banner('Tip: run "Calibrate latency" (under Detection and latency) once so timing feedback is accurate.');
  setTimeout(() => {
    if ($('banner').textContent?.startsWith('Tip:')) banner(null);
  }, 8000);
}

$('listen-btn').addEventListener('click', async () => {
  if (input.running) {
    await input.stop();
    $('listen-btn').textContent = 'Start listening';
    $('listen-btn').classList.add('primary');
    status('Stopped listening.');
  } else {
    await startListening(settings.deviceId);
  }
});
$<HTMLSelectElement>('device-select').addEventListener('change', (e) => startListening((e.target as HTMLSelectElement).value));
navigator.mediaDevices?.addEventListener('devicechange', () => {
  if (input.running) void refreshDevices();
});

$<HTMLSelectElement>('channel-select').addEventListener('change', (e) => {
  const v = (e.target as HTMLSelectElement).value;
  settings.channel = (v === 'auto' ? 'auto' : Number(v)) as ChannelChoice;
  saveSettings(settings);
  input.setChannel(settings.channel);
});

function bindSlider(id: string, key: 'sensitivity' | 'gateDb', format: (v: number) => string): void {
  const el = $<HTMLInputElement>(id);
  const out = $(`${id}-value`);
  el.value = String(settings[key]);
  out.textContent = format(settings[key]);
  el.addEventListener('input', () => {
    settings[key] = Number(el.value);
    out.textContent = format(settings[key]);
    saveSettings(settings);
    input.setParams({ [key]: settings[key] });
  });
}
bindSlider('sensitivity', 'sensitivity', (v) => pct(v));
bindSlider('gate', 'gateDb', (v) => `${v} dB`);

$<HTMLSelectElement>('strictness-select').addEventListener('change', (e) => {
  settings.strictness = (e.target as HTMLSelectElement).value as Strictness;
  saveSettings(settings);
  if (matcher && mode === 'practice') matcher.settings = matchSettings();
  live.render();
});

input.onStatus = (s: InputStatus) => {
  const level = Math.max(0, Math.min(1, (s.peakDb + 70) / 70));
  $('meter-fill').style.width = `${level * 100}%`;
  $('meter-gate').style.left = `${((settings.gateDb + 70) / 70) * 100}%`;
  const clip = s.peakDb > -1;
  $('meter-text').textContent = clip ? 'CLIP – turn the gain down' : `${Math.round(s.peakDb)} dB`;
  $('meter-text').parentElement!.classList.toggle('clip', clip);

  $('channel-row').hidden = s.channels < 2;
  $('channel-info').textContent = settings.channel === 'auto' ? `using input ${s.activeChannel + 1}` : '';

  const needle = $('tuner-needle');
  if (s.pitchHz && s.levelDb > settings.gateDb) {
    const midi = freqToMidi(s.pitchHz);
    const cents = Math.round((midi - Math.round(midi)) * 100);
    $('tuner-note').textContent = midiName(midi);
    $('tuner-cents').textContent = `${cents > 0 ? '+' : ''}${cents}¢`;
    needle.style.left = `${50 + cents}%`;
    needle.style.opacity = '1';
    needle.style.background = Math.abs(cents) <= 5 ? 'var(--perfect)' : Math.abs(cents) <= 15 ? 'var(--off)' : 'var(--wrong)';
  } else {
    needle.style.opacity = '0';
    $('tuner-cents').textContent = '';
  }
};

// ---------------------------------------------------------------- init

function initControls(): void {
  $<HTMLSelectElement>('bassmix-select').value = settings.bassMix;
  $<HTMLSelectElement>('channel-select').value = String(settings.channel);
  $<HTMLSelectElement>('strictness-select').value = settings.strictness;
  setToggle('notation-btn', settings.notation);
  applyClickSettings();
  renderLatency();

  const t = settings.trainer;
  const enabled = $<HTMLInputElement>('trainer-enabled');
  enabled.checked = t.enabled;
  enabled.addEventListener('change', () => {
    t.enabled = enabled.checked;
    saveSettings(settings);
    if (t.enabled && !api.isLooping) status('Speed trainer works on loops: drag over a few bars and press Loop.');
  });
  for (const [id, key] of [
    ['trainer-target', 'target'],
    ['trainer-step', 'step'],
    ['trainer-max', 'max'],
  ] as const) {
    const el = $<HTMLSelectElement>(id);
    el.value = String(t[key]);
    el.addEventListener('change', () => {
      t[key] = Number(el.value);
      saveSettings(settings);
    });
  }
}

initControls();
void initLibrary();
loadTex(DEMO_TEX);

if (import.meta.env.DEV) {
  // Handle for poking at the app from the console or a test driver.
  Object.assign(window, {
    bassCoach: { api, input, clock, overlay, loadTex, startCalibration, selectBars, setSpeed, get song() { return song; }, get matcher() { return matcher; }, get settings() { return settings; } },
  });
}
