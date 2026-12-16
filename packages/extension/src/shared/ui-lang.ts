/**
 * The language a person picked in the header (中文 / English), for every part of the extension.
 * Kept in chrome.storage.local; the extension pages also keep a copy in their localStorage, so the
 * words they set up while loading are right at once (kit i18n.ts). Nothing kept: the browser's.
 */
import {DISTRIBUTION, UI_LANG_KEY, setUiLang, uiLang, type UiLang} from '@littlea/kit';

const isLang = (value: unknown): value is UiLang => value === 'zh' || value === 'en';

function mirror(lang: UiLang | undefined): void {
  try {
    if (globalThis.location?.protocol !== 'chrome-extension:' || typeof localStorage === 'undefined') return;
    if (lang) localStorage.setItem(UI_LANG_KEY, lang);
    else localStorage.removeItem(UI_LANG_KEY);
  } catch {
    // No localStorage here: the stored choice is told with setUiLang.
  }
}

/** Keeps a person's choice. */
export async function saveUiLang(lang: UiLang): Promise<void> {
  mirror(lang);
  await chrome.storage.local.set({[UI_LANG_KEY]: lang});
}

/**
 * Follows the choice here: now, and when it changes in another part of the extension.
 * 'reload' (a page drawn once) loads again with the new words; 'live' (the content script, the
 * service worker) uses them from the next thing it says. Not for the offscreen document (no chrome.storage).
 */
export function followUiLang(mode: 'reload' | 'live'): void {
  // The offscreen document has only chrome.runtime: it reads the pages' copy instead (kit i18n.ts).
  if (!DISTRIBUTION.english || !globalThis.chrome?.storage?.local) return;
  // The language this page was drawn in: another page may have changed the shared copy already.
  const drawn = uiLang();
  const apply = (value: unknown) => {
    const lang = isLang(value) ? value : undefined;
    mirror(lang);
    if (mode === 'live') setUiLang(lang);
    else if (uiLang() !== drawn) location.reload();
  };
  void chrome.storage.local.get(UI_LANG_KEY).then(stored => apply(stored[UI_LANG_KEY]), () => undefined);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && UI_LANG_KEY in changes) apply(changes[UI_LANG_KEY]!.newValue);
  });
}
