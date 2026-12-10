/**
 * Speaker: the browser's speech synthesis. A voice installed on this computer is preferred, so the
 * text stays here; without a local voice for the language the browser's online voice is used.
 */
import type {ImplFactory, Speaker} from '../../types.js';
import {t} from '../../i18n.js';

function pickVoice(lang: string): SpeechSynthesisVoice | undefined {
  const voices = globalThis.speechSynthesis?.getVoices() ?? [];
  const prefix = lang.split('-')[0]!.toLowerCase();
  const matching = voices.filter(v => v.lang.toLowerCase().startsWith(prefix));
  return (
    matching.find(v => v.localService && v.lang.toLowerCase() === lang.toLowerCase()) ??
    matching.find(v => v.localService) ??
    matching.find(v => v.lang.toLowerCase() === lang.toLowerCase()) ??
    matching[0]
  );
}

class SystemSpeaker implements Speaker {
  constructor(
    private readonly lang: string,
    private readonly rate: number
  ) {}

  speak(text: string, signal: AbortSignal): Promise<void> {
    const synth = globalThis.speechSynthesis;
    if (!synth) return Promise.reject(new Error(t('这个浏览器不支持语音朗读')));
    return new Promise<void>(resolve => {
      if (signal.aborted) return resolve();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = this.lang;
      utterance.rate = this.rate;
      const voice = pickVoice(this.lang);
      if (voice) utterance.voice = voice;
      const done = () => {
        signal.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        synth.cancel();
        done();
      };
      utterance.onend = done;
      utterance.onerror = done;
      signal.addEventListener('abort', abort, {once: true});
      synth.speak(utterance);
    });
  }

  stop(): void {
    globalThis.speechSynthesis?.cancel();
  }
}

export const systemSpeaker: ImplFactory<Speaker> = {
  meta: {
    id: 'system',
    slot: 'speaker',
    get label() { return t('系统朗读'); },
    get summary() { return t('使用浏览器和操作系统自带的语音朗读。'); },
    dataFlow: () => t('优先使用本机安装的语音，文字不出本机；本机没有对应语言的语音时，会用浏览器的在线语音。'),
    fields: [
      {key: 'lang', get label() { return t('朗读语言'); }, kind: 'text', placeholder: 'zh-CN'},
      {key: 'rate', get label() { return t('语速'); }, kind: 'text', placeholder: '1.1', get help() { return t('0.5 到 2'); }},
    ],
  },
  supported: () => typeof globalThis.speechSynthesis !== 'undefined',
  create: config => {
    const rate = Number(config.rate);
    return new SystemSpeaker(config.lang?.trim() || 'zh-CN', rate >= 0.5 && rate <= 2 ? rate : 1.1);
  },
};
