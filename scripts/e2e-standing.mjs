// The standing link in the Chrome installed on this machine: with no conversation going on, DSH (and a
// phone following its session, as Amphion Work does) uses the page in front through AmphionLive's page
// tools. A submit is asked through DSH's approval (and a site's first use, when not every site is allowed); an ordinary fill is not.
//
//   pnpm build:all && node scripts/e2e-standing.mjs
//
// A scripted DSH on its own port stands in for the real one; the DSH running on this computer (47613)
// is never reached. No cloud service, no microphone. Exits 1 on a failure.
import http from 'node:http';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {chromeWithoutDsh} from './lib/chrome-without-dsh.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const extDir = process.env.EXTENSION_DIR ?? join(root, 'packages/extension/dist');
const {BrowserLink} = await import(join(root, 'packages/dsh-plugin/dist/index.js'));
// The open edition's default all-sites access is scoped to active browser conversations.
const distribution = readFileSync(join(root, 'packages/kit/src/distribution.ts'), 'utf8');
const browserOnly = /modelPageTools:\s*true/.test(distribution);
const allSites = !browserOnly && /allSites:\s*true/.test(distribution);
const profile = mkdtempSync(join(tmpdir(), 'livecode-e2e-standing-'));
const log = (...a) => console.log('[e2e]', ...a);
let failed = 0;
const check = (name, ok, more = '') => { log(`${ok ? '通过' : '没通过'}：${name}`, more); if (!ok) failed++; };
const wait = ms => new Promise(r => setTimeout(r, ms));

// ---- a DSH session, as the plugin sees it ----
class Ctx {
  listeners = new Map(); services = new Map();
  on(e, l, o) { const list = this.listeners.get(e) ?? []; o?.prepend ? list.unshift(l) : list.push(l); this.listeners.set(e, list); return () => this.listeners.set(e, (this.listeners.get(e) ?? []).filter(x => x !== l)); }
  get(n) { return this.services.get(n); }
  emit(e, ...a) { for (const l of this.listeners.get(e) ?? []) l(...a); }
}
const host = new Ctx();
const tools = new Map();
const agent = {id: 'a1', session: {id: 's1', header: {cwd: '/work/demo'}}, inbox: {nextTurn: [], nextStep: []}, ctx: new Ctx(), followup() {}, steer() {}, cancel() {}, async whenIdle() {}};
agent.ctx.services.set('tools', {register(d) { tools.set(d.name, d); return () => tools.delete(d.name); }});
const link = new BrowserLink(host, {port: 0, storePath: join(profile, 'link.json'), log: m => process.env.DEBUG && log(m)});
const code = /(\d{6})/.exec(await link.command(agent, 'pair'))[1];
const port = link.port;

/** What DSH does with a tool call: the pre-execute gate (its approval when asked), then the tool. */
const approvals = [];
async function use(name, args, approve = true) {
  const gate = host.listeners.get('tools/pre-execute')?.[0];
  const decision = gate ? await gate({name, arguments: args}, async () => ({kind: 'allow'})) : {kind: 'allow'};
  if (decision.kind === 'ask') {
    approvals.push(decision.displayReason);
    if (!approve) return {asked: decision.displayReason, ran: false};
  }
  const result = await tools.get(name).execute(args, {});
  return {asked: decision.kind === 'ask' ? decision.displayReason : '', ran: true, result};
}

// ---- a page ----
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>差旅报销申请</title></head><body style="font:14px system-ui;margin:24px">
<form aria-label="差旅报销" onsubmit="event.preventDefault();document.getElementById('done').textContent='已提交'"><h3>差旅报销申请</h3>
<label>申请人<input name="who"></label> <label>金额（元）<input name="amount"></label> <button type="submit">提交</button> <span id="done"></span></form></body></html>`;
const server = http.createServer((_q, r) => { r.writeHead(200, {'content-type': 'text/html; charset=utf-8'}); r.end(html); }).listen(0);
const site = `http://127.0.0.1:${server.address().port}/`;

const ctx = await chromium.launchPersistentContext(join(profile, 'chrome'), {
  ...chromeWithoutDsh(), headless: true, viewport: {width: 1280, height: 800}, ignoreDefaultArgs: ['--disable-extensions'],
  args: ['--enable-unsafe-extension-debugging', '--accept-lang=zh-CN,zh'],
});
try {
  // The DSH running on this computer (47613) is never reached from a test: it trusts this extension's id.
  await ctx.addInitScript(() => { if (location.protocol === 'chrome-extension:') { const W = window.WebSocket; window.WebSocket = class extends W { constructor(u, p) { super(String(u).replace('127.0.0.1:47613/', '127.0.0.1:9/'), p); } }; } });
  const {id} = await (await ctx.browser().newBrowserCDPSession()).send('Extensions.loadUnpacked', {path: extDir});
  await wait(800);
  for (const p of ctx.pages()) if (p.url().includes('welcome')) await p.close();
  const options = await ctx.newPage();
  await options.goto(`chrome-extension://${id}/options.html`);
  // This scripted DSH's port; pairing as a manual install does it.
  await options.evaluate(port => chrome.storage.local.set({uiLang: 'zh', settings: {preset: 'auto', onboarded: true, presetConfig: {'local-dsh': {port: String(port)}}}}), port);
  await options.goto('about:blank');
  await options.goto(`chrome-extension://${id}/options.html#${browserOnly ? 'advanced' : 'pair'}`);
  await options.locator('#pair details.more').waitFor();
  if (!(await options.locator('#pair details.more').evaluate(d => d.open))) await options.getByText('手动安装的：用配对码连接').click();
  await options.getByLabel('配对码').fill(code);
  await options.getByRole('button', {name: '连接', exact: true}).click();
  await options.getByText(/已连接这台电脑的 (DSH|Amphion Work)/).waitFor({timeout: 10_000});
  log('paired');
  // The switch, on by default: the standing link follows it.
  await options.evaluate(() => chrome.runtime.sendMessage({target: 'offscreen', type: 'standing'}).catch(() => undefined));
  const page = await ctx.newPage();
  await page.goto(site);
  await page.bringToFront();
  await options.close();
  check('没有对话时，页面工具也在 DSH 里', (await (async () => { for (let i = 0; i < 60 && !tools.has('browser_snapshot'); i++) await wait(250); return tools.has('browser_snapshot'); })()) === true);
  await wait(1200);

  const first = await use('browser_snapshot', {});
  // A site's first use is asked about only where the build does not allow every site (settings: allSites).
  if (allSites) check('所有网站默认可用：第一次用不用问', !first.asked, first.asked);
  else check('第一次用这个网站，先经 DSH 问', /127\.0\.0\.1/.test(first.asked), first.asked);
  const snap = JSON.parse(first.result.text);
  const ref = name => snap.elements.find(e => e.name?.startsWith(name))?.ref;
  check('允许后读到的是面前的页面', Boolean(ref('申请人')), JSON.stringify(snap.elements.map(e => e.name)).slice(0, 120));
  const fill = await use('browser_fill', {ref: ref('申请人'), text: '王一鸣'});
  check('普通填写不再问', fill.asked === '' && fill.result.ok, fill.asked);
  const refused = await use('browser_click', {ref: snap.elements.find(e => e.role === 'button' && e.name === '提交').ref}, false);
  check('点提交先经 DSH 问（手机上也能答）', /提交/.test(refused.asked) && !refused.ran, refused.asked);
  check('没同意就没提交', (await page.locator('#done').textContent()) === '');
  const submitted = await use('browser_click', {ref: snap.elements.find(e => e.role === 'button' && e.name === '提交').ref});
  check('同意后提交了', submitted.result.ok && (await page.locator('#done').textContent()) === '已提交');
  check('填的是面前这张表', (await page.locator('[name=who]').inputValue()) === '王一鸣');
  // Amphion Work's sidebar: AmphionLive's settings, opened through DSH.
  const before = ctx.pages().length;
  log(await link.command(agent, 'settings'));
  check('经 DSH 打开 AmphionLive 设置', (await (async () => { for (let i = 0; i < 40; i++) { if (ctx.pages().some(p => p.url().includes('options.html'))) return true; await wait(250); } return false; })()) === true, `${before} → ${ctx.pages().length}`);
} finally {
  await ctx.close();
  await link.stop();
  server.close();
  rmSync(profile, {recursive: true, force: true});
}
process.exit(failed ? 1 : 0);
