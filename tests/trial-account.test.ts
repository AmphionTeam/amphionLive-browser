// AmphionLive's server: a trial account without signing up (XIAOAN_TRIAL_INVITE). Scripted gateway.
import {spawn} from 'node:child_process';
import {createServer, type Server} from 'node:http';
import {join} from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';

const INVITE = 'trial-invite-code-known-only-to-the-service';
const EXTENSION = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function listen(server: Server): Promise<string> {
  server.listen(0, '127.0.0.1');
  cleanup.push(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as {port: number}).port}`;
}

async function start(env: Record<string, string>) {
  const child = spawn(process.execPath, [join(__dirname, '../packages/server/proxy.mjs'), '--port', '0'], {
    env: {...process.env, XIAOAN_CODE_ONLY: '1', XIAOAN_ACCOUNT_SOURCES: 'feishu,invite', XIAOAN_ACCESS_CODES: '', XIAOAN_SSO_TENANT_KEY: '', XIAOAN_TRIAL_INVITE: '', ...env}, stdio: ['ignore', 'pipe', 'pipe']});
  cleanup.push(() => child.kill());
  let out = '';
  child.stdout.on('data', chunk => (out += String(chunk)));
  child.stderr.on('data', chunk => (out += String(chunk)));
  const port = await new Promise<number>(resolve => child.stdout.on('data', chunk => {
    const match = /127\.0\.0\.1:(\d+)/.exec(String(chunk));
    if (match) resolve(Number(match[1]));
  }));
  return {base: `http://127.0.0.1:${port}/xiaoan`, log: () => out};
}

/** A gateway that redeems the invite `uses` times, then says it is used up. */
function gateway(uses = 10) {
  const redeemed: Record<string, unknown>[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => (body += String(chunk)));
    req.on('end', () => {
      if (req.method !== 'POST' || req.url !== '/auth/invite/redeem') return res.writeHead(404).end();
      const data = JSON.parse(body) as Record<string, unknown>;
      redeemed.push(data);
      res.setHeader('content-type', 'application/json');
      if (data.code !== INVITE || redeemed.length > uses) return res.writeHead(400).end('{"ok":false,"error":"invalid_invite"}');
      res.end(JSON.stringify({ok: true, access_token: `lcv1.u_${redeemed.length}.sig`, refresh_token: `lcr_${redeemed.length}`, expires_in: 900, user: {id: `u_${redeemed.length}`, display_name: '试用'}}));
    });
  });
  return {server, redeemed};
}

const trial = (base: string, origin = EXTENSION) => fetch(`${base}/trial`, {method: 'POST', headers: {origin, 'content-type': 'application/json'}, body: '{}'});

describe('a trial account at AmphionLive\'s server', () => {
  it('makes an account of its own for each try, with the invite only the service knows; a few per client', async () => {
    const gw = gateway();
    const {base, log} = await start({XIAOAN_TRIAL_INVITE: INVITE, XIAOAN_TRIAL_MINUTES: '10', LIVECODE_GATEWAY: await listen(gw.server)});
    expect(await (await fetch(`${base}/login-methods`)).json()).toEqual({sso: false, login: true, aw: false, trial: {minutes: 10}});
    expect((await trial(base, 'https://evil.example')).status).toBe(403);
    expect(gw.redeemed).toEqual([]);
    const first = await trial(base);
    expect(first.headers.get('access-control-allow-origin')).toBe(EXTENSION);
    expect(await first.json()).toEqual({access_token: 'lcv1.u_1.sig', refresh_token: 'lcr_1', expires_in: 900, user: {id: 'u_1', display_name: '试用'}});
    expect(gw.redeemed[0]).toEqual({code: INVITE, display_name: '试用', client: 'app', device_name: 'AmphionLive Browser'});
    expect((await (await trial(base)).json()).user.id).toBe('u_2');
    expect((await trial(base)).status).toBe(200);
    expect((await trial(base)).status).toBe(429); // three per client in ten minutes
    expect(gw.redeemed).toHaveLength(3);
    for (const secret of [INVITE, 'lcr_', 'lcv1.']) expect(log()).not.toContain(secret);
  });

  it('says the trial is over when the invite is used up or revoked', async () => {
    const gw = gateway(0);
    const {base} = await start({XIAOAN_TRIAL_INVITE: INVITE, LIVECODE_GATEWAY: await listen(gw.server)});
    expect((await trial(base)).status).toBe(410);
  });

  it('is off without an invite', async () => {
    const {base} = await start({});
    expect(await (await fetch(`${base}/login-methods`)).json()).toEqual({sso: false, login: true, aw: false});
    expect((await trial(base)).status).toBe(404);
  });
});
