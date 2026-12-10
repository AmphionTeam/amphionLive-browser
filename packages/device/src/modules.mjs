/**
 * What a device can do comes in modules. Each is a plain object the host is given; a new one is
 * added with `host.use(module)`, without touching the rest:
 *
 *   {id, offer(config) → agreed config, or undefined to leave it out, attach(session, config)}
 *
 * The device declares its side in the manifest, the host answers with what it agreed to, and only
 * agreed modules are used. A vendor's own are called x-vendor.name.
 */
import {ERR, RpcError, STATES} from './protocol.mjs';

const list = (value, allowed) => (Array.isArray(value) ? value.filter(v => allowed.includes(v)) : []);
const strings = (value, max = 64) => (Array.isArray(value) ? value.filter(v => typeof v === 'string' && /^[a-z][a-z0-9_.-]{0,39}$/.test(v)).slice(0, max) : []);

export const CODECS = ['pcm16', 'opus'];
/** Sound both ways. Without echo cancellation of its own a device is half duplex: the host drops what it hears while it speaks. */
export const audioModule = {
  id: 'audio',
  offer(c) {
    const up = list(c.up?.codecs, CODECS), down = list(c.down?.codecs, CODECS);
    if (!up.includes('pcm16') || !down.includes('pcm16')) return undefined; // the host speaks PCM; more codecs come with a host that has them
    const rate = [24000, 48000, 16000].includes(c.down?.rate) ? c.down.rate : 48000;
    return {up: {codec: 'pcm16', rate: 16000, frame_ms: 80}, down: {codec: 'pcm16', rate}, duplex: c.aec === true ? 'full' : 'half', wake: c.wake === 'device' ? 'device' : 'host'};
  },
  attach(session, c) {
    session.peer.onBinary = data => {
      if (!session.awake) return; // nothing is heard before waking
      if (c.duplex === 'half' && session.speaking) return;
      session.brain.audioIn?.(data);
    };
    session.brain.on('audio', data => { if (session.awake) session.peer.sendBinary(resample(data, 48000, c.down.rate)); });
    session.brain.on('interrupt', () => session.peer.notify('audio/clear'));
  },
};

export const stateModule = {
  id: 'state',
  offer: c => ({states: c.states ? list(c.states, STATES) : STATES, captions: c.captions === true}),
  attach(session, c) {
    session.onState(state => { if (c.states.includes(state)) session.peer.notify('state/changed', {state}); });
    if (c.captions) session.brain.on('caption', v => session.peer.notify('state/caption', v));
  },
};

/** Meaning, not hardware: the device decides how it looks happy. What it does not know it ignores. */
export const expressModule = {
  id: 'express',
  offer: c => ({faces: strings(c.faces), gestures: strings(c.gestures)}),
  attach(session, c) {
    session.express = (kind, name, intensity = 0.6) => {
      const known = kind === 'face' ? c.faces : c.gestures;
      if (!known.includes(name)) return false;
      session.peer.notify('express/play', {kind, name, intensity: Math.min(1, Math.max(0, intensity))});
      return true;
    };
  },
};

export const sensorsModule = {
  id: 'sensors',
  offer: c => ({events: strings(c.events)}),
  attach(session, c) {
    session.peer.on('sensors/event', e => {
      if (!c.events.includes(e.name)) return;
      session.emit('sensor', {name: e.name, value: e.value});
      if (e.name === 'tap') session.toggle();
    });
  },
};

/** The device's own tools, written as MCP writes them. Anything but reading is confirmed by the user first. */
export const toolsModule = {
  id: 'tools',
  offer: c => ({items: (c.items ?? []).map(({name, description, risk, inputSchema}) => ({name, description, risk, inputSchema}))}),
  attach(session, c) {
    session.callTool = async (name, args = {}) => {
      const tool = c.items.find(t => t.name === name);
      if (!tool) throw new RpcError(ERR.notNegotiated, `设备没有工具 ${name}`);
      const fitted = fitArguments(tool.inputSchema, args);
      if (fitted.problem) return {isError: true, content: [{type: 'text', text: fitted.problem}]};
      args = fitted.args;
      if (tool.risk !== 'read' && !(await session.confirm({title: tool.description, detail: JSON.stringify(args)}))) return {isError: true, content: [{type: 'text', text: '用户没有同意'}]};
      const result = await session.peer.request('tools/call', {name, arguments: args}, 30_000);
      return Array.isArray(result?.content) ? result : {isError: true, content: [{type: 'text', text: '设备返回的结果不合规'}]};
    };
    session.tools = c.items;
  },
};

/** Asked on the device. Two minutes without an answer is a no; a device without it is never taken to have agreed. */
export const confirmModule = {
  id: 'confirm',
  offer: () => ({}),
  attach(session) {
    session.askDevice = q => session.peer.request('confirm/ask', q, session.confirmMs).then(
      answer => answer?.approve === true,
      () => {
        if (session.peer.closed) return undefined;
        session.cancelConfirm(q.id); // too late: it is not answered any more
        return false;
      }
    );
  },
};

export const STANDARD_MODULES = [audioModule, stateModule, expressModule, sensorsModule, toolsModule, confirmModule];

/**
 * Arguments as the tool declared them. Models write "false" for false, which a device would take as
 * true: text is turned into the declared type, and what still does not fit never reaches the device.
 */
export function fitArguments(schema, given) {
  const args = {};
  const properties = schema.properties ?? {};
  for (const [name, value] of Object.entries(given && typeof given === 'object' ? given : {})) {
    if (!Object.hasOwn(properties, name)) continue; // not declared, not passed on
    const p = properties[name];
    let v = value;
    if (p.type === 'boolean' && typeof v === 'string' && /^(?:true|false)$/i.test(v.trim())) v = v.trim().toLowerCase() === 'true';
    if ((p.type === 'number' || p.type === 'integer') && typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) v = Number(v);
    const ok = {boolean: typeof v === 'boolean', number: Number.isFinite(v), integer: Number.isInteger(v), string: typeof v === 'string', array: Array.isArray(v), object: typeof v === 'object' && v !== null && !Array.isArray(v)}[p.type];
    if (ok === false) return {problem: `参数 ${name} 应该是 ${p.type}`};
    if (Array.isArray(p.enum) && !p.enum.includes(v)) return {problem: `参数 ${name} 只能是 ${p.enum.join('、')}`};
    if (typeof v === 'number' && ((p.minimum !== undefined && v < p.minimum) || (p.maximum !== undefined && v > p.maximum))) return {problem: `参数 ${name} 超出范围`};
    args[name] = v;
  }
  const missing = (schema.required ?? []).filter(name => !Object.hasOwn(args, name));
  return missing.length ? {problem: `缺少参数 ${missing.join('、')}`} : {args};
}

/** PCM16 by whole steps (48000 → 24000 or 16000), the average of what is left out. */
export function resample(data, from, to) {
  const step = from / to;
  if (step === 1) return data;
  const n = Math.floor(data.length / 2 / step);
  const out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = 0; k < step; k++) sum += data.readInt16LE((i * step + k) * 2);
    out.writeInt16LE(Math.round(sum / step), i * 2);
  }
  return out;
}
