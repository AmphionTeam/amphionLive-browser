// Full duplex and the current page, against the real service: a spoken question about the page must
// be answered from the page in front of the user, and spoken operations must land on it.
//
//   pnpm build:all && XIAOAN_SERVICE_LINK='https://…/xiaoan#…' node scripts/e2e-page.mjs
//
// The microphone is a WAV file made with macOS `say`; the page has content no model can know.
// STEPS=standby: sent away, not listening, called back, against the real model.
// VOICE (a `say` voice), WPM (its speed), FFMPEG_AF (an ffmpeg filter of the speech, e.g. a room's echo)
// and NOISE_DB (pink noise all along, so many dB below full scale) make it another speaker and place.
// Takes one voice seat for about three minutes. Prints what was said and done, exits 1 on a failure.
import http from 'node:http';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {chromeWithoutDsh} from './lib/chrome-without-dsh.mjs';

const serviceLink = process.env.XIAOAN_SERVICE_LINK?.trim();
if (!serviceLink) throw new Error('XIAOAN_SERVICE_LINK is needed');
// EXTENSION_DIR: another copy of it, e.g. the installed one.
const extDir = process.env.EXTENSION_DIR ?? fileURLToPath(new URL('../packages/extension/dist', import.meta.url));
const profile = mkdtempSync(join(tmpdir(), 'livecode-e2e-page-'));
const log = (...a) => console.log('[e2e]', ...a);
const RATE = 16000;

const STEPS = process.env.STEPS === 'standby' ? [
  {say: '你看到了什么', wait: 32},
  {say: '退下', wait: 12},
  {say: '在搜索框里输入上海', wait: 22},
  {say: '小安小安', wait: 10},
  {say: '帮我在搜索框里输入北京', wait: 32},
] : [
  {say: '你看到了什么', wait: 32},
  {say: '往下滚动一点', wait: 28},
  {say: '帮我在搜索框里输入上海', wait: 32},
  {say: '帮我点一下订阅按钮', wait: 32},
  {say: '这个页面讲了什么', wait: 35},
  {say: '给我讲个笑话', wait: 14},
];
const parts = [Buffer.alloc(RATE * 2 * 5)];
let at = 5;
for (const [i, step] of STEPS.entries()) {
  const file = join(profile, `s${i}.wav`);
  execFileSync('say', ['-v', process.env.VOICE ?? 'Tingting', ...(process.env.WPM ? ['-r', process.env.WPM] : []), '--file-format=WAVE', `--data-format=LEI16@${RATE}`, '-o', file, step.say]);
  if (process.env.FFMPEG_AF) {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-af', process.env.FFMPEG_AF, '-ar', String(RATE), '-ac', '1', `${file}.f.wav`]);
    execFileSync('mv', [`${file}.f.wav`, file]);
  }
  const wav = readFileSync(file);
  if (wav.length < RATE) throw new Error(`no speech for 「${step.say}」`);
  const pcm = wav.subarray(wav.indexOf('data') + 8);
  parts.push(pcm, Buffer.alloc(RATE * 2 * step.wait));
  at += pcm.length / 2 / RATE + step.wait;
  step.until = at;
}
const pcm = Buffer.concat(parts);
if (process.env.NOISE_DB) {
  // Pink enough: white noise through a one-pole filter, at that level.
  const level = 32768 * 10 ** (-Number(process.env.NOISE_DB) / 20);
  let low = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    low = 0.85 * low + (Math.random() * 2 - 1);
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(pcm.readInt16LE(i) + low * level * 0.9))), i);
  }
}
const header = Buffer.alloc(44);
header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(RATE, 24);
header.writeUInt32LE(RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
const micFile = join(profile, 'mic.wav');
writeFileSync(micFile, Buffer.concat([header, pcm]));

const body = (title, text) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title></head><body style="font:16px system-ui;margin:24px;max-width:720px">
<h1>${title}</h1><label>搜索框 <input name="q" aria-label="搜索框"></label> <button id="sub" onclick="this.textContent='已订阅'">订阅</button>
<p>${text}</p>${'<p style="height:400px">（版面留白）</p>'.repeat(6)}</body></html>`;
const FRONT = body('青禾镇图书馆公告', '青禾镇图书馆将于三月八日举办「纸飞机」读书夜，馆长陆知秋会到场，凭借书证免费入场，限六十人。');
const OTHER = body('白鹭湾菜谱', '今天教大家做番茄炖牛腩。');
const server = http.createServer((q, r) => { r.writeHead(200, {'content-type': 'text/html; charset=utf-8'}); r.end(q.url.startsWith('/other') ? OTHER : FRONT); }).listen(0);
const site = `http://127.0.0.1:${server.address().port}/`;
const ctx = await chromium.launchPersistentContext(profile, {
  ...chromeWithoutDsh(), headless: true, viewport: {width: 1280, height: 800}, ignoreDefaultArgs: ['--disable-extensions'],
  args: ['--enable-unsafe-extension-debugging', '--accept-lang=zh-CN,zh', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${micFile}%noloop`],
});
let failed = 0;
try {
  // The DSH running on this computer (47613) is never reached from a test: it trusts this extension's id.
  await ctx.addInitScript(() => { if (location.protocol === 'chrome-extension:') { const W = window.WebSocket; window.WebSocket = class extends W { constructor(u, p) { super(String(u).replace('127.0.0.1:47613/', '127.0.0.1:9/'), p); } }; } });
  const {id} = await (await ctx.browser().newBrowserCDPSession()).send('Extensions.loadUnpacked', {path: extDir});
  await new Promise(r => setTimeout(r, 1000));
  const setup = await ctx.newPage();
  await setup.goto(`chrome-extension://${id}/options.html`);
  await setup.evaluate(link => chrome.storage.local.set({settings: {preset: 'auto', duplex: true, service: link, onboarded: true, preferLocalDsh: false}}), serviceLink);
  const other = await ctx.newPage();
  await other.goto(site + 'other');
  const page = await ctx.newPage();
  await page.goto(site);
  await page.waitForTimeout(1200);
  await page.bringToFront();
  await page.mouse.click(1280 - 24 - 42, 800 - 24 - 42);
  const t0 = Date.now();
  await page.waitForTimeout(2500);
  // After the start: the session host does not exist before it.
  const panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${id}/sidepanel.html`);
  await panel.evaluate(() => {
    window.__lines = [];
    chrome.runtime.connect({name: 'livecode'}).onMessage.addListener(m => { if (m.type === 'view') { window.__lines = m.view.transcript.map(e => `${e.role}: ${e.text}`); window.__phase = m.view.phase; window.__chain = m.view.chain; window.__issue = m.view.issue?.message; } });
  });
  await page.bringToFront();
  await page.waitForTimeout(1500);
  log('chain', JSON.stringify(await panel.evaluate(() => [window.__chain?.preset, window.__phase, window.__issue])));
  let shown = 0;
  for (const step of STEPS) {
    await page.waitForTimeout(Math.max(0, t0 + step.until * 1000 - Date.now()));
    const lines = await panel.evaluate(() => window.__lines);
    const fresh = lines.slice(shown);
    shown = lines.length;
    const state = await page.evaluate(() => ({scroll: Math.round(scrollY), q: document.querySelector('[name=q]').value, sub: document.getElementById('sub').textContent}));
    state.phase = await panel.evaluate(() => window.__phase);
    log(`「${step.say}」`, JSON.stringify(state), '\n   ' + fresh.join('\n   '));
    const text = fresh.join('\n');
    const ok = {
      你看到了什么: () => /图书馆|读书夜|纸飞机/.test(text),
      往下滚动一点: () => state.scroll > 0,
      帮我在搜索框里输入上海: () => state.q === '上海',
      帮我点一下订阅按钮: () => state.sub === '已订阅',
      这个页面讲了什么: () => /图书馆|读书夜|纸飞机/.test(text),
      退下: () => state.phase === 'standby',
      在搜索框里输入上海: () => state.phase === 'standby' && state.q === '' && !/上海/.test(text),
      小安小安: () => !['standby', 'off', 'error'].includes(state.phase),
      帮我在搜索框里输入北京: () => /北京/.test(state.q) && !/上海/.test(state.q),
      给我讲个笑话: () => /assistant: .{8,}/.test(text),
    }[step.say]();
    log(ok ? '  通过' : '  没通过');
    if (!ok) failed++;
  }
  const untouched = await other.evaluate(() => scrollY === 0 && !document.querySelector('[name=q]').value && document.getElementById('sub').textContent === '订阅');
  log('另一个标签页没有被动过:', untouched);
  if (!untouched) failed++;
} finally {
  await ctx.close();
  server.close();
  rmSync(profile, {recursive: true, force: true});
}
process.exit(failed ? 1 : 0);
