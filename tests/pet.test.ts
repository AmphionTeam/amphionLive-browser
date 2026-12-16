// The desktop pet, end to end without macOS: the extension's brain, the protocol, and the pet's page.
// @vitest-environment jsdom
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {SessionView} from '@littlea/kit';
import {offeredAvatars, DISTRIBUTION} from '@littlea/kit';
import {PetBrain, captionOf, statusOf} from '../packages/extension/src/pet-brain.js';
import {DesktopPet, MANIFEST, RETRY_NOTE} from '../packages/pet/src/pet.js';
// @ts-ignore plain modules
import {DeviceHost} from '../packages/device/src/host.mjs';
// @ts-ignore
import {confirmModule, sensorsModule, stateModule} from '../packages/device/src/modules.mjs';
// @ts-ignore
import {memoryPair} from '../packages/device/src/transports.mjs';
// @ts-ignore
import {manifestProblems} from '../packages/device/src/protocol.mjs';

const tick = (ms = 15) => new Promise(r => setTimeout(r, ms));
const view = (patch: Partial<SessionView> = {}): SessionView => ({phase: 'off', muted: false, transcript: [], partial: '', chain: {preset: '', recognizer: '', understander: '', speaker: ''}, ...patch});
const confirm = (id: string) => ({id, source: 'page' as const, title: '要提交吗？', detail: '提交后可能无法撤回。', target: '「提交」按钮', approveLabel: '确认提交', denyLabel: '不提交', deadline: Date.now() + 1000});

let sent: any[] = [];
let actions: string[] = [];
let begun = 0;
async function opened(onBegin: (brain: PetBrain) => void = () => undefined, wakeFirst = false) {
  let session: any;
  const brain = new PetBrain(c => sent.push(c), async () => { begun++; onBegin(brain); });
  const host = new DeviceHost({createBrain: () => brain, modules: [stateModule, sensorsModule, confirmModule, {id: 'x-xiaoan.pet', offer: () => ({}), attach: (s: any) => s.peer.on('x-xiaoan.pet/action', (p: any) => actions.push(p.name))}], confirmMs: 500});
  host.onSession = (s: any) => (session = s);
  const [a, b] = memoryPair();
  const peer = host.accept(a);
  const fits: any[] = [];
  let drags = 0;
  const opens: string[] = [];
  const pet = new DesktopPet(document, b, {fit: (size, boxes) => fits.push({...size, boxes}), drag: () => drags++, open: () => opens.push('open'), quit: () => opens.push('quit'), home: () => opens.push('home')});
  if (wakeFirst) pet.wakeOnJoin();
  await pet.join();
  return {brain, pet, session, peer, fits, dragged: () => drags, a, b, opens};
}
const q = (s: string) => document.querySelector(s) as HTMLElement;
const buttons = (s: string) => [...document.querySelectorAll(`${s} button`)] as HTMLButtonElement[];
const point = (type: string, x = 0, y = 0, button = 0) => q('.avatar').dispatchEvent(Object.assign(new MouseEvent(type, {bubbles: true, clientX: x, clientY: y, button})));

describe('desktop pet', () => {
  beforeEach(() => { sent = []; actions = []; begun = 0; });
  afterEach(() => { document.head.replaceChildren(); document.body.replaceChildren(); });

  it('declares itself properly', () => expect(manifestProblems(MANIFEST)).toEqual([]));

  it('comes back to the corner when asked (from Amphion Work, or her menu) and says so', async () => {
    const {peer, opens} = await opened();
    peer.notify('x-xiaoan.pet/home', {say: '我在这儿'});
    await vi.waitFor(() => expect(opens).toEqual(['home']));
    expect(q('.box:not(.menu):not(.card) .text').textContent).toBe('我在这儿');
    point('contextmenu', 0, 0, 2);
    buttons('.menu').find(b => b.textContent === '回到右下角')!.click();
    expect(opens).toEqual(['home', 'home']);
  });

  it('says where it comes back from before it hides, and then asks to be hidden', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      await opened();
      q('.avatar').dispatchEvent(new MouseEvent('contextmenu', {bubbles: true}));
      buttons('.menu').find(b => b.textContent === '隐藏桌面宠物')!.click();
      expect(q('.box:not(.menu):not(.card) .text').textContent).toContain(`想叫我回来：${DISTRIBUTION.petSwitch}Chrome 工具栏里的 AmphionLive`);
      expect(actions).toEqual([]);
      await vi.advanceTimersByTimeAsync(4100);
      expect(actions).toEqual(['hide']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps saying the login ran out until it is fixed, and a tap begins (the extension logs in first)', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const {session} = await opened();
      session.peer.notify('x-xiaoan.pet/status', {label: '', issue: '账号登录过期了，点我重新登录', muted: false, busy: false, openable: false, need: 'login'});
      await vi.advanceTimersByTimeAsync(20);
      expect([q('.pill').textContent, q('.pill').dataset.tone]).toEqual(['账号登录过期了，点我重新登录', 'bad']);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(q('.pill').textContent).toBe('账号登录过期了，点我重新登录');
      point('pointerdown'); point('pointerup');
      await vi.advanceTimersByTimeAsync(20);
      expect(begun).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers a tap while something is wrong: the whole reason and that it tries again, and it does', async () => {
    const {session} = await opened();
    const reason = 'Amphion Work 没有打开（打开后会自动连上），这句话特意写得很长，看它会不会被截掉只剩最后几个字';
    session.peer.notify('x-xiaoan.pet/status', {label: '', issue: reason, muted: false, busy: false, openable: false});
    await tick(20);
    expect([q('.pill').textContent, q('.pill').dataset.tone]).toEqual([reason, 'bad']);
    point('pointerdown'); point('pointerup');
    await tick(20);
    expect(q('.box:not(.menu):not(.card)').hidden).toBe(false);
    expect(q('.box:not(.menu):not(.card) .text').textContent).toBe(`${reason}\n${RETRY_NOTE}`);
    expect(begun).toBe(1);
  });

  it('never cuts its words short: no ellipsis on the pill, the bubble scrolls', () => {
    new DesktopPet(document, memoryPair()[1], {fit: () => undefined, drag: () => undefined});
    const css = [...document.querySelectorAll('style')].map(s => s.textContent).join('\n');
    const rule = (sel: string) => css.match(new RegExp(`\\n\\${sel} \\{[^}]*\\}`))?.[0] ?? '';
    expect(rule('.pill')).not.toMatch(/ellipsis|nowrap/);
    expect(rule('.text')).toMatch(/overflow-y: auto/);
  });

  it('tells its version in its own module', () => expect(MANIFEST.modules['x-xiaoan.pet']).toEqual({version: expect.stringMatching(/^\d+\.\d+\.\d+$/)}));

  it('starts a conversation on a click and ends it on another, but a drag does neither', async () => {
    const {brain, dragged} = await opened(b => setTimeout(() => b.show(view({phase: 'listening'})), 5));
    point('pointerdown'); point('pointermove', 20, 0); point('pointerup', 20, 0);
    await tick();
    expect([dragged(), begun]).toEqual([1, 0]);
    point('pointerdown'); point('pointerup');
    await tick(30);
    expect(begun).toBe(1);
    expect(q('.avatar').dataset.phase).toBe('listening');
    expect(q('.pill').textContent).toBe('正在听');
    point('pointerdown'); point('pointerup');
    await tick();
    expect(sent).toEqual([{cmd: 'stop'}]);
    brain.show(view());
    await tick();
    expect(q('.avatar').dataset.phase).toBe('off');
    expect(sent.length).toBe(1);
  });

  it('starts again on the next click after a click ended it while speaking, though the last views come late', async () => {
    const {brain} = await opened(b => setTimeout(() => b.show(view({phase: 'listening'})), 5));
    point('pointerdown'); point('pointerup');
    await tick(30);
    brain.show(view({phase: 'speaking'}));
    await tick();
    point('pointerdown'); point('pointerup');
    await tick();
    expect(sent).toEqual([{cmd: 'stop'}]);
    // The session was still speaking when the stop went out: its views come after the click.
    brain.show(view({phase: 'speaking'}));
    await tick();
    brain.show(view());
    await tick();
    expect(q('.avatar').dataset.phase).toBe('off');
    point('pointerdown'); point('pointerup');
    await tick(30);
    expect(begun).toBe(2);
    expect(sent).toEqual([{cmd: 'stop'}]);
    expect(q('.avatar').dataset.phase).toBe('listening');
  });

  it('starts again on the next click after a click ended it while a question was up', async () => {
    const {brain} = await opened(b => setTimeout(() => b.show(view({phase: 'listening'})), 5));
    point('pointerdown'); point('pointerup');
    await tick(30);
    brain.show(view({phase: 'speaking', confirm: confirm('site-1')}));
    await tick(30);
    expect(q('.card').hidden).toBe(false);
    point('pointerdown'); point('pointerup');
    await tick(30);
    brain.show(view({phase: 'speaking', confirm: confirm('site-1')}));
    await tick();
    brain.show(view());
    await tick(30);
    expect(q('.card').hidden).toBe(true);
    point('pointerdown'); point('pointerup');
    await tick(60);
    expect(begun).toBe(2);
    expect(q('.avatar').dataset.phase).toBe('listening');
  });

  it('answers a press by a screen reader once, and a real click only once', async () => {
    await opened(b => b.show(view({phase: 'listening'})));
    q('.avatar').click();
    await tick(30);
    expect(begun).toBe(1);
    point('pointerdown'); point('pointerup'); q('.avatar').click();
    await tick(80);
    expect(sent).toEqual([{cmd: 'stop'}]);
    // The button let go outside: the next press still counts.
    point('pointerdown'); point('pointermove', 20, 0); point('pointerup', 20, 0);
    await tick(80);
    q('.avatar').click();
    await tick(30);
    expect(sent.length + begun).toBe(3);
  });

  it('follows a conversation that began on a page, and wakes it from standby instead of ending it', async () => {
    const {brain} = await opened();
    brain.show(view({phase: 'thinking', partial: ''}));
    await tick();
    expect(q('.avatar').dataset.phase).toBe('thinking');
    brain.show(view({phase: 'standby'}));
    await tick();
    point('pointerdown'); point('pointerup');
    await tick();
    expect(sent).toEqual([{cmd: 'wake'}]);
  });

  it('shows why it could not start', async () => {
    const {brain, peer} = await opened(b => b.show(view({phase: 'error', issue: {slot: 'recognizer', code: 'mic-denied', message: '麦克风没有授权', fatal: true}})));
    point('pointerdown'); point('pointerup');
    await tick();
    peer.notify('x-xiaoan.pet/status', {...statusOf(view({phase: 'error', issue: {slot: 'recognizer', code: 'mic-denied', message: '麦克风没有授权', fatal: true}}))});
    await tick();
    expect(q('.avatar').dataset.phase).toBe('error');
    expect(q('.pill').textContent).toBe('麦克风没有授权');
    void brain;
  });

  it('asks, and passes the answer on with the question it is for', async () => {
    const {brain} = await opened();
    brain.show(view({phase: 'confirm', confirm: confirm('c-1')}));
    await tick();
    expect(q('.card').hidden).toBe(false);
    expect(q('.card').textContent).toContain('要提交吗？');
    expect(buttons('.card').map(b => b.textContent)).toEqual(['不提交', '确认提交']);
    buttons('.card')[1]!.click();
    await tick();
    expect(sent).toEqual([{cmd: 'confirm', approve: true, id: 'c-1'}]);
    expect(q('.card').hidden).toBe(true);
  });

  it('takes the question away when it was answered on the page, and answers nothing', async () => {
    const {brain} = await opened();
    brain.show(view({phase: 'confirm', confirm: confirm('c-1')}));
    await tick();
    // The next question came at once.
    brain.show(view({phase: 'confirm', confirm: {...confirm('c-2'), title: '要付款吗？'}}));
    await tick();
    expect(q('.card').textContent).toContain('要付款吗？');
    brain.show(view({phase: 'working'}));
    await tick();
    expect(q('.card').hidden).toBe(true);
    expect(q('.avatar').dataset.phase).toBe('working');
    expect(sent).toEqual([]);
  });

  it('leaves the question and the conversation alone when the pet goes away', async () => {
    const {brain, a} = await opened();
    brain.show(view({phase: 'confirm', confirm: confirm('c-1')}));
    await tick();
    brain.detached = true;
    (a as any).onClose('gone');
    await tick();
    expect(sent).toEqual([]);
  });

  it('shows what is said, and changes its look', async () => {
    const {brain, peer} = await opened();
    brain.show(view({phase: 'speaking', transcript: [{id: 1, at: 0, role: 'user', text: '你好'}, {id: 2, at: 0, role: 'assistant', text: '<b>我在</b>'}]}));
    await tick();
    expect(q('.text').textContent).toBe('<b>我在</b>');
    peer.notify('x-xiaoan.pet/look', {avatar: 'robot'});
    await tick();
    expect(q('.avatar').className).toContain('fangfang');
    peer.notify('x-xiaoan.pet/look', {avatar: 'nothing-like-it'});
    await tick();
    expect(q('.avatar').className).toContain('fangfang');
  });

  // A build without her (whale.open.ts) has none of this.
  it.skipIf(!offeredAvatars().some(a => a.kind === 'whale'))('lets 鲸渔娘 sleep, eat or fish from her menu while nobody talks, and a conversation takes her away from it', async () => {
    const {brain, peer} = await opened(b => setTimeout(() => b.show(view({phase: 'listening'})), 5));
    peer.notify('x-xiaoan.pet/look', {avatar: 'whale'});
    await tick();
    expect(q('.avatar').className).toContain('whale');
    point('contextmenu', 0, 0, 2);
    expect(buttons('.menu').map(b => b.textContent)).toEqual(['睡觉', '吃饭', '钓鱼', '伸懒腰', '打招呼', '开始对话', '回到右下角', '设置', '隐藏桌面宠物']);
    buttons('.menu')[0]!.click();
    expect(q('.avatar').dataset.act).toBe('sleep');
    point('pointerdown'); point('pointerup');
    await tick(30);
    expect([begun, q('.avatar').dataset.phase, q('.avatar').dataset.act]).toEqual([1, 'listening', undefined]);
    point('contextmenu', 0, 0, 2);
    expect(buttons('.menu').map(b => b.textContent)).not.toContain('睡觉');
    brain.show(view({phase: 'speaking'}));
  });

  it('stays alone when the browser quit: a click opens it, and the menu can put it away', async () => {
    const {pet, opens} = await opened();
    pet.alone('Google Chrome');
    expect(q('.pill').textContent).toBe('点我打开 Google Chrome');
    point('pointerdown'); point('pointerup');
    await tick();
    expect([opens, q('.pill').textContent, begun]).toEqual([['open'], '正在打开 Google Chrome…', 0]);
    point('contextmenu', 0, 0, 2);
    // 鲸渔娘's own actions (sleep, eat…) first, then these two.
    expect(buttons('.menu').map(b => b.textContent).slice(-2)).toEqual(['打开 Google Chrome', '先关掉（下次打开浏览器再出现）']);
    buttons('.menu').at(-1)!.click();
    expect(opens).toEqual(['open', 'quit']);
  });

  it('says it can open the browser again when the browser did not come', async () => {
    const {pet} = await opened();
    pet.alone('Google Chrome');
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    try {
      point('pointerdown'); point('pointerup');
      await Promise.resolve();
      expect(q('.pill').textContent).toBe('正在打开 Google Chrome…');
      vi.advanceTimersByTime(15_000);
      expect(q('.pill').textContent).toBe('点我打开 Google Chrome');
    } finally {
      vi.useRealTimers();
    }
  });

  it('begins the conversation by itself when it was opened from the desktop', async () => {
    await opened(b => setTimeout(() => b.show(view({phase: 'listening'})), 5), true);
    await tick(40);
    expect([begun, q('.avatar').dataset.phase]).toEqual([1, 'listening']);
  });

  it('offers to show a task that runs in Amphion Work there', async () => {
    const {brain, peer} = await opened();
    brain.show(view({phase: 'working'}));
    peer.notify('x-xiaoan.pet/status', {label: '运行 ls -t ~/Downloads', issue: '', muted: false, busy: true, openable: true});
    await tick();
    point('contextmenu', 0, 0, 2);
    const items = buttons('.menu');
    expect(items.map(b => b.textContent)).toContain(`在 ${DISTRIBUTION.dshApp} 里看`);
    items.find(b => b.textContent === `在 ${DISTRIBUTION.dshApp} 里看`)!.click();
    await tick();
    expect(actions).toEqual(['open-task']);
  });

  it('has a menu for what a click does not do', async () => {
    const {brain, peer} = await opened();
    brain.show(view({phase: 'working'}));
    peer.notify('x-xiaoan.pet/status', {label: '正在填写 · 3 秒', issue: '', muted: false, busy: true});
    await tick();
    expect(q('.pill').textContent).toBe('正在填写 · 3 秒');
    point('contextmenu', 0, 0, 2);
    expect(buttons('.menu').map(b => b.textContent)).toEqual(['结束对话', '静音', '停止正在做的事', '回到右下角', '设置', '隐藏桌面宠物']);
    buttons('.menu')[2]!.click();
    expect(q('.menu').hidden).toBe(true);
    await tick();
    expect(actions).toEqual(['stop-task']);
  });

  it('says what a view comes to', () => {
    expect(captionOf(view({phase: 'listening', partial: '帮我'}))).toMatchObject({role: 'user', text: '帮我', live: true});
    expect(captionOf(view({transcript: [{id: 1, at: 0, role: 'assistant', text: '好'}]}))).toBeUndefined();
    expect(statusOf(view({phase: 'working', activity: {stage: 'working', text: '正在填写', heard: '', since: 0, updatedAt: 5000}}), 6000)).toMatchObject({label: '正在填写 · 6 秒', busy: true});
  });
});
