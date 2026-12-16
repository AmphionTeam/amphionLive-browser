#!/usr/bin/env node
// The service of AmphionLive on a server: a small proxy that keeps every key on the server. Run by
// start.mjs with its DSH, under one path (here /xiaoan), or on its own:
//
//   FOURHZ_API_KEY=… LLM_BASE_URL=https://api.deepseek.com/v1 LLM_API_KEY=… LLM_MODEL=deepseek-chat \
//     node server/proxy.mjs [--port 8790]
//
//   POST /xiaoan/asr-token                  → {token}: a one-time 4Hz token (60 s, one connection)
//   POST /xiaoan/tts/tts-api/v1/audio/speech → the Amphion TTS, streamed back as it is
//   POST /xiaoan/llm/chat/completions       → the OpenAI-compatible model, key and model set here
//   WS   /xiaoan/dsh                        → with --dsh, a relay to a DSH that operates the page
//   POST /xiaoan/voice-ticket               → {ticket, gateway}: one full-duplex call (60 s, LIVECODE_API_KEYS stay here)
//   WS   /xiaoan/voice/v1/realtime?ticket=… with XIAOAN_VOICE_RELAY=1: the call through here, passed on as it is
//        (the gateway lets in only the browser origins it lists; an extension of another build is not
//        one of them, and from here there is no origin). voice-ticket then names this as the gateway.
//        With AMPHIONLIVE_MODEL_URL (ws(s)://, a model service of one's own: AmphionLive-1.0, no accounts)
//        the tickets are this service's own (60 s, one use) and the call goes there, always through here.
//   POST /xiaoan/ticket                     → {ticket}: lets the extension open /xiaoan/dsh once (60 s)
//   GET  /xiaoan/login-methods              → {sso, login, trial?}: whether the extension may sign in with the company SSO,
//                                             whether its first page offers an account login (XIAOAN_LOGIN_EXTENSIONS)
//   POST /xiaoan/sso/exchange               → a AmphionLive login for a fresh company SSO token (see below)
//   POST /xiaoan/aw/exchange                → a AmphionLive login for a code Amphion Work handed over (see below)
//   GET  /xiaoan/sso/auth/authorize?…       → the company SSO's own sign-in page, for a build that names only this host
//   POST /xiaoan/trial                      → with XIAOAN_TRIAL_INVITE, a trial account of its own (no sign-up), whose
//                                             daily time and calls the invite limits at the gateway
//
// The extension (AmphionLive without a DSH or keys on the user's computer) is served too when
// XIAOAN_ACCESS_CODES names the codes it may present (comma separated, 24+ characters each), as
// `Authorization: Bearer <code>`. With XIAOAN_ACCOUNT_SOURCES (e.g. "feishu") it may instead present
// the 15-minute access token of a AmphionLive account of that source: the gateway says whose it is, and
// full duplex runs on that account, so nothing is handed out or kept here. Pages of the site itself need none, unless XIAOAN_CODE_ONLY=1: set
// that where the host also serves something else (an Origin header proves nothing outside a browser).
//
// 统一登录 (XIAOAN_SSO_TENANT_KEY, with XIAOAN_ACCOUNT_SOURCES=feishu): the extension signs in at
// the company SSO (Amphion SSO, the same one Amphion Work, Flow and AmphionLive use) and hands the fresh
// RS256 token here once. It is checked against the SSO's JWKS (issuer, audience, expiry, at most
// XIAOAN_SSO_FRESH_S old, the company tenant, used once), then traded for the AmphionLive account of the
// same open_id at the gateway's own SSO callback, so the extension goes on with a AmphionLive login
// as before (15-minute access tokens, revocable refresh), and memories stay with that account. Neither
// the SSO token nor the AmphionLive tokens are kept or logged here.
//
// DSH (optional, --dsh): a DSH with the littlea-dsh plugin, on this server or (for
// development) on the computer running the proxy. Pair once: run `/browser-link pair` in that DSH
// session, then `node server/proxy.mjs --pair <code>`; the token is kept in DSH_LINK_TOKEN_FILE
// (0600) or given as DSH_LINK_TOKEN. DSH_MAX_VISITORS at a time (default 1): others are told AmphionLive is
// busy. For real visitors run DSH in server mode (server/start.mjs): each gets a session of their
// own with the page tools only. A desktop DSH shares one session and has shell and file tools.
//
// Handed over by Amphion Work (XIAOAN_AW_RELAY, XIAOAN_HANDOFF_SECRET, LIVECODE_SERVICE_SECRET, with the
// SSO tenant above): the extension gets a one-time code from Amphion Work on its computer and hands it
// here; it is redeemed with Amphion Work (which tells whose it was: the open_id and tenant),
// the tenant must be the company's, and the gateway signs that person in (/auth/service/exchange, its
// service secret, directly at LIVECODE_SERVICE_GATEWAY, http://127.0.0.1:8765 by default). Off (404) unless all of it is set; the code, the secrets and the tokens are never logged.
//
// Node 20+. Requests are limited per client address; bodies are capped. The relay needs `ws`.
import http from 'node:http';
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {SsoVerifier, exchangeAtGateway, exchangeForService, redeemAtAmphionWork, sameSecret} from './sso.mjs';
import {chmodSync, readFileSync, existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);

const PREFIX = (process.env.XIAOAN_PREFIX ?? '/xiaoan').replace(/\/+$/, '');
/** Behind a reverse proxy on the same machine. 0.0.0.0 in a container. */
const HOST = process.env.XIAOAN_HOST ?? '127.0.0.1';
const CODE_ONLY = true; // no website embed in this edition: only access codes and accounts
const PORT = Number(option('--port', process.env.PORT ?? 8790));
const FOURHZ_API = (process.env.FOURHZ_API ?? 'https://api.fourhz.cn').replace(/\/+$/, '');
const TTS_BASE = (process.env.TTS_BASE_URL ?? '').replace(/\/+$/, '');
const LLM_BASE = (process.env.LLM_BASE_URL ?? '').replace(/\/+$/, '');
const LLM_MODEL = process.env.LLM_MODEL ?? '';
/** Origins allowed to call the proxy from a browser; empty: same origin only (no CORS headers). */
const ALLOWED_ORIGINS = []; // no website embed in this edition
const MAX_BODY = 64 * 1024;
const LIVECODE_GATEWAY = (process.env.LIVECODE_GATEWAY ?? '').replace(/\/+$/, '');
const LIMITS = {trial: 3, sso: 10, admin: 300, aw: 60, 'asr-token': 30, 'voice-ticket': 30, tts: 120, llm: 60, dsh: 20, ticket: 30, denied: 10, stranger: 60}; // per client per 10 minutes
const DSH_URL = process.env.DSH_LINK_URL ?? 'ws://127.0.0.1:47613/link';
const DSH_TOKEN_FILE = process.env.DSH_LINK_TOKEN_FILE ?? join(homedir(), '.config', 'littlea', 'xiaoan-proxy-dsh.json');
const DSH_IDLE_MS = Number(process.env.DSH_IDLE_MS ?? 10 * 60_000);
const DSH_MAX_VISITORS = Math.max(1, Number(process.env.DSH_MAX_VISITORS ?? 1) || 1);
/**
 * A model service of one's own (AmphionLive-1.0, model_serving/amphionlive1/server.py): no gateway, no
 * keys; reached only from here, with tickets given here. Started with --user-asr, or a spoken 「确认」
 * is not heard. It takes one call at a time, so one seat unless XIAOAN_MAX_DUPLEX says otherwise.
 */
const MODEL_URL = (process.env.AMPHIONLIVE_MODEL_URL ?? '').trim().replace(/\/+$/, '');
if (MODEL_URL && !/^wss?:\/\/[^\s/]+/.test(MODEL_URL)) throw new Error('AMPHIONLIVE_MODEL_URL: a ws:// or wss:// address');
/** Full-duplex conversations at the same time: the model's seats are shared with other uses. 0: no limit here. */
const MAX_DUPLEX = Math.max(0, Number(process.env.XIAOAN_MAX_DUPLEX ?? (MODEL_URL ? 1 : 0)) || 0);
const digest = text => createHash('sha256').update(text).digest();
const ACCESS_CODES = (process.env.XIAOAN_ACCESS_CODES ?? '').split(',').map(s => s.trim()).filter(Boolean);
if (ACCESS_CODES.some(code => code.length < 24)) throw new Error('XIAOAN_ACCESS_CODES: every code needs at least 24 characters');
/** Accounts of these sources may use the service with their own AmphionLive access token; empty: none. */
const ACCOUNT_SOURCES = (process.env.XIAOAN_ACCOUNT_SOURCES ?? '').split(',').map(s => s.trim()).filter(Boolean);
if (CODE_ONLY && !ACCESS_CODES.length && !ACCOUNT_SOURCES.length) throw new Error('set XIAOAN_ACCESS_CODES (or XIAOAN_ACCOUNT_SOURCES): this service takes access codes only');
const CODE_HASHES = ACCESS_CODES.map(digest);
/** The company SSO; on only with the tenant its members belong to (the value Flow and AmphionLive use). */
const SSO = {
  base: (process.env.XIAOAN_SSO_BASE ?? '').replace(/\/+$/, ''),
  tenant: (process.env.XIAOAN_SSO_TENANT_KEY ?? '').trim(),
  issuer: process.env.XIAOAN_SSO_ISSUER ?? 'amphion-sso',
  audience: process.env.XIAOAN_SSO_AUDIENCE ?? 'amphion-apps',
  /** Only a token issued just now: one kept somewhere for days does not become a 30-day login here. */
  freshS: Number(process.env.XIAOAN_SSO_FRESH_S ?? 600),
};
if (SSO.tenant && !ACCOUNT_SOURCES.includes('feishu')) throw new Error('XIAOAN_SSO_TENANT_KEY needs XIAOAN_ACCOUNT_SOURCES to include feishu');
if (SSO.tenant && !/^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(SSO.base) && !/^http:\/\/127\.0\.0\.1:\d+$/.test(SSO.base)) throw new Error('XIAOAN_SSO_BASE must be an https origin');
/** A login handed over by Amphion Work: its relay (…/amphion-work/), the redeem secret it holds, the gateway's service secret. */
/**
 * Where the gateway's service exchange is reached: directly on this host, never through nginx (the gateway takes
 * it only from a direct connection without X-Forwarded-For, LIVECODE_SERVICE_EXCHANGE_SOURCES).
 */
const SERVICE_GATEWAY = (process.env.LIVECODE_SERVICE_GATEWAY ?? 'http://127.0.0.1:8765').replace(/\/+$/, '');
const AW = {
  relay: (process.env.XIAOAN_AW_RELAY ?? '').trim(),
  secret: (process.env.XIAOAN_HANDOFF_SECRET ?? '').trim(),
  gatewaySecret: (process.env.LIVECODE_SERVICE_SECRET ?? '').trim(),
};
const AW_SET = Boolean(SSO.tenant && AW.relay && AW.secret && AW.gatewaySecret);
const AW_RELAY_OK = /^https:\/\/[A-Za-z0-9.-]+(:\d+)?\/[^?#]*$/.test(AW.relay) || /^http:\/\/127\.0\.0\.1:\d+\/[^?#]*$/.test(AW.relay);
// Set wrong: this one way in stays off (said once at the start), the rest of the service runs as before.
const AW_ON = AW_SET && AW_RELAY_OK && AW.secret.length >= 32 && AW.gatewaySecret.length >= 32;
if (AW_SET && !AW_ON) console.log(new Date().toISOString(), 'aw: off: XIAOAN_AW_RELAY must be an https address, XIAOAN_HANDOFF_SECRET and LIVECODE_SERVICE_SECRET at least 32 characters');
const AW_REDEEM = AW_ON ? new URL('api/internal/xiaoan/redeem', AW.relay.endsWith('/') ? AW.relay : `${AW.relay}/`).toString() : '';
/**
 * The AmphionLive key of each access code, in the same order; empty: that code has no full duplex. One
 * account per code, never one for all: the gateway keeps what the model is asked to remember (and
 * the call history) by account, and gives it to that account's next calls.
 */
const LIVECODE_KEYS = (process.env.LIVECODE_API_KEYS ?? '').split(',').map(s => s.trim());
const ownKeys = LIVECODE_KEYS.filter(Boolean);
if (new Set(ownKeys).size !== ownKeys.length) throw new Error('LIVECODE_API_KEYS: every access code needs a key of its own');
if (ownKeys.length && LIVECODE_KEYS.length > ACCESS_CODES.length) throw new Error('LIVECODE_API_KEYS: more keys than access codes');
/** Only the gateway's short-lived access tokens: a long-lived lck_ key has no business here. */
const ACCESS_TOKEN = /^lcv1\.[\w-]{1,2000}\.[\w-]{1,200}$/;
/**
 * A 4Hz account's pass for DSH: the gateway gives it in a call the LittleA extension makes through 4Hz's
 * APIHub (session.littlea), and says whose it is at GET /auth/dsh-pass. Taken only with XIAOAN_DSH_PASS=1.
 */
const DSH_PASS = /^lcdsh1\.[\w-]{1,2000}\.[\w-]{1,200}$/;
const DSH_PASS_ON = process.env.XIAOAN_DSH_PASS === '1';
/** How long an answer of the gateway holds; a revoked account is refused within this. */
const ACCOUNT_CACHE_MS = 60_000;
/** Visits of one account at the same time: a second computer, or a reconnect before the old one is noticed. */
const VISITS_PER_ACCOUNT = 2;
const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;
/** One-time passes for the DSH socket, which cannot carry an Authorization header. */
const tickets = new Map();
const AGENT_PROTOCOL = 'livecode.agent.v1';
/** Frames a page may send to DSH (the executor's side of the link); anything else is dropped. */
const visits = new Set();
/** When a voice ticket was last given, by owner: its conversation may not have reached DSH yet. */
const granted = new Map();
const PAGE_FRAMES = new Set(['agent.ready', 'session.attach', 'session.detach', 'tool_call', 'confirm.response', 'task.cancel', 'browser.result', 'browser.capabilities']);
const CLOSE = {unauthorized: 4401, busy: 4409, unavailable: 4503};
const VOICE_RELAY = (process.env.XIAOAN_VOICE_RELAY ?? '1') === '1' || MODEL_URL !== '';
/** The calls to MODEL_URL this service has granted: ticket → when it ends (60 s, one use). */
const modelTickets = new Map();
const VOICE_PATH = `${PREFIX}/voice/v1/realtime`;

const here = path => fileURLToPath(new URL(path, import.meta.url));
const log = (...a) => console.log(new Date().toISOString(), ...a);

const hits = new Map();
function limited(kind, client) {
  const key = `${kind}:${client}`;
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter(t => now - t < 600_000);
  recent.push(now);
  hits.set(key, recent);
  return recent.length > LIMITS[kind];
}
const spent = (kind, client) => (hits.get(`${kind}:${client}`) ?? []).filter(t => Date.now() - t < 600_000).length >= LIMITS[kind];
setInterval(() => hits.clear(), 3_600_000).unref();

/** The site's own pages (same origin, or an allowed one). */
const sitePage = req => {
  if (CODE_ONLY) return false;
  const origin = req.headers.origin;
  return Boolean(origin) && (ALLOWED_ORIGINS.includes(origin) || origin === `http://${req.headers.host}` || origin === `https://${req.headers.host}`);
};

/** What a client presents (the extension, or a program without an origin). */
function bearer(req) {
  const origin = req.headers.origin;
  if (origin && !EXTENSION_ORIGIN.test(origin)) return undefined;
  return /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
}

const accounts = new Map();
/** The AmphionLive account an access token belongs to, as the gateway says; undefined: not one that may come in. */
async function accountOf(token) {
  const pass = DSH_PASS_ON && DSH_PASS.test(token);
  if (!LIVECODE_GATEWAY || !(pass || (ACCOUNT_SOURCES.length && ACCESS_TOKEN.test(token)))) return undefined;
  const now = Date.now();
  const key = digest(token).toString('hex');
  const known = accounts.get(key);
  if (known && known.until > now) return known.id;
  const response = await fetch(`${LIVECODE_GATEWAY}${pass ? '/auth/dsh-pass' : '/auth/me'}`, {headers: {Authorization: `Bearer ${token}`}, signal: AbortSignal.timeout(10_000)}).catch(() => undefined);
  // Not an answer about the account: the client must not take it for a login that ended.
  if (!response || response.status === 429 || response.status >= 500) throw Object.assign(new Error('the account could not be checked'), {status: 503});
  const user = response.ok ? (await response.json().catch(() => ({}))).user : undefined;
  const allowed = pass ? user?.source === 'service_child' : ACCOUNT_SOURCES.includes(user?.source);
  if (typeof user?.id !== 'string' || user.status !== 'active' || !allowed) return undefined;
  for (const [old, entry] of accounts) if (entry.until <= now) accounts.delete(old);
  accounts.set(key, {id: user.id, until: now + ACCOUNT_CACHE_MS});
  return user.id;
}

/** Who is asking: an access code (its index) or an account (its id and token); undefined: neither. */
async function callerOf(req, client) {
  const given = bearer(req);
  if (!given) return undefined;
  const hash = digest(given);
  const code = CODE_HASHES.findIndex(known => timingSafeEqual(known, hash));
  if (code >= 0) return {code};
  // Guesses are not passed on to the gateway without end; one colleague's do not shut out an office.
  if (spent('stranger', client)) return undefined;
  const account = await accountOf(given);
  if (!account) limited('stranger', client);
  // A 4Hz pass is for DSH alone: the call itself is 4Hz's, billed there.
  return account ? {account, token: given, ...(DSH_PASS.test(given) ? {dshOnly: true} : {})} : undefined;
}

function issueTicket(owner) {
  const now = Date.now();
  for (const [old, entry] of tickets) if (entry.expires < now) tickets.delete(old);
  const ticket = randomBytes(24).toString('base64url');
  tickets.set(ticket, {expires: now + 60_000, owner});
  return ticket;
}

/** {owner?}: the account it was issued to; undefined: not valid. */
function useTicket(ticket) {
  const entry = tickets.get(ticket);
  tickets.delete(ticket);
  return entry && entry.expires >= Date.now() ? entry : undefined;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('body too large'), {status: 413}));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res, status, body, headers = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json', ...headers});
  res.end(text);
}

/** Streams an upstream response back without buffering it (TTS audio, model tokens). */
async function pipe(upstream, res) {
  const headers = {'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': 'no-store'};
  res.writeHead(upstream.status, headers);
  if (!upstream.body) return res.end();
  const reader = upstream.body.getReader();
  res.on('close', () => reader.cancel().catch(() => {}));
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    res.write(value);
  }
  res.end();
}

async function asrToken(res) {
  if (!process.env.FOURHZ_API_KEY) return send(res, 503, {error: 'speech recognition is not configured'});
  const upstream = await fetch(`${FOURHZ_API}/v1/token?expires_in_seconds=60`, {headers: {Authorization: process.env.FOURHZ_API_KEY}});
  const body = await upstream.json().catch(() => ({}));
  if (!upstream.ok || !body.token) {
    log('asr-token upstream', upstream.status, body.error_code ?? '');
    return send(res, upstream.status === 402 ? 402 : 502, {error: 'could not get a recognition token'});
  }
  send(res, 200, {token: body.token}, {'cache-control': 'no-store'});
}

/** Whose conversation it is: an account, or an access code. */
const ownerOf = caller => caller?.account ?? (caller ? `code:${caller.code}` : undefined);

/**
 * Whether the seats AmphionLive may take are taken. The proxy does not see the calls, only their tickets and
 * the conversations connected to DSH; a conversation in stages counts too, so it errs on few.
 */
function duplexFull(owner) {
  if (!MAX_DUPLEX) return false;
  const now = Date.now();
  for (const [who, at] of granted) if (now - at > 60_000) granted.delete(who);
  const taken = [...visits].map(visit => visit.owner);
  const coming = [...granted.keys()].filter(who => !taken.includes(who));
  const others = [...taken, ...coming].filter(who => who !== owner).length;
  // The asking conversation may already be connected itself.
  return others + Math.max(0, taken.filter(who => who === owner).length - 1) >= MAX_DUPLEX;
}

/** One call with the realtime voice: the gateway's ticket is good for 60 s and one connection. */
async function voiceTicket(caller, res) {
  if (MODEL_URL) {
    const owner = ownerOf(caller);
    if (duplexFull(owner)) return send(res, 503, {error: 'every full-duplex seat is taken'});
    granted.set(owner, Date.now());
    const now = Date.now();
    for (const [t, until] of modelTickets) if (until < now) modelTickets.delete(t);
    const ticket = randomBytes(24).toString('base64url');
    modelTickets.set(ticket, now + 60_000);
    return send(res, 200, {ticket, gateway: `${PREFIX}/voice`}, {'cache-control': 'no-store'});
  }
  const key = caller?.token ?? LIVECODE_KEYS[caller?.code ?? -1];
  if (!key || !LIVECODE_GATEWAY) return send(res, 503, {error: 'full-duplex voice is not configured'});
  const owner = ownerOf(caller);
  if (duplexFull(owner)) return send(res, 503, {error: 'every full-duplex seat is taken'});
  granted.set(owner, Date.now());
  const upstream = await fetch(`${LIVECODE_GATEWAY}/auth/ws-ticket`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: `Bearer ${key}`},
    body: JSON.stringify({purpose: 'voice'}),
    signal: AbortSignal.timeout(10_000),
  });
  const body = await upstream.json().catch(() => ({}));
  if (!upstream.ok || !body.ticket) {
    log('voice-ticket upstream', upstream.status, body.error ?? '');
    if (caller.token && upstream.status === 401) return send(res, 401, {error: 'the login has ended'});
    return send(res, 502, {error: 'could not get a voice ticket'});
  }
  // Through here: a path, which the client takes from where it asked.
  send(res, 200, {ticket: body.ticket, gateway: VOICE_RELAY ? `${PREFIX}/voice` : LIVECODE_GATEWAY}, {'cache-control': 'no-store'});
}

const sso = SSO.tenant ? new SsoVerifier(SSO) : undefined;
/**
 * The extensions the SSO sends back to (its list of redirect hosts, <id>.chromiumapp.org): only these are
 * told to sign in there, others keep the gateway's own page. Empty: every extension.
 */
const SSO_EXTENSIONS = (process.env.XIAOAN_SSO_EXTENSIONS ?? '').split(',').map(s => s.trim()).filter(Boolean);
const ssoFor = origin => Boolean(sso) && (!SSO_EXTENSIONS.length || !origin || !EXTENSION_ORIGIN.test(origin) || SSO_EXTENSIONS.includes(origin.slice('chrome-extension://'.length)));

/**
 * A trial without signing up: each one is an account of its own, made with an invite only this service
 * knows (XIAOAN_TRIAL_INVITE; made with its uses, daily minutes and calls at the gateway, and revoked
 * there to stop the trial). XIAOAN_TRIAL_MINUTES only says the daily minutes to people.
 */
const TRIAL_INVITE = (process.env.XIAOAN_TRIAL_INVITE ?? '').trim();
const TRIAL_MINUTES = Math.max(0, Number(process.env.XIAOAN_TRIAL_MINUTES ?? 10) || 0);
/** The calls at a time the trial invite gives; what an admin's 「恢复默认」 goes back to. */
const TRIAL_SESSIONS = Math.max(1, Number(process.env.XIAOAN_TRIAL_SESSIONS ?? 1) || 1);
/**
 * The extensions offered an account login on their first page (ids, comma separated); empty: every one.
 * The open-source build is left out unless the company wants its members to test it with their accounts.
 */
const LOGIN_EXTENSIONS = (process.env.XIAOAN_LOGIN_EXTENSIONS ?? '').split(',').map(s => s.trim()).filter(Boolean);
/** Avatars this service hands out (a pack file each), for extensions built without them. */
const AVATAR_DIR = (process.env.XIAOAN_AVATAR_DIR ?? '').trim();
const loginFor = origin => !LOGIN_EXTENSIONS.length || !origin || !EXTENSION_ORIGIN.test(origin) || LOGIN_EXTENSIONS.includes(origin.slice('chrome-extension://'.length));
/** The hosted service's admins: the trial accounts made here and their time (accounts-admin.mjs, the company's only). */
const ADMIN = process.env.XIAOAN_ADMIN === '1'
  ? await import('./accounts-admin.mjs').then(({createAdmin}) => createAdmin({
    prefix: PREFIX, gateway: LIVECODE_GATEWAY, trial: {minutes: TRIAL_MINUTES, sessions: TRIAL_SESSIONS},
    dataDir: process.env.XIAOAN_DATA_DIR ?? join(homedir(), '.config', 'littlea', 'xiaoan-data'),
    sso, ssoBase: SSO.base, exchange: token => exchangeAtGateway(LIVECODE_GATEWAY, token), send, readBody, log, limited,
  })).catch(error => (log('admin: off', error.message), undefined))
  : undefined;

/** A trial account for the extension. Only the extension, or a program; a few per client. */
async function trialAccount(req, res, client) {
  if (!TRIAL_INVITE) return send(res, 404, {error: 'not found'});
  if (req.headers.origin && !EXTENSION_ORIGIN.test(req.headers.origin)) return send(res, 403, {error: 'origin not allowed'});
  if (limited('trial', client)) return send(res, 429, {error: 'too many requests'}, {'retry-after': '600'});
  const response = await fetch(`${LIVECODE_GATEWAY}/auth/invite/redeem`, {
    method: 'POST',
    redirect: 'error',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({code: TRIAL_INVITE, display_name: '试用', client: 'app', device_name: 'AmphionLive Browser'}),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => undefined);
  const body = response ? await response.json().catch(() => ({})) : {};
  if (response?.ok && typeof body.access_token === 'string' && typeof body.refresh_token === 'string') {
    log('trial: account', body.user?.id ?? '');
    ADMIN?.registered(body.user?.id, client);
    const {access_token, refresh_token, expires_in, user} = body;
    return send(res, 200, {access_token, refresh_token, expires_in, user: {id: user?.id, display_name: user?.display_name ?? '试用'}}, {'cache-control': 'no-store'});
  }
  const code = typeof body.error === 'string' ? body.error : '';
  log('trial: gateway refused', response?.status ?? 'unreachable', code);
  // The invite used up, revoked or expired: the trial is over for now. A busy gateway: later.
  if (response?.status === 429) return send(res, 429, {error: 'too many requests'}, {'retry-after': '60'});
  return send(res, ['invalid_invite', 'invite_disabled', 'invalid_code'].includes(code) || response?.status === 400 || response?.status === 403 ? 410 : 503, {error: 'the trial is not available'});
}

/** A fresh company SSO token → the AmphionLive login of the same person. Only the extension, or a program. */
async function ssoExchange(req, res, client) {
  if (!sso) return send(res, 404, {error: 'not found'});
  if (req.headers.origin && !EXTENSION_ORIGIN.test(req.headers.origin)) return send(res, 403, {error: 'origin not allowed'});
  if (limited('sso', client)) return send(res, 429, {error: 'too many requests'}, {'retry-after': '60'});
  let token;
  try {
    token = JSON.parse((await readBody(req)).toString() || '{}').token;
  } catch {
    return send(res, 400, {error: 'bad request'});
  }
  if (typeof token !== 'string') return send(res, 400, {error: 'bad request'});
  let identity;
  try {
    identity = await sso.verify(token);
  } catch (error) {
    if (error.status) throw error; // the keys could not be fetched
    log('sso: refused', error.message);
    return send(res, 401, {error: error.message === 'tenant' ? 'not a member' : 'the sign-in is not valid'});
  }
  const grant = await exchangeAtGateway(LIVECODE_GATEWAY, token);
  if (!grant.ok) {
    log('sso: gateway refused', grant.reason);
    return send(res, grant.status, {error: grant.status === 403 ? 'the account is not enabled' : 'the sign-in could not be completed'});
  }
  if (!ACCOUNT_SOURCES.includes(grant.body.user?.source ?? 'feishu')) {
    // Not one the service takes: the login just made goes again.
    await fetch(`${LIVECODE_GATEWAY}/auth/logout`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({refresh_token: grant.body.refresh_token}), signal: AbortSignal.timeout(10_000)}).catch(() => undefined);
    return send(res, 403, {error: 'the account is not enabled'});
  }
  log('sso: signed in', grant.body.user?.id ?? '', identity.subject.slice(0, 6));
  const {access_token, refresh_token, expires_in, user} = grant.body;
  send(res, 200, {access_token, refresh_token, expires_in, user: {id: user?.id, display_name: user?.display_name || identity.name}}, {'cache-control': 'no-store'});
}

/** A code Amphion Work handed over → the AmphionLive login of the same person. Only the extension, or a program. */
async function awExchange(req, res, client) {
  if (!AW_ON) return send(res, 404, {error: 'not found'});
  if (req.headers.origin && !EXTENSION_ORIGIN.test(req.headers.origin)) return send(res, 403, {error: 'origin not allowed'});
  if (limited('aw', client)) return send(res, 429, {error: 'too many requests'}, {'retry-after': '60'});
  let code;
  try {
    code = JSON.parse((await readBody(req)).toString() || '{}').code;
  } catch {
    return send(res, 400, {error: 'bad request'});
  }
  if (typeof code !== 'string') return send(res, 400, {error: 'bad request'});
  const person = await redeemAtAmphionWork(AW_REDEEM, AW.secret, code);
  if (!person.ok) {
    log('aw: refused', person.reason);
    return send(res, person.status, {error: person.status === 401 || person.status === 400 ? 'the sign-in is not valid' : 'the sign-in could not be completed'});
  }
  if (!sameSecret(person.tenant, SSO.tenant)) {
    log('aw: refused', 'tenant');
    return send(res, 401, {error: 'not a member'});
  }
  const grant = await exchangeForService(SERVICE_GATEWAY, AW.gatewaySecret, person);
  if (!grant.ok) {
    log('aw: gateway refused', grant.reason);
    return send(res, grant.status, {error: grant.status === 403 ? 'the account is not enabled' : grant.status === 401 ? 'not a member' : 'the sign-in could not be completed'});
  }
  if (!ACCOUNT_SOURCES.includes(grant.body.user?.source ?? 'feishu')) {
    // Not one the service takes: the login just made goes again.
    await fetch(`${LIVECODE_GATEWAY}/auth/logout`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({refresh_token: grant.body.refresh_token}), signal: AbortSignal.timeout(10_000)}).catch(() => undefined);
    return send(res, 403, {error: 'the account is not enabled'});
  }
  log('aw: signed in', grant.body.user?.id ?? '', person.sub.slice(0, 6));
  const {access_token, refresh_token, expires_in, user} = grant.body;
  send(res, 200, {access_token, refresh_token, expires_in, user: {id: user?.id, display_name: user?.display_name || person.name || '用户'}}, {'cache-control': 'no-store'});
}

async function tts(req, res, path) {
  if (path !== '/tts-api/v1/audio/speech') return send(res, 404, {error: 'not found'});
  const body = JSON.parse((await readBody(req)).toString() || '{}');
  if (typeof body.input !== 'string' || !body.input.trim() || body.input.length > 500) return send(res, 400, {error: 'input must be 1–500 characters'});
  // Only the fields the SDK sends: no reference audio uploads through the site.
  const clean = {input: body.input, stream: body.stream === true, response_format: body.stream === true ? 'pcm' : 'wav', max_new_tokens: Math.min(Number(body.max_new_tokens) || 1024, 2048)};
  if (typeof body.voice === 'string' && /^preset_[\w-]+$/.test(body.voice)) clean.voice = body.voice;
  if (typeof body.language === 'string' && /^(Chinese|English|Auto|Japanese|Korean)$/.test(body.language)) clean.language = body.language;
  if (!TTS_BASE) return send(res, 503, {error: 'speech synthesis is not configured'});
  const upstream = await fetch(`${TTS_BASE}/tts-api/v1/audio/speech`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(clean)});
  await pipe(upstream, res);
}

async function llm(req, res, path) {
  if (path !== '/chat/completions') return send(res, 404, {error: 'not found'});
  if (!LLM_BASE || !process.env.LLM_API_KEY) return send(res, 503, {error: 'the model is not configured'});
  const body = JSON.parse((await readBody(req)).toString() || '{}');
  if (!Array.isArray(body.messages) || body.messages.length > 40) return send(res, 400, {error: 'bad messages'});
  const clean = {
    model: LLM_MODEL || body.model,
    messages: body.messages,
    stream: body.stream === true,
    temperature: typeof body.temperature === 'number' ? body.temperature : 0.4,
    max_tokens: Math.min(Number(body.max_tokens) || 600, 1200),
    ...(Array.isArray(body.tools) ? {tools: body.tools, tool_choice: body.tool_choice ?? 'auto'} : {}),
  };
  const upstream = await fetch(`${LLM_BASE}/chat/completions`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: `Bearer ${process.env.LLM_API_KEY}`},
    body: JSON.stringify(clean),
  });
  await pipe(upstream, res);
}

// ---- DSH relay -------------------------------------------------------------------------------

function dshToken() {
  if (process.env.DSH_LINK_TOKEN) return process.env.DSH_LINK_TOKEN.trim();
  try {
    return JSON.parse(readFileSync(DSH_TOKEN_FILE, 'utf8')).token;
  } catch {
    return undefined;
  }
}

async function loadWs() {
  try {
    return await import('ws');
  } catch {
    throw new Error('the DSH relay needs the `ws` package: npm install ws');
  }
}

/** `--pair <code>`: trades the code DSH shows for a token, kept in DSH_TOKEN_FILE. */
async function pair(code) {
  if (!/^\d{6}$/.test(code ?? '')) throw new Error('usage: proxy.mjs --pair <6-digit code from /browser-link pair>');
  const {WebSocket} = await loadWs();
  const token = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`${DSH_URL}?pair=${code}`, [AGENT_PROTOCOL]);
    const timer = setTimeout(() => (ws.terminate(), reject(new Error('DSH did not answer'))), 10_000);
    ws.on('message', data => {
      const frame = JSON.parse(String(data));
      if (frame.type === 'link.paired') {
        clearTimeout(timer);
        ws.close(1000, 'paired');
        resolve(frame.token);
      }
    });
    ws.on('close', closeCode => (clearTimeout(timer), reject(new Error(closeCode === CLOSE.unauthorized ? 'the code is wrong or expired' : `DSH closed the link (${closeCode})`))));
    ws.on('error', error => (clearTimeout(timer), reject(new Error(`cannot reach DSH at ${DSH_URL}: ${error.message}`))));
  });
  mkdirSync(dirname(DSH_TOKEN_FILE), {recursive: true, mode: 0o700});
  writeFileSync(DSH_TOKEN_FILE, JSON.stringify({token, url: DSH_URL, paired: new Date().toISOString()}), {mode: 0o600});
  chmodSync(DSH_TOKEN_FILE, 0o600);
  console.log(`paired with DSH; token saved to ${DSH_TOKEN_FILE}`);
}

/** A full-duplex call passed on to the gateway (XIAOAN_VOICE_RELAY): frames both ways as they are. */
let voiceWss;
async function voiceRelay(req, socket, head) {
  const refuse = status => (socket.write(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\n\r\n`), socket.destroy());
  if (req.headers.origin && !EXTENSION_ORIGIN.test(req.headers.origin) && !ALLOWED_ORIGINS.includes(req.headers.origin) && !sitePage(req)) return refuse(403);
  const ticket = new URL(req.url ?? '/', 'http://localhost').searchParams.get('ticket') ?? '';
  if (!/^[\w.-]{8,512}$/.test(ticket) || !(MODEL_URL || LIVECODE_GATEWAY)) return refuse(403);
  if (limited('voice-ticket', clientOf(req))) return refuse(429);
  if (MODEL_URL) {
    const until = modelTickets.get(ticket);
    modelTickets.delete(ticket);
    if (!until || until < Date.now()) return refuse(403);
  }
  const {WebSocket, WebSocketServer} = await loadWs();
  voiceWss ??= new WebSocketServer({noServer: true, maxPayload: 4 * 1024 * 1024});
  voiceWss.handleUpgrade(req, socket, head, client => {
    const upstream = new WebSocket(MODEL_URL || `${LIVECODE_GATEWAY.replace(/^http/, 'ws')}/v1/realtime?ticket=${encodeURIComponent(ticket)}`, {maxPayload: 4 * 1024 * 1024});
    const early = [];
    // Codes a peer may not send (1005, 1006, 1015): a plain end or an error instead.
    const code = c => (c >= 3000 && c < 5000) || [1000, 1001, 1008, 1011, 1013].includes(c) ? c : c === 1005 ? 1000 : 1011;
    const reason = r => String(r ?? '').slice(0, 120);
    client.on('message', (data, binary) => (upstream.readyState === 1 ? upstream.send(data, {binary}) : early.push([data, binary])));
    upstream.on('open', () => {
      for (const [data, binary] of early.splice(0)) upstream.send(data, {binary});
      log('voice relay: call open');
    });
    upstream.on('message', (data, binary) => client.readyState === 1 && client.send(data, {binary}));
    upstream.on('close', (c, r) => client.readyState <= 1 && client.close(code(c), reason(r)));
    upstream.on('unexpected-response', (_r, response) => {
      log('voice relay: gateway refused', response.statusCode);
      client.close(response.statusCode === 401 ? CLOSE.unauthorized : CLOSE.unavailable, 'gateway refused');
    });
    upstream.on('error', error => (log('voice relay:', error.message), client.readyState <= 1 && client.close(CLOSE.unavailable, 'gateway unavailable')));
    client.on('close', (c, r) => {
      if (upstream.readyState === 1) upstream.close(code(c), reason(r));
      else if (upstream.readyState === 0) upstream.terminate();
    });
    client.on('error', () => upstream.terminate());
  });
}
const isVoice = req => VOICE_RELAY && new URL(req.url ?? '/', 'http://localhost').pathname === VOICE_PATH;

/** Relays one visitor's page to DSH. The page never sees the token; only executor frames pass up. */
async function dshRelay(server) {
  const {WebSocket, WebSocketServer} = await loadWs();
  const wss = new WebSocketServer({noServer: true, maxPayload: 256 * 1024, handleProtocols: protocols => (protocols.has(AGENT_PROTOCOL) ? AGENT_PROTOCOL : false)});
  const active = visits;
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const refuse = status => (socket.write(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\n\r\n`), socket.destroy());
    if (isVoice(req)) return void voiceRelay(req, socket, head).catch(() => socket.destroy());
    if (url.pathname !== `${PREFIX}/dsh`) return refuse(404);
    let owner;
    if (!sitePage(req)) {
      if (req.headers.origin && !EXTENSION_ORIGIN.test(req.headers.origin)) return refuse(403);
      const ticket = useTicket(url.searchParams.get('ticket') ?? '');
      if (!ticket) return refuse(403);
      owner = ticket.owner;
    }
    if (limited('dsh', owner && !owner.startsWith('code:') ? owner : clientOf(req))) return refuse(429);
    wss.handleUpgrade(req, socket, head, page => {
      const token = dshToken();
      if (!token) {
        log('dsh relay: not paired; run proxy.mjs --pair <code>');
        return page.close(CLOSE.unavailable, 'not paired');
      }
      if (active.size >= DSH_MAX_VISITORS) return page.close(CLOSE.busy, 'busy');
      if (owner && !owner.startsWith('code:') && [...active].filter(other => other.owner === owner).length >= VISITS_PER_ACCOUNT) return page.close(CLOSE.busy, 'busy');
      const dsh = new WebSocket(`${DSH_URL}?token=${encodeURIComponent(token)}`, [AGENT_PROTOCOL]);
      const session = {page, dsh, owner};
      active.add(session);
      let idle;
      const touch = () => (clearTimeout(idle), (idle = setTimeout(() => page.close(1000, 'idle'), DSH_IDLE_MS)));
      const end = (code, reason) => {
        clearTimeout(idle);
        active.delete(session);
        if (page.readyState <= 1) page.close(code, reason);
        if (dsh.readyState <= 1) dsh.close(1000, 'visitor left');
      };
      const early = [];
      touch();
      page.on('message', (data, binary) => {
        if (binary) return;
        let frame;
        try {
          frame = JSON.parse(String(data));
        } catch {
          return;
        }
        if (!PAGE_FRAMES.has(frame?.type) || (frame.type === 'tool_call' && frame.name !== 'delegate')) return;
        touch();
        const text = JSON.stringify(frame);
        if (dsh.readyState === 1) dsh.send(text);
        else early.push(text);
      });
      dsh.on('open', () => {
        for (const text of early.splice(0)) dsh.send(text);
        log('dsh relay: visitor attached');
      });
      dsh.on('message', (data, binary) => {
        if (!binary && page.readyState === 1) page.send(String(data));
      });
      page.on('close', () => (end(1000, 'closed'), log('dsh relay: visitor left')));
      dsh.on('close', code => {
        if (code === CLOSE.unauthorized) log('dsh relay: DSH refused the token; pair again with --pair');
        end(code === 1000 ? 1000 : code === CLOSE.busy ? CLOSE.busy : CLOSE.unavailable, 'dsh closed');
      });
      dsh.on('error', error => (log('dsh relay:', error.message), end(CLOSE.unavailable, 'dsh unavailable')));
    });
  });
}


function clientOf(req) {
  return (req.headers['x-forwarded-for']?.toString().split(',')[0] ?? req.socket.remoteAddress ?? '').trim();
}

if (flag('--pair')) {
  await pair(option('--pair'));
  process.exit(0);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const origin = req.headers.origin;
  if (origin && (ALLOWED_ORIGINS.includes(origin) || ((CODE_HASHES.length || ACCOUNT_SOURCES.length) && EXTENSION_ORIGIN.test(origin)))) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'origin');
    res.setHeader('access-control-allow-headers', 'content-type, authorization');
    res.setHeader('access-control-allow-methods', 'POST, GET');
  }
  if (req.method === 'OPTIONS') return send(res, 204, '');
  const client = clientOf(req);
  try {
    if (req.method === 'GET' && url.pathname === '/favicon.ico') return send(res, 204, '');
    if (req.method === 'GET' && url.pathname === `${PREFIX}/login-methods`) {
      // An extension's own requests to a host it may reach carry no Origin: it names itself (?ext=), which
      // only decides what its first page offers.
      const ext = /^[a-p]{32}$/.exec(url.searchParams.get('ext') ?? '')?.[0];
      const asker = req.headers.origin ?? (ext ? `chrome-extension://${ext}` : undefined);
      return send(res, 200, {sso: ssoFor(asker), login: loginFor(asker), aw: AW_ON, ...(TRIAL_INVITE ? {trial: {minutes: TRIAL_MINUTES}} : {})}, {'cache-control': 'no-store'});
    }
    // The avatar this service gives the extensions that come without it (XIAOAN_AVATAR_DIR/whale.json).
    if (AVATAR_DIR && req.method === 'GET' && url.pathname === `${PREFIX}/avatars/whale.json`) {
      try {
        const body = readFileSync(join(AVATAR_DIR, 'whale.json'));
        res.writeHead(200, {'content-type': 'application/json', 'cache-control': 'public, max-age=86400'});
        return res.end(body);
      } catch {
        return send(res, 404, {error: 'not found'});
      }
    }
    // The SSO's page itself, with what the extension asked (its own chromiumapp.org address is checked there).
    if (sso && req.method === 'GET' && url.pathname === `${PREFIX}/sso/auth/authorize`) {
      res.writeHead(302, {location: `${SSO.base}/auth/authorize${url.search}`, 'cache-control': 'no-store'});
      return res.end();
    }
    if (ADMIN && (await ADMIN.handle(req, res, url, client))) return;
    if (req.method !== 'POST' || !url.pathname.startsWith(`${PREFIX}/`)) return send(res, 404, {error: 'not found'});
    if (url.pathname === `${PREFIX}/sso/exchange`) return await ssoExchange(req, res, client);
    if (url.pathname === `${PREFIX}/aw/exchange`) return await awExchange(req, res, client);
    if (url.pathname === `${PREFIX}/trial`) return await trialAccount(req, res, client);
    // Anyone else may not spend this site's quota: another site, or a program without a code.
    const caller = await callerOf(req, client);
    if (!sitePage(req) && !caller) {
      const guessing = req.headers.authorization && limited('denied', client);
      return send(res, guessing ? 429 : req.headers.authorization ? 401 : 403, {error: req.headers.authorization ? 'wrong access code' : 'origin not allowed'});
    }
    const rest = url.pathname.slice(PREFIX.length);
    const kind = rest === '/asr-token' ? 'asr-token' : rest === '/voice-ticket' ? 'voice-ticket' : rest.startsWith('/tts/') ? 'tts' : rest.startsWith('/llm/') ? 'llm' : rest === '/ticket' ? 'ticket' : undefined;
    if (!kind) return send(res, 404, {error: 'not found'});
    if (caller?.dshOnly && kind !== 'ticket') return send(res, 403, {error: 'this pass is for DSH only'});
    // Colleagues share an address: an account has limits of its own.
    if (limited(kind, caller?.account ?? client)) return send(res, 429, {error: 'too many requests'}, {'retry-after': '60'});
    if (kind === 'ticket') return send(res, 200, {ticket: issueTicket(ownerOf(caller))}, {'cache-control': 'no-store'});
    if (kind === 'asr-token') return await asrToken(res);
    if (kind === 'voice-ticket') return await voiceTicket(caller, res);
    if (kind === 'tts') return await tts(req, res, rest.slice('/tts'.length));
    return await llm(req, res, rest.slice('/llm'.length));
  } catch (error) {
    log('error', url.pathname, error.message);
    if (!res.headersSent) send(res, error.status ?? 502, {error: error.status ? error.message : 'upstream unavailable'});
    else res.end();
  }
});

if (flag('--dsh')) await dshRelay(server);
else server.on('upgrade', (req, socket, head) => (isVoice(req) ? void voiceRelay(req, socket, head).catch(() => socket.destroy()) : (socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'), socket.destroy())));
server.listen(PORT, HOST, () =>
  log(`AmphionLive proxy on http://127.0.0.1:${server.address().port}, prefix ${PREFIX}${flag('--dsh') ? `, DSH relay to ${DSH_URL}${dshToken() ? '' : ' (not paired yet)'}` : ''}`)
);
