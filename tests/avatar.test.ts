// Avatars: the ones that come with AmphionLive, and the xiaoan-avatar/1 packs anyone can make.
// @vitest-environment jsdom
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {BUILTIN_AVATARS, createAvatar, dressFor, packImage, readAvatarPack, useWhalePack, type AvatarPack} from '@littlea/kit';
import whaleJson from '../packages/kit/assets/whale.json';

const img = (n: string) => `data:image/png;base64,${Buffer.from(n).toString('base64')}`;
const pack = (extra: object = {}) => JSON.stringify({schema: 'xiaoan-avatar/1', id: 'my-cat', name: '小猫', states: {off: img('off'), listening: img('listen')}, ...extra});
const read = (source: string) => readAvatarPack(source) as {pack: AvatarPack; problems: string[]};

describe('avatars', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('draws each built-in one, and two on one page do not share ids', () => {
    const ids: string[] = [];
    for (const {kind} of [...BUILTIN_AVATARS, ...BUILTIN_AVATARS]) {
      const a = createAvatar(kind, document);
      a.update({phase: 'speaking', badge: 'warn'});
      expect(a.element.dataset).toMatchObject({phase: 'speaking', badge: 'warn'});
      ids.push(...[...a.element.querySelectorAll('[id]')].map(e => e.id));
    }
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('reads a pack, keeps only what is declared, and falls back to the nearest state', () => {
    const p = read(pack({onload: 'alert(1)', states: {off: img('off'), listening: img('listen'), 'x-new': 'whatever'}, actions: [{name: 'sleep', image: img('b'), afterSeconds: 60}, {name: 'yawn', image: img('a'), afterSeconds: 30}]})).pack;
    expect(Object.keys(p).sort()).toEqual(['actions', 'id', 'name', 'schema', 'states']);
    expect(Object.keys(p.states)).toEqual(['off', 'listening']);
    expect(p.actions!.map(a => a.name)).toEqual(['yawn', 'sleep']);
    expect(packImage(p, 'working')).toBe(img('listen'));
    expect(packImage(p, 'error')).toBe(img('off'));
  });

  it('refuses what is not a picture, not a pack, or too large', () => {
    for (const bad of ['nope', '[]', pack({schema: 'x'}), pack({id: 'A b'}), pack({name: ''}), pack({size: 900}), pack({states: {}}),
      pack({states: {off: 'https://example.com/a.png'}}), pack({states: {off: 'data:text/html;base64,AAAA'}}), pack({states: {off: 'data:image/png;base64,AA"onerror=x'}}),
      pack({actions: [{name: 'x', image: img('a'), afterSeconds: 1}]}), 'x'.repeat(3 * 1024 * 1024 + 1)])
      expect(read(bad).problems?.length, bad.slice(0, 60)).toBeGreaterThan(0);
  });

  it('plays its actions when nobody talks, and wakes at once', () => {
    const p = read(pack({actions: [{name: 'yawn', image: img('a'), afterSeconds: 30}, {name: 'sleep', image: img('b'), afterSeconds: 60}]})).pack;
    const a = createAvatar(p, document);
    const src = () => a.element.querySelector('img')!.src;
    vi.advanceTimersByTime(30_000);
    expect(src()).toBe(img('a'));
    vi.advanceTimersByTime(30_000);
    expect(src()).toBe(img('b'));
    a.update({phase: 'listening'});
    expect(src()).toBe(img('listen'));
    vi.advanceTimersByTime(120_000);
    expect(src()).toBe(img('listen'));
  });

  it('keeps a pack file from bringing the built-in extras', () => {
    const p = read(pack({menu: [{id: 'eat', label: '吃', image: img('e')}], carried: img('c'), days: [{on: ['12-25'], image: img('x')}]})).pack;
    expect(Object.keys(p).sort()).toEqual(['id', 'name', 'schema', 'states']);
  });

  // Builds without her pictures (open source) have `null` there and show the drawn stand-in.
  it.skipIf(!whaleJson)('shows 鲸鱼娘 from her pictures once handed over: menu, carried, the day\'s dress', () => {
    const whale = whaleJson as AvatarPack;
    // Every state and extra is a WebP picture; the file is small enough for every page.
    expect(Object.keys(whale.states).sort()).toEqual(['confirm', 'error', 'listening', 'off', 'speaking', 'standby', 'starting', 'thinking', 'working']);
    expect(whale.menu!.map(m => m.id)).toEqual(['sleep', 'eat', 'fish', 'stretch', 'wave']);
    for (const image of [...Object.values(whale.states), ...whale.menu!.map(m => m.image), whale.carried!, ...whale.days!.map(d => d.image)]) expect(image).toMatch(/^data:image\/webp;base64,/);
    expect(JSON.stringify(whale).length).toBeLessThan(400 * 1024);
    vi.setSystemTime(new Date('2026-12-03T10:00:00'));
    useWhalePack(whale);
    const a = createAvatar('whale', document);
    const src = () => a.element.querySelector('img')!.getAttribute('src');
    expect(src()).toBe(whale.states.off);
    a.update({phase: 'working'});
    expect(src()).toBe(whale.states.working);
    a.play!('eat'); // not while busy
    expect(src()).toBe(whale.states.working);
    a.update({phase: 'off'});
    a.play!('eat');
    expect(src()).toBe(whale.menu![1]!.image);
    a.carry!(true);
    expect(src()).toBe(whale.carried);
    a.carry!(false);
    vi.advanceTimersByTime(10_000); // an action other than sleep ends by itself
    expect(src()).toBe(whale.states.off);
    a.update({phase: 'listening'});
    a.update({phase: 'off'});
    vi.advanceTimersByTime(46_000); // quiet: a cup of coffee
    expect(src()).toBe(whale.actions![0]!.image);
    expect(dressFor(whale, new Date('2026-12-25T09:00:00'))).toBe(whale.days![0]!.image);
    expect(dressFor(whale, new Date('2027-02-06T09:00:00'))).toBe(whale.days!.find(d => d.on.includes('2027-02-06'))!.image);
    expect(dressFor(whale, new Date('2026-12-03T09:00:00'))).toBeUndefined();
    a.destroy();
  });
});
