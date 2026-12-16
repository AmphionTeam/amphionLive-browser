// The desktop pet in the Chrome installed on this machine, started by Chrome as the installer sets it
// up: a click on the pet starts the conversation, spoken questions are asked about the site first (on
// the pet), the conversation follows the tab in front, and a task under way stays where it began.
//
//   pnpm build:all && XIAOAN_SERVICE_LINK='https://…/xiaoan#…' node scripts/e2e-pet.mjs [screenshot dir]
//
// Without XIAOAN_SERVICE_LINK only the window is checked. macOS only. The pet shows on the desktop
// while it runs; a test build of it (PET_TEST) is clicked by events in its own window, so no
// permission is needed and the user's mouse is left alone. Takes one voice seat for about three minutes.
import http from 'node:http';
import {execFileSync} from 'node:child_process';
import {chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const root = fileURLToPath(new URL('..', import.meta.url));
const extDir = process.env.EXTENSION_DIR ?? join(root, 'packages/extension/dist');
const link = process.env.XIAOAN_SERVICE_LINK?.trim();
const shots = process.argv[2];
if (shots) mkdirSync(shots, {recursive: true});
const work = mkdtempSync(join(tmpdir(), 'livecode-e2e-pet-'));
const profile = join(work, 'profile');
const log = (...a) => console.log('[pet]', ...a);
const wait = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const check = (what, ok, more = '') => { log(ok ? '通过' : '没通过', what, more); if (!ok) failed++; };

// ---- the pet, and a relay in front of it that sees every frame and can add some ----
const petDir = join(work, 'pet');
mkdirSync(petDir, {recursive: true});
cpSync(join(root, 'packages/pet/dist/pet.html'), join(petDir, 'pet.html'));
execFileSync('xcrun', ['swiftc', '-O', '-D', 'PET_TEST', '-o', join(petDir, 'xiaoan-pet'), join(root, 'packages/pet/native/main.swift')]);
const sock = join(work, 's');
writeFileSync(join(work, 'relay.mjs'), `
import {spawn} from 'node:child_process'; import net from 'node:net';
import {chromeWithoutDsh} from './lib/chrome-without-dsh.mjs';
const pet = spawn(${JSON.stringify(join(petDir, 'xiaoan-pet'))}, process.argv.slice(2), {stdio: ['pipe', 'pipe', 'ignore']});
const c = net.connect(${JSON.stringify(sock)});
const frames = fn => { let b = Buffer.alloc(0); return d => { b = Buffer.concat([b, d]); while (b.length >= 4 && b.length >= 4 + b.readUInt32LE(0)) { const n = b.readUInt32LE(0); const f = b.subarray(0, 4 + n); b = b.subarray(4 + n); fn(f, f.subarray(4).toString()); } }; };
const tell = (from, json) => c.write(JSON.stringify({from, m: JSON.parse(json)}) + '\\n');
process.stdin.on('data', frames((f, j) => { pet.stdin.write(f); tell('chrome', j); }));
pet.stdout.on('data', frames((f, j) => { if (!j.startsWith('{"test"')) process.stdout.write(f); tell('pet', j); }));
let text = ''; c.on('data', d => { text += d; let i; while ((i = text.indexOf('\\n')) >= 0) { const b = Buffer.from(text.slice(0, i)); text = text.slice(i + 1); const h = Buffer.alloc(4); h.writeUInt32LE(b.length); pet.stdin.write(Buffer.concat([h, b])); } });
process.stdin.on('end', () => pet.stdin.end()); pet.on('exit', code => { tell('exit', String(code)); c.end(); setTimeout(() => process.exit(code ?? 0), 50); });
`);
const hostScript = join(work, 'host.sh');
writeFileSync(hostScript, `#!/bin/sh\nexec '${process.execPath}' '${join(work, 'relay.mjs')}' "$@"\n`);
chmodSync(hostScript, 0o755);
const manifest = JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8'));
const {createHash} = await import('node:crypto');
const id = [...createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32)].map(d => String.fromCharCode(97 + parseInt(d, 16))).join('');
mkdirSync(join(profile, 'NativeMessagingHosts'), {recursive: true});
const hostFile = join(profile, 'NativeMessagingHosts', 'com.amphionlive.littlea.pet.json');
const hostManifest = JSON.stringify({name: 'com.amphionlive.littlea.pet', description: 'AmphionLive 桌面宠物', path: hostScript, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`]});

const seen = [];
let pet, petUp = 0;
const relay = net.createServer(c => {
  pet = c; petUp++;
  let text = '';
  c.on('data', d => { text += d; let i; while ((i = text.indexOf('\n')) >= 0) { seen.push({at: Date.now(), ...JSON.parse(text.slice(0, i))}); text = text.slice(i + 1); } });
  c.on('close', () => { if (pet === c) pet = undefined; });
  c.on('error', () => undefined);
}).listen(sock);
const tell = m => pet?.write(`${JSON.stringify(m)}\n`);
const until = async (what, fn, ms = 10_000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) { check(what, false, '（超时）'); return undefined; } await wait(80); } };
const notes = method => seen.filter(s => s.from === 'chrome' && s.m.method === method).map(s => s.m.params);
const windowState = async () => { const n = seen.length; tell({test: 'state'}); return (await until('窗口状态', () => seen.slice(n).find(s => s.m.test === 'state')))?.m; };
const shot = async name => { if (shots) { tell({test: 'shot', path: join(shots, `${name}.png`)}); await wait(500); } };
const clickAvatar = async right => { const s = await windowState(); if (s) tell({test: 'click', right, x: s.side === 'right' ? s.frame[2] - s.home[2] / 2 : s.home[2] / 2, y: s.stack === 'above' ? s.frame[3] - s.home[3] / 2 : s.home[3] / 2}); };

// ---- what is said ----
const RATE = 16000;
const STEPS = [
  {say: '你看到了什么', wait: 40},
  {say: '这个页面讲了什么', wait: 40},
  {say: '在搜索框里输入上海', wait: 35},
];
const parts = [Buffer.alloc(RATE * 2 * 6)];
let at = 6;
for (const [i, step] of STEPS.entries()) {
  const file = join(work, `s${i}.wav`);
  execFileSync('say', ['-v', 'Tingting', '--file-format=WAVE', `--data-format=LEI16@${RATE}`, '-o', file, step.say]);
  const wav = readFileSync(file);
  const pcm = wav.subarray(wav.indexOf('data') + 8);
  step.from = at;
  step.spoken = at + pcm.length / 2 / RATE;
  parts.push(pcm, Buffer.alloc(RATE * 2 * step.wait));
  at = step.spoken + step.wait;
  step.until = at;
}
const pcm = Buffer.concat(parts);
const header = Buffer.alloc(44);
header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(RATE, 24);
header.writeUInt32LE(RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
writeFileSync(join(work, 'mic.wav'), Buffer.concat([header, pcm]));

const body = (title, text) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title></head><body style="font:16px system-ui;margin:24px">
<h1>${title}</h1><label>搜索框 <input name="q" aria-label="搜索框"></label> <button>订阅</button><p>${text}</p></body></html>`;
const server = http.createServer((q, r) => { r.writeHead(200, {'content-type': 'text/html; charset=utf-8'}); r.end(q.url.startsWith('/other') ? body('白鹭湾菜谱', '今天教大家做番茄炖牛腩，要两斤牛腩。') : body('青禾镇图书馆公告', '青禾镇图书馆将于三月八日举办「纸飞机」读书夜，馆长陆知秋会到场。')); }).listen(0);
const port = server.address().port;
const launch = () => chromium.launchPersistentContext(profile, {
  ...chromeWithoutDsh(), headless: true, viewport: {width: 1280, height: 800}, ignoreDefaultArgs: ['--disable-extensions'],
  // The test pet stays on the desktop when Chrome quits, as the real one does.
  env: {...process.env, PET_TEST_ALONE: '1'},
  args: ['--enable-unsafe-extension-debugging', '--accept-lang=zh-CN,zh', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${join(work, 'mic.wav')}%noloop`],
});
let ctx = await launch();
try {
  // The DSH running on this computer (47613) is never reached from a test: it trusts this extension's id.
  await ctx.addInitScript(() => { if (location.protocol === 'chrome-extension:') { const W = window.WebSocket; window.WebSocket = class extends W { constructor(u, p) { super(String(u).replace('127.0.0.1:47613/', '127.0.0.1:9/'), p); } }; } });
  const loaded = await (await ctx.browser().newBrowserCDPSession()).send('Extensions.loadUnpacked', {path: extDir});
  check('插件 ID 与安装器写的一致', loaded.id === id);
  await wait(1000);
  const setup = await ctx.newPage();
  await setup.goto(`chrome-extension://${id}/options.html`);
  const set = patch => setup.evaluate(p => chrome.storage.local.get('settings').then(({settings}) => chrome.storage.local.set({settings: {...settings, ...p}})), patch);
  const petState = () => setup.evaluate(() => chrome.storage.local.get('petState').then(v => v.petState));
  await set({preset: 'auto', duplex: true, onboarded: true, desktopPet: true, preferLocalDsh: false, ...(link ? {service: link} : {})});
  check('没装时说没装', (await until('没装', async () => (await petState()) === 'missing')) === true);
  writeFileSync(hostFile, hostManifest);
  await set({desktopPet: false});
  await wait(300);
  await set({desktopPet: true});
  check('打开后接上', (await until('接上', async () => (await petState()) === 'on')) === true);
  const s = await windowState();
  check('窗口不抢键盘、不激活、浮在上面', s && !s.key && !s.active && s.level > 0, JSON.stringify(s?.frame));
  await shot('1-off');
  // Corners: it opens towards the inside and stays on the screen.
  tell({test: 'move', x: -500, y: 99_999});
  await wait(400);
  const corner = await windowState();
  check('左上角向右向下展开', corner.side === 'left' && corner.stack === 'below' && corner.home[0] >= 0);
  tell({test: 'move', x: 99_999, y: -500});
  await wait(400);
  check('右下角向左向上展开', (await windowState()).side === 'right');
  await set({avatar: 'robot'});
  check('换形象', (await until('换形象', () => notes('x-xiaoan.pet/look').some(l => l.avatar === 'robot'))) === true);
  await wait(300);
  await shot('2-robot');
  await set({avatar: 'pet'});
  await clickAvatar(true);
  await wait(400);
  await shot('3-menu');
  const menu = await windowState();
  check('右键菜单', menu.frame[3] > 150, JSON.stringify(menu.frame));
  tell({test: 'press', label: '设置'});
  check('菜单里打开设置', (await until('设置页', () => ctx.pages().filter(p => p.url().includes('options.html')).length > 1)) === true);
  await ctx.pages().filter(p => p.url().includes('options.html')).at(-1).close();

  const front = await ctx.newPage();
  await front.goto(`http://library.localhost:${port}/`);
  const other = await ctx.newPage();
  await other.goto(`http://recipes.localhost:${port}/other`);
  await wait(800);
  await front.bringToFront();
  await wait(800);
  const inPage = await front.evaluate(() => document.querySelector('livecode-widget') !== null);
  check('网页上的浮层还在（确认卡用）', inPage);

  if (link) {
    await clickAvatar();
    const t0 = Date.now();
    const phases = () => notes('state/changed').map(p => p.state);
    check('点宠物开始对话', (await until('开始', () => phases().includes('listening'), 30_000)) === true);
    await wait(500);
    // What the conversation is bound to, and the notes the pet is not shown.
    await setup.evaluate(() => {
      window.__bound = [];
      const seen = new Set();
      chrome.runtime.connect({name: 'livecode'}).onMessage.addListener(m => {
        if (m.type !== 'view') return;
        for (const [key, line] of [[m.boundOrigin, `在 ${m.boundOrigin}`], ...m.view.transcript.filter(e => e.role === 'note').map(e => [e.id, e.text])])
          if (!seen.has(key)) { seen.add(key); window.__bound.push(line); }
      });
    });
    await shot('4-listening');
    // Every question about a site is answered on the pet.
    const asked = [];
    const answerer = setInterval(() => {
      for (const f of seen) if (f.from === 'chrome' && f.m.method === 'confirm/ask' && !asked.includes(f.m.params.id)) {
        asked.push(f.m.params.id);
        log('  宠物上问：', f.m.params.title);
        setTimeout(async () => { await shot(`5-ask-${asked.length}`); tell({test: 'press', label: f.m.params.approveLabel}); }, 700);
      }
    }, 100);
    const said = from => notes('state/caption').slice(from).map(c => `${c.role}: ${c.text}`);
    const lines = async (step, before) => {
      await wait(Math.max(0, t0 + step.until * 1000 - Date.now()));
      const all = said(before);
      log(`「${step.say}」\n   ` + all.filter((l, i) => !all[i + 1]?.startsWith(l.slice(0, 12))).join('\n   '));
      log('   ', (await setup.evaluate(() => window.__bound.splice(0))).join(' | '));
      return all.filter(l => l.startsWith('assistant')).join('\n');
    };
    let before = said(0).length;
    const one = await lines(STEPS[0], before);
    check('先问再看，答的是当前页', asked.length === 1 && /图书馆|读书夜|纸飞机/.test(one));
    before = said(0).length;
    await other.bringToFront();
    const two = await lines(STEPS[1], before);
    check('切了标签页，问的是新网站，答的是新页', asked.length === 2 && /牛腩|菜谱|番茄/.test(two));
    // A task begins on this tab; the user goes elsewhere while it runs.
    const n = seen.length;
    await until('开始办', () => seen.slice(n).some(f => f.m.method === 'state/changed' && f.m.params.state === 'working'), (STEPS[2].wait + 8) * 1000);
    await front.bringToFront();
    await lines(STEPS[2], said(0).length);
    const q = p => p.evaluate(() => document.querySelector('[name=q]').value);
    check('办到一半切走，仍在原来的标签页办完', (await q(other)) === '上海' && (await q(front)) === '', JSON.stringify([await q(other), await q(front)]));
    check('没有再问', asked.length === 2);
    clearInterval(answerer);
    await clickAvatar();
    check('再点一下结束', (await until('结束', () => phases().at(-1) === 'off', 15_000)) === true);
  }

  // Closing from its menu, and coming back.
  await clickAvatar(true);
  await wait(400);
  tell({test: 'press', label: '关闭桌面宠物'});
  check('菜单里关闭', (await until('关闭', async () => !pet && (await petState()) === 'off')) === true);
  check('开关跟着关', (await setup.evaluate(() => chrome.storage.local.get('settings').then(v => v.settings.desktopPet))) === false);
  await set({desktopPet: true});
  await until('再打开', async () => (await petState()) === 'on');
  const ups = petUp;
  execFileSync('pkill', ['-f', join(petDir, 'xiaoan-pet')]);
  check('意外退出后自己回来', (await until('回来', async () => petUp > ups && (await petState()) === 'on', 15_000)) === true);

  // Chrome quits: the pet stays on the desktop alone. Chrome comes back: its new pet replaces that one.
  const pids = () => { try { return execFileSync('pgrep', ['-f', join(petDir, 'xiaoan-pet')]).toString().trim().split('\n').filter(Boolean); } catch { return []; } };
  const before = pids();
  const chromePids = () => { try { return execFileSync('pgrep', ['-f', `user-data-dir=${profile}`]).toString().trim().split('\n').filter(Boolean); } catch { return []; } };
  // Playwright waits on what the pet started after Chrome let go; Chrome itself is what has to end.
  await Promise.race([ctx.close(), wait(5000)]);
  check('Chrome 退出了', (await until('Chrome 退出', () => chromePids().length === 0, 10_000)) === true);
  check('Chrome 退出，宠物留在桌面', (await until('留下', () => existsSync(join(petDir, 'pet.alone')) && pids().length === 1, 15_000)) === true, JSON.stringify(pids()));
  const alonePid = readFileSync(join(petDir, 'pet.alone'), 'utf8').trim();
  // A copy of its own, out of Chrome's reach: Chrome ends the program it started.
  check('留下的那只不归 Chrome 管', !before.includes(alonePid) && pids().includes(alonePid), JSON.stringify([before, alonePid]));
  await wait(4000);
  check('过一会儿还在', pids().includes(alonePid));
  const ups2 = petUp;
  ctx = await launch();
  await ctx.addInitScript(() => { if (location.protocol === 'chrome-extension:') { const W = window.WebSocket; window.WebSocket = class extends W { constructor(u, p) { super(String(u).replace('127.0.0.1:47613/', '127.0.0.1:9/'), p); } }; } });
  await (await ctx.browser().newBrowserCDPSession()).send('Extensions.loadUnpacked', {path: extDir});
  check('Chrome 再打开，新宠物接上、留下的那只退出', (await until('接替', () => petUp > ups2 && !pids().includes(alonePid) && pids().length === 1, 20_000)) === true, JSON.stringify([pids(), alonePid]));
} finally {
  await Promise.race([ctx.close(), wait(5000)]);
  await wait(800);
  for (const pid of (() => { try { return execFileSync('pgrep', ['-f', join(petDir, 'xiaoan-pet')]).toString().trim().split('\n').filter(Boolean); } catch { return []; } })()) { try { process.kill(Number(pid)); } catch { /* gone */ } }
  await wait(300);
  let left = '';
  try { left = execFileSync('pgrep', ['-f', join(petDir, 'xiaoan-pet')]).toString(); } catch { /* none, as it should be */ }
  check('测试结束没有留下宠物', left === '');
  server.close();
  relay.close();
  if (existsSync(work)) rmSync(work, {recursive: true, force: true});
}
process.exit(failed ? 1 : 0);
