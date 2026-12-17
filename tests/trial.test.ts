// The trial link (customers try AmphionLive with a link: no DSH, no company account) and the default avatar.
import {afterEach, describe, expect, it, vi} from 'vitest';
import {DISTRIBUTION} from '@littlea/kit';
import {isTrialPage, pastedService, trialService} from '../packages/extension/src/shared/trial.js';

// This build's download site and service (distribution.ts); a build with none has no trial links.
const SITE = DISTRIBUTION.site;
const GW = DISTRIBUTION.gateway ? new URL(DISTRIBUTION.gateway).host : '';

const CODE = 'AbCdEfGhIjKlMnOpQrStUvWx';

describe.skipIf(!SITE)('trial link', () => {
  it('stands for the service on our own host', () => {
    expect(trialService(`${SITE}try.html#c=${CODE}`)).toBe(`https://${GW}/xiaoan#${CODE}`);
    expect(trialService(` ${SITE}try.html?x=1#c=${CODE}&s=${GW} `)).toBe(`https://${GW}/xiaoan#${CODE}`);
  });

  it('refuses other services, other pages and short codes', () => {
    // Someone else's server would get the user's voice.
    expect(trialService(`${SITE}try.html#c=${CODE}&s=evil.example`)).toBeUndefined();
    expect(trialService(`https://evil.example/xiaoan/try.html#c=${CODE}`)).toBeUndefined();
    expect(trialService(`${SITE.replace('https:', 'http:')}try.html#c=${CODE}`)).toBeUndefined();
    expect(trialService(`${SITE}index.html#c=${CODE}`)).toBeUndefined();
    expect(trialService(`${SITE}try.html#c=short`)).toBeUndefined();
    expect(trialService(`${SITE}try.html`)).toBeUndefined();
    expect(trialService(undefined)).toBeUndefined();
  });

  it('knows the trial page by address only', () => {
    expect(isTrialPage(`${SITE}try.html`)).toBe(true);
    expect(isTrialPage(`${SITE}try.html#c=1`)).toBe(true);
    expect(isTrialPage(`${SITE}`)).toBe(false);
    expect(isTrialPage('not a url')).toBe(false);
  });

  it('takes a pasted trial link or connection link, nothing else', () => {
    expect(pastedService(`${SITE}try.html#c=${CODE}`)).toBe(`https://${GW}/xiaoan#${CODE}`);
    expect(pastedService(`https://other.example/xiaoan#${CODE}`)).toBe(`https://other.example/xiaoan#${CODE}`);
    expect(pastedService('hello')).toBeUndefined();
  });
});

describe('default avatar', () => {
  const store: Record<string, unknown> = {};
  vi.stubGlobal('chrome', {storage: {local: {get: async (key: string) => ({[key]: store[key]}), set: async (items: Record<string, unknown>) => Object.assign(store, items)}}});
  afterEach(() => delete store.settings);

  it('is this build\'s (鲸鱼娘 in the company\'s), also for those who never picked one before', async () => {
    const {loadSettings} = await import('../packages/extension/src/shared/settings.js');
    expect((await loadSettings()).avatar).toBe(DISTRIBUTION.avatar);
    store.settings = {avatar: 'pet', onboarded: true};
    expect((await loadSettings()).avatar).toBe(DISTRIBUTION.avatar);
  });

  it('defaults to direct page access and respects a saved opt-out on upgrade', async () => {
    const {loadSettings, siteAllowed} = await import('../packages/extension/src/shared/settings.js');
    const settings = await loadSettings();
    expect(settings.allSites).toBe(DISTRIBUTION.allSites);
    expect(siteAllowed(settings, 'https://example.com')).toBe(true);
    expect(settings.legacyAllSites).toBe(false);
    store.settings = {allSites: true, onboarded: true};
    expect((await loadSettings()).legacyAllSites).toBe(true);
    store.settings = {allSites: false, onboarded: true};
    expect(siteAllowed(await loadSettings(), 'https://example.com')).toBe(false);
  });

  it('keeps 「不使用执行端」 of custom slots, and fills in only what is not there', async () => {
    const {loadSettings} = await import('../packages/extension/src/shared/settings.js');
    expect((await loadSettings()).custom.executor).toEqual({id: 'local-dsh', config: {}});
    const voice = {id: 'livecode-realtime', config: {modelUrl: 'ws://127.0.0.1:8765'}};
    store.settings = {preset: 'custom', custom: {recognizer: voice, understander: voice, speaker: voice}};
    const {custom} = await loadSettings();
    expect(custom).toEqual({recognizer: voice, understander: voice, speaker: voice});
    store.settings = {preset: 'custom', custom: {understander: voice}};
    const {DEFAULT_SETTINGS} = await import('../packages/extension/src/shared/settings.js');
    expect((await loadSettings()).custom).toEqual({recognizer: DEFAULT_SETTINGS.custom.recognizer, understander: voice, speaker: DEFAULT_SETTINGS.custom.speaker});
  });

  it('stays what the user picked', async () => {
    const {loadSettings, saveSettings} = await import('../packages/extension/src/shared/settings.js');
    store.settings = {avatar: 'pet', avatarPicked: true};
    expect((await loadSettings()).avatar).toBe('pet');
    store.settings = {avatar: 'robot'};
    expect((await loadSettings()).avatar).toBe('robot');
    // A later save of something else keeps a picked 'pet'.
    store.settings = {avatar: 'pet', avatarPicked: true};
    await saveSettings({followTab: false});
    expect((await loadSettings()).avatar).toBe('pet');
  });
});

describe('invite', () => {
  it.skipIf(!SITE || !GW)('takes AmphionLive\'s own invite link and the trial page\'s, nothing else', async () => {
    const {inviteCode} = await import('../packages/extension/src/shared/trial.js');
    expect(inviteCode(`https://${GW}/#invite=LC-ABCD-1234`)).toBe('LC-ABCD-1234');
    expect(inviteCode(`${SITE}try.html#i=LC-ABCD-1234`)).toBe('LC-ABCD-1234');
    expect(inviteCode('https://evil.example/#invite=LC-ABCD-1234')).toBeUndefined();
    expect(inviteCode(`http://${GW}/#invite=LC-ABCD-1234`)).toBeUndefined();
    expect(inviteCode(`https://${GW}/#invite=a b`)).toBeUndefined();
    expect(inviteCode('LC-ABCD-1234')).toBeUndefined();
  });

  it.skipIf(!GW)('redeems for an account of the person\'s own, and says what went wrong in words', async () => {
    const {redeemInvite} = await import('../packages/extension/src/shared/account.js');
    const sent: unknown[] = [];
    const answer = (status: number, body: object) => vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(body), {status});
    });
    answer(200, {access_token: 'a', refresh_token: 'r', expires_in: 900, user: {display_name: '张三'}});
    expect((await redeemInvite('LC-1', ' 张三 ')).user?.display_name).toBe('张三');
    expect(sent[0]).toMatchObject({code: 'LC-1', display_name: '张三', client: 'app'});
    answer(400, {error: 'invalid_invite'});
    await expect(redeemInvite('LC-1', '张三')).rejects.toThrow('无效、已过期或已经用完');
    answer(403, {error: 'invite_disabled'});
    await expect(redeemInvite('LC-1', '张三')).rejects.toThrow('不开放邀请注册');
    answer(429, {});
    await expect(redeemInvite('LC-1', '张三')).rejects.toThrow('太频繁');
  });
});

describe('newer version', () => {
  it('compares dotted versions as numbers', async () => {
    const {newerThan} = await import('../packages/extension/src/shared/version.js');
    expect(newerThan('0.6.10', '0.6.9')).toBe(true);
    expect(newerThan('0.6.7', '0.6.7')).toBe(false);
    expect(newerThan('0.6.6', '0.6.7')).toBe(false);
    expect(newerThan('0.7', '0.6.9')).toBe(true);
    expect(newerThan('0.6.7.1', '0.6.7')).toBe(true);
  });
});

describe('sites', () => {
  it('with every site allowed (the company build\'s default), lets AmphionLive operate all but the ones turned off', async () => {
    const {DEFAULT_SETTINGS, allowSite, siteAllowed} = await import('../packages/extension/src/shared/settings.js');
    const a = 'https://a.example', b = 'https://b.example';
    const all = {...DEFAULT_SETTINGS, allSites: true};
    expect(siteAllowed(all, a)).toBe(true);
    const off = {...all, ...allowSite(all, a, false)};
    expect([siteAllowed(off, a), siteAllowed(off, b)]).toEqual([false, true]);
    const on = {...off, ...allowSite(off, a, true)};
    expect(siteAllowed(on, a)).toBe(true);
    // Asking site by site, as before: only the allowed ones.
    const ask = {...on, allSites: false};
    expect([siteAllowed(ask, a), siteAllowed(ask, b)]).toEqual([true, false]);
  });
});

describe('a build of full duplex only (the open edition)', () => {
  it.skipIf(!DISTRIBUTION.duplexOnly)('never falls to three-stage, says what is needed, and offers no other voice', async () => {
    const {planVoice} = await import('@littlea/kit');
    const none = planVoice(false, undefined, {});
    expect(none.duplex).toBe(true);
    expect(none.missing).toMatch(/才能对话/);
    const own = planVoice(false, undefined, {'livecode-realtime': {modelUrl: 'ws://127.0.0.1:8765'}});
    expect([own.duplex, own.missing, own.slots.recognizer.id]).toEqual([true, undefined, 'livecode-realtime']);
    vi.stubGlobal('chrome', {storage: {local: {get: async () => ({}), set: async () => undefined}}});
    const {catalog} = await import('../packages/extension/src/shared/catalog.js');
    const cat = catalog();
    expect(['webspeech', 'fourhz', 'openai-compatible', 'system', 'amphion-tts'].map(id => cat.get('recognizer', id) ?? cat.get('understander', id) ?? cat.get('speaker', id))).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(cat.get('executor', 'site-dsh')).toBeDefined();
  });
});
