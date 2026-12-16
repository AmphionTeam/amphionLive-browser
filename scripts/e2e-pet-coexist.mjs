// The desktop pet shared: two Chrome users (or two browsers) who both switch it on, and versions that
// do not match (an extension not yet reloaded after an update, or a pet not yet updated).
//
//   pnpm build:all && node scripts/e2e-pet-coexist.mjs <folder of an older release, e.g. xiaoan-0.6.0 unpacked>
//
// No service is needed. The pets show on the desktop while it runs.
import {execFileSync} from 'node:child_process';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {chromeWithoutDsh} from './lib/chrome-without-dsh.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const old = process.argv[2] && resolve(process.argv[2]);
if (!old) throw new Error('give the folder of an older release (xiaoan-extension and xiaoan-pet in it)');
const work = mkdtempSync(join(tmpdir(), 'livecode-e2e-coexist-'));
const wait = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const check = (what, ok, more = '') => { console.log('[coexist]', ok ? '通过' : '没通过', what, ok ? '' : more); if (!ok) failed++; };
const until = async (fn, ms) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return v; await wait(250); } };

/** A pet folder of its own (its own lock), from a build or a release. */
function petFolder(name, from) {
  const dir = join(work, name);
  mkdirSync(dir, {recursive: true});
  for (const f of ['xiaoan-pet', 'pet.html']) cpSync(join(from, f), join(dir, f));
  return dir;
}
const contexts = [];
async function browser(name, extDir, pet) {
  const profile = join(work, `profile-${name}`);
  const manifest = JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8'));
  const id = [...createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32)].map(d => String.fromCharCode(97 + parseInt(d, 16))).join('');
  mkdirSync(join(profile, 'NativeMessagingHosts'), {recursive: true});
  writeFileSync(join(profile, 'NativeMessagingHosts', 'com.amphionlive.littlea.pet.json'), JSON.stringify({name: 'com.amphionlive.littlea.pet', description: 'AmphionLive 桌面宠物', path: join(pet, 'xiaoan-pet'), type: 'stdio', allowed_origins: [`chrome-extension://${id}/`]}));
  const ctx = await chromium.launchPersistentContext(profile, {...chromeWithoutDsh(), headless: true, ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging', '--accept-lang=zh-CN,zh', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']});
  contexts.push(ctx);
  // The DSH running on this computer (47613) is never reached from a test: it trusts this extension's id.
  await ctx.addInitScript(() => { if (location.protocol === 'chrome-extension:') { const W = window.WebSocket; window.WebSocket = class extends W { constructor(u, p) { super(String(u).replace('127.0.0.1:47613/', '127.0.0.1:9/'), p); } }; } });
  await (await ctx.browser().newBrowserCDPSession()).send('Extensions.loadUnpacked', {path: extDir});
  await wait(1000);
  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${id}/options.html`);
  return {
    version: manifest.version,
    set: patch => page.evaluate(p => chrome.storage.local.get('settings').then(({settings}) => chrome.storage.local.set({settings: {...settings, onboarded: true, ...p}})), patch),
    state: () => page.evaluate(() => chrome.storage.local.get('petState').then(v => v.petState)),
    text: () => page.locator('body').innerText(),
    close: () => ctx.close(),
  };
}
const running = dir => { try { return execFileSync('pgrep', ['-f', join(dir, 'xiaoan-pet')]).toString().trim().split('\n').length; } catch { return 0; } };

try {
  const ext = join(root, 'packages/extension/dist');
  const newPet = join(root, 'packages/pet/dist');
  const shared = petFolder('shared', newPet);

  // ---- two Chrome users, one pet ----
  const a = await browser('a', ext, shared);
  const b = await browser('b', ext, shared);
  await a.set({desktopPet: true});
  check('第一个用户打开：接上', (await until(async () => (await a.state()) === 'on', 15_000)) === true);
  await b.set({desktopPet: true});
  check('第二个用户打开：说明别人在用', (await until(async () => (await b.state()) === 'elsewhere', 15_000)) === true, await b.state());
  check('只有一只宠物', running(shared) === 1, String(running(shared)));
  check('设置页写明会自动接上', /自动接上/.test(await b.text()));
  await a.set({desktopPet: false});
  check('第一个关掉', (await until(async () => (await a.state()) === 'off', 10_000)) === true);
  check('第二个自己接上', (await until(async () => (await b.state()) === 'on', 40_000)) === true, await b.state());
  check('仍只有一只宠物', running(shared) === 1, String(running(shared)));
  await a.set({desktopPet: true});
  check('第一个再打开：换它等', (await until(async () => (await a.state()) === 'elsewhere', 15_000)) === true, await a.state());
  await a.close(); await b.close();
  await wait(1500);
  check('浏览器都关了，宠物退出', running(shared) === 0);

  // ---- versions that do not match ----
  const oldExt = join(old, 'xiaoan-extension'), oldPet = join(old, 'xiaoan-pet');
  const mixes = [['旧插件 + 新宠物', oldExt, petFolder('new', newPet)], ['新插件 + 旧宠物', ext, petFolder('old', oldPet)]];
  for (const [name, extDir, pet] of mixes) {
    const c = await browser(name.length, extDir, pet);
    await c.set({desktopPet: true, avatar: 'robot'});
    check(`${name}（插件 ${c.version}）：接上`, (await until(async () => (await c.state()) === 'on', 15_000)) === true, await c.state());
    await c.set({desktopPet: false});
    check(`${name}：关掉`, (await until(async () => (await c.state()) === 'off' && running(pet) === 0, 10_000)) === true);
    await c.close();
  }
} finally {
  for (const ctx of contexts) await ctx.close().catch(() => undefined);
  await wait(800);
  rmSync(work, {recursive: true, force: true});
}
console.log(failed ? `[coexist] ${failed} 项没通过` : '[coexist] 全部通过');
process.exit(failed ? 1 : 0);
