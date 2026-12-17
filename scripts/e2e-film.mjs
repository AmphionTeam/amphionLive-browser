// The Browser film's one-take script (https://browser.amphiondev.com/film/guide.html, B01–B10), as a
// colleague would shoot it: the open edition, a trial account, English voice, the live film site.
//
//   node scripts/e2e-film.mjs <extension dir> <out dir> [profile dir]
//
// The microphone is Chrome's fake device playing one WAV made with macOS `say` (never a real
// microphone), the lines at fixed times. A profile dir kept between runs keeps its trial account
// (the trial service allows few new ones); without it every run starts a new trial.
// The site's test mailbox lives in the profile's localStorage: it is cleared first, as the guide says.
// DSH on this computer is never reached. Exits 1 on a failure.
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {chromeWithoutDsh} from './lib/chrome-without-dsh.mjs';

const [EXT, OUT, KEEP] = process.argv.slice(2);
if (!EXT || !OUT) throw new Error('usage: e2e-film.mjs <extension dir> <out dir> [profile dir]');
mkdirSync(OUT, {recursive: true});
const SITE = process.env.FILM_SITE ?? 'https://browser.amphiondev.com/film/';
const W = 1440, H = 810;
const work = mkdtempSync(join(os.tmpdir(), 'film-e2e-'));
const profile = KEEP ?? join(work, 'profile');
const log = (...a) => console.log('[film]', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const RATE = 16000;

/** Each line, and how long after it before the next (seconds). */
const STEPS = [
  {id: 'B01', say: "What's going on this weekend?", wait: 5},
  {id: 'B02', say: "Wait. Nothing before ten. It's the weekend.", wait: 16},
  {id: 'B03a', say: 'Scroll down a bit.', wait: 7},
  {id: 'B03b', say: 'Wait, go back up.', wait: 7},
  {id: 'B04', say: 'Open the cat open house.', wait: 11},
  {id: 'B05', say: 'Can I just visit, or do I have to adopt?', wait: 12},
  {id: 'B06', say: 'Any spots on Saturday?', wait: 16},
  {id: 'B07', say: 'Nine works.', wait: 8},
  {id: 'B08', say: 'Email them and ask if I can come Saturday at nine.', wait: Number(process.env.B08_WAIT ?? 50)},
  {id: 'B09', say: "And tell them I'd love to meet Luna.", wait: Number(process.env.B09_WAIT ?? 35)},
  {id: 'B10', say: 'Confirm.', wait: 15},
];
const LEAD = 6;
const parts = [Buffer.alloc(RATE * 2 * LEAD)];
let at = LEAD;
for (const [i, step] of STEPS.entries()) {
  const file = join(work, `s${i}.wav`);
  execFileSync('say', ['-v', process.env.VOICE ?? 'Samantha', '--file-format=WAVE', `--data-format=LEI16@${RATE}`, '-o', file, step.say]);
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
log(`one take: ${Math.round(at)} s of speech and pauses`);

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok, detail});
  log(`${ok ? '通过' : '没通过'}  ${name}${detail ? `  ${detail}` : ''}`);
};
const ctx = await chromium.launchPersistentContext(profile, {
  ...chromeWithoutDsh(), headless: true, viewport: {width: W, height: H}, locale: 'en-US', ignoreDefaultArgs: ['--disable-extensions'],
  args: ['--enable-unsafe-extension-debugging', '--accept-lang=en-US,en', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${micFile}%noloop`],
});
let failedHard = false;
try {
  await ctx.addInitScript(() => { if (location.protocol === 'chrome-extension:') { const Ws = window.WebSocket; window.WebSocket = class extends Ws { constructor(u, p) { super(String(u).replace('127.0.0.1:47613/', '127.0.0.1:9/'), p); } }; } });
  const {id} = await (await ctx.browser().newBrowserCDPSession()).send('Extensions.loadUnpacked', {path: EXT});
  log('Chrome', ctx.browser().version(), 'extension', id, JSON.parse(readFileSync(join(EXT, 'manifest.json'), 'utf8')).version);
  await sleep(1500);
  for (const p of ctx.pages()) if (p.url().includes('welcome.html')) await p.close();
  const setup = await ctx.newPage();
  await setup.goto(`chrome-extension://${id}/welcome.html`);
  await setup.waitForTimeout(1500);
  let settings = await setup.evaluate(() => chrome.storage.local.get('settings').then(s => s.settings));
  if (!settings?.accountId) {
    const trial = setup.getByRole('button', {name: /Start the trial|开始试用/});
    await trial.click();
    await setup.waitForTimeout(1500);
    const mic = setup.getByRole('button', {name: /Allow microphone|允许麦克风|Start|开始/});
    if (await mic.isVisible().catch(() => false)) await mic.click();
    for (let i = 0; i < 60 && !settings?.accountId; i++) {
      await sleep(500);
      settings = await setup.evaluate(() => chrome.storage.local.get('settings').then(s => s.settings));
    }
  }
  check('试用账号可用', !!settings?.accountId, settings?.accountId ?? '');
  if (!settings?.accountId) { failedHard = true; throw new Error('no trial'); }
  await setup.close();

  // 「二、每条开拍前」: clear the mailbox and the draft, open the home page at the top.
  const page = await ctx.newPage();
  await page.goto(new URL('mail/reset.html', SITE).href);
  await page.evaluate(() => { localStorage.removeItem('daymail.mailbox'); localStorage.removeItem('daymail.draft'); });
  await page.goto(SITE);
  await page.waitForTimeout(2000);
  const panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${id}/sidepanel.html`);
  await panel.evaluate(() => {
    window.__v = {};
    window.__confirms = [];
    chrome.runtime.connect({name: 'livecode'}).onMessage.addListener(m => {
      if (m.type !== 'view') return;
      const lines = m.view.transcript.map(e => `${e.role}: ${e.text}`);
      const title = m.view.confirm ? `${m.view.confirm.title} [${m.view.confirm.approveLabel} / ${m.view.confirm.denyLabel}]` : undefined;
      if (title && window.__confirms.at(-1)?.[1] !== title) window.__confirms.push([Date.now(), title]);
      window.__v = {phase: m.view.phase, lines, confirm: title, issue: m.view.issue?.message};
    });
  });
  await page.bringToFront();
  await page.mouse.click(W - 24 - 42, H - 24 - 42);
  const t0 = Date.now();
  const view = () => panel.evaluate(() => window.__v);
  const state = () => page.evaluate(() => {
    const field = id => document.getElementById(id)?.value;
    let sent = [];
    try { sent = JSON.parse(localStorage.getItem('daymail.mailbox') || '[]'); } catch {}
    return {url: location.href, y: Math.round(scrollY), to: field('to'), subject: field('subject'), body: field('body'), sent: sent.map(m => ({to: m.to, subject: m.subject, body: m.body}))};
  }).catch(e => ({error: String(e)}));
  const shot = name => page.screenshot({path: join(OUT, `${name}.png`)}).catch(() => undefined);
  let shown = 0;
  const all = [];
  let ys = [];
  for (const step of STEPS) {
    // The scroll lines: where the page is, a moment after each was said.
    if (step.id === 'B03b') {
      await sleep(Math.max(0, t0 + (step.start - 0.5) * 1000 - Date.now()));
      ys.push((await state()).y);
    }
    await sleep(Math.max(0, t0 + step.until * 1000 - Date.now()));
    const v = await view();
    const s = await state();
    if (step.id === 'B03b') ys.push(s.y);
    const lines = v.lines ?? [];
    const said = lines.slice(shown);
    shown = lines.length;
    all.push({step: step.id, say: step.say, view: {phase: v.phase, confirm: v.confirm, issue: v.issue}, state: s, lines: said});
    log(`${step.id}「${step.say}」 ${JSON.stringify({phase: v.phase, confirm: v.confirm, url: s.url?.replace(SITE, '/film/'), y: s.y, to: s.to, sent: s.sent?.length})}\n   ${said.join('\n   ')}`);
    await shot(step.id);
    const text = said.filter(l => /^(assistant|note):/.test(l)).join(' ');
    switch (step.id) {
      case 'B01':
        check('B01 读了首页再说', /market|photo|fair|cat|luna/i.test(text) && !/calendar|can't (see|tell)|don't have/i.test(text), text.slice(0, 160));
        break;
      case 'B02':
        check('B02 打断后按十点后推荐，页面不动', s.url === SITE && !/8(:00)? ?a\.?m/i.test(text.split(/ten|10/i).slice(1).join(' ')), text.slice(0, 160));
        break;
      case 'B03b':
        check('B03 先往下滚再滚回', ys.length === 2 && ys[0] > 200 && ys[1] < ys[0], JSON.stringify(ys));
        break;
      case 'B04':
        check('B04 点开 Cat Open House（还在本站）', /\/film\/luna\.html/.test(s.url ?? ''), s.url);
        break;
      case 'B05':
        check('B05 回答可以只来看', /just visit|no adoption|don't have to adopt|not required|without adopting/i.test(text), text.slice(0, 160));
        break;
      case 'B06':
        check('B06 回答只剩 9:00 AM', /\b9|nine/i.test(text), text.slice(0, 160));
        break;
      case 'B07':
        check('B07 接受 9 点，没离开详情页', /luna\.html/.test(s.url ?? ''), s.url);
        break;
      case 'B08':
        check('B08 打开邮箱并填好收件人 visit@luna.example', /\/film\/mail\//.test(s.url ?? '') && s.to === 'visit@luna.example', JSON.stringify({to: s.to, subject: s.subject}));
        check('B08 主题和正文写了周六 9 点', /sat/i.test(`${s.subject} ${s.body}`) && /\b9|nine/i.test(`${s.subject} ${s.body}`), JSON.stringify(s.body));
        check('B08 还没发出', !s.sent?.length);
        break;
      case 'B09':
        check('B09 正文加上 Luna 一句', /luna/i.test(s.body ?? ''), JSON.stringify(s.body));
        check('B09 还没发出', !s.sent?.length);
        break;
      case 'B10': {
        const confirms = await panel.evaluate(() => window.__confirms);
        log('   confirm cards', JSON.stringify(confirms.map(([t, title]) => [Math.round((t - t0) / 100) / 10, title])));
        check('B10 说 Confirm 后只发出一封，内容带 Luna', s.sent?.length === 1 && /luna/i.test(s.sent[0].body) && s.sent[0].to === 'visit@luna.example', JSON.stringify(s.sent));
        check('B10 告诉用户已发送', /sent/i.test(text), text.slice(0, 160));
        break;
      }
    }
  }
  const diag = await panel.evaluate(() => new Promise(r => chrome.runtime.sendMessage({target: 'offscreen', type: 'diagnostics'}, r))).catch(() => '');
  writeFileSync(join(OUT, 'diagnostics.txt'), String(diag));
  writeFileSync(join(OUT, 'take.json'), JSON.stringify(all, null, 1));
  const v = await view();
  writeFileSync(join(OUT, 'transcript.txt'), (v.lines ?? []).join('\n'));
  await panel.evaluate(() => chrome.runtime.connect({name: 'livecode'}).postMessage({cmd: 'stop'})).catch(() => undefined);
  await sleep(1000);
} finally {
  await ctx.close();
  rmSync(work, {recursive: true, force: true});
}
const failed = results.filter(r => !r.ok).length;
writeFileSync(join(OUT, 'result.txt'), results.map(r => `${r.ok ? '✓' : '✗'} ${r.name}  ${r.detail}`).join('\n') + '\n');
log(`${results.length - failed}/${results.length} 通过`);
process.exit(failed || failedHard ? 1 : 0);
