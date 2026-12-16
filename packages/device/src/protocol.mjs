/**
 * xiaoan-device/1. The envelope is JSON-RPC 2.0, as in MCP: requests are answered, notifications
 * are not, and what one side does not know it ignores (a notification) or refuses with -32601 (a
 * request). Sound travels beside it as binary frames, or as `audio/chunk` where a transport has none.
 */
export const SCHEMA = 'xiaoan-device/1';
export const SUBPROTOCOL = 'xiaoan-device.v1';
export const RISKS = ['read', 'write', 'external'];
/** The states a device shows; the same ones the AmphionLive extension has. */
export const STATES = ['off', 'starting', 'listening', 'standby', 'thinking', 'working', 'speaking', 'confirm', 'error'];
export const ERR = {parse: -32700, request: -32600, method: -32601, params: -32602, internal: -32603, timeout: -32001, notNegotiated: -32002, refused: -32003};

const ID = /^[a-z0-9][a-z0-9-]{1,62}$/;
const TOOL = /^[a-z][a-z0-9_]{0,63}$/;
const MODULE = /^(?:[a-z][a-z0-9-]{0,31}|x-[a-z0-9-]+\.[a-z0-9-]+)$/;
const isObject = v => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

/** What is wrong with a device's manifest, in words for whoever writes it; empty when it is fine. */
export function manifestProblems(m) {
  if (!isObject(m)) return ['清单必须是一个 JSON 对象'];
  const out = [];
  if (m.schema !== SCHEMA) out.push(`schema 必须是 "${SCHEMA}"`);
  if (typeof m.id !== 'string' || !ID.test(m.id)) out.push('id 要用小写字母、数字和连字符，2 到 63 位');
  if (!text(m.name, 60)) out.push('name 必填，最多 60 字');
  if (m.description !== undefined && !text(m.description, 400)) out.push('description 最多 400 字');
  if (m.owner !== undefined && !text(m.owner, 60)) out.push('owner 最多 60 字');
  if (!isObject(m.modules)) out.push('modules 必填：声明设备支持哪些能力，可以是空对象');
  else
    for (const [name, config] of Object.entries(m.modules)) {
      if (!MODULE.test(name)) out.push(`模块名「${name}」不合规：标准模块用小写字母，自定义模块写成 x-厂商.名称`);
      if (!isObject(config)) out.push(`模块 ${name} 的配置必须是对象`);
    }
  const tools = m.modules?.tools?.items;
  if (tools !== undefined) {
    if (!Array.isArray(tools) || tools.length > 32) out.push('tools.items 是数组，最多 32 个');
    else {
      const seen = new Set();
      for (const t of tools) {
        if (!isObject(t) || typeof t.name !== 'string' || !TOOL.test(t.name)) { out.push('工具名用小写字母、数字和下划线，字母开头'); continue; }
        if (seen.has(t.name)) out.push(`工具 ${t.name} 重复`);
        seen.add(t.name);
        if (!text(t.description, 400)) out.push(`工具 ${t.name} 要写 description`);
        if (!RISKS.includes(t.risk)) out.push(`工具 ${t.name} 的 risk 要写 ${RISKS.join(' / ')}`);
        if (!isObject(t.inputSchema) || t.inputSchema.type !== 'object') out.push(`工具 ${t.name} 的 inputSchema 是 type 为 object 的 JSON Schema`);
      }
    }
  }
  return out;
}

export class RpcError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

/** One end of the conversation, over any transport {send(obj), sendBinary?(buf), onMessage, onBinary, onClose, close()}. */
export class Peer {
  #transport;
  #seq = 0;
  #pending = new Map();
  #methods = new Map();
  #notes = new Map();
  closed = false;
  constructor(transport, {timeoutMs = 15_000, log = () => {}} = {}) {
    this.#transport = transport;
    this.timeoutMs = timeoutMs;
    this.log = log;
    transport.onMessage = message => void this.#receive(message);
    transport.onBinary = data => this.onBinary?.(data);
    transport.onClose = reason => this.#close(reason);
  }
  get binary() { return typeof this.#transport.sendBinary === 'function'; }
  method(name, handler) { this.#methods.set(name, handler); return this; }
  on(name, handler) {
    const list = this.#notes.get(name) ?? [];
    list.push(handler);
    this.#notes.set(name, list);
    return () => list.splice(list.indexOf(handler), 1);
  }
  notify(method, params = {}) { if (!this.closed) this.#transport.send({jsonrpc: '2.0', method, params}); }
  request(method, params = {}, timeoutMs = this.timeoutMs) {
    if (this.closed) return Promise.reject(new RpcError(ERR.internal, '连接已断开'));
    const id = ++this.#seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new RpcError(ERR.timeout, `${method} 没有及时回应`)); }, timeoutMs);
      this.#pending.set(id, {resolve: v => (clearTimeout(timer), resolve(v)), reject: e => (clearTimeout(timer), reject(e))});
      this.#transport.send({jsonrpc: '2.0', id, method, params});
    });
  }
  sendBinary(data) {
    if (this.closed) return;
    if (this.binary) this.#transport.sendBinary(data);
    else this.notify('audio/chunk', {data: Buffer.from(data).toString('base64')});
  }
  close(reason) { if (!this.closed) { this.#transport.close(reason); this.#close(reason); } }

  async #receive(m) {
    if (!isObject(m) || m.jsonrpc !== '2.0') {
      this.#transport.send({jsonrpc: '2.0', id: null, error: {code: ERR.request, message: '不是 JSON-RPC 2.0 消息'}});
      return;
    }
    if (m.method === undefined) {
      const waiting = this.#pending.get(m.id);
      if (!waiting) return;
      this.#pending.delete(m.id);
      if (m.error) waiting.reject(new RpcError(m.error.code ?? ERR.internal, String(m.error.message ?? ''), m.error.data));
      else waiting.resolve(m.result);
      return;
    }
    const params = isObject(m.params) ? m.params : {};
    if (m.id === undefined) {
      if (m.method === 'audio/chunk' && !this.binary && typeof params.data === 'string') return this.onBinary?.(Buffer.from(params.data, 'base64'));
      for (const handler of [...(this.#notes.get(m.method) ?? [])]) {
        try { await handler(params); } catch (error) { this.log(`${m.method}: ${error.message}`); }
      }
      return; // unknown notifications are ignored
    }
    const handler = this.#methods.get(m.method);
    const reply = body => { if (!this.closed) this.#transport.send({jsonrpc: '2.0', id: m.id, ...body}); };
    if (!handler) return reply({error: {code: ERR.method, message: `不支持 ${m.method}`}});
    try {
      reply({result: (await handler(params)) ?? {}});
    } catch (error) {
      reply({error: {code: error instanceof RpcError ? error.code : ERR.internal, message: error instanceof RpcError ? error.message : '处理失败', ...(error.data ? {data: error.data} : {})}});
    }
  }
  #close(reason) {
    if (this.closed) return;
    this.closed = true;
    for (const waiting of this.#pending.values()) waiting.reject(new RpcError(ERR.internal, '连接已断开'));
    this.#pending.clear();
    this.onClose?.(reason);
  }
}
