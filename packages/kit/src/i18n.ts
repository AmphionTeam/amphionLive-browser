/**
 * The words people see, in their language. Chinese is written in place and is the key; an English
 * build (DISTRIBUTION.english, the open edition) shows the English of it where the browser's
 * language is not Chinese. What is listened for (「确认」「不提交」, Chinese numbers) is not here.
 *
 *   t('开始对话')                       → 'Start talking'
 *   t('已登录：{name}', {name})          → 'Signed in: …'
 */
import {DISTRIBUTION} from './distribution.js';
import {EN} from './i18n/en.js';

export type UiLang = 'zh' | 'en';

let chosen: UiLang | undefined;

/** Where a person's own choice is kept (chrome.storage.local, and the extension pages' localStorage). */
export const UI_LANG_KEY = 'uiLang';

/**
 * The choice made in the extension's header, read at once: its own pages share one localStorage, so
 * the words set up when a page loads are already in it. A web page's localStorage is not ours: the
 * content script and the service worker are told with setUiLang (the extension's shared/ui-lang.ts).
 */
function storedLang(): UiLang | undefined {
  try {
    if (globalThis.location?.protocol !== 'chrome-extension:') return undefined;
    const value = globalThis.localStorage?.getItem(UI_LANG_KEY);
    return value === 'zh' || value === 'en' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The distribution's words (distribution.ts), the only values filled in that are translated. */
const OWN_WORDS = new Set(Object.values(DISTRIBUTION).filter((value): value is string => typeof value === 'string'));

/** The language shown: the one picked; else English in a build that starts in English (the open edition), else the browser's. */
export function uiLang(): UiLang {
  if (!DISTRIBUTION.english) return 'zh';
  if (chosen) return chosen;
  const stored = storedLang();
  if (stored) return stored;
  if (DISTRIBUTION.defaultLang === 'en') return 'en';
  // The first of the languages the browser asks sites for (Chrome: Settings → Languages), the same in
  // every part of the extension.
  const language = String(globalThis.navigator?.language || 'zh').toLowerCase();
  return language.startsWith('zh') ? 'zh' : 'en';
}

/** Fixes the language (a person's choice, tests, screenshots); undefined goes back to the stored choice or the browser's. */
export function setUiLang(lang: UiLang | undefined): void {
  chosen = lang;
}

/** The text in the language shown; {name} is filled in from vars. */
export function t(zh: string, vars?: Record<string, string | number>): string {
  const text = uiLang() === 'en' ? (EN[zh] ?? zh) : zh;
  if (!vars) return text;
  // A distribution's own words filled in (its 「账号登录」) are shown in English too; anything else (a
  // page's button, a name) as it is.
  const fill = (value: string | number) => (typeof value === 'string' && uiLang() === 'en' && OWN_WORDS.has(value) ? (EN[value] ?? value) : String(value));
  return text.replace(/\{(\w+)\}/g, (whole, key: string) => (key in vars ? fill(vars[key]!) : whole));
}

/** For <html lang>. */
export const htmlLang = (): string => (uiLang() === 'en' ? 'en' : 'zh-CN');
