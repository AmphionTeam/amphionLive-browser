/**
 * Recognizer: 4Hz (四赫兹) realtime speech-to-text, `wss://api.fourhz.cn/v1/asr/realtime`.
 *
 * A browser WebSocket cannot send an Authorization header, so every connection first trades the
 * API key (or, on a website, the site's own token endpoint) for a one-time token. The microphone is
 * sent as 16 kHz PCM16LE in 100 ms frames. Each `Turn` event carries a full snapshot of one
 * utterance (`turn_order`); `end_of_turn` marks the final text. The service ends a connection after
 * 60 s without audio or at its session limit; the recognizer then reconnects with a fresh token.
 */
import {refusedText} from '../../presets.js';
import {MicrophoneError, openMicrophone, type Microphone} from '../../audio/pcm.js';
import type {ImplEnv, ImplFactory, IssueCode, Recognizer, RecognizerEvent, Unsubscribe} from '../../types.js';
import {t} from '../../i18n.js';

export const FOURHZ_DEFAULT_API = 'https://api.fourhz.cn';
const SAMPLE_RATE = 16000;
const FRAME_MS = 100;
/**
 * Audio kept while (re)connecting, so the start of what is said is not lost: 10 s. Once the socket
 * is open it is sent at once; the service buffers up to 16 s before its Begin.
 */
const MAX_BACKLOG_FRAMES = 100;
const RETRY_MS = [1000, 2000, 4000, 8000, 15000];

export interface FourHzConfig {
  apiKey?: string;
  /** A same-site endpoint answering `{token}`; used instead of the key on a website. */
  tokenUrl?: string;
  /** Presented to `tokenUrl` by a client that is not a page of that site (the extension). */
  accessCode?: string;
  api: string;
  language?: string;
  keyterms?: string;
}

/** How long a final utterance waits for its hotword-corrected text before the raw text is used. */
const CORRECTION_WAIT_MS = 600;

interface FourHzEvent {
  type: string;
  event?: string;
  phase?: string;
  segment_index?: number;
  text?: string;
  guardrail_status?: string;
  turn_order?: number;
  transcript?: string;
  end_of_turn?: boolean;
  error?: string;
  error_code?: string;
}

class Fatal extends Error {
  constructor(
    readonly code: IssueCode,
    message: string
  ) {
    super(message);
  }
}

export class FourHzRecognizer implements Recognizer {
  private readonly listeners = new Set<(event: RecognizerEvent) => void>();
  private running = false;
  private muted = false;
  private mic: Microphone | undefined;
  private socket: WebSocket | undefined;
  private backlog: ArrayBuffer[] = [];
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private connecting = false;
  /** Turns already announced with speech.start, and the last text of each. */
  private turns = new Map<number, string>();
  /**
   * Hotword corrections. A `Turn` keeps the raw text; the corrected text of the n-th finished
   * utterance arrives in a FourHzPostprocessing event with segment_index n, before or just after it.
   */
  private finals = 0;
  private corrections = new Map<number, string>();
  private waiting = new Map<number, {text: string; timer: ReturnType<typeof setTimeout>}>();

  constructor(
    private readonly config: FourHzConfig,
    private readonly env: ImplEnv
  ) {}

  on(listener: (event: RecognizerEvent) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: RecognizerEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      // The token first: a wrong key should be reported before the microphone light comes on.
      const token = await this.token();
      this.mic = await openMicrophone({sampleRate: SAMPLE_RATE, frameMs: FRAME_MS, onFrame: frame => this.onFrame(frame)});
      await this.open(token);
    } catch (error) {
      this.running = false;
      this.mic?.close();
      this.mic = undefined;
      const issue = describe(error);
      this.emit({type: 'error', ...issue, fatal: true});
      throw Object.assign(new Error(issue.message), {code: issue.code});
    }
  }

  stop(): void {
    for (const held of this.waiting.values()) clearTimeout(held.timer);
    this.waiting.clear();
    this.running = false;
    clearTimeout(this.retryTimer);
    this.mic?.close();
    this.mic = undefined;
    this.closeSocket(true);
    this.backlog = [];
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) return;
    this.turns.clear();
    // The connection may have ended while nothing was sent.
    if (this.running && !this.socket && !this.connecting) this.reconnect(0);
  }

  private onFrame(frame: ArrayBuffer): void {
    if (!this.running || this.muted) return;
    const socket = this.socket;
    if (socket && socket.readyState === WebSocket.OPEN) {
      for (const queued of this.backlog.splice(0)) socket.send(queued);
      socket.send(frame);
      return;
    }
    this.backlog.push(frame);
    if (this.backlog.length > MAX_BACKLOG_FRAMES) this.backlog.shift();
    if (!socket && !this.connecting && this.retryTimer === undefined) this.reconnect(0);
  }

  private async token(): Promise<string> {
    const {apiKey, tokenUrl, api} = this.config;
    let response: Response;
    try {
      response = tokenUrl
        ? await this.env.fetch(tokenUrl, {method: 'POST', credentials: 'same-origin', ...(this.config.accessCode ? {headers: {Authorization: `Bearer ${this.config.accessCode}`}} : {})})
        : await this.env.fetch(`${api}/v1/token?expires_in_seconds=60`, {headers: {Authorization: apiKey ?? ''}});
    } catch {
      throw new Error('network');
    }
    if (response.status === 401 || response.status === 403) throw new Fatal('auth', this.config.accessCode ? refusedText(this.config.accessCode) : t('四赫兹 API Key 无效或已过期'));
    if (response.status === 402) throw new Fatal('auth', t('四赫兹账户余额不足'));
    if (!response.ok) throw new Error(`token HTTP ${response.status}`);
    const body = (await response.json().catch(() => ({}))) as {token?: string};
    if (!body.token) throw new Error('token missing');
    return body.token;
  }

  private open(token: string): Promise<void> {
    const params = new URLSearchParams({speech_model: 'fourhz-spectrum', token});
    if (this.config.language) params.set('language_code', this.config.language);
    if (this.config.keyterms) params.set('keyterms_prompt', this.config.keyterms);
    const url = `${this.config.api.replace(/^http/, 'ws')}/v1/asr/realtime?${params}`;
    const socket = new this.env.WebSocket(url);
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      for (const queued of this.backlog.splice(0)) socket.send(queued);
    };
    this.socket = socket;
    this.turns.clear();
    this.flushWaiting();
    this.finals = 0;
    this.corrections.clear();
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve();
      };
      socket.onmessage = message => {
        if (typeof message.data !== 'string') return;
        let event: FourHzEvent;
        try {
          event = JSON.parse(message.data) as FourHzEvent;
        } catch {
          return;
        }
        if (event.type === 'Begin') {
          this.attempt = 0;
          // Drops low-confidence speech in the background (other people talking nearby).
          socket.send(JSON.stringify({type: 'UpdateConfiguration', reject_background_speech: true}));
          for (const queued of this.backlog.splice(0)) socket.send(queued);
          settle();
        } else if (event.type === 'Turn') this.onTurn(event);
        else if (event.type === 'FourHzPostprocessing') this.onCorrection(event);
        else if (event.type === 'Error' || event.type === 'error') {
          this.env.log(`fourhz: ${event.error_code ?? ''} ${event.error ?? ''}`);
          settle(new Error(event.error ?? 'asr error'));
        }
      };
      socket.onerror = () => settle(new Error('network'));
      socket.onclose = () => {
        settle(new Error('network'));
        if (this.socket !== socket) return;
        this.socket = undefined;
        // Idle or time limit: reconnect when there is audio to send again (onFrame).
        if (this.running && !this.muted) this.reconnect();
      };
    });
  }

  private onTurn(event: FourHzEvent): void {
    const order = event.turn_order ?? 0;
    const text = (event.transcript ?? '').trim();
    // Every finished utterance counts, heard or not, to keep pace with the corrections' segment_index.
    const index = event.end_of_turn ? this.finals++ : -1;
    if (this.muted || !text) return;
    if (!this.turns.has(order)) this.emit({type: 'speech.start'});
    this.turns.set(order, text);
    if (!event.end_of_turn) return this.emit({type: 'partial', text});
    this.turns.delete(order);
    if (!this.config.keyterms) return this.emit({type: 'final', text});
    const corrected = this.corrections.get(index);
    if (corrected !== undefined) {
      this.corrections.delete(index);
      return this.emit({type: 'final', text: corrected});
    }
    this.waiting.set(index, {text, timer: setTimeout(() => this.release(index), CORRECTION_WAIT_MS)});
  }

  private onCorrection(event: FourHzEvent): void {
    if (event.event !== 'postprocess.delta' || event.phase !== 'segment' || event.segment_index === undefined) return;
    const text = event.text?.trim();
    if (!text || (event.guardrail_status && event.guardrail_status !== 'accepted')) return;
    if (this.waiting.has(event.segment_index)) this.release(event.segment_index, text);
    else if (event.segment_index >= this.finals) this.corrections.set(event.segment_index, text);
  }

  /** Emits a held final utterance, corrected when the correction came. */
  private release(index: number, corrected?: string): void {
    const held = this.waiting.get(index);
    if (!held) return;
    clearTimeout(held.timer);
    this.waiting.delete(index);
    if (!this.muted && this.running) this.emit({type: 'final', text: corrected ?? held.text});
  }

  private flushWaiting(): void {
    for (const index of [...this.waiting.keys()]) this.release(index);
  }

  private reconnect(delay = RETRY_MS[Math.min(this.attempt, RETRY_MS.length - 1)]!): void {
    if (!this.running || this.connecting || this.retryTimer !== undefined) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (!this.running || this.socket) return;
      this.connecting = true;
      this.attempt++;
      this.token()
        .then(token => this.open(token))
        .catch(error => {
          const issue = describe(error);
          if (error instanceof Fatal) {
            this.emit({type: 'error', ...issue, fatal: true});
            this.stop();
            return;
          }
          if (this.attempt === 2) this.emit({type: 'error', ...issue, fatal: false});
          this.closeSocket(false);
          this.reconnect();
        })
        .finally(() => {
          this.connecting = false;
        });
    }, delay);
  }

  private closeSocket(terminate: boolean): void {
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return;
    try {
      if (terminate && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({type: 'Terminate'}));
      socket.close();
    } catch {
      // Already closed.
    }
  }
}

function describe(error: unknown): {code: IssueCode; message: string} {
  if (error instanceof Fatal) return {code: error.code, message: error.message};
  if (error instanceof MicrophoneError) return {code: error.code, message: error.message};
  return {code: 'network', message: t('四赫兹语音识别连不上，正在重试')};
}

export const fourHzRecognizer: ImplFactory<Recognizer> = {
  meta: {
    id: 'fourhz',
    slot: 'recognizer',
    get label() { return t('四赫兹实时识别'); },
    get summary() { return t('四赫兹（4Hz）云端实时语音转文字，中文识别准确，支持热词。'); },
    dataFlow: config =>
      config.tokenUrl
        ? t('你的声音会实时发送到四赫兹（{host}）识别；本站服务器只负责签发一次性凭证。', {host: hostOf(config.api || FOURHZ_DEFAULT_API)})
        : t('你的声音会实时发送到四赫兹（{host}）识别，按音频时长计费。API Key 只保存在这台电脑的浏览器里。', {host: hostOf(config.api || FOURHZ_DEFAULT_API)}),
    fields: [
      {key: 'apiKey', label: 'API Key', kind: 'secret', required: true, requiredUnless: 'tokenUrl', placeholder: 'sk-…', get help() { return t('在四赫兹开发者控制台创建'); }},
      {key: 'language', get label() { return t('主要语言'); }, kind: 'text', placeholder: 'zh', get help() { return t('zh 或 en；留空自动识别'); }},
      {key: 'keyterms', get label() { return t('热词'); }, kind: 'text', placeholder: '小安,安菲翁,AmphionLive', get help() { return t('逗号分隔，最多 100 个'); }},
    ],
  },
  supported: () => typeof globalThis.WebSocket !== 'undefined' && typeof globalThis.AudioContext !== 'undefined',
  create: (config, env) => {
    const apiKey = config.apiKey?.trim();
    const tokenUrl = config.tokenUrl?.trim();
    if (!apiKey && !tokenUrl) throw new Error(t('四赫兹识别还需要填写 API Key'));
    return new FourHzRecognizer(
      {
        ...(apiKey ? {apiKey} : {}),
        ...(tokenUrl ? {tokenUrl} : {}),
        ...(config.accessCode ? {accessCode: config.accessCode} : {}),
        api: (config.api?.trim() || FOURHZ_DEFAULT_API).replace(/\/+$/, ''),
        language: config.language?.trim() || 'zh',
        ...(config.keyterms?.trim() ? {keyterms: config.keyterms.trim()} : {}),
      },
      env
    );
  },
};

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
