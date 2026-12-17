// The extension's management link (Amphion Work manages AmphionLive through the DSH plugin): against the real
// plugin, it reports how AmphionLive stands, does only the two things DSH may ask, and keeps trying while DSH is away.
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {WebSocket as NodeWebSocket} from 'ws';
import {DISTRIBUTION} from '@littlea/kit';
import {parseBrowserSettings, parseBrowserState} from '@littlea/protocol';
import {BrowserLink, LinkStatusRemote, PLUGIN_VERSION} from '../packages/dsh-plugin/src/link.js';
import {ManageLink, RETRY_MS} from '../packages/extension/src/shared/manage-link.js';
import {stateOf} from '../packages/extension/src/shared/managed.js';

const EXTENSION = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
/** The extension's WebSocket: Chrome sends its own Origin. */
const ExtensionSocket = class extends NodeWebSocket {
  constructor(url: string, protocols: string[]) {
    super(url, protocols, {origin: EXTENSION});
  }
} as unknown as typeof WebSocket;

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

function plugin() {
  const dir = mkdtempSync(join(tmpdir(), 'manage-'));
  writeFileSync(join(dir, 'browser-link.json'), JSON.stringify({tokens: [], trusted: [EXTENSION]}));
  const ctx = {on: () => () => undefined, get: () => undefined};
  const link = new BrowserLink(ctx as never, {port: 0, storePath: join(dir, 'browser-link.json')});
  cleanup.push(() => rmSync(dir, {recursive: true, force: true}));
  cleanup.push(() => link.stop());
  return {link, remote: new LinkStatusRemote(link)};
}

function extension(port: number, overrides: Partial<ConstructorParameters<typeof ManageLink>[0]> = {}) {
  let state = stateOf({desktopPet: false, account: '王一鸣', accountExpired: true}, 'off', {extension: '0.6.20', pet: '0.6.20'});
  const asked: unknown[] = [];
  const opened: string[] = [];
  const manage = new ManageLink({
    WebSocket: ExtensionSocket,
    token: async () => undefined,
    state: async () => state,
    act: async request => {
      asked.push(request);
      if (request.op === 'pet') state = {...state, pet: request.show ? 'shown' : 'hidden'};
      if (request.op === 'showPet') {
        state = {...state, pet: 'shown', petLive: 'on'};
        return {ok: true, petLive: 'on'};
      }
      return {ok: true};
    },
    openSettings: () => opened.push('settings'),
    port,
    ...overrides,
  });
  cleanup.push(() => manage.close());
  return {manage, asked, opened, set: (next: typeof state) => (state = next)};
}

describe('the management link', () => {
  it('skips WebSockets while local DSH is offline and coalesces tab activations', async () => {
    const request = vi.fn().mockRejectedValue(new TypeError('offline'));
    const socket = vi.fn();
    const check = DISTRIBUTION.probeDshHttp;
    vi.stubGlobal('fetch', request);
    DISTRIBUTION.probeDshHttp = true;
    try {
      const {manage} = extension(54321, {WebSocket: socket as unknown as typeof WebSocket});
      manage.nudge();
      manage.nudge();
      await new Promise(resolve => setTimeout(resolve, 0));
      manage.nudge();
      expect(request).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledWith('http://127.0.0.1:54321/link', expect.objectContaining({method: 'HEAD'}));
      expect(socket).not.toHaveBeenCalled();
    } finally {
      DISTRIBUTION.probeDshHttp = check;
      vi.unstubAllGlobals();
    }
  });

  it('tells how AmphionLive stands as soon as it connects, and again only when that changed', async () => {
    const {link} = plugin();
    await link.open();
    const {manage, set} = extension(link.port);
    manage.nudge();
    await vi.waitFor(() => expect(link.view()).toMatchObject({pet: 'hidden', account: {state: 'expired', name: '王一鸣'}, versions: {plugin: PLUGIN_VERSION, extension: '0.6.20', pet: '0.6.20'}}));
    set(stateOf({desktopPet: true, account: '王一鸣', accountExpired: false}, 'on', {extension: '0.6.20', pet: null}));
    await manage.report();
    await vi.waitFor(() => expect(link.view()).toMatchObject({pet: 'shown', account: {state: 'ok'}, versions: {pet: null}}));
  });

  it('shows the pet, logs in and opens the settings when DSH asks, and answers', async () => {
    const {link, remote} = plugin();
    await link.open();
    const {manage, asked, opened} = extension(link.port);
    manage.nudge();
    await vi.waitFor(() => expect(manage.connected).toBe(true));
    expect(await remote.setPet({show: true})).toEqual({ok: true});
    await vi.waitFor(() => expect(link.view().pet).toBe('shown'));
    expect(await remote.login()).toEqual({ok: true});
    expect(asked).toEqual([{type: 'browser.settings', id: expect.any(String), op: 'pet', show: true}, {type: 'browser.settings', id: expect.any(String), op: 'login'}]);
    expect(remote.openSettings()).toEqual({ok: true});
    await vi.waitFor(() => expect(opened).toEqual(['settings']));
  });

  it('keeps trying while DSH is not running, and stops when it is refused (not paired, not trusted)', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const {link: first} = plugin();
      await first.open();
      const port = first.port;
      await first.stop();
      const {manage} = extension(port);
      manage.nudge();
      await vi.advanceTimersByTimeAsync(RETRY_MS[0]! + 500);
      expect(manage.connected).toBe(false);
      // DSH starts later, on the same port.
      const dir = mkdtempSync(join(tmpdir(), 'manage-'));
      writeFileSync(join(dir, 'browser-link.json'), JSON.stringify({tokens: [], trusted: [EXTENSION]}));
      const link = new BrowserLink({on: () => () => undefined, get: () => undefined} as never, {port, storePath: join(dir, 'browser-link.json')});
      cleanup.push(() => rmSync(dir, {recursive: true, force: true}));
      cleanup.push(() => link.stop());
      await link.open();
      await vi.advanceTimersByTimeAsync(RETRY_MS[1]! + 1000);
      await vi.waitFor(() => expect(manage.connected).toBe(true));
    } finally {
      vi.useRealTimers();
    }
    const dir = mkdtempSync(join(tmpdir(), 'manage-'));
    cleanup.push(() => rmSync(dir, {recursive: true, force: true}));
    const untrusted = new BrowserLink({on: () => () => undefined, get: () => undefined} as never, {port: 0, storePath: join(dir, 'none.json')});
    cleanup.push(() => untrusted.stop());
    await untrusted.open();
    const opens = vi.fn();
    const Counting = class extends (ExtensionSocket as unknown as typeof NodeWebSocket) {
      constructor(url: string, protocols: string[]) {
        opens();
        super(url, protocols);
      }
    } as unknown as typeof WebSocket;
    const {manage} = extension(untrusted.port, {WebSocket: Counting});
    manage.nudge();
    await new Promise(resolve => setTimeout(resolve, RETRY_MS[0]! + 500));
    expect(opens).toHaveBeenCalledTimes(1);
  });
});

describe('bringing the pet out', () => {
  it('asks the extension, waits for its answer, and tells the real state', async () => {
    const {link, remote} = plugin();
    await link.open();
    const {manage, asked, set} = extension(link.port);
    set(stateOf({desktopPet: true, account: '', accountExpired: false}, 'gone', {extension: '0.6.23', pet: '0.6.23'}));
    manage.nudge();
    await vi.waitFor(() => expect(link.view()).toMatchObject({pet: 'shown', petLive: 'gone'}));
    expect(await remote.showPet()).toEqual({ok: true, petLive: 'on'});
    expect(asked).toEqual([{type: 'browser.settings', id: expect.any(String), op: 'showPet'}]);
    await vi.waitFor(() => expect(link.view().petLive).toBe('on'));
  });

  it('says why it could not, and that an older extension needs updating', async () => {
    const {link, remote} = plugin();
    await link.open();
    const {manage} = extension(link.port, {act: async () => ({ok: false, message: '另一个浏览器或 Chrome 用户正在用桌面宠物', petLive: 'elsewhere'})});
    manage.nudge();
    await vi.waitFor(() => expect(manage.connected).toBe(true));
    await vi.waitFor(() => expect(link.view().petLive).toBe('off'));
    expect(await remote.showPet()).toEqual({ok: false, message: '另一个浏览器或 Chrome 用户正在用桌面宠物', petLive: 'elsewhere'});
    await manage.close();
    // Before 0.6.23: no petLive told, not asked.
    const old = extension(link.port, {state: async () => ({pet: 'shown', account: {state: 'none', name: null}, versions: {extension: '0.6.22', pet: null}})});
    old.manage.nudge();
    await vi.waitFor(() => expect(link.view()).toMatchObject({pet: 'shown', petLive: null, versions: {extension: '0.6.22'}}));
    expect(await remote.showPet()).toEqual({ok: false, message: '请先更新 AmphionLive'});
    expect(old.asked).toEqual([]);
  });
});

describe('what is told and what is accepted', () => {
  it('tells the pet, the login and the versions from what the extension keeps', () => {
    expect(stateOf({desktopPet: true, account: '王一鸣', accountExpired: false}, 'on', {extension: '0.6.20', pet: '0.6.20'})).toEqual({pet: 'shown', petLive: 'on', account: {state: 'ok', name: '王一鸣'}, versions: {extension: '0.6.20', pet: '0.6.20'}});
    // The switch on is not a pet on the desktop: what there really is goes with it.
    for (const live of ['starting', 'elsewhere', 'gone'] as const) expect(stateOf({desktopPet: true, account: '', accountExpired: false}, live, {extension: '0.6.23', pet: null})).toMatchObject({pet: 'shown', petLive: live});
    expect(stateOf({desktopPet: false, account: '', accountExpired: false}, 'gone', {extension: '0.6.23', pet: null})).toMatchObject({pet: 'hidden', petLive: 'off'});
    expect(stateOf({desktopPet: true, account: '', accountExpired: false}, 'missing', {extension: '0.6.20', pet: null})).toMatchObject({pet: 'missing', account: {state: 'none', name: null}});
    expect(stateOf({desktopPet: false, account: '王一鸣', accountExpired: true}, 'off', {extension: '0.6.20', pet: null}).account).toEqual({state: 'expired', name: '王一鸣'});
  });

  it('accepts only the two operations, and states of the documented shape', () => {
    expect(parseBrowserSettings({type: 'browser.settings', id: 'm1', op: 'pet', show: false})).toEqual({type: 'browser.settings', id: 'm1', op: 'pet', show: false});
    expect(parseBrowserSettings({type: 'browser.settings', id: 'm1', op: 'login', extra: 1})).toEqual({type: 'browser.settings', id: 'm1', op: 'login'});
    expect(parseBrowserSettings({type: 'browser.settings', id: 'm1', op: 'showPet'})).toEqual({type: 'browser.settings', id: 'm1', op: 'showPet'});
    for (const bad of [{op: 'settings', key: 'allSites', value: true}, {op: 'pet', show: 'yes'}, {op: 'pet'}, {op: 'logout'}]) expect(parseBrowserSettings({type: 'browser.settings', id: 'm1', ...bad})).toBeUndefined();
    const good = {type: 'browser.state', pet: 'shown', account: {state: 'ok', name: '王一鸣'}, versions: {extension: '0.6.20', pet: null}};
    expect(parseBrowserState(good)).toEqual(good);
    expect(parseBrowserState({...good, versions: {extension: 'latest', pet: null}})).toBeUndefined();
    expect(parseBrowserState({...good, account: {state: 'gone', name: null}})).toBeUndefined();
  });
});
