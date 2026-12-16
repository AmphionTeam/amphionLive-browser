/**
 * The side devices connect to. It knows modules (what a device can do) and a brain (what hears,
 * answers and does the work) only by their interfaces; both are given to it.
 *
 * A brain: {on(event, fn), start(session), stop(), audioIn(buf), text(words), cancel()} with events
 * state, caption, audio, interrupt, express {kind, name}, tool {name, args, done}, confirm {id?, title, detail, done},
 * confirm-cancel {id} (answered elsewhere), awake (the conversation began elsewhere), end {state?}.
 * resume() is optional: a tap on standby calls it instead of ending the conversation.
 */
import {ERR, Peer, RpcError, SCHEMA, manifestProblems} from './protocol.mjs';
import {STANDARD_MODULES} from './modules.mjs';

class Session {
  awake = false;
  speaking = false;
  state = 'off';
  tools = [];
  #listeners = new Map();
  constructor(peer, device, brain, confirmMs) {
    Object.assign(this, {peer, device, brain, confirmMs});
  }
  on(event, fn) { (this.#listeners.get(event) ?? this.#listeners.set(event, []).get(event)).push(fn); }
  emit(event, value) { for (const fn of this.#listeners.get(event) ?? []) fn(value); }
  onState(fn) { this.on('state', fn); }
  setState(state) {
    if (state === this.state) return;
    this.state = state;
    this.speaking = state === 'speaking';
    this.emit('state', state);
  }
  express() { return false; }
  async callTool(name) { throw new RpcError(ERR.notNegotiated, `设备没有工具 ${name}`); }
  #asked = 0;
  #asking = new Map();
  get asking() { return this.#asking.size > 0; }
  /** true or false as answered; undefined when nobody will answer (cancelled, or the device is gone). */
  async confirm(q) {
    if (!this.askDevice) return false;
    const id = q.id ?? `q${++this.#asked}`;
    const cancelled = new Promise(resolve => this.#asking.set(id, resolve));
    this.setState('confirm');
    try {
      return await Promise.race([this.askDevice({...q, id}), cancelled]);
    } finally {
      this.#asking.delete(id);
      if (this.awake && !this.asking) this.setState(this.brainState ?? 'listening');
    }
  }
  /** The question was answered elsewhere: the device takes it away. */
  cancelConfirm(id) {
    const cancel = this.#asking.get(id);
    if (!cancel) return;
    this.#asking.delete(id);
    this.peer.notify('confirm/cancel', {id});
    // After the module's own answer, when that is what led here.
    setTimeout(() => cancel(undefined), 0);
  }
  async wake() {
    if (this.awake) return;
    this.awake = true;
    this.setState('starting');
    try {
      await this.brain.start(this);
    } catch (error) {
      this.awake = false;
      this.setState('error');
      throw new RpcError(ERR.refused, error.message);
    }
    if (this.awake && this.state === 'starting') this.setState('listening');
  }
  sleep(state = 'off') {
    if (!this.awake) return;
    this.awake = false;
    this.brain.stop();
    this.setState(state);
  }
  toggle() { if (this.awake && this.state === 'standby' && this.brain.resume) this.brain.resume(); else if (this.awake) this.sleep(); else void this.wake().catch(() => undefined); }
}

export class DeviceHost {
  #modules = new Map();
  sessions = new Set();
  /** createBrain(device) → a brain per device; info: what the host says about itself. */
  constructor({createBrain, modules = STANDARD_MODULES, info = {name: 'AmphionLive', version: '1'}, maxDevices = 16, confirmMs = 120_000, helloMs = 5000, log = () => {}}) {
    Object.assign(this, {createBrain, info, maxDevices, confirmMs, helloMs, log});
    for (const module of modules) this.use(module);
  }
  use(module) {
    if (!module?.id || typeof module.offer !== 'function') throw new Error('模块要有 id 和 offer');
    this.#modules.set(module.id, module);
    return this;
  }
  /** What a device is offered before it says what it has (GET /.well-known/xiaoan-device.json). */
  describe(extra = {}) { return {schema: SCHEMA, host: this.info, modules: [...this.#modules.keys()], ...extra}; }

  accept(transport, {identity} = {}) {
    const peer = new Peer(transport, {log: this.log});
    let session;
    const late = setTimeout(() => peer.close('initialize first'), this.helloMs);
    peer.onClose = () => {
      clearTimeout(late);
      if (!session) return;
      session.sleep();
      this.sessions.delete(session);
      session.emit('end');
    };
    peer.method('initialize', params => {
      if (session) throw new RpcError(ERR.request, '已经初始化过');
      const problems = manifestProblems(params.manifest);
      if (problems.length) throw new RpcError(ERR.params, '接入清单不合规', {problems});
      if (identity && identity !== params.manifest.id) throw new RpcError(ERR.refused, '令牌不属于这台设备');
      if (this.sessions.size >= this.maxDevices) throw new RpcError(ERR.refused, '接入的设备太多，请稍后再试');
      clearTimeout(late);
      const brain = this.createBrain(params.manifest);
      session = new Session(peer, params.manifest, brain, this.confirmMs);
      const agreed = {}, left = {};
      for (const [name, config] of Object.entries(params.manifest.modules)) {
        const module = this.#modules.get(name);
        const offer = module?.offer(config);
        if (offer) { agreed[name] = offer; module.attach?.(session, offer); }
        else left[name] = module ? '配置用不上' : '服务端没有这个模块';
      }
      brain.on('state', s => {
        if (!session.awake) return;
        session.brainState = s;
        // The question stays on show until it is answered, though the model may be talking.
        if (session.asking) session.speaking = s === 'speaking';
        else session.setState(s);
      });
      brain.on('express', e => session.express(e.kind, e.name, e.intensity));
      brain.on('tool', async ({name, args, done}) => done(await session.callTool(name, args).catch(e => ({isError: true, content: [{type: 'text', text: e.message}]}))));
      brain.on('confirm', async ({done, ...q}) => done(await session.confirm(q)));
      brain.on('confirm-cancel', ({id}) => session.cancelConfirm(id));
      brain.on('awake', () => (session.awake = true));
      brain.on('end', e => session.sleep(e?.state));
      session.agreedModules = agreed;
      this.sessions.add(session);
      this.onSession?.(session);
      return {schema: SCHEMA, host: this.info, modules: agreed, ignored: left};
    });
    const ready = () => { if (!session) throw new RpcError(ERR.request, '请先 initialize'); return session; };
    peer.method('ping', () => ({}));
    peer.method('session/wake', async () => { await ready().wake(); return {state: session.state}; });
    peer.method('session/sleep', () => { ready().sleep(); return {}; });
    // The one request that always works: silence, stillness, nothing more done.
    peer.method('session/stop', () => { const s = ready(); s.brain.cancel?.(); s.peer.notify('audio/clear'); s.sleep(); return {}; });
    peer.method('session/text', p => { if (typeof p.text !== 'string' || !p.text.trim()) throw new RpcError(ERR.params, 'text 必填'); const s = ready(); if (!s.awake) throw new RpcError(ERR.refused, '请先唤醒'); s.brain.text?.(p.text.slice(0, 2000)); return {}; });
    return peer;
  }
}
