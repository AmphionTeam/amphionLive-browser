// The desktop pet's window by itself, without Chrome or a service: dragging, clicks beside it, more
// than one screen, a screen that goes away, where it comes back, what a screen reader finds and does.
//
//   pnpm --filter @littlea/pet build && node scripts/e2e-pet-window.mjs [--arch x86_64] [screenshot dir]
//
// A test build (PET_TEST) with a mouse and screens of its own: the user's are left alone. x86_64 runs
// under Rosetta. The screen reader part needs the terminal to have macOS's Accessibility permission,
// and a screen that is not locked.
import {execFileSync, spawn} from 'node:child_process';
import {cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DeviceHost} from '../packages/device/src/host.mjs';
import {confirmModule, sensorsModule, stateModule} from '../packages/device/src/modules.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const i = args.indexOf('--arch');
const arch = i < 0 ? (process.arch === 'arm64' ? 'arm64' : 'x86_64') : args.splice(i, 2)[1];
const shots = args[0];
if (shots) mkdirSync(shots, {recursive: true});
const work = mkdtempSync(join(tmpdir(), 'livecode-e2e-window-'));
const wait = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const check = (what, ok, more = '') => { console.log('[window]', ok ? '通过' : '没通过', what, ok ? '' : more); if (!ok) failed++; };

cpSync(join(root, 'packages/pet/dist/pet.html'), join(work, 'pet.html'));
execFileSync('xcrun', ['swiftc', '-O', '-D', 'PET_TEST', '-target', `${arch}-apple-macos12.0`, '-o', join(work, 'xiaoan-pet'), join(root, 'packages/pet/native/main.swift')]);
// What a screen reader does: lists what there is, and presses it by name.
writeFileSync(join(work, 'ax.swift'), `
import ApplicationServices
import CoreGraphics
func get(_ e: AXUIElement, _ k: String) -> AnyObject? { var v: AnyObject?; return AXUIElementCopyAttributeValue(e, k as CFString, &v) == .success ? v : nil }
let args = CommandLine.arguments
guard AXIsProcessTrusted() else { print("untrusted"); exit(0) }
// A locked screen shows a screen reader no windows.
if (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool == true { print("locked"); exit(0) }
let app = AXUIElementCreateApplication(pid_t(args[1])!)
// As VoiceOver does: without it WebKit builds no tree.
AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
var done = false
func walk(_ e: AXUIElement, _ depth: Int) {
  if depth > 25 || done { return }
  let role = get(e, "AXRole") as? String ?? "", sub = get(e, "AXSubrole") as? String ?? ""
  let name = [get(e, "AXTitle"), get(e, "AXDescription"), get(e, "AXValue")].compactMap { $0 as? String }.filter { !$0.isEmpty }.joined(separator: " / ")
  if args.count > 2 {
    if role == "AXButton" || role == "AXMenuItem" || args.count > 3, name.contains(args[2]) {
      let action = args.count > 3 ? args[3] : "AXPress"
      print("pressed", AXUIElementPerformAction(e, action as CFString).rawValue); done = true; return
    }
  } else if !name.isEmpty { print(role, sub, "|", name) }
  for c in (get(e, "AXChildren") as? [AXUIElement]) ?? [] { walk(c, depth + 1) }
}
for w in (get(app, "AXWindows") as? [AXUIElement]) ?? [] { walk(w, 0) }
`);
execFileSync('xcrun', ['swiftc', '-o', join(work, 'ax'), join(work, 'ax.swift')]);

let child, session, state, taps = 0, actions = [], exited;
const send = m => { const b = Buffer.from(JSON.stringify(m)); const h = Buffer.alloc(4); h.writeUInt32LE(b.length); child.stdin.write(Buffer.concat([h, b])); };
async function start() {
  child = spawn(join(work, 'xiaoan-pet'), [], {stdio: ['pipe', 'pipe', 'ignore']});
  exited = new Promise(r => child.on('exit', r));
  const transport = {send, close: () => child.stdin.end()};
  let buffer = Buffer.alloc(0);
  child.stdout.on('data', d => {
    buffer = Buffer.concat([buffer, d]);
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
      const n = buffer.readUInt32LE(0);
      const m = JSON.parse(buffer.subarray(4, 4 + n));
      buffer = buffer.subarray(4 + n);
      if (m.test) state = m; else transport.onMessage?.(m);
    }
  });
  // Only counts the clicks that reach it: one wakes, the next puts to sleep.
  const brain = {on() {}, start: async () => { taps++; }, stop() { taps++; }};
  const host = new DeviceHost({createBrain: () => brain, modules: [stateModule, sensorsModule, confirmModule, {id: 'x-xiaoan.pet', offer: () => ({}), attach: s => s.peer.on('x-xiaoan.pet/action', p => actions.push(p.name))}], confirmMs: 60_000});
  const joined = new Promise(r => { host.onSession = s => { session = s; r(); }; });
  host.accept(transport);
  const began = Date.now();
  let timer;
  await Promise.race([joined, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the pet did not join')), 15_000); })]).finally(() => clearTimeout(timer));
  console.log(`[window] 启动到接上 ${Date.now() - began} ms`);
  await wait(400);
}
const look = async () => { state = undefined; send({test: 'state'}); for (let n = 0; n < 100 && !state; n++) await wait(30); return state; };
const mouse = async (x, y, act) => { send({test: 'mouse', x, y, act}); await wait(act === 'move' || !act ? 25 : 120); };
const shot = async name => { if (shots) { send({test: 'shot', path: join(shots, `${name}.png`)}); await wait(500); } };
const mid = s => [s.home[0] + s.home[2] / 2, s.home[1] + s.home[3] / 2];
async function drag(to, from = undefined) {
  const s = await look();
  const [x, y] = from ?? mid(s);
  await mouse(x, y, 'move');
  await mouse(x, y, 'down');
  for (let n = 1; n <= 12; n++) await mouse(x + ((to[0] - x) * n) / 12, y + ((to[1] - y) * n) / 12, 'move');
  await wait(100);
  const during = await look();
  await mouse(to[0], to[1], 'up');
  await wait(250);
  return {during, after: await look()};
}
const inside = (s, [x, y, w, h]) => s.home[0] >= x && s.home[1] >= y && s.home[0] + s.home[2] <= x + w && s.home[1] + s.home[3] <= y + h - 25;
const shown = (s, r) => s.frame[0] >= r[0] - 1 && s.frame[1] >= r[1] - 1 && s.frame[0] + s.frame[2] <= r[0] + r[2] + 1 && s.frame[1] + s.frame[3] <= r[1] + r[3] + 1;
const ax = (...a) => execFileSync(join(work, 'ax'), [String(state.pid), ...a]).toString();

try {
  try { execFileSync('defaults', ['delete', 'com.amphionlive.littlea.pet.test'], {stdio: 'ignore'}); } catch { /* none yet */ }
  await start();
  const MAIN = [0, 0, 1470, 956];
  send({test: 'screens', list: [MAIN]});
  send({test: 'move', x: 700, y: 300});
  await wait(300);

  // ---- mouse ----
  let s = await look();
  await mouse(...mid(s), 'move');
  check('指到 AmphionLive：接住鼠标', (await look()).through === false);
  await mouse(s.frame[0] - 30, s.frame[1] - 30, 'move');
  check('指到旁边：点击穿过去', (await look()).through === true);
  await mouse(...mid(s), 'move'); await mouse(...mid(s), 'down'); await mouse(...mid(s), 'up');
  await wait(400);
  check('点一下只算一次', taps === 1, `taps=${taps}`);
  const was = taps;
  let d = await drag([300, 500]);
  check('拖着走', d.during.dragging === true && Math.hypot(mid(d.during)[0] - 300, mid(d.during)[1] - 500) < 15, JSON.stringify(d.during.home));
  check('放开就停下，留在那里', d.after.dragging === false && Math.hypot(mid(d.after)[0] - 300, mid(d.after)[1] - 500) < 15, JSON.stringify(d.after.home));
  check('拖动不算点击', taps === was, `taps=${taps}`);
  s = await look();
  const [x, y] = mid(s);
  await mouse(x, y, 'move'); await mouse(x, y, 'down'); await mouse(x + 2, y + 1, 'move'); await mouse(x + 2, y + 1, 'up');
  await wait(400);
  check('手抖两个像素仍算点击', taps === was + 1, `taps=${taps}`);
  d = await drag([-400, 2000]);
  check('拖出屏幕会回来', inside(d.after, MAIN), JSON.stringify(d.after.home));
  s = await look();
  await mouse(...mid(s), 'move'); await mouse(...mid(s), 'down'); await mouse(...mid(s), 'up');
  await wait(400);
  check('拖完还能点', taps === was + 2, `taps=${taps}`);

  // ---- screens ----
  const layouts = {'副屏在右': [1470, 0, 1920, 1080], '副屏在左（坐标是负的）': [-1920, -100, 1920, 1080], '副屏在上': [0, 956, 1920, 1080], '副屏在下': [0, -1080, 1920, 1080], '竖屏': [1470, -400, 1080, 1920]};
  for (const [name, second] of Object.entries(layouts)) {
    send({test: 'screens', list: [MAIN, second]});
    send({test: 'move', x: 700, y: 300});
    await wait(200);
    const goal = [second[0] + second[2] / 2, second[1] + second[3] / 2];
    d = await drag(goal);
    check(`${name}：拖得过去`, inside(d.after, second) && Math.hypot(mid(d.after)[0] - goal[0], mid(d.after)[1] - goal[1]) < 15, JSON.stringify(d.after.home));
    for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      send({test: 'move', x: second[0] + cx * (second[2] - 100), y: second[1] + cy * (second[3] - 100)});
      await wait(120);
      session.confirm({id: `c${cx}${cy}`, title: '要提交「差旅报销」吗？', detail: '已填好 5 项。提交后可能无法撤回。'}).catch(() => undefined);
      await wait(450);
      const open = await look();
      if (!shown(open, second)) check(`${name}：角上的问题整个在屏幕里 ${cx}${cy}`, false, JSON.stringify(open));
      else check(`${name}：角 ${cx}${cy} 的问题整个在屏幕里`, true);
      session.cancelConfirm(`c${cx}${cy}`);
      await wait(120);
    }
    send({test: 'move', x: goal[0], y: goal[1]});
    await wait(150);
    send({test: 'screens', list: [MAIN]});
    await wait(250);
    check(`${name}：拔掉后回到主屏`, inside(await look(), MAIN), JSON.stringify(state?.home));
  }
  for (const [name, r] of Object.entries({'1280×800': [0, 0, 1280, 800], '1024×768': [0, 0, 1024, 768], '5120×2880': [0, 0, 5120, 2880]})) {
    send({test: 'screens', list: [r]});
    send({test: 'move', x: 99999, y: -999});
    await wait(250);
    const a = await look();
    check(`分辨率改成 ${name}`, inside(a, r) && shown(a, r), JSON.stringify(a.frame));
  }

  // ---- closed and opened again ----
  send({test: 'screens', list: [MAIN]});
  send({test: 'move', x: 700, y: 300});
  await wait(200);
  d = await drag([420, 610]);
  const left = d.after.home;
  child.stdin.end();
  await exited;
  await start();
  const back = await look();
  check('再打开时在上次的位置', Math.abs(back.home[0] - left[0]) < 2 && Math.abs(back.home[1] - left[1]) < 2, JSON.stringify([left, back.home]));

  // ---- asked back to the corner (Amphion Work's showPet, or 「回到右下角」) ----
  send({test: 'screens', list: [MAIN]});
  await wait(200);
  session.peer.notify('x-xiaoan.pet/home', {say: '我在这儿'});
  await wait(500);
  const home = await look();
  const corner = s => Math.abs(s.home[0] + s.home[2] - (MAIN[0] + MAIN[2] - 24)) < 30 && Math.abs(s.home[1] - (MAIN[1] + 24)) < 30;
  check('叫回来：到主屏右下角', corner(home), JSON.stringify(home.home));
  child.stdin.end();
  await exited;
  await start();
  send({test: 'screens', list: [MAIN]});
  await wait(200);
  check('叫回来后再打开，还在右下角', corner(await look()), JSON.stringify(state?.home));

  // ---- a screen reader ----
  await look();
  ax();
  await wait(1200);
  const tree = ax();
  if (tree.startsWith('untrusted')) console.log('[window] 跳过读屏检查：终端没有「辅助功能」权限');
  else if (tree.startsWith('locked')) console.log('[window] 跳过读屏检查：屏幕锁着');
  else {
    console.log(tree.trim().replaceAll(/^/gm, '    '));
    check('读得出 AmphionLive 和怎么用', /AXButton .*AmphionLive：点击开始对话/.test(tree));
    let n = taps;
    ax('AmphionLive：');
    await wait(800);
    check('读屏的「按下」能开始对话', taps === n + 1, `taps=${taps - n}`);
    n = actions.length;
    ax('AmphionLive：', 'AXShowMenu');
    await wait(1000);
    const menu = ax();
    check('读屏能打开菜单', /隐藏桌面宠物/.test(menu), menu);
    await shot('menu');
    // The window grew around her: what can be clicked has moved with it.
    const over = async what => {
      await mouse((await look()).frame[0] - 30, state.frame[1] - 30, 'move');
      await mouse(...mid(state), 'move');
      check(what, (await look()).through === false, JSON.stringify(state));
    };
    await over('菜单开着时指到 AmphionLive：接住鼠标');
    if (/隐藏桌面宠物/.test(menu)) { ax('设置'); await wait(600); check('读屏能按菜单项', actions.at(-1) === 'settings' && actions.length === n + 1, JSON.stringify(actions)); }
    let answer;
    session.confirm({id: 'v', title: '要提交「差旅报销」吗？', detail: '已填好 5 项。', approveLabel: '确认提交', denyLabel: '不提交'}).then(r => (answer = r));
    await wait(900);
    const card = ax();
    check('读得出问题和两个按钮', /要提交「差旅报销」吗/.test(card) && /AXButton .*确认提交/.test(card) && /AXButton .*不提交/.test(card), card);
    await mouse((await look()).frame[0] - 30, state.frame[1] - 30, 'move');
    await mouse(...mid(state), 'move');
    check('问题卡开着时指到 AmphionLive：接住鼠标', (await look()).through === false, JSON.stringify(state));
    ax('确认提交');
    await wait(700);
    check('读屏能确认', answer === true, JSON.stringify(answer));
  }
} finally {
  child?.stdin.end();
  await Promise.race([exited, wait(3000)]);
  check('管道断开就退出', child?.exitCode !== null);
  child?.kill();
  try { execFileSync('defaults', ['delete', 'com.amphionlive.littlea.pet.test'], {stdio: 'ignore'}); } catch { /* none */ }
  rmSync(work, {recursive: true, force: true});
}
console.log(failed ? `[window] ${failed} 项没通过` : '[window] 全部通过', arch);
process.exit(failed ? 1 : 0);
