/** Every implementation this build bundles. Adding one here is the only step to offer it. */
import {DISTRIBUTION, createCatalog, type ImplEnv, type ImplFactory} from '@littlea/kit';
import {accountFetch} from './account.js';
import {webSpeechRecognizer} from '@littlea/kit/impl/asr-webspeech';
import {fourHzRecognizer} from '@littlea/kit/impl/asr-fourhz';
import {passthroughUnderstander} from '@littlea/kit/impl/understand-passthrough';
import {openAIUnderstander} from '@littlea/kit/impl/understand-openai';
import {systemSpeaker} from '@littlea/kit/impl/speak-system';
import {captionsSpeaker} from '@littlea/kit/impl/speak-captions';
import {amphionSpeaker} from '@littlea/kit/impl/speak-amphion';
import {localDshExecutor, siteDshExecutor} from '@littlea/kit/impl/exec-local-dsh';
import {realtimeRecognizer, realtimeSpeaker, realtimeUnderstander} from '@littlea/kit/impl/realtime-livecode';

export const FACTORIES = [
  webSpeechRecognizer,
  fourHzRecognizer,
  passthroughUnderstander,
  openAIUnderstander,
  systemSpeaker,
  amphionSpeaker,
  captionsSpeaker,
  localDshExecutor,
  siteDshExecutor,
  realtimeRecognizer,
  realtimeUnderstander,
  realtimeSpeaker,
] as ImplFactory<unknown>[];

/** A build of full duplex only (the open edition) offers AmphionLive's realtime voice and the executors, nothing else. */
const ONLY_DUPLEX = new Set(['livecode-realtime', 'local-dsh', 'site-dsh']);
const OFFERED = DISTRIBUTION.duplexOnly ? FACTORIES.filter(f => ONLY_DUPLEX.has(f.meta.id)) : FACTORIES;

export const catalog = () => createCatalog(OFFERED);

/** Where stored values come from: chrome.storage directly, or the worker's relay in the offscreen document. */
export interface StorageAccess {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

export const directStorage: StorageAccess = {
  get: async key => (await chrome.storage.local.get(key))[key],
  set: async (key, value) => {
    if (value === undefined) await chrome.storage.local.remove(key);
    else await chrome.storage.local.set({[key]: value});
  },
};

/** Values an implementation keeps for itself (a pairing token), apart from the settings. */
export function implStorage(access: StorageAccess = directStorage): ImplEnv['storage'] {
  return {
    async get(key) {
      const value = await access.get(`impl:${key}`);
      return typeof value === 'string' ? value : undefined;
    },
    set: (key, value) => access.set(`impl:${key}`, value),
  };
}

export function extensionEnv(access: StorageAccess = directStorage): ImplEnv {
  return {
    fetch: accountFetch,
    WebSocket: globalThis.WebSocket,
    storage: implStorage(access),
    log: message => console.debug(`[livecode] ${message}`),
  };
}
