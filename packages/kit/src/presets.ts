/**
 * What a conversation is made of. Users flip one switch (planVoice); which parts that means follows
 * from what they have: a connection link, keys of their own, a DSH on this computer.
 */
import type {Catalog, SlotChoice} from './registry.js';
import {DISTRIBUTION} from './distribution.js';
import {t} from './i18n.js';

/** The cloud voice when this build has one (distribution.ts), else the system's. */
const SPEAKER: SlotChoice = DISTRIBUTION.ttsBase ? {id: 'amphion-tts', config: {}} : {id: 'system', config: {}};

export interface SlotChoices {
  recognizer: SlotChoice;
  understander: SlotChoice;
  speaker: SlotChoice;
  executor?: SlotChoice;
}

export interface Preset {
  id: string;
  label: string;
  slots: SlotChoices;
}

export interface Service {
  /** https://host/xiaoan */
  base: string;
  code: string;
}

/** In place of an access code: the user's AmphionLive account. The environment's fetch puts its current token there. */
export const ACCOUNT_CODE = 'account';

/** The service refused what was presented, in words for the user. */
export const refusedText = (code: string): string => (code === ACCOUNT_CODE ? t('AmphionLive 的{login}过期了，点我重新登录', {login: t(DISTRIBUTION.login)}) : t('连接码无效，请向管理员要新的'));

/** The connection link an administrator hands out: https://host/xiaoan#<access code>. */
export function parseService(link: string): Service | undefined {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return undefined;
  }
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return undefined;
  const code = url.hash.slice(1);
  if (!/^[\w-]{24,128}$/.test(code)) return undefined;
  return {base: `${url.origin}${url.pathname.replace(/\/+$/, '')}`, code};
}

/**
 * Recognition, speech and DSH, all from the service: no key and no DSH on the user's computer. A
 * build without the company's voice (distribution.ts, e.g. open source, whose self-hosted service
 * need not have one) hears and speaks in the browser; the model and DSH are still the service's.
 */
export function serviceSlots({base, code}: Service): SlotChoices {
  if (!DISTRIBUTION.ttsBase) {
    return {
      recognizer: {id: 'webspeech', config: {}},
      understander: {id: 'passthrough', config: {}},
      speaker: {id: 'system', config: {}},
      executor: {id: 'site-dsh', config: {url: `${base}/dsh`, accessCode: code}},
    };
  }
  return {
    recognizer: {id: 'fourhz', config: {tokenUrl: `${base}/asr-token`, accessCode: code, keyterms: '安菲翁,AmphionLive'}},
    understander: {id: 'passthrough', config: {}},
    speaker: {id: 'amphion-tts', config: {baseUrl: `${base}/tts`, accessCode: code}},
    executor: {id: 'site-dsh', config: {url: `${base}/dsh`, accessCode: code}},
  };
}

export interface VoicePlan {
  label: string;
  slots: SlotChoices;
  /** One realtime model hears, answers and speaks; what needs doing goes to DSH. */
  duplex: boolean;
  /** Full duplex was asked for and cannot be had: why, in words for the user. */
  missing?: string;
}

/**
 * What a conversation uses, from one switch. Full duplex: the AmphionLive realtime voice, with the
 * user's own key or tickets from the service. Off (or not to be had): recognition, DSH and speech
 * one after the other. DSH is the service's when there is a link, else the one on this computer.
 */
export function planVoice(duplex: boolean, service: Service | undefined, filled: Record<string, Record<string, string>> = {}): VoicePlan {
  const staged = service ? serviceSlots(service) : filled.fourhz?.apiKey?.trim() ? preset('amphion') : preset('local');
  // A build of full duplex only (distribution.ts) has no switch to turn it off.
  if (!duplex && !DISTRIBUTION.duplexOnly) return {label: t('三段式对话'), slots: staged, duplex: false};
  const own = filled['livecode-realtime'] ?? {};
  // A 4Hz account: the call goes through 4Hz, and DSH is AmphionLive's hosted one, let in with the call's pass.
  // An account login or a connection link comes first: it is the full experience, 4Hz the limited trial.
  const fourhz = Boolean(own.fourhzKey?.trim() && !own.modelUrl?.trim() && !service);
  if (fourhz && DISTRIBUTION.fourhzDsh) {
    const voice: SlotChoice = {id: 'livecode-realtime', config: {}};
    return {label: t('全双工对话'), slots: {recognizer: voice, understander: voice, speaker: voice, executor: {id: 'site-dsh', config: {url: DISTRIBUTION.fourhzDsh, pass: '1'}}}, duplex: true};
  }
  const ownVoice = Boolean(own.apiKey?.trim() || own.modelUrl?.trim() || fourhz);
  // Nothing to talk through yet: said, and nothing else is tried in its place.
  if (!ownVoice && !service && DISTRIBUTION.duplexOnly) {
    const voice: SlotChoice = {id: 'livecode-realtime', config: {}};
    return {label: t('全双工对话'), slots: {recognizer: voice, understander: voice, speaker: voice, executor: staged.executor!}, duplex: true, missing: DISTRIBUTION.fourhzDsh ? t('先登录 AmphionLive 账号，或在设置里填 4Hz API Key、自建模型服务地址，才能对话') : DISTRIBUTION.gateway ? t('先试用或登录 AmphionLive 账号，或在设置里填自建模型服务地址，才能对话') : t('先在设置里填自建模型服务地址，才能对话')};
  }
  if (!ownVoice && !service) return {label: t('三段式对话'), slots: staged, duplex: false, missing: DISTRIBUTION.fourhzDsh ? t('登录 AmphionLive 账号，或在设置里填 4Hz API Key、自建模型服务地址，就是全双工；现在用三段式') : DISTRIBUTION.gateway ? t('用{login}后就是全双工，现在用三段式', {login: t(DISTRIBUTION.login)}) : t('在设置里填好自建模型服务地址，或用带全双工的连接链接，就是全双工；现在用三段式')};
  const voice: SlotChoice = ownVoice || !service
    ? {id: 'livecode-realtime', config: {}}
    : {id: 'livecode-realtime', config: {ticketUrl: `${service.base}/voice-ticket`, accessCode: service.code, ...(own.voice ? {voice: own.voice} : {})}};
  return {label: t('全双工对话'), slots: {recognizer: voice, understander: voice, speaker: voice, executor: staged.executor!}, duplex: true};
}

const preset = (id: string): SlotChoices => PRESETS.find(p => p.id === id)!.slots;

/** The staged combinations without a service. */
export const PRESETS: readonly Preset[] = [
  {
    id: 'amphion',
    get label() { return t('安菲翁语音'); },
    slots: {
      recognizer: {id: 'fourhz', config: {keyterms: '安菲翁,AmphionLive'}},
      understander: {id: 'passthrough', config: {}},
      speaker: SPEAKER,
      executor: {id: 'local-dsh', config: {}},
    },
  },
  {
    id: 'local',
    get label() { return t('本机助手'); },
    slots: {
      recognizer: {id: 'webspeech', config: {}},
      understander: {id: 'passthrough', config: {}},
      speaker: SPEAKER,
      executor: {id: 'local-dsh', config: {}},
    },
  },
];

/** Why this combination cannot start, in words for the user; empty when it can. */
export function choiceProblems(catalog: Catalog, slots: SlotChoices): string[] {
  const problems: string[] = [];
  for (const slot of ['recognizer', 'understander', 'speaker'] as const) {
    if (!catalog.get(slot, slots[slot].id)) problems.push(t('{slot}方式在这个版本里不可用', {slot: SLOT_LABEL[slot]}));
    const missing = catalog.missing(slot, slots[slot]);
    if (missing.length) problems.push(t('{slot}还需要填写：{fields}', {slot: SLOT_LABEL[slot], fields: missing.join(t('、'))}));
  }
  const groups = (['recognizer', 'understander', 'speaker'] as const).map(slot => catalog.get(slot, slots[slot].id)?.meta.group);
  const group = groups.find(Boolean);
  if (group && groups.some(g => g !== group)) problems.push(t('实时语音要同时用于识别、理解和播报'));
  const understander = catalog.get('understander', slots.understander.id);
  if (understander?.meta.needsExecutor && !slots.executor) problems.push(t('「全部交给执行端」需要选择一个执行端'));
  if (slots.executor && !catalog.get('executor', slots.executor.id)) problems.push(t('执行方式在这个版本里不可用'));
  return problems;
}

export const SLOT_LABEL: Readonly<Record<'recognizer' | 'understander' | 'speaker' | 'executor', string>> = {
  get recognizer() { return t('识别'); },
  get understander() { return t('理解'); },
  get speaker() { return t('播报'); },
  get executor() { return t('执行'); },
};
