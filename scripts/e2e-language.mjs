// The extension's pages in English and in Chinese, in a real Chrome that cannot reach this computer's DSH:
//  1. Chrome in English: every page in English, nothing Chinese left on it.
//  2. Chrome in Chinese: the pages start in English in a build that starts so (the open edition), else
//     in Chinese; the header switch turns every page to the other language (and stays so), and back.
// Usage: node scripts/e2e-language.mjs <built extension dir (an open-edition export's packages/extension/dist)>
import {chromium} from 'playwright-core';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {chromeWithoutDsh} from './lib/chrome-without-dsh.mjs';

const ext = resolve(process.argv[2] ?? '');
/** The open edition starts in English whatever the browser's language (DISTRIBUTION.defaultLang). */
const startsEnglish = /defaultLang:\s*"en"/.test(readFileSync(join(ext, 'welcome.js'), 'utf8'));
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? '✓' : '✗'} ${name}${!ok && detail ? `\n    ${detail}` : ''}`); };

const PAGES = ['welcome.html', 'options.html', 'popup.html', 'sidepanel.html'];
// What stays Chinese in English: the words one says to it (quoted) and the 「中文」 button. 小安 is nowhere, in either language.
const leftover = text => [...text.split('\n').filter(line => /小安|Xiao An/.test(line)), ...text.replace(/「[^」]*」/g, '').replace(/中文|Language \/ 语言/g, '').split('\n').filter(line => /[\u4e00-\u9fff]/.test(line))].map(l => l.trim()).slice(0, 8);

/** Everything a person reads on the page: its text, labels, placeholders, the folded parts opened. */
const words = page => page.evaluate(() => {
  for (const d of document.querySelectorAll('details')) d.open = true;
  const attrs = [...document.querySelectorAll('[aria-label],[placeholder],[title]')].flatMap(el => ['aria-label', 'placeholder', 'title'].map(a => el.getAttribute(a)).filter(Boolean));
  return [document.title, document.body.innerText, ...attrs].join('\n');
});

async function chrome(lang) {
  const profile = mkdtempSync(join(tmpdir(), 'lang-'));
  const ctx = await chromium.launchPersistentContext(profile, {...chromeWithoutDsh(), headless: true, locale: lang, viewport: {width: 1280, height: 800}, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', `--lang=${lang}`, `--accept-lang=${lang}`]});
  const {id} = await (await ctx.browser().newBrowserCDPSession()).send('Extensions.loadUnpacked', {path: ext});
  await new Promise(r => setTimeout(r, 1500));
  for (const p of ctx.pages()) if (p.url().includes('welcome.html')) await p.close();
  return {ctx, id, done: async () => { await ctx.close(); rmSync(profile, {recursive: true, force: true}); }};
}

async function open(ctx, id, name) {
  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${id}/${name}`);
  await page.waitForTimeout(1200);
  return page;
}

// 1. An English Chrome.
{
  const {ctx, id, done} = await chrome('en-US');
  try {
    for (const name of PAGES) {
      const page = await open(ctx, id, name);
      const left = leftover(await words(page));
      check(`英文 Chrome：${name} 全是英文`, left.length === 0, left.join(' | '));
      await page.close();
    }
  } finally { await done(); }
}

// 2. A Chinese Chrome, switched in the header.
{
  const {ctx, id, done} = await chrome('zh-CN');
  const isEnglish = async page => leftover(await words(page)).length === 0;
  const [first, other] = startsEnglish ? ['English', '中文'] : ['中文', 'English'];
  try {
    const welcome = await open(ctx, id, 'welcome.html');
    const firstWords = await words(welcome);
    check(`中文 Chrome：欢迎页一开始是${startsEnglish ? '英文' : '中文'}，没有「小安」`, (await isEnglish(welcome)) === startsEnglish && !/小安/.test(firstWords), leftover(firstWords).join(' | '));
    const options = await open(ctx, id, 'options.html');
    check('页头有 中文 / English', await options.getByRole('button', {name: 'English'}).isVisible());
    check(`现在按下的是「${first}」`, (await options.getByRole('button', {name: first}).getAttribute('aria-pressed')) === 'true');
    await Promise.all([options.waitForEvent('load'), options.getByRole('button', {name: other}).click()]);
    await options.waitForTimeout(1200);
    check(`点「${other}」后设置页换了语言`, (await isEnglish(options)) === !startsEnglish, leftover(await words(options)).join(' | '));
    // The welcome page already open follows by itself.
    await welcome.waitForTimeout(1500);
    check('已经开着的欢迎页自己跟着换', (await isEnglish(welcome)) === !startsEnglish);
    for (const name of ['popup.html', 'sidepanel.html']) {
      const page = await open(ctx, id, name);
      check(`之后打开的 ${name} 也换了`, (await isEnglish(page)) === !startsEnglish, leftover(await words(page)).join(' | '));
      await page.close();
    }
    // The offscreen document (no chrome.storage) still runs: the side panel gets its state.
    const panel = await open(ctx, id, 'sidepanel.html');
    await panel.evaluate(() => { const port = chrome.runtime.connect({name: 'livecode'}); port.onMessage.addListener(m => { if (m.type === 'view') window.__view = m.view; }); });
    await panel.waitForTimeout(2500);
    check('后台对话页照常运行（侧边栏收到了状态）', await panel.evaluate(() => typeof window.__view?.phase === 'string'));
    await panel.close();
    const kept = await ctx.serviceWorkers()[0]?.evaluate(() => chrome.storage.local.get('uiLang')).catch(() => undefined);
    check('选择记在扩展里', kept?.uiLang === (startsEnglish ? 'zh' : 'en'), JSON.stringify(kept));
    await Promise.all([options.waitForEvent('load'), options.getByRole('button', {name: first}).click()]);
    await options.waitForTimeout(1200);
    check(`点「${first}」换回来`, (await isEnglish(options)) === startsEnglish);
  } finally { await done(); }
}

console.log(failed ? `\n${failed} 项没通过` : '\n全部通过');
process.exit(failed ? 1 : 0);
