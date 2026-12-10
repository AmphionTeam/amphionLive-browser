/**
 * Speaker: Amphion TTS (Emilia2), `POST /tts-api/v1/audio/speech` on the test playground.
 *
 * Streamed: `stream: true, response_format: "pcm"` answers NDJSON — a `metadata` line, `audio`
 * lines with base64 PCM16LE at 24 kHz in order, then `done` (or `error`). Each chunk is played as
 * it arrives, so the first sound comes after the first chunk rather than the whole sentence. The
 * service has no CORS: the extension calls it with its host permission; a website goes through
 * its own proxy (`baseUrl`).
 */
import {PcmPlayer, base64ToBytes, ndjsonLines} from '../../audio/pcm.js';
import type {ImplEnv, ImplFactory, Speaker} from '../../types.js';
import {speakNumbers} from './numbers.js';
import {DISTRIBUTION} from '../../distribution.js';
import {t} from '../../i18n.js';

/** '' in a build without the company's services: the address is then to be filled in. */
export const AMPHION_TTS_DEFAULT_BASE = DISTRIBUTION.ttsBase;
const SAMPLE_RATE = 24000;
/** A sentence is short; the service's limit is 2000 characters, longer replies are cut by the session. */
const MAX_INPUT = 500;

/** A failure the service reported, passed on as it is (anything else: it could not be reached). */
class SynthError extends Error {}

interface TtsEvent {
  type: string;
  sequence?: number;
  pcm?: string;
  sample_rate?: number;
  detail?: string;
}

export class AmphionSpeaker implements Speaker {
  private readonly player = new PcmPlayer(SAMPLE_RATE);
  private current: AbortController | undefined;

  constructor(
    private readonly base: string,
    private readonly voice: string | undefined,
    private readonly language: string,
    private readonly env: ImplEnv,
    private readonly accessCode?: string
  ) {}

  async speak(text: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    const controller = new AbortController();
    this.current = controller;
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, {once: true});
    try {
      const response = await this.env.fetch(`${this.base}/tts-api/v1/audio/speech`, {
        method: 'POST',
        signal: controller.signal,
        headers: {'Content-Type': 'application/json', ...(this.accessCode ? {Authorization: `Bearer ${this.accessCode}`} : {})},
        body: JSON.stringify({
          input: speakNumbers(text).slice(0, MAX_INPUT),
          ...(this.voice ? {voice: this.voice} : {}),
          language: this.language,
          stream: true,
          response_format: 'pcm',
          max_new_tokens: 1024,
        }),
      });
      if (!response.ok || !response.body) throw new SynthError(t('语音合成失败（HTTP {status}）', {status: response.status}));
      let expected = 0;
      for await (const line of ndjsonLines(response.body)) {
        const event = line as TtsEvent;
        if (event.type === 'audio' && event.pcm) {
          // A gap in the sequence means lost audio; what arrived is still played.
          if (event.sequence !== undefined && event.sequence !== expected) this.env.log(`tts: chunk ${event.sequence} after ${expected - 1}`);
          expected = (event.sequence ?? expected) + 1;
          this.player.enqueue(base64ToBytes(event.pcm));
        } else if (event.type === 'error') throw new SynthError(t('语音合成中断：{detail}', {detail: event.detail ?? t('未知错误')}));
        else if (event.type === 'done') break;
      }
      await this.player.drained(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof SynthError) throw error;
      throw new Error(t('语音合成服务连不上'));
    } finally {
      signal.removeEventListener('abort', abort);
      if (this.current === controller) this.current = undefined;
      if (controller.signal.aborted) this.player.stop();
    }
  }

  stop(): void {
    this.current?.abort();
    this.player.stop();
  }
}

export const amphionSpeaker: ImplFactory<Speaker> = {
  meta: {
    id: 'amphion-tts',
    slot: 'speaker',
    get label() { return t('安菲翁语音合成'); },
    get summary() { return t('安菲翁自研 TTS（Emilia2），自然女声，边合成边播放。'); },
    dataFlow: config =>
      t('要朗读的文字会发送到安菲翁语音合成服务（{host}）生成声音；当前是测试环境，不需要账号。', {host: hostOf(config.baseUrl?.trim() || AMPHION_TTS_DEFAULT_BASE)}),
    fields: [
      {key: 'voice', get label() { return t('音色'); }, kind: 'text', placeholder: 'preset_ts-050-cn-neutral-17000001', get help() { return t('内置音色 ID，留空用默认的自然女声'); }},
      {key: 'language', get label() { return t('语言'); }, kind: 'text', placeholder: 'Chinese', get help() { return t('Chinese、English 或 Auto'); }},
      {key: 'baseUrl', get label() { return t('服务地址'); }, kind: 'url', placeholder: AMPHION_TTS_DEFAULT_BASE || 'https://…', ...(AMPHION_TTS_DEFAULT_BASE ? {} : {required: true})},
    ],
  },
  supported: () => typeof globalThis.AudioContext !== 'undefined' && typeof globalThis.fetch !== 'undefined',
  create: (config, env) =>
    new AmphionSpeaker(
      (config.baseUrl?.trim() || AMPHION_TTS_DEFAULT_BASE).replace(/\/+$/, ''),
      config.voice?.trim() || undefined,
      config.language?.trim() || 'Chinese',
      env,
      config.accessCode
    ),
};

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
