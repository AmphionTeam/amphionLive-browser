/**
 * The network side: a description anyone may read, one-time pairing, and the WebSocket. What is
 * kept is a hash of each device's token (0600); the token itself exists on the device only.
 *
 *   GET  /.well-known/xiaoan-device.json
 *   POST /pair {code, manifest} → {token, endpoint}
 *   WS   /device  (Authorization: Bearer <token>, subprotocol xiaoan-device.v1)
 */
import http from 'node:http';
import {createHash, randomBytes, randomInt, timingSafeEqual} from 'node:crypto';
import {chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {WebSocketServer} from 'ws';
import {SUBPROTOCOL, manifestProblems} from './protocol.mjs';
import {webSocketTransport} from './transports.mjs';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0 O 1 I L
const CODE_MS = 10 * 60_000;
const hash = text => createHash('sha256').update(text).digest('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class DeviceStore {
  constructor(path) { this.path = path; this.devices = path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}; }
  save() {
    if (!this.path) return;
    mkdirSync(dirname(this.path), {recursive: true, mode: 0o700});
    writeFileSync(`${this.path}.tmp`, JSON.stringify(this.devices, null, 1), {mode: 0o600});
    chmodSync(`${this.path}.tmp`, 0o600);
    renameSync(`${this.path}.tmp`, this.path);
  }
  add(id, name) { const token = `xd_${randomBytes(32).toString('base64url')}`; this.devices[id] = {name, hash: hash(token), since: new Date().toISOString()}; this.save(); return token; }
  find(token) { const h = hash(token); return Object.keys(this.devices).find(id => same(this.devices[id].hash, h)); }
  revoke(id) { const had = id in this.devices; delete this.devices[id]; this.save(); return had; }
}

export function createService({host, store = new DeviceStore(), publicUrl, now = Date.now}) {
  const codes = new Map();
  const tries = new Map();
  const sockets = new Map();
  const wss = new WebSocketServer({noServer: true, maxPayload: 256 * 1024, handleProtocols: set => (set.has(SUBPROTOCOL) ? SUBPROTOCOL : false)});
  const json = (res, status, body) => { res.writeHead(status, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'}); res.end(JSON.stringify(body)); };
  const server = http.createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    if (req.method === 'GET' && path === '/.well-known/xiaoan-device.json') return json(res, 200, host.describe({endpoint: `${publicUrl ?? `ws://${req.headers.host}`}/device`, pair: '/pair', subprotocol: SUBPROTOCOL}));
    if (req.method !== 'POST' || path !== '/pair') return json(res, 404, {error: 'not_found'});
    const who = req.socket.remoteAddress;
    const recent = (tries.get(who) ?? []).filter(t => now() - t < CODE_MS);
    if (recent.length >= 10) return json(res, 429, {error: 'too_many', message: '试得太多了，十分钟后再来'});
    tries.set(who, [...recent, now()]);
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 64 * 1024) return json(res, 413, {error: 'too_large'}); }
    let body;
    try { body = JSON.parse(raw); } catch { return json(res, 400, {error: 'bad_json'}); }
    const key = hash(String(body.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
    if (!(codes.get(key) > now())) return json(res, 403, {error: 'bad_code', message: '配对码不对或已过期'});
    const problems = manifestProblems(body.manifest);
    if (problems.length) return json(res, 400, {error: 'bad_manifest', problems}); // the code still works
    if (store.devices[body.manifest.id]) return json(res, 409, {error: 'taken', message: '这个 id 已经配对过，先撤销再配'});
    codes.delete(key);
    json(res, 200, {token: store.add(body.manifest.id, body.manifest.name), endpoint: '/device'});
  });
  server.on('upgrade', (req, socket, head) => {
    const refuse = (code, why) => { socket.write(`HTTP/1.1 ${code} ${why}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (req.url.split('?')[0] !== '/device') return refuse(404, 'Not Found');
    if (req.headers.origin) return refuse(403, 'Forbidden'); // web pages are not devices
    const token = /^Bearer (xd_[\w-]{20,})$/.exec(req.headers.authorization ?? '')?.[1];
    const id = token && store.find(token);
    if (!id) return refuse(401, 'Unauthorized');
    wss.handleUpgrade(req, socket, head, ws => {
      sockets.get(id)?.close(4000, 'replaced');
      sockets.set(id, ws);
      ws.on('close', () => sockets.get(id) === ws && sockets.delete(id));
      host.accept(webSocketTransport(ws), {identity: id});
    });
  });
  return {
    server, store,
    newCode() {
      const code = Array.from({length: 12}, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
      codes.set(hash(code), now() + CODE_MS);
      return code.replace(/(.{4})(?=.)/g, '$1-');
    },
    revoke(id) { const had = store.revoke(id); sockets.get(id)?.close(4001, 'revoked'); return had; },
    listen: (port = 0, address = '127.0.0.1') => new Promise(r => server.listen(port, address, () => r(server.address().port))),
    close: () => { for (const ws of wss.clients) ws.terminate(); return new Promise(r => server.close(r)); },
  };
}
