// A 4Hz account's DSH pass (XIAOAN_DSH_PASS=1): the gateway gives it in a call the LittleA extension makes
// through 4Hz's APIHub, and AmphionLive's server then gives that account a DSH, and nothing else.
import {spawn} from 'node:child_process';
import {createServer, type Server} from 'node:http';
import {join} from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';

const EXTENSION = 'chrome-extension://ebbeahiaogfijhgjkehgabildkpieoac';
const PASS = 'lcdsh1.eyJzdWIiOiJmaHoteCJ9.sig';
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo();
});

async function listen(server: Server): Promise<string> {
  server.listen(0, '127.0.0.1');
  cleanup.push(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as {port: number}).port}`;
}

function gateway(source = 'service_child') {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    seen.push(url.pathname);
    const json = (status: number, value: object) => res.writeHead(status, {'content-type': 'application/json'}).end(JSON.stringify(value));
    const bearer = (req.headers.authorization ?? '').replace('Bearer ', '');
    if (url.pathname === '/auth/dsh-pass') return bearer === PASS ? json(200, {ok: true, user: {id: 'fhz-x', source, status: 'active'}}) : json(401, {});
    json(404, {});
  });
  return {server, seen};
}

async function start(env: Record<string, string>) {
  const child = spawn(process.execPath, [join(__dirname, '../packages/server/proxy.mjs'), '--port', '0'], {
    env: {...process.env, XIAOAN_ACCOUNT_SOURCES: 'feishu,invite', XIAOAN_ACCESS_CODES: '', ...env}, stdio: ['ignore', 'pipe', 'pipe']});
  cleanup.push(() => child.kill());
  let out = '';
  child.stdout.on('data', chunk => (out += String(chunk)));
  const port = await new Promise<number>(resolve => child.stdout.on('data', chunk => {
    const match = /127\.0\.0\.1:(\d+)/.exec(String(chunk));
    if (match) resolve(Number(match[1]));
  }));
  const post = (path: string, token = PASS) => fetch(`http://127.0.0.1:${port}/xiaoan${path}`, {method: 'POST', headers: {origin: EXTENSION, authorization: `Bearer ${token}`}});
  return {post, log: () => out};
}

describe('a 4Hz DSH pass at AmphionLive\'s server', () => {
  it('gives a DSH ticket, and nothing billed elsewhere', async () => {
    const {server, seen} = gateway();
    const {post, log} = await start({XIAOAN_DSH_PASS: '1', LIVECODE_GATEWAY: await listen(server)});
    const ticket = await post('/ticket');
    expect(ticket.status).toBe(200);
    expect(await ticket.json()).toMatchObject({ticket: expect.any(String)});
    for (const path of ['/voice-ticket', '/asr-token', '/tts/v1/audio/speech', '/llm/chat/completions']) expect((await post(path)).status).toBe(403);
    expect(seen).toEqual(['/auth/dsh-pass']); // checked once, then remembered for a while
    expect(log()).not.toContain('lcdsh1.');
  });

  it('is not taken when it is off, when it is not the gateway\'s, or for anyone but a 4Hz account', async () => {
    const off = gateway();
    expect((await (await start({LIVECODE_GATEWAY: await listen(off.server)})).post('/ticket')).status).toBe(401);
    expect(off.seen).toEqual([]);
    const on = gateway();
    expect((await (await start({XIAOAN_DSH_PASS: '1', LIVECODE_GATEWAY: await listen(on.server)})).post('/ticket', 'lcdsh1.forged.sig')).status).toBe(401);
    const other = gateway('invite');
    expect((await (await start({XIAOAN_DSH_PASS: '1', LIVECODE_GATEWAY: await listen(other.server)})).post('/ticket')).status).toBe(401);
  });
});
