// The self-hosted service, end to end, with no key of any kind: the server (packages/server/start.mjs:
// its DSH with page tools only, and the proxy) on this computer with a scripted OpenAI-compatible
// model and a stand-in AmphionLive model service, and the extension in a Chrome of its own (headless, a fresh profile) holding the connection
// link. A typed request goes to the server's DSH, which reads the page in front, fills it in, and
// asks before it submits; the confirmation is answered in the extension.
//
//   pnpm build:all
//   mkdir rt && cp packages/server/runtime-package.json rt/package.json && (cd rt && npm install --omit=dev --legacy-peer-deps)
//   XIAOAN_RUNTIME=$PWD/rt node scripts/e2e-server.mjs
//
// Nothing here reaches a DSH or a Chrome of yours. Exits 1 on a failure.
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import http from 'node:http';
import {copyFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {WebSocketServer} from 'ws';

const root = fileURLToPath(new URL('..', import.meta.url));
// UI_LANG=en: Chrome, the page and the request in English (the extension shows English); SHOTS=<folder>:
// the welcome page, settings and the confirmation card saved there (docs/images, docs/images/en).
const EN = process.env.UI_LANG === 'en';
const W = EN
  ? {title: 'Travel expense', applicant: 'Applicant', amount: 'Amount', submit: 'Submit', name: 'Li Ming', ask: 'Fill in the expense form: the applicant is Li Ming. Then submit it.', done: 'Filled in and submitted.', said: /submitted/i}
  : {title: '差旅报销', applicant: '申请人', amount: '金额（元）', submit: '提交', name: '李明', ask: '帮我把报销单填上，申请人写李明，然后提交', done: '已经填好并提交了。', said: /提交了/};
const log = (...a) => console.log('[e2e]', ...a);
let failed = 0;
const check = (what, ok, detail = '') => {
  if (!ok) failed++;
  log(`${ok ? '通过' : '没通过'}：${what}`, detail);
};
if (!process.env.XIAOAN_RUNTIME) {
  console.error('set XIAOAN_RUNTIME to a folder with DSH installed (see the top of this file)');
  process.exit(1);
}
const work = mkdtempSync(join(tmpdir(), 'littlea-e2e-'));
const free = () => new Promise(resolve => {
  const probe = http.createServer().listen(0, '127.0.0.1', () => {
    const {port} = probe.address();
    probe.close(() => resolve(port));
  });
});

// ---- a scripted model: snapshot, fill 申请人, click 提交, then say it is done ----
const calls = [];
const model = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    const request = JSON.parse(body || '{}');
    const messages = request.messages ?? [];
    const results = messages.filter(m => m.role === 'tool');
    // The page as browser_snapshot gave it: {elements: [{ref, role, name}]}.
    let elements = [];
    try {
      elements = JSON.parse(String(results[0]?.content ?? '{}')).elements ?? [];
    } catch {
      // Not a snapshot.
    }
    const refOf = name => elements.find(e => String(e.name).includes(name))?.ref ?? 'missing';
    let step;
    if (!request.tools?.length) step = {content: '好的。'};
    else if (results.length === 0) step = {tool: 'browser_snapshot', args: {}};
    else if (results.length === 1) step = {tool: 'browser_fill', args: {ref: refOf(W.applicant), text: W.name}};
    else if (results.length === 2) step = {tool: 'browser_click', args: {ref: refOf(W.submit)}};
    else step = {content: W.done};
    calls.push(step.tool ?? 'answer');
    const id = `call_${calls.length}`;
    const message = step.tool
      ? {role: 'assistant', content: null, tool_calls: [{id, type: 'function', function: {name: step.tool, arguments: JSON.stringify(step.args)}}]}
      : {role: 'assistant', content: step.content};
    const finish = step.tool ? 'tool_calls' : 'stop';
    if (!request.stream) {
      res.writeHead(200, {'content-type': 'application/json'});
      return res.end(JSON.stringify({id: 'x', object: 'chat.completion', model: 'scripted', choices: [{index: 0, message, finish_reason: finish}], usage: {prompt_tokens: 1, completion_tokens: 1, total_tokens: 2}}));
    }
    res.writeHead(200, {'content-type': 'text/event-stream'});
    const chunk = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({id: 'x', object: 'chat.completion.chunk', model: 'scripted', choices: [{index: 0, delta, finish_reason}]})}\n\n`);
    if (step.tool) chunk({role: 'assistant', tool_calls: [{index: 0, id, type: 'function', function: {name: step.tool, arguments: JSON.stringify(step.args)}}]});
    else chunk({role: 'assistant', content: step.content});
    chunk({}, finish);
    res.write(`data: ${JSON.stringify({id: 'x', object: 'chat.completion.chunk', model: 'scripted', choices: [], usage: {prompt_tokens: 1, completion_tokens: 1, total_tokens: 2}})}\n\n`);
    res.end('data: [DONE]\n\n');
  });
}).listen(0, '127.0.0.1');
await new Promise(resolve => model.once('listening', resolve));

// ---- a stand-in AmphionLive model service (full duplex is the only conversation this build has) ----
// It takes the call as an AmphionLive-1.0 service does (no key, no ticket), hands what is typed to
// DSH with delegate, and says it is done when DSH's result comes back. Audio is taken and dropped.
const voiceCalls = [];
const voice = new WebSocketServer({host: '127.0.0.1', port: 0});
voice.on('connection', socket => {
  socket.on('message', (data, binary) => {
    if (binary) return;
    const event = JSON.parse(String(data));
    if (event.type === 'session.start') {
      voiceCalls.push(event.mode);
      return socket.send(JSON.stringify({type: 'session.ready', input_sample_rate: 16000, output_sample_rate: 48000, frame_ms: 80}));
    }
    if (event.type !== 'input.text') return;
    if (event.role === 'user') socket.send(JSON.stringify({type: 'tool_call', name: 'delegate', arguments: {kind: 'task', text: event.text}}));
    else if (/^result done/.test(event.text)) {
      // What DSH says it did, said back.
      const said = event.text.replace(/^result done\n/, '').trim() || '办好了。';
      socket.send(JSON.stringify({type: 'reply.started'}));
      socket.send(JSON.stringify({type: 'reply.text', delta: said}));
      socket.send(JSON.stringify({type: 'reply.done', text: said}));
    }
  });
});
await new Promise(resolve => voice.once('listening', resolve));

// ---- the page in front: a form ----
let submitted = '';
const site = http.createServer((req, res) => {
  if (req.url?.startsWith('/done')) {
    submitted = new URL(req.url, 'http://x').searchParams.get('name') ?? '';
    res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
    return res.end('<!doctype html><title>已提交</title><p>已提交</p>');
  }
  res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
  res.end(`<!doctype html><html lang="${EN ? 'en' : 'zh-CN'}"><title>${W.title}</title><body style="font:16px/1.6 system-ui,sans-serif;max-width:640px;margin:40px auto">
<h1>${W.title}</h1>
<form action="/done" method="get" style="display:grid;gap:28px;max-width:360px">
<label>${W.applicant} <input name="name"></label>
<label>${W.amount} <input name="amount"></label>
<button type="submit" style="justify-self:start;padding:6px 20px">${W.submit}</button>
</form></body></html>`);
}).listen(0, '127.0.0.1');
await new Promise(resolve => site.once('listening', resolve));
const page0 = `http://127.0.0.1:${site.address().port}/`;

// ---- the server ----
const port = await free();
const code = randomBytes(24).toString('base64url');
const server = spawn(process.execPath, [join(root, 'packages/server/start.mjs'), '--port', String(port)], {
  env: {...process.env, XIAOAN_ACCESS_CODES: code, AMPHIONLIVE_MODEL_URL: `ws://127.0.0.1:${voice.address().port}`, MODEL_BASE_URL: `http://127.0.0.1:${model.address().port}/v1`, MODEL: 'scripted', MODEL_API_KEY: 'scripted', XIAOAN_MAX_VISITORS: '2'},
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', d => (serverLog += d));
server.stderr.on('data', d => (serverLog += d));
const base = `http://127.0.0.1:${port}/xiaoan`;
for (let i = 0; i < 120; i++) {
  if (await fetch(`${base}/login-methods`).then(r => r.status < 500, () => false)) break;
  await new Promise(r => setTimeout(r, 500));
}
log('server at', base);

let ctx;
try {
  ctx = await chromium.launchPersistentContext(join(work, 'chrome'), {
    channel: 'chrome', headless: true, viewport: {width: 1280, height: 800}, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--lang=${EN ? 'en-US' : 'zh-CN'}`, `--accept-lang=${EN ? 'en-US,en' : 'zh-CN,zh'}`],
    locale: EN ? 'en-US' : 'zh-CN',
    env: {...process.env, LANG: EN ? 'en_US.UTF-8' : 'zh_CN.UTF-8'},
  });
  // DSH on this computer is never reached: the extension's own pages see no local link.
  await ctx.addInitScript(() => { if (location.protocol === 'chrome-extension:') { const W = window.WebSocket; window.WebSocket = class extends W { constructor(u, p) { super(String(u).replace('127.0.0.1:47613/', '127.0.0.1:9/'), p); } }; } });
  const {id} = await (await ctx.browser().newBrowserCDPSession()).send('Extensions.loadUnpacked', {path: join(root, 'packages/extension/dist')});
  await new Promise(r => setTimeout(r, 800));
  log('extension', id);
  // Fresh: nothing set up yet (full duplex on, no link, no key), the toolbar popup.
  const popup = await ctx.newPage();
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await popup.waitForTimeout(800);
  const blank = await popup.locator('button').evaluateAll(buttons => buttons.filter(b => !b.textContent.trim() && !b.getAttribute('aria-label')).length);
  check('新装时工具栏弹窗没有空白按钮', blank === 0, String(blank));
  await popup.screenshot({path: join(work, 'popup.png')});
  await popup.close();
  // As a new user: the welcome page, the link pasted, the button; settings as they come (full duplex on).
  const welcome = await ctx.newPage();
  await welcome.goto(`chrome-extension://${id}/welcome.html`);
  await welcome.waitForTimeout(1500);
  const greeting = await welcome.locator('body').innerText();
  check('欢迎页没有公司登录和试用页的字样', !/\u98de\u4e66|公司|Amphion Work|体验/.test(greeting), greeting.replace(/\s+/g, ' ').slice(0, 120));
  await welcome.screenshot({path: join(work, 'welcome.png'), fullPage: true});
  await welcome.getByLabel(/连接链接|connection link/i).fill(`${base}#${code}`);
  await welcome.locator('#go').click();
  await welcome.waitForTimeout(2500);
  await welcome.screenshot({path: join(work, 'welcome-done.png'), fullPage: true});
  const options = await ctx.newPage();
  await options.goto(`chrome-extension://${id}/options.html`);
  const name = await options.evaluate(() => chrome.runtime.getManifest().name);
  check('扩展名称是 AmphionLive Browser', name === 'AmphionLive Browser', name);
  const stored = await options.evaluate(async () => (await chrome.storage.local.get('settings')).settings);
  check('欢迎页存下了连接链接，全双工照默认开着', stored?.service === `${base}#${code}` && stored?.onboarded === true && stored?.duplex !== false, JSON.stringify({onboarded: stored?.onboarded, duplex: stored?.duplex}));
  const text = await options.locator('body').innerText();
  // No word of the company build's login (its name as escapes, so the export's own check does not trip on it).
  check('设置页没有公司登录的字样', !/\u98de\u4e66|公司|Amphion Work/.test(text));
  check('设置页认出了连接链接', /连接|connection/i.test(text) && text.includes(code.slice(-4)), text.match(/[^\n]*尾号[^\n]*/)?.[0] ?? '');
  await options.screenshot({path: join(work, 'options.png'), fullPage: true});

  const form = await ctx.newPage();
  await form.goto(page0);
  await form.bringToFront();
  const tabId = await options.evaluate(async url => (await chrome.tabs.query({url: `${url}*`}))[0]?.id, page0);
  // The side panel's way of talking to the conversation, from the settings page.
  await options.evaluate(({tabId}) => {
    window.__views = [];
    const port = chrome.runtime.connect({name: 'livecode'});
    port.onMessage.addListener(m => { if (m.type === 'view') window.__views.push(m.view); });
    window.__port = port;
    port.postMessage({cmd: 'start', tabId});
  }, {tabId});
  const view = () => options.evaluate(() => window.__views.at(-1));
  const until = async (test, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 300))) {
      const v = await view();
      if (v && test(v)) return v;
    }
    return view();
  };
  const started = await until(v => v.phase && v.phase !== 'off' && v.phase !== 'starting', 20_000);
  check('开始对话（全双工，经服务端转到模型服务）', Boolean(started) && started.phase !== 'off', `${started?.phase} ${started?.issue?.message ?? ''}`);
  await options.evaluate(ask => window.__port.postMessage({cmd: 'text', text: ask}), W.ask);
  const asking = await until(v => v.confirm, 90_000);
  check('服务端 DSH 填好了面前的表', (await form.locator('input[name=name]').inputValue().catch(() => '')) === W.name);
  check('提交之前先问', Boolean(asking?.confirm), asking?.confirm?.title ?? JSON.stringify(asking?.issue ?? ''));
  await form.screenshot({path: join(work, 'confirm.png')});
  // In English it is answered in words, as said («Confirm»), the way an English speaker would; in Chinese with the button.
  if (asking?.confirm && EN) await options.evaluate(() => window.__port.postMessage({cmd: 'text', text: 'Confirm.'}));
  else if (asking?.confirm) await options.evaluate(id => window.__port.postMessage({cmd: 'confirm', approve: true, id}), asking.confirm.id);
  for (let i = 0; i < 60 && !submitted; i++) await new Promise(r => setTimeout(r, 500));
  check('同意后提交了', submitted === W.name, submitted);
  const done = await until(v => v.transcript?.some(e => e.role === 'assistant' && W.said.test(e.text)), 30_000);
  check('说了结果', Boolean(done?.transcript?.some(e => e.role === 'assistant' && W.said.test(e.text))));
  check('通话交给了模型服务，委派给服务端 DSH', voiceCalls.includes('delegation'), voiceCalls.join(','));
  log('model calls:', calls.join(' → '));
  if (EN) {
    // Chinese left on the pages people see (welcome, settings, the conversation's words): none.
    const left = [greeting, text, JSON.stringify(done?.transcript ?? [])].join('\n').match(/[^\s"]*[\u4e00-\u9fff][^\s"]*/g) ?? [];
    check('界面是英文', left.length === 0, left.slice(0, 12).join(' '));
  }
  if (process.env.SHOTS) {
    mkdirSync(process.env.SHOTS, {recursive: true});
    for (const shot of ['welcome.png', 'options.png', 'confirm.png']) copyFileSync(join(work, shot), join(process.env.SHOTS, shot === 'options.png' ? 'settings.png' : shot));
    log('pictures in', process.env.SHOTS);
  }
  log('screenshots in', work);
} catch (error) {
  failed++;
  console.error(error);
} finally {
  await ctx?.close().catch(() => undefined);
  server.kill();
  model.close();
  voice.close();
  site.close();
  if (failed) console.error(serverLog.split('\n').slice(-30).join('\n'));
  if (!failed && !process.env.KEEP) rmSync(work, {recursive: true, force: true});
}
process.exit(failed ? 1 : 0);
