/**
 * The local loopback link: ws://127.0.0.1:<port>/link, subprotocol livecode.agent.v1.
 *
 * Only the extension or a local process may connect: the Origin must be chrome-extension://…, or
 * absent (a program on this computer, such as the server proxy of packages/server relaying for its
 * visitors). Web pages always send their own http(s) Origin and are refused. Either way the client
 * must hold a token from pairing (a 6-digit code shown in DSH, valid five minutes,
 * one attempt), or be an extension the installer trusted: it knows where it put the extension, so
 * it knows its id, and writes that exact origin to `trusted`. Another extension cannot send that
 * origin. Tokens are stored as SHA-256 hashes in ~/.config/livecode/browser-link.json (0600);
 * `forget` revokes them all, trusted extensions included. One browser at a time; a new one replaces
 * the old.
 *
 * The link opens when DSH starts. The browser's tasks go to the session `/browser-link on` (or
 * `pair`) ran in; without one, to the session used last time, or a new session in the directory of
 * the latest one. That session is remembered.
 *
 * While a browser is attached, the page tools it announces in `browser.capabilities` are
 * registered for this agent, and each call is relayed to the page as `browser.request`. On a standing
 * link (nobody talking to AmphionLive in the browser) every session that starts a turn gets them too, so the
 * session in use can act on the page without a command; subagents do not.
 */
import {createHash, randomBytes, randomInt, timingSafeEqual} from 'node:crypto';
import {chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createServer, type IncomingMessage, type Server} from 'node:http';
import {homedir, hostname} from 'node:os';
import {dirname, join} from 'node:path';
import type {Duplex} from 'node:stream';
import {WebSocketServer, type WebSocket} from 'ws';
import type {AgentRegistry, DshAgent, DshContext, SessionController, ToolRuntime} from './dsh.js';
import {BROWSER_PROTOCOL, Peer} from './peer.js';
import {amphionWorkHandoff, type AskHandoff} from './handoff.js';

export const AGENT_PROTOCOL = 'livecode.agent.v1';
export {BROWSER_PROTOCOL};
export const DEFAULT_LINK_PORT = 47613;
export const LINK_CLOSE_UNAUTHORIZED = 4401;
export const LINK_CLOSE_BUSY = 4409;
export const COMMAND = 'browser-link';
const PAIR_CODE_TTL_MS = 5 * 60_000;
const MAX_FRAME_BYTES = 256 * 1024;
const VERSION = '0.2.0';
/** This plugin's release (package.json's version; a test keeps them equal). */
export const PLUGIN_VERSION = '0.1.15';
/** An extension from before the management link does not answer: given up after this long. */
const MANAGE_TIMEOUT_MS = 3000;
/** showPet waits for the pet to be on the desktop: the extension answers within 30 s. */
const SHOW_PET_TIMEOUT_MS = 35_000;
const PET_LIVE = ['off', 'starting', 'on', 'missing', 'elsewhere', 'gone'] as const;
export type PetLive = (typeof PET_LIVE)[number];
const petLiveOf = (value: unknown): PetLive | undefined => (PET_LIVE as readonly unknown[]).includes(value) ? (value as PetLive) : undefined;
const NOT_CONNECTED = 'AmphionLive 现在没有连着：请先打开 Chrome';
const UPDATE_FIRST = '请先更新 AmphionLive';
const AGENT_ID = `dsh-browser-${createHash('sha256').update(hostname()).digest('hex').slice(0, 12)}`;

export interface LinkOptions {
  port?: number;
  storePath?: string;
  log?: (message: string) => void;
  now?: () => number;
  /** A DSH on a server: every visitor gets a session of their own, with the page tools only. */
  server?: ServerOptions;
  /** How a one-time code for the company login is had (Amphion Work in this DSH; handoff.ts). */
  handoff?: AskHandoff;
}

export interface ServerOptions {
  /** What the relay presents (`?token=`); no pairing. */
  token: string;
  /** Visitors at the same time; the next one is told it is busy. */
  maxVisitors?: number;
  /** Working directory of the sessions: an empty one, nothing in it is needed. */
  cwd?: string;
  /** The model, when not the profile's default. */
  provider?: string;
  model?: string;
}

interface Store {
  tokens: {hash: string; created: number}[];
  /** Extension origins that need no pairing (chrome-extension://<id>), written by the installer. */
  trusted?: string[];
  /** The session the browser's tasks go to. */
  session?: string;
}

const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;

/** What Amphion Work's sidebar (or any plugin) reads from livecodeBrowser/status. */
export interface LinkView {
  /** off: the link is not open · waiting: open, no browser · attached: a browser is there. */
  link: 'off' | 'waiting' | 'attached';
  /** conversation: talking to AmphionLive · standing: there for DSH and a phone to use. */
  mode: 'conversation' | 'standing' | null;
  page: {origin: string; title: string} | null;
  /**
   * What the extension told over the management link (null while none is connected, e.g. Chrome
   * is not running): the desktop pet, its account login, and the versions of the parts.
   */
  pet: 'shown' | 'hidden' | 'missing' | null;
  /**
   * How the desktop pet really is (`pet` is only the switch): off · starting · on · missing (not
   * installed) · elsewhere (another Chrome or Chrome user has it) · gone (it ended). Null while no
   * extension is connected, or one before 0.6.23.
   */
  petLive: PetLive | null;
  account: {state: 'ok' | 'expired' | 'none'; name: string | null} | null;
  versions: {plugin: string; extension: string | null; pet: string | null} | null;
}

/** What the extension tells on the management link (protocol's BrowserState, checked here again). */
interface ManagedState {
  pet: 'shown' | 'hidden' | 'missing';
  petLive?: PetLive;
  account: {state: 'ok' | 'expired' | 'none'; name: string | null};
  versions: {extension: string; pet: string | null};
}

const VERSION_TEXT = /^\d+(\.\d+){1,3}$/;
function managedState(frame: Record<string, unknown>): ManagedState | undefined {
  const account = frame.account as {state?: unknown; name?: unknown} | undefined;
  const versions = frame.versions as {extension?: unknown; pet?: unknown} | undefined;
  if (!['shown', 'hidden', 'missing'].includes(frame.pet as string) || !account || !versions) return undefined;
  if (!['ok', 'expired', 'none'].includes(account.state as string)) return undefined;
  if (!(account.name === null || (typeof account.name === 'string' && account.name.length <= 64))) return undefined;
  if (typeof versions.extension !== 'string' || !VERSION_TEXT.test(versions.extension)) return undefined;
  if (!(versions.pet === null || (typeof versions.pet === 'string' && VERSION_TEXT.test(versions.pet)))) return undefined;
  const live = petLiveOf(frame.petLive);
  return {
    pet: frame.pet as ManagedState['pet'],
    ...(live ? {petLive: live} : {}),
    account: {state: account.state as ManagedState['account']['state'], name: account.name as string | null},
    versions: {extension: versions.extension, pet: versions.pet as string | null},
  };
}

export type ManageAnswer = ({ok: true} | {ok: false; message: string}) & {petLive?: PetLive};

/** The stable marker key `@deepseek-ai/dsh-typert-protocol` reads Remote methods from. */
const REMOTE_METHODS = '@deepseek-ai/dsh-typert-protocol/remote-methods';
export const STATUS_SERVICE = 'livecodeBrowserStatus';

/**
 * The root service DSH's API Gateway dispatches `livecodeBrowser/status` to (a stream; `signal` is
 * its cancellation), as Amphion Work's `amphionWork/owner` is served.
 */
export class LinkStatusRemote {
  readonly typertRemote: {readonly service: LinkStatusRemote; readonly serviceKey: string; readonly namespace: string};
  constructor(private readonly link: BrowserLink) {
    this.typertRemote = Object.freeze({service: this, serviceKey: STATUS_SERVICE, namespace: 'livecodeBrowser'});
  }
  status(signal: AbortSignal): AsyncIterable<LinkView> {
    return this.link.watch(signal);
  }
  /** `livecodeBrowser/openSettings`: no arguments; {ok:false, message} in words for the user. */
  openSettings(): {ok: true} | {ok: false; message: string} {
    return this.link.openSettings();
  }
  /** `livecodeBrowser/setPet` {show}: shows or hides the desktop pet (the extension's own switch). */
  setPet(input: unknown): Promise<ManageAnswer> {
    const show = (input as {show?: unknown} | null | undefined)?.show;
    if (typeof show !== 'boolean') return Promise.resolve({ok: false, message: '参数不对'});
    return this.link.manage({op: 'pet', show});
  }
  /** `livecodeBrowser/login`: opens the account login in Chrome; its outcome shows in `status`. */
  login(): Promise<ManageAnswer> {
    return this.link.manage({op: 'login'});
  }
  /**
   * `livecodeBrowser/showPet`: no arguments. The pet switched on and brought out now (started again
   * at once if it ended), back in the bottom right corner of the main screen, saying 「我在这儿」.
   * Answers once it is on the desktop or cannot be, within about 30 s: {ok, petLive, message?}.
   */
  showPet(): Promise<ManageAnswer> {
    return this.link.manage({op: 'showPet'});
  }
}
Object.defineProperty(LinkStatusRemote.prototype, REMOTE_METHODS, {
  configurable: true,
  value: Object.freeze({version: 1, methods: Object.freeze([
    Object.freeze({method: 'status', mode: 'stream', invocation: Object.freeze({kind: 'direct'})}),
    // No mode: a plain call (any mode is taken for a stream by the Gateway).
    Object.freeze({method: 'openSettings', invocation: Object.freeze({kind: 'direct'})}),
    Object.freeze({method: 'setPet', invocation: Object.freeze({kind: 'direct'})}),
    Object.freeze({method: 'login', invocation: Object.freeze({kind: 'direct'})}),
    Object.freeze({method: 'showPet', invocation: Object.freeze({kind: 'direct'})}),
  ])}),
});

export class BrowserLink {
  private server: Server | undefined;
  private readonly wss = new WebSocketServer({noServer: true, maxPayload: MAX_FRAME_BYTES});
  /** The browser of this computer (one at a time). */
  private peer: Peer | undefined;
  /** Server mode: every visitor, and how many are being let in. */
  private readonly visitors = new Set<Peer>();
  private entering = 0;
  private agent: DshAgent | undefined;
  /** Sessions that have started a turn: a standing link gives them the page tools. */
  private readonly used = new Set<DshAgent>();
  private pairCode: {code: string; expires: number} | undefined;
  /** The extension's management link (one at a time), and what it last told. */
  private manager: WebSocket | undefined;
  private managed: ManagedState | undefined;
  private readonly asked = new Map<string, (answer: ManageAnswer) => void>();
  private askSeq = 0;
  /** A code is being asked of Amphion Work: one at a time. */
  private handing = false;
  private readonly handoff: AskHandoff;
  private readonly log: (message: string) => void;
  private readonly now: () => number;

  constructor(
    private readonly ctx: DshContext,
    private readonly options: LinkOptions = {}
  ) {
    this.log = message => options.log?.(`[livecode-browser] ${message}`);
    this.now = options.now ?? Date.now;
    this.handoff = options.handoff ?? amphionWorkHandoff(ctx);
  }

  get port(): number {
    const bound = this.server?.address();
    if (bound && typeof bound === 'object') return bound.port;
    const env = Number(process.env.LIVECODE_BROWSER_PORT);
    return this.options.port ?? (Number.isInteger(env) && env > 1023 ? env : DEFAULT_LINK_PORT);
  }

  get attached(): boolean {
    return this.peer !== undefined || this.visitors.size > 0;
  }

  async command(agent: DshAgent, action: string): Promise<string> {
    switch (action) {
      case '':
      case 'status':
        return this.describe();
      case 'on':
        await this.start(agent);
        return this.describe();
      case 'pair': {
        await this.start(agent);
        const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
        this.pairCode = {code, expires: this.now() + PAIR_CODE_TTL_MS};
        return `浏览器配对码：${code}（5 分钟内有效，只能尝试一次）。在 AmphionLive Browser 插件的引导页或设置里输入。`;
      }
      case 'off':
        await this.stop();
        return '浏览器连接已关闭。';
      case 'settings': {
        const opened = this.openSettings();
        return opened.ok ? '已在 Chrome 里打开 AmphionLive 设置。' : opened.message;
      }
      case 'forget':
        this.writeStore({...this.readStore(), tokens: [], trusted: []});
        this.peer?.ws.close(LINK_CLOSE_UNAUTHORIZED, 'revoked');
        return '已撤销所有浏览器配对，插件需要重新配对。';
      default:
        return `未知操作「${action}」。可用：/${COMMAND} on | pair | off | status | settings | forget`;
    }
  }

  // ---- what other plugins see (Amphion Work's sidebar): livecodeBrowser/status ----------------

  private readonly watchers = new Set<() => void>();

  /** Where AmphionLive stands, as JSON. */
  view(): LinkView {
    const peer = this.peer;
    const managed = this.manager ? this.managed : undefined;
    return {
      link: !this.server ? 'off' : peer ? 'attached' : 'waiting',
      mode: peer ? (peer.standing ? 'standing' : 'conversation') : null,
      page: peer?.currentPage() ?? null,
      pet: managed?.pet ?? null,
      petLive: managed?.petLive ?? null,
      account: managed ? {...managed.account} : null,
      versions: managed ? {plugin: PLUGIN_VERSION, ...managed.versions} : null,
    };
  }

  /** The view now and after every change, until `signal` ends. */
  async *watch(signal: AbortSignal): AsyncIterable<LinkView> {
    let wake: (() => void) | undefined;
    const changed = () => wake?.();
    this.watchers.add(changed);
    try {
      let last = '';
      while (!signal.aborted) {
        const view = this.view();
        const mark = JSON.stringify(view);
        if (mark !== last) {
          last = mark;
          yield view;
        }
        await new Promise<void>(resolve => {
          wake = resolve;
          signal.addEventListener('abort', () => resolve(), {once: true});
        });
      }
    } finally {
      this.watchers.delete(changed);
    }
  }

  /**
   * Opens AmphionLive's settings in the browser (Amphion Work's sidebar, `/browser-link settings`): through
   * the management link when it is there, else the browser attached for tasks.
   */
  openSettings(): {ok: true} | {ok: false; message: string} {
    const ws = this.manager?.readyState === 1 ? this.manager : this.peer?.ws.readyState === 1 ? this.peer.ws : undefined;
    if (!ws) return {ok: false, message: `${NOT_CONNECTED}。`};
    ws.send(JSON.stringify({type: 'browser.open', session_id: 'link', what: 'settings'}));
    return {ok: true};
  }

  /** Asks the extension for one of the two things it lets DSH do; the answer, or why there is none. */
  manage(request: {op: 'pet'; show: boolean} | {op: 'login'} | {op: 'showPet'}): Promise<ManageAnswer> {
    const ws = this.manager;
    if (!ws || ws.readyState !== 1) return Promise.resolve({ok: false, message: NOT_CONNECTED});
    // An extension before 0.6.23 tells no petLive and cannot bring the pet out.
    if (request.op === 'showPet' && this.managed && !this.managed.petLive) return Promise.resolve({ok: false, message: UPDATE_FIRST});
    const id = `m${++this.askSeq}`;
    return new Promise<ManageAnswer>(resolve => {
      const timer = setTimeout(() => {
        this.asked.delete(id);
        resolve({ok: false, message: UPDATE_FIRST});
      }, request.op === 'showPet' ? SHOW_PET_TIMEOUT_MS : MANAGE_TIMEOUT_MS);
      this.asked.set(id, answer => {
        clearTimeout(timer);
        this.asked.delete(id);
        resolve(answer);
      });
      ws.send(JSON.stringify({type: 'browser.settings', id, ...request}));
    });
  }

  /** The management link: no session, no tools; the extension's state and answers only. */
  private attachManager(ws: WebSocket): void {
    const old = this.manager;
    this.manager = ws;
    this.managed = undefined;
    old?.close(1000, 'replaced by another browser');
    ws.on('message', (data, binary) => {
      if (binary || this.manager !== ws) return;
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (frame.type === 'ping') return void ws.send(JSON.stringify({type: 'pong'}));
      if (frame.type === 'browser.state') {
        const state = managedState(frame);
        if (!state) return;
        this.managed = state;
        return this.changed();
      }
      if (frame.type === 'browser.handoff') return void this.handOver(ws, frame.id);
      if (frame.type === 'browser.settings.result' && typeof frame.id === 'string') {
        const message = typeof frame.message === 'string' ? frame.message.slice(0, 300) : '';
        const live = petLiveOf(frame.petLive);
        const petLive = live ? {petLive: live} : {};
        this.asked.get(frame.id)?.(frame.ok === true ? {ok: true, ...petLive} : {ok: false, message: message || 'AmphionLive 没能完成', ...petLive});
      }
    });
    ws.on('close', () => {
      if (this.manager !== ws) return;
      this.manager = undefined;
      this.managed = undefined;
      for (const answer of [...this.asked.values()]) answer({ok: false, message: NOT_CONNECTED});
      this.changed();
    });
    // From 0.6.22: this plugin can hand over the company login (browser.handoff); an older one says nothing, and is not asked.
    ws.send(JSON.stringify({type: 'browser.handoff.ready'}));
    this.log('management link attached');
    this.changed();
  }

  /**
   * `browser.handoff` on the management link (and only there): a one-time code from Amphion Work for
   * AmphionLive's server, or {ok:false}. The code goes to the extension and nowhere else, not into the log.
   */
  private async handOver(ws: WebSocket, id: unknown): Promise<void> {
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(id)) return;
    let given: Awaited<ReturnType<AskHandoff>>;
    if (this.handing) given = undefined;
    else {
      this.handing = true;
      try {
        given = await this.handoff().catch(() => undefined);
      } finally {
        this.handing = false;
      }
    }
    if (this.manager !== ws || ws.readyState !== 1) return;
    ws.send(JSON.stringify(given ? {type: 'browser.handoff.result', id, ok: true, code: given.code, ...(given.name ? {name: given.name} : {})} : {type: 'browser.handoff.result', id, ok: false}));
    this.log(given ? 'company login handed to the browser' : 'no company login to hand over');
  }

  changed(): void {
    for (const watcher of this.watchers) watcher();
  }

  describe(): string {
    if (!this.server) return `浏览器连接：未开启。用 /${COMMAND} on 开启；第一次使用先执行 /${COMMAND} pair。`;
    const here = this.agent ? '本会话' : '浏览器连上时自动选会话';
    const store = this.readStore();
    const paired = store.tokens.length + (store.trusted?.length ?? 0);
    const state = this.attached ? '插件已连接' : paired ? '等待插件连接' : `还没有配对的插件，执行 /${COMMAND} pair`;
    return `浏览器连接：已开启（127.0.0.1:${this.port}，${here}），${state}。`;
  }

  private async start(agent: DshAgent): Promise<void> {
    if (this.agent && this.agent !== agent) {
      // Another session takes over: the attached browser reconnects to it.
      this.peer?.ws.close(1012, 'session changed');
      this.detach();
    }
    this.agent = agent;
    this.remember(agent.session.id);
    if (!this.server) await this.listen();
  }

  /** Opens the link without a session: the first browser that connects gets one (adoptSession). */
  async open(): Promise<void> {
    if (!this.server) await this.listen();
  }

  private adopting: Promise<DshAgent | undefined> | undefined;

  /** The session for a browser that connected while none was chosen: remembered, or a new one. */
  private adoptSession(): Promise<DshAgent | undefined> {
    this.adopting ??= (async () => {
      let sessions: SessionController | undefined;
      try {
        sessions = this.ctx.get('sessionController') as SessionController | undefined;
      } catch {
        sessions = undefined;
      }
      if (!sessions?.resolveAgent) {
        this.log('no session controller: run /browser-link on in a session');
        return undefined;
      }
      const resolve = async (id: string) => {
        const result = await sessions.resolveAgent(id).catch((error): {error: {code?: string; message?: string}} => ({error: {message: String(error)}}));
        if ('agent' in result) return result.agent;
        this.log(`session ${id}: ${result.error.code ?? result.error.message ?? 'unavailable'}`);
        return undefined;
      };
      const remembered = this.readStore().session;
      let agent = remembered ? await resolve(remembered) : undefined;
      if (!agent) {
        const {items} = await sessions.list({}).catch(() => ({items: []}));
        const latest = [...items].filter(item => item.origin !== 'subagent' && !item.parentSessionId).sort((a, b) => b.updatedAt - a.updatedAt)[0];
        const created = await sessions.create(latest?.cwd ? {cwd: latest.cwd} : {}).catch(error => {
          this.log(`could not create a session: ${String(error)}`);
          return undefined;
        });
        if (created) agent = await resolve(created.sessionId);
      }
      if (agent) {
        this.agent = agent;
        this.remember(agent.session.id);
        this.log(`browser tasks go to session ${agent.session.id}`);
      }
      return agent;
    })().finally(() => {
      this.adopting = undefined;
    });
    return this.adopting;
  }

  /** A turn is starting in a session (`agent/status`), before its tools are collected. */
  turnStarted(agent: DshAgent): void {
    const header = agent.session.header;
    if (this.options.server || header?.origin === 'subagent' || header?.parentSession) return;
    this.used.add(agent);
    this.peer?.follow(agent);
  }

  /** The agent went away (its session closed): the next browser gets the session again. */
  forgetAgent(agent: DshAgent): void {
    this.used.delete(agent);
    this.peer?.drop(agent);
    if (this.agent !== agent) return;
    this.peer?.ws.close(1012, 'session closed');
    this.detach();
    this.agent = undefined;
  }

  private remember(session: string): void {
    const store = this.readStore();
    if (store.session === session) return;
    this.writeStore({...store, session});
  }

  async stop(): Promise<void> {
    this.pairCode = undefined;
    this.manager?.close(1000, 'link turned off');
    this.manager = undefined;
    this.managed = undefined;
    this.peer?.ws.close(1000, 'link turned off');
    this.detach();
    for (const visitor of this.visitors) visitor.ws.close(1001, 'server stopping');
    const server = this.server;
    this.server = undefined;
    for (const client of this.wss.clients) client.terminate();
    await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()));
    this.agent = undefined;
    this.changed();
  }

  private listen(): Promise<void> {
    const server = createServer((_request, response) => {
      response.writeHead(426, {'content-type': 'text/plain'});
      response.end('AmphionLive browser link: WebSocket only\n');
    });
    server.on('upgrade', (request, socket, head) => this.upgrade(request, socket, head));
    return new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.options.port ?? this.port, '127.0.0.1', () => {
        server.off('error', reject);
        this.server = server;
        this.log(`listening on 127.0.0.1:${this.port}`);
        this.changed();
        resolve();
      });
    });
  }

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const refuse = (status: number) => {
      socket.write(`HTTP/1.1 ${status} ${status === 403 ? 'Forbidden' : 'Bad Request'}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const origin = request.headers.origin ?? '';
    const protocols = String(request.headers['sec-websocket-protocol'] ?? '').split(',').map(p => p.trim());
    if (url.pathname !== '/link' || !protocols.includes(AGENT_PROTOCOL)) return refuse(400);
    // The extension, or a local program (no Origin): web pages always send their own http(s) origin.
    if (origin !== '' && !EXTENSION_ORIGIN.test(origin)) {
      this.log(`refused origin ${origin || '(none)'}`);
      return refuse(403);
    }
    this.wss.handleUpgrade(request, socket, head, ws => {
      if (this.options.server) {
        // Behind the relay only: the one token it was given, no pairing, no trusted extension.
        const given = url.searchParams.get('token') ?? '';
        if (origin !== '' || !sameText(hashToken(given), hashToken(this.options.server.token))) return ws.close(LINK_CLOSE_UNAUTHORIZED, 'wrong token');
        return void this.attach(ws);
      }
      const token = url.searchParams.get('token');
      const code = url.searchParams.get('pair');
      if (code !== null) {
        const pending = this.pairCode;
        this.pairCode = undefined; // one attempt per code, right or wrong
        if (!pending || pending.expires < this.now() || !sameText(pending.code, code)) {
          ws.close(LINK_CLOSE_UNAUTHORIZED, 'pairing code wrong or expired');
          return;
        }
        const fresh = randomBytes(32).toString('base64url');
        const store = this.readStore();
        store.tokens.push({hash: hashToken(fresh), created: this.now()});
        this.writeStore(store);
        ws.send(JSON.stringify({type: 'link.paired', token: fresh}));
        this.log('paired a browser');
      } else if (token === null && origin !== '' && this.readStore().trusted?.includes(origin)) {
        // The extension the installer put on this computer: no pairing.
      } else if (!token || !this.readStore().tokens.some(t => sameText(t.hash, hashToken(token)))) {
        ws.close(LINK_CLOSE_UNAUTHORIZED, 'not paired');
        return;
      }
      if (url.searchParams.get('manage') === '1') return this.attachManager(ws);
      void this.attach(ws, url.searchParams.get('standing') === '1');
    });
  }

  /**
   * `standing`: the browser with no conversation of its own, there so that DSH (and a phone following
   * the session) can use its page tools. A conversation's link takes over from it, never the reverse.
   */
  private async attach(ws: WebSocket, standing = false): Promise<void> {
    if (this.options.server) return this.attachVisitor(ws, this.options.server);
    const agent = this.agent ?? (await this.adoptSession());
    if (ws.readyState !== 1) return;
    if (!agent) return void ws.close(1013, 'no session');
    if (standing && this.peer && !this.peer.standing) return void ws.close(LINK_CLOSE_BUSY, 'a conversation is attached');
    this.peer?.ws.close(1000, 'replaced by another browser');
    this.detach();
    const peer = new Peer(this.ctx, agent, ws, {agentId: AGENT_ID, name: `${hostname()} · DSH`, version: VERSION}, this.log, standing);
    this.peer = peer;
    peer.onChange = () => this.changed();
    ws.on('close', () => {
      if (this.peer === peer) this.detach();
    });
    // A browser that connects (or reconnects) later: the sessions already in use get its tools.
    for (const used of this.used) peer.follow(used);
    peer.hello();
    this.log('browser attached');
  }

  private detach(): void {
    this.peer?.dispose();
    this.peer = undefined;
    this.changed();
  }

  /**
   * A visitor of a server: a new session that ends with the connection, so nobody meets what an
   * earlier visitor said. Whatever tools the profile has, only the page tools run in it: the guard is
   * DSH's own final check, which no listener can turn back into permission.
   */
  private async attachVisitor(ws: WebSocket, server: ServerOptions): Promise<void> {
    if (this.visitors.size + this.entering >= (server.maxVisitors ?? 4)) return void ws.close(LINK_CLOSE_BUSY, 'busy');
    this.entering += 1;
    let owned: {agent: DshAgent; dispose(): unknown} | undefined;
    try {
      const agents = this.ctx.get('agents') as AgentRegistry;
      const agentOptions = {...(server.provider ? {provider: server.provider} : {}), ...(server.model ? {model: server.model} : {})};
      owned = await agents.create({
        sessionId: `xiaoan-${randomBytes(12).toString('hex')}`,
        meta: {cwd: server.cwd ?? process.cwd()},
        ...(Object.keys(agentOptions).length ? {agentOptions} : {}),
      });
      const tools = owned.agent.ctx.get('tools') as ToolRuntime;
      if (!tools.guard) throw new Error('this DSH has no tool guard');
      tools.guard(call => (/^browser_[a-z]+$/.test(call.name) ? undefined : 'Only the page tools (browser_*) are available here.'));
    } catch (error) {
      this.log(`visitor refused: ${String(error)}`);
      await owned?.dispose();
      return void ws.close(1013, 'no session');
    } finally {
      this.entering -= 1;
    }
    const {agent, dispose} = {agent: owned.agent, dispose: () => owned!.dispose()};
    if (ws.readyState !== 1) return void (await dispose());
    const peer = new Peer(this.ctx, agent, ws, {agentId: AGENT_ID, name: '云端', version: VERSION}, this.log);
    this.visitors.add(peer);
    ws.on('close', () => {
      this.visitors.delete(peer);
      peer.dispose();
      void Promise.resolve(dispose()).catch(error => this.log(`session not disposed: ${String(error)}`));
      this.log(`visitor left (${this.visitors.size} here)`);
    });
    peer.hello();
    this.log(`visitor attached (${this.visitors.size} here)`);
  }

  // ---- tokens ------------------------------------------------------------------------------

  private get storePath(): string {
    return this.options.storePath ?? join(homedir(), '.config', 'littlea', 'browser-link.json');
  }

  private readStore(): Store {
    try {
      if (!existsSync(this.storePath)) return {tokens: []};
      const parsed = JSON.parse(readFileSync(this.storePath, 'utf8')) as Partial<Store>;
      return {
        ...(typeof parsed.session === 'string' ? {session: parsed.session} : {}),
        tokens: Array.isArray(parsed.tokens) ? parsed.tokens.filter(t => typeof t?.hash === 'string') : [],
        trusted: Array.isArray(parsed.trusted) ? parsed.trusted.filter(o => typeof o === 'string' && EXTENSION_ORIGIN.test(o)) : [],
      };
    } catch {
      return {tokens: []};
    }
  }

  private writeStore(store: Store): void {
    mkdirSync(dirname(this.storePath), {recursive: true, mode: 0o700});
    writeFileSync(this.storePath, JSON.stringify(store), {mode: 0o600});
    chmodSync(this.storePath, 0o600);
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
