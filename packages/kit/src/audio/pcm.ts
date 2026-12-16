/**
 * Raw audio helpers shared by implementations that stream PCM themselves (a cloud recognizer, a
 * cloud voice): the microphone as 16-bit little-endian frames at a chosen rate, and a player that
 * queues PCM chunks without gaps. Browser APIs only; nothing here knows a vendor.
 */
import {t} from '../i18n.js';

export interface MicrophoneOptions {
  /** Output rate, e.g. 16000. The device rate is converted down to it. */
  sampleRate: number;
  /** How much audio each frame carries. */
  frameMs: number;
  onFrame(frame: ArrayBuffer): void;
  /**
   * Where the built mic-worklet.js is. Default: the extension's own copy when running in one.
   * Without it (or when it does not load) the deprecated ScriptProcessor is used.
   */
  worklet?: string;
}

export interface Microphone {
  close(): void;
}

export class MicrophoneError extends Error {
  constructor(
    readonly code: 'mic-denied' | 'mic-missing' | 'unavailable',
    message: string
  ) {
    super(message);
  }
}

/** Opens the microphone with the browser's echo cancellation, so what the assistant plays is not heard back. */
export async function openMicrophone(options: MicrophoneOptions): Promise<Microphone> {
  const media = globalThis.navigator?.mediaDevices;
  if (!media?.getUserMedia) throw new MicrophoneError('unavailable', t('这个环境不能使用麦克风'));
  let stream: MediaStream;
  try {
    stream = await media.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1}});
  } catch (error) {
    const name = (error as {name?: string}).name;
    if (name === 'NotAllowedError' || name === 'SecurityError') throw new MicrophoneError('mic-denied', t('麦克风没有授权'));
    if (name === 'NotFoundError' || name === 'OverconstrainedError') throw new MicrophoneError('mic-missing', t('没有找到可用的麦克风'));
    throw new MicrophoneError('unavailable', t('麦克风暂时不可用'));
  }
  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  const downsample = downsampler(context.sampleRate, options.sampleRate);
  const frameSamples = Math.round((options.sampleRate * options.frameMs) / 1000);
  let pending = new Int16Array(frameSamples);
  let filled = 0;
  const take = (input: Float32Array) => {
    const samples = downsample(input);
    let offset = 0;
    while (offset < samples.length) {
      const count = Math.min(frameSamples - filled, samples.length - offset);
      pending.set(samples.subarray(offset, offset + count), filled);
      filled += count;
      offset += count;
      if (filled === frameSamples) {
        options.onFrame(pending.buffer);
        pending = new Int16Array(frameSamples);
        filled = 0;
      }
    }
  };
  const node = (await workletNode(context, options.worklet ?? extensionWorklet(), take)) ?? scriptProcessor(context, take);
  source.connect(node.node);
  // A processor only runs while connected to the output; it writes silence there.
  node.node.connect(context.destination);
  if (context.state === 'suspended') await context.resume().catch(() => undefined);
  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      node.stop();
      source.disconnect();
      node.node.disconnect();
      for (const track of stream.getTracks()) track.stop();
      void context.close().catch(() => undefined);
    },
  };
}

interface Tap {
  node: AudioNode;
  stop(): void;
}

function extensionWorklet(): string | undefined {
  const runtime = (globalThis as {chrome?: {runtime?: {getURL?(path: string): string}}}).chrome?.runtime;
  return runtime?.getURL ? runtime.getURL('mic-worklet.js') : undefined;
}

/** The microphone through an AudioWorklet; undefined when there is none or its module does not load. */
async function workletNode(context: AudioContext, url: string | undefined, take: (input: Float32Array) => void): Promise<Tap | undefined> {
  if (!url || !context.audioWorklet || typeof AudioWorkletNode !== 'function') return undefined;
  try {
    await context.audioWorklet.addModule(url);
    const node = new AudioWorkletNode(context, 'xiaoan-mic', {numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit'});
    node.port.onmessage = event => take(event.data as Float32Array);
    return {node, stop: () => { node.port.onmessage = null; node.port.close(); }};
  } catch {
    return undefined;
  }
}

/** The old way, where no worklet can load (Chrome marks it deprecated, it still works). */
function scriptProcessor(context: AudioContext, take: (input: Float32Array) => void): Tap {
  const node = context.createScriptProcessor(2048, 1, 1);
  node.onaudioprocess = event => take(event.inputBuffer.getChannelData(0));
  return {node, stop: () => { node.onaudioprocess = null; }};
}

/** Converts float samples at `from` Hz to 16-bit samples at `to` Hz, averaging each output sample's span. */
export function downsampler(from: number, to: number): (input: Float32Array) => Int16Array {
  const ratio = from / to;
  let leftover = new Float32Array(0); // input not yet turned into output, kept for the next call
  return input => {
    const data = new Float32Array(leftover.length + input.length);
    data.set(leftover);
    data.set(input, leftover.length);
    const out = new Int16Array(Math.floor(data.length / ratio));
    for (let i = 0; i < out.length; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(data.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = start; j < end; j++) sum += data[j]!;
      out[i] = toInt16(sum / (end - start));
    }
    leftover = data.slice(Math.floor(out.length * ratio));
    return out;
  };
}

function toInt16(sample: number): number {
  const s = Math.max(-1, Math.min(1, sample));
  return s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
}

/** Queues PCM16 chunks back to back on one AudioContext. */
export class PcmPlayer {
  private context: AudioContext | undefined;
  private sources = new Set<AudioBufferSourceNode>();
  private endsAt = 0;

  constructor(private readonly sampleRate: number) {}

  private ensure(): AudioContext {
    if (!this.context || this.context.state === 'closed') this.context = new AudioContext();
    if (this.context.state === 'suspended') void this.context.resume().catch(() => undefined);
    return this.context;
  }

  /** Little-endian signed 16-bit mono. */
  enqueue(pcm: Uint8Array): void {
    const samples = Math.floor(pcm.byteLength / 2);
    if (!samples) return;
    const context = this.ensure();
    const view = new DataView(pcm.buffer, pcm.byteOffset, samples * 2);
    const buffer = context.createBuffer(1, samples, this.sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples; i++) channel[i] = view.getInt16(i * 2, true) / 0x8000;
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(context.destination);
    // A small lead so the first chunk is not clipped; later chunks follow without a gap.
    const at = Math.max(this.endsAt, context.currentTime + 0.05);
    node.start(at);
    this.endsAt = at + buffer.duration;
    this.sources.add(node);
    node.onended = () => this.sources.delete(node);
  }

  /** Resolves when everything queued so far has played, or at once when stopped. */
  drained(signal?: AbortSignal): Promise<void> {
    const context = this.context;
    if (!context) return Promise.resolve();
    const left = this.endsAt - context.currentTime;
    if (left <= 0) return Promise.resolve();
    return new Promise(resolve => {
      const timer = setTimeout(done, left * 1000 + 30);
      function done() {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      }
      signal?.addEventListener('abort', done, {once: true});
    });
  }

  stop(): void {
    for (const node of this.sources) {
      try {
        node.stop();
      } catch {
        // Not started yet or already ended.
      }
    }
    this.sources.clear();
    this.endsAt = 0;
  }
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Splits a streamed body into lines, whatever the network chunking. */
export async function* ndjsonLines(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      rest += decoder.decode(value, {stream: true});
      let newline: number;
      while ((newline = rest.indexOf('\n')) >= 0) {
        const line = rest.slice(0, newline).trim();
        rest = rest.slice(newline + 1);
        if (line) yield JSON.parse(line);
      }
    }
    rest += decoder.decode();
    if (rest.trim()) yield JSON.parse(rest.trim());
  } finally {
    reader.releaseLock();
  }
}
