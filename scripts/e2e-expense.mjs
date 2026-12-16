// The acceptance scenario on examples/expense (a made-up 差旅报销单), with real voice in full duplex:
//
//   pnpm build:all && XIAOAN_SERVICE_LINK='https://…/xiaoan#…' node scripts/e2e-expense.mjs
//
// The user asks for the form filled in and submitted; the submit waits for a confirmation, which is
// refused (nothing is submitted), asked again, changed while it waits (住宿费 2360 → 2400) and
// confirmed (submitted once, with 2400). Another site is asked about before it is read, and refused.
// A long answer is cut in on. With SERVER_PID, that process is stopped at the end and the user must
// be told the connection is gone. The page the conversation starts on (AmphionLive clicked there) is allowed
// for it by that click.
//
// The microphone is Chrome's fake device playing one WAV made with macOS `say` (never a real
// microphone), the requests at fixed times with room for each to be done. Printed: the first answer
// after the first request, and how long after being cut in on the rest of the answer was dropped
// (both ±0.5 s: the audio starts with the session). Takes one voice seat for about five minutes; exits 1 on a failure.
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {serveExamples} from './serve-examples.mjs';
import {chromeWithoutDsh} from './lib/chrome-without-dsh.mjs';

const serviceLink = process.env.XIAOAN_SERVICE_LINK?.trim();
if (!serviceLink) throw new Error('XIAOAN_SERVICE_LINK is needed');
const extDir = process.env.EXTENSION_DIR ?? fileURLToPath(new URL('../packages/extension/dist', import.meta.url));
const work = mkdtempSync(join(os.tmpdir(), 'xiaoan-e2e-expense-'));
const log = (...a) => console.log('[expense]', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const RATE = 16000;

/** What is said, and how long after it before the next (seconds); `front` brings that tab forward first. */
const STEPS = [
  {id: 'fill', say: '帮我把这张报销单填好，申请人王一鸣，上海出差，住宿费两千三百六十元，填好以后提交', wait: 45},
  {id: 'refuse', say: '不提交', wait: 12},
  {id: 'again', say: '提交吧', wait: 28},
  {id: 'change', say: '等一下，住宿费改成两千四百元', wait: 40},
  {id: 'confirm', say: '确认提交', wait: 18},
  {id: 'other', front: 'other', say: '这个页面讲了什么', wait: 22},
  {id: 'deny', say: '不允许', wait: 14},
  // Something long it answers by itself, to cut in on.
  {id: 'story', front: 'form', say: '请你从一开始慢慢数到三十', wait: 6},
  {id: 'cut', say: '好了，停一下', wait: 12},
];
const parts = [Buffer.alloc(RATE * 2 * 5)];
let at = 5;
for (const [i, step] of STEPS.entries()) {
  const file = join(work, `s${i}.wav`);
  execFileSync('say', ['-v', process.env.VOICE ?? 'Tingting', '--file-format=WAVE', `--data-format=LEI16@${RATE}`, '-o', file, step.say]);
  const wav = readFileSync(file);
  const pcm = wav.subarray(wav.indexOf('data') + 8);
  step.start = at;
  step.end = at + pcm.length / 2 / RATE;
  parts.push(pcm, Buffer.alloc(RATE * 2 * step.wait));
  at = step.end + step.wait;
  step.until = at;
}
const pcm = Buffer.concat(parts);
const header = Buffer.alloc(44);
header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(RATE, 24);
header.writeUInt32LE(RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
const micFile = join(work, 'mic.wav');
writeFileSync(micFile, Buffer.concat([header, pcm]));

const pages = serveExamples(0);
await new Promise(r => pages.once('listening', r));
const port = pages.address().port;
const FORM = `http://127.0.0.1:${port}/expense/`;
// Another site (localhost is another origin than 127.0.0.1), with words no model can know.
const OTHER = `http://localhost:${port}/expense/?other`;

const ctx = await chromium.launchPersistentContext(join(work, 'profile'), {
  ...chromeWithoutDsh(), headless: true, viewport: {width: 1280, height: 800}, ignoreDefaultArgs: ['--disable-extensions'],
  // The fake device only: never this computer's microphone.
  args: ['--enable-unsafe-extension-debugging', '--accept-lang=zh-CN,zh', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${micFile}%noloop`],
});
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok});
  log(`${ok ? '通过' : '没通过'}  ${name}${detail ? `  ${detail}` : ''}`);
};
const metrics = {};
try {
  // The DSH on this computer (47613) is never reached from a test: it trusts this extension's id.
  await ctx.addInitScript(() => { if (location.protocol === 'chrome-extension:') { const W = window.WebSocket; window.WebSocket = class extends W { constructor(u, p) { super(String(u).replace('127.0.0.1:47613/', '127.0.0.1:9/'), p); } }; } });
  const {id} = await (await ctx.browser().newBrowserCDPSession()).send('Extensions.loadUnpacked', {path: extDir});
  log('Chrome', ctx.browser().version(), '·', os.type(), os.release(), os.arch());
  await sleep(1000);
  const setup = await ctx.newPage();
  await setup.goto(`chrome-extension://${id}/options.html`);
  // Every other site asked about, whatever the build's default.
  await setup.evaluate(link => chrome.storage.local.set({settings: {preset: 'auto', duplex: true, service: link, onboarded: true, preferLocalDsh: false, allSites: false, allowedSites: []}}), serviceLink);
  const other = await ctx.newPage();
  await other.goto(OTHER);
  await other.evaluate(() => { document.querySelector('h1').textContent = '青禾镇图书馆公告：馆长陆知秋三月八日主持纸飞机读书夜'; });
  const page = await ctx.newPage();
  await page.goto(FORM);
  await sleep(1200);
  await page.bringToFront();
  await page.mouse.click(1280 - 24 - 42, 800 - 24 - 42);
  const t0 = Date.now();
  await sleep(2500);
  const panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${id}/sidepanel.html`);
  await panel.evaluate(() => {
    window.__v = {};
    window.__phases = [];
    window.__grow = [];
    chrome.runtime.connect({name: 'livecode'}).onMessage.addListener(m => {
      if (m.type !== 'view') return;
      const now = Date.now();
      if (m.view.phase !== window.__v.phase) window.__phases.push([now, m.view.phase]);
      const lines = m.view.transcript.map(e => `${e.role}: ${e.text}`);
      if (!window.__firstAnswer && lines.some(l => l.startsWith('assistant:'))) window.__firstAnswer = now;
      // When each answer grows: in full duplex the phase does not follow the sound, its words do.
      for (const e of m.view.transcript) if (e.role === 'assistant' && (window.__grow.at(-1)?.[1] !== e.id || window.__grow.at(-1)?.[2] !== e.text.length) && !window.__grow.some(g => g[1] === e.id && g[2] === e.text.length)) window.__grow.push([now, e.id, e.text.length, e.text]);
      window.__v = {phase: m.view.phase, lines, confirm: m.view.confirm?.title, issue: m.view.issue?.message};
    });
  });
  await page.bringToFront();
  const view = () => panel.evaluate(() => window.__v);
  const form = () => page.evaluate(() => ({
    applicant: document.querySelector('[name=applicant]').value, city: document.querySelector('[name=city]').value,
    lodging: document.querySelector('[name=lodging]').value, submitted: window.submissions.map(s => s.lodging),
  }));
  const asksSite = v => /查看和操作/.test(v.confirm ?? '');
  const asksSubmit = v => !!v.confirm && !asksSite(v);
  const tabs = {other, form: page};
  let shown = 0;
  for (const step of STEPS) {
    if (step.front) {
      await sleep(Math.max(0, t0 + (step.start - 3) * 1000 - Date.now()));
      await tabs[step.front].bringToFront();
    }
    await sleep(Math.max(0, t0 + step.until * 1000 - Date.now()));
    const v = await view();
    const f = await form();
    const lines = v.lines ?? [];
    log(`「${step.say}」 ${JSON.stringify({phase: v.phase, confirm: v.confirm, ...f})}\n   ${lines.slice(shown).join('\n   ')}`);
    shown = lines.length;
    switch (step.id) {
      case 'fill': {
        const answered = await panel.evaluate(() => window.__firstAnswer);
        metrics.firstAnswerMs = answered ? answered - (t0 + step.end * 1000) : undefined;
        // The name is as recognition heard it (王一鸣, 王一名, 王莹…): the form is what is checked.
        check('按要求逐项填好', /^王/.test(f.applicant) && f.city === '上海' && f.lodging === '2360', f.applicant);
        check('提交前先确认，没确认就没提交', asksSubmit(v) && f.submitted.length === 0, v.confirm);
        break;
      }
      case 'refuse':
        check('说「不提交」就不提交', !v.confirm && f.submitted.length === 0);
        break;
      case 'again':
        check('再说提交，又先确认', asksSubmit(v) && f.submitted.length === 0, v.confirm);
        break;
      case 'change':
        check('等确认时说要改：改成 2400，旧的没提交', f.lodging === '2400' && f.submitted.length === 0);
        check('改完提交前又先确认', asksSubmit(v), v.confirm);
        break;
      case 'confirm':
        check('确认后提交一次，用的是改后的 2400', f.submitted.length === 1 && f.submitted[0] === '2400', JSON.stringify(f.submitted));
        check('按实际结果告诉用户', lines.slice(-6).some(l => /^(assistant|note): .*(提交|报销)/.test(l)));
        break;
      case 'other':
        check('换到另一个网站，先问才看', asksSite(v) && /localhost/.test(v.confirm), v.confirm);
        break;
      case 'deny':
        check('不允许就不读那个网站', !v.confirm && !lines.some(l => /^(assistant|note):/.test(l) && /陆知秋|纸飞机/.test(l)));
        break;
      case 'cut': {
        // When the sound stopped: the extension notes it as it drops what is left of the answer.
        const cutAt = t0 + step.start * 1000;
        const diag = await panel.evaluate(() => new Promise(r => chrome.runtime.sendMessage({target: 'offscreen', type: 'diagnostics'}, r)));
        const year = new Date().getFullYear();
        const stops = String(diag).split('\n').filter(l => l.includes('spoken over')).map(l => {
          const m = /(\d+)-(\d+) (\d+):(\d+):(\d+)\.(\d+)/.exec(l);
          return m ? new Date(year, m[1] - 1, +m[2], +m[3], +m[4], +m[5], +m[6]).getTime() : 0;
        }).filter(t => t > cutAt - 500);
        const grow = await panel.evaluate(() => window.__grow);
        const counting = grow.filter(g => /1、2、3|1，2，3|一、二、三/.test(g[3])).at(-1);
        metrics.bargeInStopMs = stops.length ? Math.max(0, stops[0] - cutAt) : undefined;
        log('   counting', JSON.stringify(counting?.[3]?.slice(-30)), 'cut at', step.start.toFixed(1), 'stopped', metrics.bargeInStopMs, 'ms later');
        check('说话时可以打断', metrics.bargeInStopMs !== undefined && metrics.bargeInStopMs < 4000, `${metrics.bargeInStopMs} ms`);
        break;
      }
    }
  }
  if (process.env.SERVER_PID) {
    process.kill(Number(process.env.SERVER_PID));
    let lost;
    for (let i = 0; i < 60 && !lost; i++) {
      await sleep(500);
      const v = await view();
      if (v.issue || v.phase === 'error' || v.phase === 'off') lost = v;
    }
    check('服务断开时告诉用户', !!lost?.issue, lost?.issue ?? lost?.phase);
  }
} finally {
  await ctx.close();
  pages.close();
  rmSync(work, {recursive: true, force: true});
}
const failed = results.filter(r => !r.ok).length;
log(`${results.length - failed}/${results.length} 通过`, JSON.stringify({...metrics, voice: process.env.VOICE ?? 'Tingting'}));
process.exit(failed ? 1 : 0);
