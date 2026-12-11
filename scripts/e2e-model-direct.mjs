// Full duplex with a model service of one's own (AmphionLive-1.0, which has no accounts and no
// tickets), both ways in: the extension straight to it (settings: 自建模型服务地址), and the service
// on this computer passing the call on (AMPHIONLIVE_MODEL_URL, its own one-time tickets). AmphionLive's
// mock server stands in for the model (it answers typed words with reply.text and a tone, and
// takes a connection without a credential as the model service does): what is checked is the way
// in, not what a model makes of it. The mock keeps a rule of the hosted gateway (delegation needs a
// computer named), which the model service has not, so these calls have no executor: mode "qa".
//
//   pnpm build:all
//   AMPHIONLIVE_DIR=<a checkout of AmphionLive> node scripts/e2e-model-direct.mjs
//
// The microphone is silence; nothing leaves this computer. Exits 1 on a failure.
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import http from 'node:http';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {chromeWithoutDsh} from './lib/chrome-without-dsh.mjs';

const amphionLive = process.env.AMPHIONLIVE_DIR;
if (!amphionLive) throw new Error('AMPHIONLIVE_DIR is needed (a checkout of AmphionLive, for harness/hosts/web/mock_server.mjs)');
const root = fileURLToPath(new URL('..', import.meta.url));
const extDir = process.env.EXTENSION_DIR ?? join(root, 'packages/extension/dist');
const profile = mkdtempSync(join(tmpdir(), 'littlea-e2e-model-'));
const log = (...a) => console.log('[e2e]', ...a);
const free = () => 19000 + Math.floor(Math.random() * 1000);

// A minute of silence as the microphone (a fake device and a file: never the real microphone).
const RATE = 16000;
const pcm = Buffer.alloc(RATE * 2 * 60);
const header = Buffer.alloc(44);
header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(RATE, 24);
header.writeUInt32LE(RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
const micFile = join(profile, 'mic.wav');
writeFileSync(micFile, Buffer.concat([header, pcm]));

const start = (args, env = {}) => {
  const child = spawn(process.execPath, args, {env: {...process.env, ...env}, stdio: ['ignore', 'pipe', 'pipe']});
  const out = {text: '', child};
  child.stdout.on('data', d => (out.text += d));
  child.stderr.on('data', d => (out.text += d));
  return out;
};
const waitFor = async (test, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await test()) return true; await new Promise(r => setTimeout(r, 300)); } return false; };

const modelPort = free();
const model = start([join(amphionLive, 'harness/hosts/web/mock_server.mjs'), '--port', String(modelPort), '--anonymous-ws', '--no-auth-api', '--captions']);
const proxyPort = modelPort + 1;
const code = randomBytes(24).toString('base64url');
const proxy = start([join(root, 'packages/server/proxy.mjs'), '--port', String(proxyPort)],
  {XIAOAN_ACCESS_CODES: code, AMPHIONLIVE_MODEL_URL: `ws://127.0.0.1:${modelPort}`, LIVECODE_GATEWAY: '', LIVECODE_API_KEYS: '', XIAOAN_VOICE_RELAY: ''});

const PAGE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>青禾镇图书馆公告</title></head><body style="font:16px system-ui;margin:24px">
<h1>青禾镇图书馆公告</h1><p>青禾镇图书馆将于三月八日举办「纸飞机」读书夜。</p></body></html>`;
const site = http.createServer((_q, r) => { r.writeHead(200, {'content-type': 'text/html; charset=utf-8'}); r.end(PAGE); }).listen(0);
let failed = 0;
const check = (name, ok, detail = '') => { log(`${ok ? '通过' : '没通过'}：${name}`, detail); if (!ok) failed++; };
let ctx;
try {
  check('模拟模型服务已启动', await waitFor(() => model.text.includes('serving'), 10_000), model.text.split('\n')[0]);
  check('服务端已启动', await waitFor(() => fetch(`http://127.0.0.1:${proxyPort}/xiaoan/login-methods`).then(r => r.status < 500, () => false), 10_000));
  ctx = await chromium.launchPersistentContext(profile, {
    ...chromeWithoutDsh(), headless: true, viewport: {width: 1280, height: 800}, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', '--accept-lang=zh-CN,zh', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${micFile}%noloop`],
  });
  // The DSH running on this computer (47613) is never reached from a test.
  await ctx.addInitScript(() => { if (location.protocol === 'chrome-extension:') { const W = window.WebSocket; window.WebSocket = class extends W { constructor(u, p) { super(String(u).replace('127.0.0.1:47613/', '127.0.0.1:9/'), p); } }; } });
  const {id} = await (await ctx.browser().newBrowserCDPSession()).send('Extensions.loadUnpacked', {path: extDir});
  await new Promise(r => setTimeout(r, 1000));
  const setup = await ctx.newPage();
  await setup.goto(`chrome-extension://${id}/options.html`);
  const host = `127.0.0.1:${site.address().port}`;

  const voice = config => ({preset: 'custom', custom: {recognizer: {id: 'livecode-realtime', config}, understander: {id: 'livecode-realtime', config}, speaker: {id: 'livecode-realtime', config}}});
  for (const [way, settings] of [
    ['扩展直接连自建模型服务', voice({modelUrl: `ws://127.0.0.1:${modelPort}`})],
    ['经服务端转发到自建模型服务', voice({ticketUrl: `http://127.0.0.1:${proxyPort}/xiaoan/voice-ticket`, accessCode: code})],
  ]) {
    const sessions = (model.text.match(/session start/g) ?? []).length;
    await setup.evaluate(s => chrome.storage.local.set({settings: {duplex: true, onboarded: true, preferLocalDsh: false, service: '', ...s}}), settings);
    const page = await ctx.newPage();
    await page.goto(`http://${host}/`);
    await page.waitForTimeout(1200);
    await page.bringToFront();
    await page.mouse.click(1280 - 24 - 42, 800 - 24 - 42);
    const panel = await ctx.newPage();
    await panel.goto(`chrome-extension://${id}/sidepanel.html`);
    await panel.evaluate(() => {
      window.__port = chrome.runtime.connect({name: 'livecode'});
      window.__port.onMessage.addListener(m => { if (m.type === 'view') window.__view = m.view; });
    });
    await page.bringToFront();
    const view = () => panel.evaluate(() => ({preset: window.__view?.chain?.preset, phase: window.__view?.phase, lines: (window.__view?.transcript ?? []).map(e => `${e.role}: ${e.text}`), issue: window.__view?.issue}));
    let v;
    await waitFor(async () => (v = await view()).phase === 'listening' || v?.phase === 'speaking', 20_000);
    check(`${way}：连上了`, ['listening', 'speaking'].includes(v.phase) && !v.lines.some(l => l.includes('三段式')), JSON.stringify([v.preset, v.phase, v.issue, v.lines.slice(-2)]));
    check(`${way}：模型服务收到了会话`, await waitFor(() => (model.text.match(/session start/g) ?? []).length > sessions, 10_000));
    const shown = v.lines.length;
    await panel.evaluate(() => window.__port.postMessage({cmd: 'text', text: '你好'}));
    await waitFor(async () => (v = await view()).lines.slice(shown).some(l => l.startsWith('assistant:')), 20_000);
    check(`${way}：有回答`, v.lines.slice(shown).some(l => l.startsWith('assistant:')), '\n   ' + v.lines.slice(shown).join('\n   '));
    await panel.evaluate(() => window.__port.postMessage({cmd: 'stop'})).catch(() => undefined);
    await page.close();
    await panel.close();
    await new Promise(r => setTimeout(r, 1500));
  }
  check('服务端转发了一次通话', proxy.text.includes('voice relay: call open'));
} finally {
  await ctx?.close();
  site.close();
  model.child.kill();
  proxy.child.kill();
  rmSync(profile, {recursive: true, force: true});
  if (failed) log('model service log:\n' + model.text.split('\n').slice(-20).join('\n') + '\nservice log:\n' + proxy.text.split('\n').slice(-20).join('\n').replaceAll(code, '<code>'));
}
process.exit(failed ? 1 : 0);
