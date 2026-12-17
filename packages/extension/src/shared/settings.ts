/** What the user chose, kept in chrome.storage.local. Secrets the implementations keep are separate (storage.ts). */
import {ACCOUNT_CODE, DISTRIBUTION, t, type AvatarKind, choiceProblems, parseService, planVoice, type Catalog, type SlotChoice, type SlotChoices, type VoicePlan, type Service, type WidgetPosition} from '@littlea/kit';
import {ACCOUNT_SERVICE} from './account.js';

/** A built-in avatar, or `pack:<id>` for one the user added (avatar-packs.ts). */
export type AvatarChoice = AvatarKind | `pack:${string}`;

export interface Settings {
  /** 'auto': what the switch and the user's keys and link make of it (planVoice); 'custom': the four slots below. */
  preset: 'auto' | 'custom';
  /** Full-duplex voice; off: recognition, thinking and speech one after the other. */
  duplex: boolean;
  custom: SlotChoices;
  /** What the user filled in for the automatic choice's implementations (an API key), by implementation id. */
  presetConfig: Record<string, Record<string, string>>;
  /** The connection link of the cloud service (parseService). */
  service: string;
  /** Who is logged in with an account ('' when nobody); the tokens are apart (account.ts). */
  account: string;
  /** The account login ran out and could not be renewed silently: `account` keeps the name, to log in again. */
  accountExpired?: boolean;
  /** The gateway's id of the account logged in (from 0.6.22): a login Amphion Work hands over is only taken for the same person. */
  accountId?: string;
  /** The user logged out here: no login is taken from Amphion Work by itself until they log in again. */
  accountLoggedOut?: boolean;
  avatar: AvatarChoice;
  /** The avatar was picked by the user (from 0.6.5): an unpicked 'pet' is from before 鲸渔娘 was the default. */
  avatarPicked?: boolean;
  /** No avatar on any page; a conversation still shows its status bar and confirmations. */
  avatarHidden: boolean;
  /** Origins the assistant may always act on; the tab a session starts on is allowed for that session. */
  allowedSites: string[];
  /** Every site may be looked at and operated without asking first (submitting, paying… still ask). */
  allSites: boolean;
  /** Previously saved all-sites grants also covered the desktop pet and standing DSH. */
  legacyAllSites?: boolean;
  /** Explicit blocks take precedence over both saved and temporary permissions. */
  blockedSites: string[];
  /** Origins where the floating widget is hidden. */
  hiddenSites: string[];
  /** The conversation moves to the tab in front of the user when nothing is being worked on. */
  followTab: boolean;
  /** AmphionLive on the desktop (packages/pet) instead of on pages. */
  desktopPet: boolean;
  /** With a service, tasks still go to the DSH on this computer whenever it is running: it can do the computer's work too. */
  preferLocalDsh: boolean;
  /**
   * DSH on this computer (and a phone that follows its session, Amphion Work) may use this browser's
   * page tools with no conversation going on; what they would do is asked through DSH's own approval.
   */
  remoteBrowser: boolean;
  position?: WidgetPosition;
  onboarded: boolean;
}

const KEY = 'settings';

export const DEFAULT_SETTINGS: Settings = {
  preset: 'auto',
  duplex: true,
  // A build of full duplex only has AmphionLive's realtime voice for all three.
  custom: DISTRIBUTION.duplexOnly
    ? {
        recognizer: {id: 'livecode-realtime', config: {}},
        understander: {id: 'livecode-realtime', config: {}},
        speaker: {id: 'livecode-realtime', config: {}},
        executor: {id: 'local-dsh', config: {}},
      }
    : {
        recognizer: {id: 'webspeech', config: {}},
        understander: {id: 'openai-compatible', config: {}},
        speaker: {id: 'amphion-tts', config: {}},
        executor: {id: 'local-dsh', config: {}},
      },
  presetConfig: {},
  service: '',
  account: '',
  // 鲸鱼娘 by default (the group chose her, 2026-12-02; her official look since 0.6.14).
  avatar: DISTRIBUTION.avatar,
  avatarHidden: false,
  allowedSites: [],
  allSites: DISTRIBUTION.allSites,
  blockedSites: [],
  hiddenSites: [],
  followTab: true,
  desktopPet: false,
  preferLocalDsh: true,
  remoteBrowser: true,
  onboarded: false,
};

/** Reads one stored value; the offscreen document, which has no chrome.storage, passes a relay. */
export type StoredReader = (key: string) => Promise<unknown>;
export const readLocal: StoredReader = async key => (await chrome.storage.local.get(key))[key];

export async function loadSettings(read: StoredReader = readLocal): Promise<Settings> {
  const stored = (await read(KEY)) as Partial<Settings> | undefined;
  // Up to 0.3.1 a use was picked by name; those are all the automatic choice now.
  // Up to 0.6.4 every save stored the default 'pet'; one nobody picked becomes the new default.
  const avatar = stored?.avatar === 'pet' && !stored.avatarPicked && DEFAULT_SETTINGS.avatar === 'whale' ? DEFAULT_SETTINGS.avatar : stored?.avatar ?? DEFAULT_SETTINGS.avatar;
  const legacyAllSites = stored?.legacyAllSites ?? (stored?.allSites === true);
  return {...DEFAULT_SETTINGS, ...stored, legacyAllSites, avatar, preset: stored?.preset === 'custom' ? 'custom' : 'auto', custom: customOf(stored?.custom)};
}

/** May AmphionLive look at and operate this site without asking first. */
export const siteAllowed = (settings: Pick<Settings, 'allSites' | 'allowedSites' | 'blockedSites'>, origin: string): boolean =>
  !settings.blockedSites.includes(origin) && (settings.allSites || settings.allowedSites.includes(origin));

/** The change that allows or stops one site. */
export const allowSite = (settings: Pick<Settings, 'allowedSites' | 'blockedSites'>, origin: string, on: boolean): Pick<Settings, 'allowedSites' | 'blockedSites'> => ({
  allowedSites: on ? [...new Set([...settings.allowedSites, origin])] : settings.allowedSites.filter(o => o !== origin),
  blockedSites: on ? settings.blockedSites.filter(o => o !== origin) : [...new Set([...settings.blockedSites, origin])],
});

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = {...(await loadSettings()), ...patch};
  if (patch.allSites === false) next.legacyAllSites = false;
  await chrome.storage.local.set({[KEY]: next});
  return next;
}

export function onSettingsChanged(listener: (settings: Settings) => void): () => void {
  const handler = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && changes[KEY]) void loadSettings().then(listener);
  };
  chrome.storage.onChanged.addListener(handler);
  return () => chrome.storage.onChanged.removeListener(handler);
}

/** The custom slots stored, the defaults for any not there; no executor stays none (「不使用执行端」). */
function customOf(stored: Partial<SlotChoices> | undefined): SlotChoices {
  if (!stored) return DEFAULT_SETTINGS.custom;
  const {recognizer, understander, speaker} = DEFAULT_SETTINGS.custom;
  return {recognizer, understander, speaker, ...stored} as SlotChoices;
}

export type VoiceSettings = Pick<Settings, 'preset' | 'duplex' | 'custom' | 'presetConfig' | 'service' | 'account'>;

/** The service in use: the one the account opens, else the connection link's. */
export const serviceOf = (settings: Pick<Settings, 'service' | 'account'>): Service | undefined =>
  settings.account ? {base: ACCOUNT_SERVICE, code: ACCOUNT_CODE} : parseService(settings.service);

/** The slots in effect, with what the user filled in for them, or the custom ones. */
export function effectiveSlots(settings: VoiceSettings): VoicePlan {
  if (settings.preset === 'custom') return {label: t('自定义'), slots: settings.custom, duplex: settings.custom.recognizer.id === 'livecode-realtime'};
  const service = serviceOf(settings);
  const plan = planVoice(settings.duplex, service, settings.presetConfig);
  if (!service) return {...plan, slots: withPresetConfig(plan.slots, settings.presetConfig)};
  // The service's parts are its own: nothing filled in for another host is sent along with its code.
  if (!plan.duplex || plan.slots.recognizer.config.ticketUrl) return plan;
  const {executor, ...voice} = plan.slots;
  return {...plan, slots: {...withPresetConfig(voice, settings.presetConfig), ...(executor ? {executor} : {})}};
}

/** Why a conversation cannot start with these settings, in words for the user. */
export const settingsProblems = (cat: Catalog, settings: VoiceSettings): string[] => choiceProblems(cat, effectiveSlots(settings).slots);

export function withPresetConfig(slots: SlotChoices, filled: Settings['presetConfig'] = {}): SlotChoices {
  const merge = (choice: SlotChoice): SlotChoice => ({id: choice.id, config: {...choice.config, ...filled[choice.id]}});
  return {
    recognizer: merge(slots.recognizer),
    understander: merge(slots.understander),
    speaker: merge(slots.speaker),
    ...(slots.executor ? {executor: merge(slots.executor)} : {}),
  };
}

export function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A connection link the installer was run with (service.json next to the manifest): used as if the
 * user had pasted it. One already taken is not imposed again, so another use can be chosen later.
 */
export async function adoptInstalledService(): Promise<void> {
  const link = await fetch(chrome.runtime.getURL('service.json')).then(r => r.json()).then(
    body => (typeof body?.link === 'string' ? (body.link as string) : ''),
    () => ''
  );
  if (!parseService(link) || (await readLocal('installedService')) === link) return;
  await saveSettings({service: link, preset: 'auto'});
  await chrome.storage.local.set({installedService: link});
}
