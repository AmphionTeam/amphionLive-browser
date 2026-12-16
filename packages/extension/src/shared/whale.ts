/**
 * 鲸鱼娘's pictures, the default avatar: the extension's copy (avatars/whale.json) handed to the kit
 * once per page, before she is first shown. Not bundled into the scripts: the content script runs
 * in every tab, and the pictures are a few hundred KB.
 *
 * A build without her pictures (the open edition) gets them from the hosted service: when it is
 * installed or updated, and after signing in or starting the trial (fetchServiceWhale). Kept in this
 * browser, she is then the default for whoever has not picked an avatar; until they arrive the
 * hamster is drawn. Someone using only a model service of their own is never sent to the hosted one.
 */
import {useWhalePack, type AvatarPack} from '@littlea/kit';
import {ACCOUNT_SERVICE, HAS_ACCOUNT} from './account.js';
import {loadSettings, saveSettings} from './settings.js';

const SERVICE_KEY = 'serviceWhale';
let loading: Promise<void> | undefined;

const valid = (pack: unknown): pack is AvatarPack => !!pack && typeof pack === 'object' && !!(pack as AvatarPack).states;

// Pages already open when the hosted service's pictures arrive get them too: the stored pack is
// written before the setting that names her, so a page redrawing her has them by then.
globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
  const pack = changes[SERVICE_KEY]?.newValue as unknown;
  if (area === 'local' && valid(pack)) useWhalePack(pack);
});

export function loadWhale(): Promise<void> {
  loading ??= fetch(chrome.runtime.getURL('avatars/whale.json'))
    .then(response => response.json() as Promise<AvatarPack | null>)
    .catch(() => null)
    .then(async pack => useWhalePack(valid(pack) ? pack : ((await chrome.storage.local.get(SERVICE_KEY))[SERVICE_KEY] as AvatarPack | undefined)))
    // The drawn stand-in then.
    .catch(() => undefined);
  return loading;
}

/** The hosted service's 鲸鱼娘, once, for a build without her: she becomes the avatar unless one was picked. */
export async function fetchServiceWhale(): Promise<void> {
  if (!HAS_ACCOUNT) return;
  const own = await fetch(chrome.runtime.getURL('avatars/whale.json')).then(r => r.json()).catch(() => null);
  if (valid(own)) return;
  let pack = (await chrome.storage.local.get(SERVICE_KEY))[SERVICE_KEY] as unknown;
  if (!valid(pack)) {
    pack = await fetch(`${ACCOUNT_SERVICE}/avatars/whale.json`, {credentials: 'omit', signal: AbortSignal.timeout(20_000)})
      .then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (!valid(pack)) return;
    await chrome.storage.local.set({[SERVICE_KEY]: pack});
  }
  useWhalePack(pack);
  loading = Promise.resolve();
  const settings = await loadSettings();
  if (!settings.avatarPicked && settings.avatar !== 'whale') await saveSettings({avatar: 'whale'});
}

/** At install, update or the welcome page: 鲸鱼娘 as the default, unless only a model service of one's own is used. */
export async function fetchDefaultWhale(): Promise<void> {
  const settings = await loadSettings();
  const own = settings.presetConfig['livecode-realtime']?.modelUrl?.trim();
  if (own && !settings.account) return;
  await fetchServiceWhale();
}
