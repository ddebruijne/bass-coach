import workletUrl from './detector-worklet.ts?worker&url';
import type { ChannelChoice } from './detector-worklet';
import type { DetectorParams, NoteEvent } from './dsp/detector';

export interface InputStatus {
  levelDb: number;
  peakDb: number;
  pitchHz: number | null;
  clarity: number;
  channels: number;
  activeChannel: number;
  channelDb: number[];
}

export interface HeardNote extends NoteEvent {
  /** When the string was played, on the performance.now() clock (known device latencies removed). */
  perfMs: number;
}

/** Captures the audio interface input and runs the bass detector worklet on it. */
export class AudioInput {
  onNotes: (notes: HeardNote[]) => void = () => {};
  onStatus: (status: InputStatus) => void = () => {};
  deviceLabel = '';
  deviceId = '';
  sampleRate = 0;
  /** Input + processing latency reported by the browser, already subtracted from note times. */
  knownLatencyMs = 0;

  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private inputLatencyMs = 0;

  get running(): boolean {
    return this.ctx !== null;
  }

  static async listInputs(): Promise<MediaDeviceInfo[]> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== '');
  }

  async start(deviceId: string | null, params: DetectorParams, channel: ChannelChoice): Promise<void> {
    await this.stop();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
      },
    });
    let ctx: AudioContext;
    try {
      ctx = await this.buildGraph(stream, undefined);
    } catch (e) {
      // Firefox refuses to connect a stream whose sample rate differs from the
      // context's; retry with a context running at the interface's rate.
      const rate = stream.getAudioTracks()[0]?.getSettings().sampleRate;
      if (!(e instanceof DOMException && e.name === 'NotSupportedError') || !rate) {
        stream.getTracks().forEach((t) => t.stop());
        throw e;
      }
      try {
        ctx = await this.buildGraph(stream, rate);
      } catch (e2) {
        stream.getTracks().forEach((t) => t.stop());
        throw e2;
      }
    }
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    const settings = track?.getSettings() as MediaTrackSettings & { latency?: number };
    this.deviceLabel = track?.label ?? '';
    this.deviceId = settings?.deviceId ?? deviceId ?? '';
    this.sampleRate = ctx.sampleRate;
    this.inputLatencyMs = (settings?.latency ?? 0) * 1000;
    this.knownLatencyMs = this.inputLatencyMs + (ctx.baseLatency + (ctx.outputLatency || 0)) * 1000;
    this.setParams(params);
    this.setChannel(channel);
  }

  private async buildGraph(stream: MediaStream, sampleRate: number | undefined): Promise<AudioContext> {
    const ctx = new AudioContext({ latencyHint: 'interactive', sampleRate });
    try {
      await ctx.audioWorklet.addModule(workletUrl);
      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'bass-detector', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 2,
        channelCountMode: 'explicit',
        channelInterpretation: 'discrete',
      });
      node.port.onmessage = (e) => this.handle(e.data);
      source.connect(node);
      // Keep the node in the render graph without making a sound.
      const mute = ctx.createGain();
      mute.gain.value = 0;
      node.connect(mute).connect(ctx.destination);
      if (ctx.state !== 'running') await ctx.resume();
      this.ctx = ctx;
      this.node = node;
      return ctx;
    } catch (e) {
      await ctx.close();
      throw e;
    }
  }

  async stop(): Promise<void> {
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.ctx) await this.ctx.close();
    this.ctx = null;
    this.stream = null;
    this.node = null;
  }

  setParams(params: Partial<DetectorParams>): void {
    this.node?.port.postMessage({ type: 'params', params });
  }

  setChannel(channel: ChannelChoice): void {
    this.node?.port.postMessage({ type: 'channel', channel });
  }

  /**
   * Converts a time on the input context's clock to the moment the sound
   * entered the interface, on the performance.now() clock. getOutputTimestamp
   * says when a frame reaches the speakers; the same frame was processed one
   * output latency earlier, from input captured one input latency before that.
   */
  private toPerfMs(ctxTime: number): number {
    const ctx = this.ctx!;
    const ts = ctx.getOutputTimestamp();
    const outLatency = (ctx.baseLatency + (ctx.outputLatency || 0)) * 1000;
    let rendered: number;
    if (ts.performanceTime && ts.contextTime !== undefined && ts.performanceTime > 0) {
      rendered = ts.performanceTime + (ctxTime - ts.contextTime) * 1000;
    } else {
      rendered = performance.now() - (ctx.currentTime - ctxTime) * 1000 + outLatency;
    }
    this.knownLatencyMs = this.inputLatencyMs + outLatency;
    return rendered - outLatency - this.inputLatencyMs;
  }

  private handle(msg: { type: 'notes'; events: NoteEvent[] } | ({ type: 'status' } & InputStatus)): void {
    if (!this.ctx) return;
    if (msg.type === 'notes') {
      this.onNotes(msg.events.map((e) => ({ ...e, perfMs: this.toPerfMs(e.time) })));
    } else {
      this.onStatus(msg);
    }
  }
}
