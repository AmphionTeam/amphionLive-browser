/**
 * Recognizer: the browser's own speech recognition (Web Speech API). Nothing to configure, but in
 * Chrome the audio goes to the browser vendor's recognition service, and that is what the user is told.
 */
import type {ImplFactory, IssueCode, Recognizer, RecognizerEvent, Unsubscribe} from '../../types.js';
import {t} from '../../i18n.js';

interface SpeechResultLike {
  readonly isFinal: boolean;
  readonly 0: {transcript: string};
}
interface SpeechEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechEventLike) => void) | null;
  onerror: ((event: {error: string; message?: string}) => void) | null;
  onend: (() => void) | null;
  onspeechstart: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function speechRecognition(): SpeechRecognitionCtor | undefined {
  const g = globalThis as {SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor};
  return g.SpeechRecognition ?? g.webkitSpeechRecognition;
}

/** Chrome ends a continuous session after a while of silence; it is restarted, but not in a tight loop. */
const RESTART_GAP_MS = 300;

class WebSpeechRecognizer implements Recognizer {
  private recognition: SpeechRecognitionLike | undefined;
  private running = false;
  private muted = false;
  private lastStart = 0;
  private readonly listeners = new Set<(event: RecognizerEvent) => void>();

  constructor(
    private readonly Ctor: SpeechRecognitionCtor,
    private readonly lang: string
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
    await this.open();
  }

  private open(): Promise<void> {
    const recognition = new this.Ctor();
    recognition.lang = this.lang;
    recognition.continuous = true;
    recognition.interimResults = true;
    this.recognition = recognition;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve();
      };
      recognition.onspeechstart = () => {
        if (!this.muted) this.emit({type: 'speech.start'});
      };
      recognition.onresult = event => {
        settle();
        if (this.muted) return;
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i]!;
          const text = result[0].transcript;
          if (result.isFinal) {
            if (text.trim()) this.emit({type: 'final', text: text.trim()});
          } else interim += text;
        }
        if (interim.trim()) this.emit({type: 'partial', text: interim.trim()});
      };
      recognition.onerror = event => {
        const issue = describeError(event.error);
        if (!issue) return;
        if (issue.fatal) {
          this.running = false;
          settle(Object.assign(new Error(issue.message), {code: issue.code}));
        }
        this.emit({type: 'error', ...issue});
      };
      recognition.onend = () => {
        if (this.recognition !== recognition) return;
        if (!this.running) return;
        const wait = Math.max(0, RESTART_GAP_MS - (Date.now() - this.lastStart));
        setTimeout(() => {
          if (this.running && this.recognition === recognition) void this.open().catch(() => undefined);
        }, wait);
      };
      try {
        this.lastStart = Date.now();
        recognition.start();
        // Chrome reports no "started" event that every version sends; a start that throws or
        // errors fatally rejects above, otherwise the recognizer is listening.
        setTimeout(() => settle(), 400);
      } catch (error) {
        this.running = false;
        settle(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  stop(): void {
    this.running = false;
    const recognition = this.recognition;
    this.recognition = undefined;
    try {
      recognition?.abort();
    } catch {
      // Already stopped.
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }
}

function describeError(error: string): {code: IssueCode; message: string; fatal: boolean} | undefined {
  switch (error) {
    case 'no-speech':
    case 'aborted':
      return undefined;
    case 'not-allowed':
    case 'service-not-allowed':
      return {code: 'mic-denied', message: t('麦克风没有授权'), fatal: true};
    case 'audio-capture':
      return {code: 'mic-missing', message: t('没有找到可用的麦克风'), fatal: true};
    case 'network':
      return {code: 'network', message: t('语音识别服务连不上'), fatal: false};
    case 'language-not-supported':
      return {code: 'not-configured', message: t('浏览器不支持这个识别语言'), fatal: true};
    default:
      return {code: 'unavailable', message: t('语音识别暂时不可用'), fatal: false};
  }
}

export const webSpeechRecognizer: ImplFactory<Recognizer> = {
  meta: {
    id: 'webspeech',
    slot: 'recognizer',
    get label() { return t('浏览器语音识别'); },
    get summary() { return t('使用浏览器自带的识别能力，不需要配置。'); },
    dataFlow: () => t('Chrome 会把你的声音发送到浏览器厂商的识别服务处理，不是只在本机。'),
    fields: [{key: 'lang', get label() { return t('识别语言'); }, kind: 'text', placeholder: 'zh-CN'}],
  },
  supported: () => speechRecognition() !== undefined,
  create: config => {
    const Ctor = speechRecognition();
    if (!Ctor) throw new Error(t('这个浏览器不支持语音识别'));
    return new WebSpeechRecognizer(Ctor, config.lang?.trim() || 'zh-CN');
  },
};
