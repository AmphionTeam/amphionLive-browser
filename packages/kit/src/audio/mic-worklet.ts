/**
 * The microphone's AudioWorklet processor (see openMicrophone in pcm.ts): it gathers the 128-sample
 * render quanta into blocks of 2048 and posts each block to the page, which downsamples and frames
 * it as before. Built as a file of its own (an extension page's CSP allows no blob: or inline module).
 */
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  abstract process(inputs: Float32Array[][]): boolean;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

const MIC_PROCESSOR = 'xiaoan-mic'; // the name pcm.ts creates its AudioWorkletNode with
const BLOCK = 2048;

class MicProcessor extends AudioWorkletProcessor {
  private block = new Float32Array(BLOCK);
  private filled = 0;

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    let offset = 0;
    while (offset < channel.length) {
      const take = Math.min(BLOCK - this.filled, channel.length - offset);
      this.block.set(channel.subarray(offset, offset + take), this.filled);
      this.filled += take;
      offset += take;
      if (this.filled === BLOCK) {
        this.port.postMessage(this.block, [this.block.buffer]);
        this.block = new Float32Array(BLOCK);
        this.filled = 0;
      }
    }
    return true;
  }
}

if (typeof registerProcessor === 'function') registerProcessor(MIC_PROCESSOR, MicProcessor);
