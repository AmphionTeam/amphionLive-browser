// The core path, end to end: full-duplex voice through a AmphionLive service, relayed by the service on
// this computer (XIAOAN_VOICE_RELAY), and what the user asks for handed to the service's DSH, which
// works on the page in front through the page tools. The service's DSH has a rule-based scripted
// model (no model key needed); the voice is real. scripts/e2e-page.mjs speaks six requests with
// macOS `say` as the microphone and checks each lands on the page.
//
//   pnpm build:all
//   mkdir rt && cp packages/server/runtime-package.json rt/package.json && (cd rt && npm install --omit=dev --legacy-peer-deps)
//   LIVECODE_API_KEY_FILE=<file with an lck_ key> LIVECODE_GATEWAY=https://… XIAOAN_RUNTIME=$PWD/rt node scripts/e2e-duplex-server.mjs
//
// Use a AmphionLive account for testing: the gateway keeps what it remembers and the calls per account.
// Takes one voice seat for about three minutes. Exits 1 on a failure.
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import http from 'node:http';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const runtime = process.env.XIAOAN_RUNTIME;
const gateway = process.env.LIVECODE_GATEWAY;
if (!runtime || !gateway || !process.env.LIVECODE_API_KEY_FILE) {
  console.error('set XIAOAN_RUNTIME, LIVECODE_GATEWAY and LIVECODE_API_KEY_FILE (see the top of this file)');
  process.exit(1);
}
const key = readFileSync(process.env.LIVECODE_API_KEY_FILE, 'utf8').trim();
const log = (...a) => console.log('[duplex]', ...a);

const tasks = [];

/** 两千三百六十 → 2360, 两千四 → 2400; digits stay. */
const DIGIT = {零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9};
const UNIT = {十: 10, 百: 100, 千: 1000, 万: 10000};
function chineseNumber(run) {
  let total = 0, digit = 0, last = 1;
  for (const ch of run) {
    if (ch in DIGIT) digit = DIGIT[ch];
    else { total += (digit || 1) * UNIT[ch]; last = UNIT[ch]; digit = 0; }
  }
  return total + digit * (last >= 10 ? last / 10 : 1);
}
const withDigits = text => text.replace(/[零一二两三四五六七八九十百千万]{2,}/g, run => (/[十百千万]/.test(run) ? String(chineseNumber(run)) : run));

/** examples/expense (scripts/e2e-expense.mjs): fill it in, change the amount, submit; undefined for anything else. */
function expenseSteps(raw, done, find) {
  const task = withDigits(raw);
  // Answers to a confirmation, a stop, a story: nothing to do on the page (a real model knows; these rules would not).
  if (/确认|不提交|不允许|停一下|故事|笑话/.test(task)) return {content: '好的。'};
  const field = label => find(e => e.name?.includes(label)) ?? 'none';
  const submit = () => find(e => e.role === 'button' && /提交/.test(e.name)) ?? 'none';
  const amount = /(?:改成|改为|住宿费\D{0,4})(\d{2,6})/.exec(task)?.[1];
  let plan;
  if (/改成|改为/.test(task) && amount) plan = [['browser_snapshot', {}], ['browser_fill', () => ({ref: field('住宿费'), text: amount})], ['browser_click', () => ({ref: submit()})]];
  else if (/报销|申请人/.test(task)) {
    const name = /申请人\s*(?:是|为)?\s*([一-龥]{2,3}?)(?=[，,。\s]|$|上海|出差)/.exec(task)?.[1] ?? /[：:，,]\s*([一-龥]{2,3})\s*[，,]/.exec(task)?.[1] ?? '';
    const city = /([一-龥]{2})出差/.exec(task)?.[1] ?? /出差地点?\s*(?:是|为)?\s*([一-龥]{2})/.exec(task)?.[1] ?? '';
    plan = [['browser_snapshot', {}], ['browser_fill', () => ({ref: field('申请人'), text: name})], ['browser_fill', () => ({ref: field('出差地点'), text: city})],
      ['browser_fill', () => ({ref: field('住宿费'), text: amount ?? ''})], ...(/提交/.test(task) ? [['browser_click', () => ({ref: submit()})]] : [])];
  } else if (/提交/.test(task) && !/不/.test(task)) plan = [['browser_snapshot', {}], ['browser_click', () => ({ref: submit()})]];
  else return undefined;
  const next = plan[done];
  if (next) return {tool: next[0], args: typeof next[1] === 'function' ? next[1]() : next[1]};
  return {content: amount && /改/.test(task) ? `住宿费改成 ${amount} 元了，提交那一步按页面结果为准。` : '报销单这一步做完了，提交那一步按页面结果为准。'};
}
const model = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    const request = JSON.parse(body || '{}');
    const messages = request.messages ?? [];
    const lastUser = messages.map(m => m.role).lastIndexOf('user');
    const text = m => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map(p => p.text ?? '').join(' ') : '');
    // The task: the latest user words that are not DSH's own runtime context.
    // The task: the latest user words that are not DSH's own runtime context, without the extension's note in front.
    const task = (messages.filter(m => m.role === 'user').map(text).filter(t => !/^Current runtime context/.test(t.trim())).at(-1) ?? '').replace(/^\s*［[^］]*］\s*/, '');
    const after = messages.slice(lastUser + 1).filter(m => m.role === 'tool').map(m => String(m.content));
    let elements = [];
    for (const r of after) try { elements = JSON.parse(r).elements ?? elements; } catch {}
    const find = test => elements.find(test)?.ref;
    const quoted = /[“"「『]([^”"」』]{1,20})[”"」』]/.exec(task)?.[1] ?? /输入\s*([一-龥A-Za-z0-9]{1,10})/.exec(task)?.[1];
    let step;
    const expense = expenseSteps(task, after.length, find);
    if (!request.tools?.length) step = {content: '好的。'};
    else if (expense) step = expense;
    else if (/输入|填/.test(task)) step = [{tool: 'browser_snapshot', args: {}}, {tool: 'browser_fill', args: {ref: find(e => e.role === 'textbox' || e.role === 'searchbox' || e.role === 'combobox') ?? 'none', text: quoted ?? ''}}][after.length] ?? {content: `已经在搜索框里输入了「${quoted}」。`};
    else if (/滚/.test(task)) step = [{tool: 'browser_scroll', args: {direction: 'down'}}][after.length] ?? {content: '已经往下滚动了。'};
    else if (/订阅|点/.test(task)) step = [{tool: 'browser_snapshot', args: {}}, {tool: 'browser_click', args: {ref: find(e => /订阅/.test(e.name)) ?? 'none'}}][after.length] ?? {content: '已经点了订阅。'};
    else step = [{tool: 'browser_read', args: {}}][after.length] ?? {content: `页面内容：${after.at(-1)?.replace(/\\n|[{}"]/g, ' ').slice(0, 300)}`};
    if (after.length === 0) tasks.push(task.slice(0, 80));
    const id = `c${Date.now()}`;
    const finish = step.tool ? 'tool_calls' : 'stop';
    const delta = step.tool ? {role: 'assistant', tool_calls: [{index: 0, id, type: 'function', function: {name: step.tool, arguments: JSON.stringify(step.args)}}]} : {role: 'assistant', content: step.content};
    if (!request.stream) {
      res.writeHead(200, {'content-type': 'application/json'});
      const message = step.tool ? {role: 'assistant', content: null, tool_calls: [{id, type: 'function', function: {name: step.tool, arguments: JSON.stringify(step.args)}}]} : {role: 'assistant', content: step.content};
      return res.end(JSON.stringify({id: 'x', object: 'chat.completion', model: 'scripted', choices: [{index: 0, message, finish_reason: finish}], usage: {prompt_tokens: 1, completion_tokens: 1, total_tokens: 2}}));
    }
    res.writeHead(200, {'content-type': 'text/event-stream'});
    const chunk = (d, f = null) => res.write(`data: ${JSON.stringify({id: 'x', object: 'chat.completion.chunk', model: 'scripted', choices: [{index: 0, delta: d, finish_reason: f}]})}\n\n`);
    chunk(delta);
    chunk({}, finish);
    res.write(`data: ${JSON.stringify({id: 'x', object: 'chat.completion.chunk', model: 'scripted', choices: [], usage: {prompt_tokens: 1, completion_tokens: 1, total_tokens: 2}})}\n\n`);
    res.end('data: [DONE]\n\n');
  });
}).listen(0, '127.0.0.1');
await new Promise(r => model.once('listening', r));

const port = 18000 + Math.floor(Math.random() * 1000);
const code = randomBytes(24).toString('base64url');
const server = spawn(process.execPath, [join(root, 'packages/server/start.mjs'), '--port', String(port)], {
  env: {...process.env, XIAOAN_RUNTIME: runtime, XIAOAN_ACCESS_CODES: code, LIVECODE_API_KEYS: key, LIVECODE_GATEWAY: gateway, XIAOAN_VOICE_RELAY: '1',
    MODEL_BASE_URL: `http://127.0.0.1:${model.address().port}/v1`, MODEL: 'scripted', MODEL_API_KEY: 'scripted', XIAOAN_MAX_VISITORS: '2'},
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
log('server up');
// Not spawnSync: the scripted model answers from this process.
// SCENARIO=expense: the acceptance scenario on examples/expense (and the service stopped at its end).
const scenario = process.env.SCENARIO === 'expense' ? 'scripts/e2e-expense.mjs' : 'scripts/e2e-page.mjs';
const child = spawn(process.execPath, [join(root, scenario)], {cwd: root, env: {...process.env, XIAOAN_SERVICE_LINK: `${base}#${code}`, SERVER_PID: String(server.pid)}, stdio: 'inherit'});
const result = {status: await new Promise(resolve => child.on('exit', resolve))};
log('tasks DSH got:', JSON.stringify(tasks, null, 1));
log('server log:\n' + serverLog.split('\n').slice(-40).join('\n').replaceAll(key, '<key>').replaceAll(code, '<code>'));
server.kill();
model.close();
process.exit(result.status ?? 1);
