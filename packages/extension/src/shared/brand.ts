/** The top of the extension's pages, as AmphionLive's own (live.amphiondev.com/app/): its wordmark, then this product. */
import {DISTRIBUTION, t, uiLang, type UiLang} from '@littlea/kit';
import {h} from './dom.js';
import {saveUiLang} from './ui-lang.js';

/** 中文 / English, where the build has English; each written in its own language. */
function languageSwitch(): HTMLElement | null {
  if (!DISTRIBUTION.english) return null;
  const now = uiLang();
  const button = (lang: UiLang, label: string) => h('button', {type: 'button', lang: lang === 'en' ? 'en' : 'zh-CN', 'aria-pressed': String(now === lang),
    onclick: () => { if (lang !== uiLang()) void saveUiLang(lang).then(() => location.reload()); }}, label);
  return h('div', {class: 'language-switch', role: 'group', 'aria-label': 'Language / 语言'}, button('zh', '中文'), button('en', 'English'));
}

export function brandHeader(section = ''): HTMLElement {
  return h('header', {class: 'app-header'},
    h('div', {class: 'app-brand'},
      h('span', {class: 'wordmark', 'aria-label': `AmphionLive ${DISTRIBUTION.productName}`}, h('b', {}, 'Amphion'), h('span', {}, 'Live')),
      h('span', {class: 'brand-product'}, t(DISTRIBUTION.productName)),
      section ? h('span', {class: 'brand-divider', 'aria-hidden': 'true'}, '/') : null,
      section ? h('span', {class: 'brand-section'}, section) : null),
    languageSwitch());
}
