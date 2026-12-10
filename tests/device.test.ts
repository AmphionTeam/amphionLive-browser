// xiaoan-device/1: the open device protocol, host and client together, without a model or network.
import {mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs';
import {PassThrough} from 'node:stream';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {WebSocket} from 'ws';
// @ts-ignore plain modules
import * as device from '../packages/device/src/index.mjs';
// @ts-ignore
import {DeviceStore, createService} from '../packages/device/src/service.mjs';
// @ts-ignore
import {ScriptBrain} from '../packages/device/src/brains/script.mjs';

const {DeviceHost, connectDevice, manifestProblems, memoryPair, pipeTransport, webSocketTransport, runConformance, resample} = device as any;
const lamp = {name: 'lamp_set', description: '打开或关闭台灯', risk: 'write', inputSchema: {type: 'object', properties: {on: {type: 'boolean'}}}};
const manifest = (modules: object, id = 'robot-one') => ({schema: 'xiaoan-device/1', id, name: '机器人', modules});
const full = {audio: {up: {codecs: ['pcm16']}, down: {codecs: ['pcm16'], rate: 16000}, aec: false}, state: {captions: true}, express: {faces: ['happy'], gestures: ['nod']}, sensors: {events: ['tap']}, confirm: {}, tools: {items: [lamp]}};
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const fn of cleanups.splice(0)) await fn(); });

async function joined(modules: object, options: any = {}, hostOptions: any = {}) {
  let session: any;
  const brain = new ScriptBrain();
  const host = new DeviceHost({createBrain: () => brain, ...hostOptions});
  for (const m of options.use ?? []) host.use(m);
  host.onSession = (s: any) => (session = s);
  const [a, b] = memoryPair();
  host.accept(a);
  const d = await connectDevice({manifest: manifest(modules), transport: b, ...options});
  return {host, d, brain, session: session as any};
}

describe('device protocol', () => {
  it('says what is wrong with a manifest', () => {
    expect(manifestProblems(manifest(full))).toEqual([]);
    expect(manifestProblems({schema: 'x', id: 'A', modules: {Bad: {}, tools: {items: [{name: 'Lamp'}, {...lamp, risk: 'danger'}]}}}).length).toBeGreaterThanOrEqual(5);
  });

  it('agrees to what both have, leaves out the rest, and takes new modules', async () => {
    const seen: unknown[] = [];
    const {d, session} = await joined(
      {...full, 'x-acme.dance': {songs: 2}, hologram: {}},
      {use: [{id: 'x-acme.dance', offer: (c: any) => ({songs: c.songs}), attach: (s: any) => s.peer.on('x-acme.dance/done', (p: unknown) => seen.push(p))}]}
    );
    expect(Object.keys(d.agreed.modules).sort()).toEqual([...Object.keys(full), 'x-acme.dance'].sort());
    expect(d.agreed.ignored).toEqual({hologram: '服务端没有这个模块'});
    d.peer.notify('x-acme.dance/done', {song: 1});
    await tick();
    expect(seen).toEqual([{song: 1}]);
    expect(session.device.id).toBe('robot-one');
  });

  it('talks: states, captions, expressions and sound, half duplex without echo cancellation', async () => {
    const states: string[] = [], captions: string[] = [], played: string[] = [];
    let sound = 0;
    const {d, brain} = await joined(full, {onState: (s: string) => states.push(s), onCaption: (c: any) => captions.push(c.text), onExpress: (e: any) => played.push(e.name), onAudio: (b: Buffer) => (sound += b.length)});
    d.audio(Buffer.alloc(2560));
    await tick();
    expect(brain.heard).toBe(0); // not awake: nothing is heard
    await d.wake();
    d.audio(Buffer.alloc(2560));
    await tick();
    expect(brain.heard).toBe(2560);
    await d.say('你好');
    await tick(60);
    d.audio(Buffer.alloc(2560)); // while it speaks
    await tick(10);
    expect(brain.heard).toBe(2560);
    await tick(250);
    expect(states).toEqual(['starting', 'listening', 'thinking', 'speaking', 'listening']);
    expect(captions).toEqual(['你好', '收到：你好']);
    expect(played).toEqual(['happy', 'nod']);
    expect(sound).toBe((5 * 80 * 16 * 2)); // 48 kHz brought to the device's 16 kHz
  });

  it('stops at once, and a tap wakes it', async () => {
    let cleared = 0;
    const states: string[] = [];
    const {d} = await joined(full, {onClear: () => cleared++, onState: (s: string) => states.push(s)});
    d.sensor('tap', 1);
    await tick();
    expect(states.at(-1)).toBe('listening');
    await d.say('说点长的');
    await d.stop();
    await tick(80);
    expect(cleared).toBe(1);
    expect(states.at(-1)).toBe('off');
  });

  it("asks the user before a device's writing tool, and takes silence or no confirm module as no", async () => {
    const calls: unknown[] = [];
    const tools = {lamp_set: (a: unknown) => (calls.push(a), '好了')};
    const yes = await joined(full, {tools, onConfirm: () => true});
    expect((await yes.session.callTool('lamp_set', {on: true})).content[0].text).toBe('好了');
    const no = await joined(full, {tools, onConfirm: () => false});
    expect((await no.session.callTool('lamp_set', {on: true})).isError).toBe(true);
    const {confirm: _c, ...without} = full;
    expect((await (await joined(without, {tools})).session.callTool('lamp_set', {})).isError).toBe(true);
    const silent = await joined(full, {tools, onConfirm: () => new Promise(() => undefined)}, {confirmMs: 30});
    expect((await silent.session.callTool('lamp_set', {})).isError).toBe(true);
    expect(calls).toEqual([{on: true}]);
    await expect(yes.session.callTool('other')).rejects.toThrow('没有工具');
  });

  it('ignores unknown notifications, refuses unknown requests, and wants initialize first', async () => {
    const host = new DeviceHost({createBrain: () => new ScriptBrain(), helloMs: 40});
    const [a, b] = memoryPair();
    const peer = new (device as any).Peer(b);
    host.accept(a);
    await expect(peer.request('session/wake')).rejects.toThrow('initialize');
    await expect(peer.request('nope/nope')).rejects.toMatchObject({code: -32601});
    let closed = false;
    peer.onClose = () => (closed = true);
    await tick(80);
    expect(closed).toBe(true);
  });

  it('runs over a pipe as Chrome native messaging frames it, sound included', async () => {
    const up = new PassThrough(), down = new PassThrough();
    const brain = new ScriptBrain();
    new DeviceHost({createBrain: () => brain}).accept(pipeTransport(up, down));
    const d = await connectDevice({manifest: manifest(full), transport: pipeTransport(down, up)});
    await d.wake();
    d.audio(Buffer.alloc(640));
    await tick();
    expect(brain.heard).toBe(640);
  });

  it('reports the level a device reaches', async () => {
    const all = await joined(full, {onConfirm: () => true, tools: {lamp_set: () => 'ok'}});
    expect((await runConformance(all.session)).level).toBe('L3');
    const pet = await joined({state: {}, express: {faces: ['happy']}}, {});
    const r = await runConformance(pet.session);
    expect(r.level).toBe('base'); // no sound: not L0, yet a proper device
    expect(r.results.find((x: any) => x.level === 'L1' && !x.ok)).toBeUndefined();
  });

  it('gives a tool only arguments as it declared them', async () => {
    const calls: unknown[] = [];
    const items = [{...lamp, inputSchema: {type: 'object', properties: {on: {type: 'boolean'}, level: {type: 'integer', minimum: 0, maximum: 10}}, required: ['on']}}];
    const {session} = await joined({...full, tools: {items}}, {onConfirm: () => true, tools: {lamp_set: (a: unknown) => (calls.push(a), 'ok')}});
    await session.callTool('lamp_set', {on: 'false', level: '3', extra: 1});
    expect(calls).toEqual([{on: false, level: 3}]);
    for (const bad of [{}, {on: 'maybe'}, {on: true, level: 99}]) expect((await session.callTool('lamp_set', bad)).isError).toBe(true);
    expect(calls.length).toBe(1);
  });

  it('keeps showing the question while the model talks', async () => {
    const states: string[] = [];
    let answer!: (v: boolean) => void;
    const {d, brain, session} = await joined(full, {onState: (s: string) => states.push(s), onConfirm: () => new Promise(r => (answer = r)), tools: {lamp_set: () => 'ok'}});
    await d.wake();
    const asked = session.callTool('lamp_set', {on: true});
    await tick();
    brain.emit('state', 'speaking');
    brain.emit('state', 'listening');
    await tick();
    expect(states.at(-1)).toBe('confirm');
    answer(true);
    await asked;
    await tick();
    expect(states.at(-1)).toBe('listening');
  });

  it('takes a question away that was answered elsewhere, or too late', async () => {
    const gone: string[] = [], asked: string[] = [];
    const options = {onConfirm: (q: any) => (asked.push(q.id), new Promise(() => undefined)), onConfirmCancel: (id: string) => gone.push(id)};
    const {brain, session} = await joined(full, options, {confirmMs: 60});
    const answers: unknown[] = [];
    brain.emit('confirm', {id: 'c-1', title: '?', done: (v: unknown) => answers.push(v)});
    await tick(5);
    brain.emit('confirm-cancel', {id: 'c-1'});
    await tick(5);
    expect([asked, gone, answers]).toEqual([['c-1'], ['c-1'], [undefined]]);
    expect(await session.confirm({title: 'late'})).toBe(false);
    await tick(5);
    expect(gone.length).toBe(2);
  });

  it('a conversation that began elsewhere is followed, and a tap resumes one on standby', async () => {
    const states: string[] = [];
    const {d, brain} = await joined(full, {onState: (s: string) => states.push(s)});
    let resumed = 0;
    (brain as any).resume = () => resumed++;
    brain.emit('awake');
    brain.emit('state', 'standby');
    d.sensor('tap', 1);
    await tick();
    expect([resumed, states]).toEqual([1, ['standby']]);
    brain.emit('end', {state: 'error'});
    await tick();
    expect(states.at(-1)).toBe('error');
  });

  it('averages sound down by whole steps', () => {
    const b = Buffer.alloc(12);
    [3, 6, 9, 30, 60, 90].forEach((v, i) => b.writeInt16LE(v, i * 2));
    const out = resample(b, 48000, 16000);
    expect([out.readInt16LE(0), out.readInt16LE(2)]).toEqual([6, 60]);
  });
});

describe('device service', () => {
  async function service() {
    const dir = mkdtempSync(join(tmpdir(), 'xiaoan-device-'));
    const path = join(dir, 'devices.json');
    const host = new DeviceHost({createBrain: () => new ScriptBrain()});
    const s = createService({host, store: new DeviceStore(path)});
    const port = await s.listen();
    cleanups.push(async () => { await s.close(); rmSync(dir, {recursive: true}); });
    const pair = (code: string, m = manifest(full)) => fetch(`http://127.0.0.1:${port}/pair`, {method: 'POST', body: JSON.stringify({code, manifest: m})});
    const open = (token: string, headers: object = {}) => new Promise<any>((ok, no) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/device`, ['xiaoan-device.v1'], {headers: {Authorization: `Bearer ${token}`, ...headers}});
      ws.once('open', () => ok(ws)); ws.once('error', no);
    });
    return {s, port, path, pair, open, host};
  }

  it('describes itself, pairs once, and keeps only a hash', async () => {
    const {s, port, path, pair, open} = await service();
    const about = await (await fetch(`http://127.0.0.1:${port}/.well-known/xiaoan-device.json`)).json() as any;
    expect(about).toMatchObject({schema: 'xiaoan-device/1', subprotocol: 'xiaoan-device.v1'});
    const code = s.newCode();
    expect((await pair('AAAA-BBBB-CCCC')).status).toBe(403);
    expect((await pair(code, {...manifest(full), name: ''})).status).toBe(400); // and the code is not spent
    const {token} = await (await pair(code.toLowerCase())).json() as any;
    expect((await pair(code)).status).toBe(403);
    expect((await pair(s.newCode())).status).toBe(409);
    expect(readFileSync(path, 'utf8')).not.toContain(token);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const d = await connectDevice({manifest: manifest(full), transport: webSocketTransport(await open(token))});
    expect((await d.wake()).state).toBe('listening');
    await expect(open(token, {Origin: 'https://evil.example'})).rejects.toThrow('403');
    await expect(open('xd_' + 'a'.repeat(43))).rejects.toThrow('401');
    await expect(connectDevice({manifest: manifest(full, 'someone-else'), transport: webSocketTransport(await open(token))})).rejects.toThrow('令牌');
    s.revoke('robot-one');
    await expect(open(token)).rejects.toThrow('401');
  });

  it('limits guessing', async () => {
    const {pair} = await service();
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await pair('AAAABBBBCCCC')).status);
    expect(codes.slice(0, 10).every(c => c === 403)).toBe(true);
    expect(codes.at(-1)).toBe(429);
  });
});
