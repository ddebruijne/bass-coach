import type { ChannelChoice } from '../audio/detector-worklet';

export type Strictness = 'relaxed' | 'normal' | 'strict';
export type BassMix = 'off' | 'quiet' | 'full';

export interface Settings {
  deviceId: string | null;
  channel: ChannelChoice;
  gateDb: number;
  sensitivity: number;
  /** Measured by calibration: extra input+output delay the browser doesn't report. */
  latencyMs: number;
  calibrated: boolean;
  strictness: Strictness;
  bassMix: BassMix;
  countIn: boolean;
  metronome: boolean;
  notation: boolean;
  trainer: { enabled: boolean; target: number; step: number; max: number };
}

const SETTINGS_KEY = 'bass-coach:settings';
const HISTORY_KEY = 'bass-coach:history:';

export const DEFAULT_SETTINGS: Settings = {
  deviceId: null,
  channel: 'auto',
  gateDb: -50,
  sensitivity: 0.5,
  latencyMs: 0,
  calibrated: false,
  strictness: 'normal',
  bassMix: 'off',
  countIn: true,
  metronome: false,
  notation: false,
  trainer: { enabled: false, target: 0.9, step: 0.05, max: 1 },
};

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
    return { ...DEFAULT_SETTINGS, ...raw, trainer: { ...DEFAULT_SETTINGS.trainer, ...raw.trainer } };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: Settings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

export interface HistoryEntry {
  at: number;
  speed: number;
  /** 1-based bar numbers of the run. */
  fromBar: number;
  toBar: number;
  total: number;
  accuracy: number;
  onTime: number;
  meanMs: number | null;
}

export function loadHistory(songKey: string): HistoryEntry[] {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY + songKey) ?? '[]');
  } catch {
    return [];
  }
}

export function addHistory(songKey: string, entry: HistoryEntry): HistoryEntry[] {
  const list = [entry, ...loadHistory(songKey)].slice(0, 50);
  localStorage.setItem(HISTORY_KEY + songKey, JSON.stringify(list));
  return list;
}
