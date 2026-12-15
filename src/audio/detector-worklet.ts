// AudioWorklet that runs BassDetector on the selected input channel and posts
// note events plus a ~30 Hz status (level, live pitch) to the main thread.
import { BassDetector, type DetectorParams } from './dsp/detector';

declare const sampleRate: number;
declare const currentFrame: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

export type ChannelChoice = 'auto' | 0 | 1;

export type WorkletInMessage =
  | { type: 'params'; params: Partial<DetectorParams> }
  | { type: 'channel'; channel: ChannelChoice };

class BassDetectorProcessor extends AudioWorkletProcessor {
  private readonly det = new BassDetector(sampleRate);
  private channel: ChannelChoice = 'auto';
  private active = 0;
  private readonly energy = [0, 0];
  private lastStatus = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<WorkletInMessage>) => {
      const m = e.data;
      if (m.type === 'params') this.det.params = { ...this.det.params, ...m.params };
      else if (m.type === 'channel') this.channel = m.channel;
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;
    const channels = Math.min(2, input.length);
    for (let c = 0; c < channels; c++) {
      const ch = input[c];
      let e = 0;
      for (let i = 0; i < ch.length; i++) e += ch[i] * ch[i];
      this.energy[c] = this.energy[c] * 0.995 + (e / ch.length) * 0.005;
    }

    let src: Float32Array;
    if (channels === 1) {
      this.active = 0;
      src = input[0];
    } else if (this.channel === 'auto') {
      // Follow the louder channel (Scarlett Solo: 1 = mic, 2 = instrument), switching only on a clear 6 dB lead.
      const other = 1 - this.active;
      if (this.energy[other] > this.energy[this.active] * 4) this.active = other;
      src = input[this.active];
    } else {
      this.active = this.channel;
      src = input[this.channel];
    }

    this.det.process(src, currentFrame);
    const events = this.det.drainEvents();
    if (events.length > 0) this.port.postMessage({ type: 'notes', events });

    if (currentFrame - this.lastStatus >= sampleRate / 30) {
      this.lastStatus = currentFrame;
      this.port.postMessage({
        type: 'status',
        time: currentFrame / sampleRate,
        levelDb: this.det.levelDb,
        peakDb: 20 * Math.log10(this.det.takePeak() + 1e-9),
        pitchHz: this.det.pitchHz,
        clarity: this.det.clarity,
        channels,
        activeChannel: this.active,
        channelDb: this.energy.slice(0, channels).map((e) => 10 * Math.log10(e + 1e-12)),
      });
    }
    return true;
  }
}

registerProcessor('bass-detector', BassDetectorProcessor);
