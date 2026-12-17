/**
 * Executor: DSH on this computer, over the local loopback link (protocol package, "local loopback
 * link"). The browser plays the gateway's part of livecode.agent.v1, so DSH runs the work through
 * the same remote executor that serves the phone, and asks for page actions with browser.* frames.
 *
 * The same link also reaches a DSH through a website's own proxy (`site-dsh`, used by the site
 * SDK): the proxy holds the pairing token and relays the frames, so the page connects without one.
 * DSH may then run on the site's server or, for development, on the computer serving the site.
 */
import {refusedText} from '../../presets.js';
import {
  AGENT_PROTOCOL,
  BROWSER_ACTIONS,
  BROWSER_TOOLS,
  BROWSER_PROTOCOL,
  LINK_CLOSE_UNAUTHORIZED,
  LINK_PAIR_CODE,
  LINK_PATH,
  LOCAL_LINK_PORT,
  parseAgentFrame,
  parseLinkPaired,
  readToolEvent,
  type AgentFrame,
  type BrowserRequest,
  type BrowserResult,
  type DelegateKind,
  type LinkFrame,
} from '@littlea/protocol';
import type {
  Sensitive,
  Executor,
  ExecutorEvent,
  ExecutorState,
  ImplEnv,
  ImplFactory,
  KeyValueStore,
  Unsubscribe,
} from '../../types.js';
import {dshPass} from '../../dsh-pass.js';
import {DISTRIBUTION} from '../../distribution.js';
import {t} from '../../i18n.js';

// Only advertised over the active extension connection. The shared protocol, standing
// connection and DSH's own instructions keep their normal tool descriptions.
const conversationHints: Partial<Record<BrowserRequest['action'], string>> = {
  snapshot: 'Use the signed-in browser tab for web tasks. For mail use webmail and apply edits to the same draft.',
  navigate: 'For public search open a search results URL with the encoded query. Keep private data out of public searches.',
  read: 'Read results and sources before answering. After sending mail check for a success message.',
  fill: 'Use site search for private or site-specific queries. Never guess recipients.',
  click: 'Only send when explicitly requested. Stop at a draft otherwise. Never repeat an uncertain send.',
};
const conversationTools = BROWSER_TOOLS.map(tool => ({
  ...tool, description: [tool.description, conversationHints[tool.action]].filter(Boolean).join(' '),
}));

export const TOKEN_KEY = 'exec-local-dsh.token';
/** Set when DSH let this extension in without a token: its installer trusted it. */
export const TRUSTED_KEY = 'exec-local-dsh.trusted';

/** Whether this browser can reach DSH without asking for a code: paired, or trusted by the installer. */
export async function isLinked(storage: ImplEnv['storage']): Promise<boolean> {
  return Boolean((await storage.get(TOKEN_KEY)) || (await storage.get(TRUSTED_KEY)));
}

export type LinkProbe = 'linked' | 'unpaired' | 'offline';

/**
 * Chrome records failed WebSocket handshakes as extension errors even with an error listener.
 * BrowserLink answers ordinary HTTP with 426 (Upgrade Required), including before pairing.
 * Keep credentials out of discovery and never follow redirects to another host.
 */
export async function localDshAvailable(port = LOCAL_LINK_PORT): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${LINK_PATH}`, {
      method: 'HEAD', credentials: 'omit', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(1000),
    });
    return response.status === 426;
  } catch {
    return false;
  }
}

/**
 * Tries the link once, as the extension would: 'linked' when DSH lets it in (with its token, or
 * trusted without one), 'unpaired' when DSH asks for pairing, 'offline' when DSH is not reachable.
 */
export async function probeLocalDsh(env: Pick<ImplEnv, 'WebSocket' | 'storage'>, port = LOCAL_LINK_PORT): Promise<LinkProbe> {
  if (DISTRIBUTION.probeDshHttp && !(await localDshAvailable(port))) return 'offline';
  return new Promise<LinkProbe>(resolve => {
    void (async () => {
      const token = await env.storage.get(TOKEN_KEY);
      let socket: WebSocket;
      try {
        socket = new env.WebSocket(linkUrl(port, token ? `token=${encodeURIComponent(token)}` : ''), [AGENT_PROTOCOL]);
      } catch {
        return resolve('offline');
      }
      let done = false;
      const finish = (result: LinkProbe) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => { socket.close(); finish('offline'); }, READY_TIMEOUT_MS);
      socket.addEventListener('message', async event => {
        if (parseAgentFrame(event.data)?.type !== 'agent.hello') return;
        if (!token) await env.storage.set(TRUSTED_KEY, '1');
        socket.close(1000, 'probe');
        finish('linked');
      });
      socket.addEventListener('close', async event => {
        if (event.code === LINK_CLOSE_UNAUTHORIZED) {
          await env.storage.set(TOKEN_KEY, undefined);
          await env.storage.set(TRUSTED_KEY, undefined);
          finish('unpaired');
        } else finish('offline');
      });
    })();
  });
}
const READY_TIMEOUT_MS = 10_000;
const BACKOFF = [1000, 2000, 5000, 10_000, 30_000];
/** Close codes of the site proxy's relay (packages/server/proxy.mjs). */
export const RELAY_CLOSE_BUSY = 4409;
export const RELAY_CLOSE_UNAVAILABLE = 4503;

/** Where the link is: DSH on this computer (paired, token kept here), or a site's relay. */
/** pass: no access code of its own; it shows a 4Hz account's DSH pass (dsh-pass.ts), which comes with the call. */
type Target = {kind: 'local'; port: number; standing?: boolean} | {kind: 'relay'; url: string; accessCode?: string; pass?: boolean};

function linkUrl(port: number, query: string): string {
  return `ws://127.0.0.1:${port}${LINK_PATH}?${query}`;
}

function portOf(config: Readonly<Record<string, string>>): number {
  const port = Number(config.port);
  return Number.isInteger(port) && port > 1023 && port < 65536 ? port : LOCAL_LINK_PORT;
}

/**
 * Pairs with DSH using the code it shows (`/browser-link pair`), and keeps the token. Resolves with
 * the DSH workspace name, or rejects with a message for the user.
 */
export async function pairLocalDsh(
  code: string,
  env: Pick<ImplEnv, 'WebSocket' | 'storage'>,
  port = LOCAL_LINK_PORT
): Promise<string> {
  if (!LINK_PAIR_CODE.test(code)) throw new Error(t('配对码是 6 位数字'));
  if (DISTRIBUTION.probeDshHttp && !(await localDshAvailable(port))) {
    throw new Error(t('连不上这台电脑的 {app}', {app: DISTRIBUTION.dshApp}));
  }
  return new Promise<string>((resolve, reject) => {
    let socket: WebSocket;
    try {
      socket = new env.WebSocket(linkUrl(port, `pair=${code}`), [AGENT_PROTOCOL]);
    } catch {
      reject(new Error(t('连不上这台电脑的 {app}', {app: DISTRIBUTION.dshApp})));
      return;
    }
    let paired = false;
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error(t('这台电脑的 {app} 没有响应', {app: DISTRIBUTION.dshApp})));
    }, READY_TIMEOUT_MS);
    socket.addEventListener('message', async event => {
      const pairedFrame = parseLinkPaired(event.data);
      if (pairedFrame) {
        paired = true;
        await env.storage.set(TOKEN_KEY, pairedFrame.token);
        return;
      }
      const frame = parseAgentFrame(event.data);
      if (frame?.type === 'agent.hello' && paired) {
        clearTimeout(timer);
        socket.close(1000, 'paired');
        resolve(frame.workspace || frame.name);
      }
    });
    socket.addEventListener('close', event => {
      clearTimeout(timer);
      if (paired) return;
      reject(
        new Error(
          event.code === LINK_CLOSE_UNAUTHORIZED
            ? t('配对码不对或已过期，请在 {app} 里重新显示配对码', {app: DISTRIBUTION.dshApp})
            : t('连不上这台电脑的 {app}：请确认 {app} 已打开，并且{add}', {app: DISTRIBUTION.dshApp, add: t(DISTRIBUTION.dshAdd)})
        )
      );
    });
  });
}

class LocalDshExecutor implements Executor {
  private socket: WebSocket | undefined;
  private closed = true;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private sessionId = '';
  private frameSeq = 0;
  private online = false;
  private page: {origin: string; title: string; permitted: boolean} | undefined;
  private readonly listeners = new Set<(event: ExecutorEvent) => void>();
  private offPass: (() => void) | undefined;

  constructor(
    private readonly target: Target,
    private readonly env: ImplEnv
  ) {}

  on(listener: (event: ExecutorEvent) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Through AmphionLive's cloud (a code or a pass), or a site's own service: whole sentences, so each reads right in English. */
  private get cloud(): boolean {
    return this.target.kind === 'relay' && Boolean(this.target.accessCode || this.target.pass);
  }

  private emit(event: ExecutorEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private state(state: ExecutorState): void {
    this.emit({type: 'state', state});
  }

  async connect(): Promise<void> {
    if (!this.closed) return;
    this.closed = false;
    this.attempt = 0;
    if (this.target.kind === 'relay' && this.target.pass) {
      this.offPass = dshPass.on(() => {
        if (this.closed || this.online || this.socket) return;
        clearTimeout(this.retryTimer);
        this.attempt = 0;
        void this.open();
      });
    }
    await this.open();
  }

  private async open(): Promise<void> {
    if (this.closed) return;
    let url: string;
    if (this.target.kind === 'local') {
      if (DISTRIBUTION.probeDshHttp && !(await localDshAvailable(this.target.port))) {
        return this.retry(t('{app} 没有打开（打开后会自动连上）', {app: DISTRIBUTION.dshApp}));
      }
      // Without a token it may still be let in: the installer can trust this extension by its id.
      // If not, DSH refuses (4401) and it asks for pairing.
      const token = await this.env.storage.get(TOKEN_KEY);
      if (this.closed) return;
      // Standing: no conversation of its own, only the page tools for DSH (and a phone following it).
      url = linkUrl(this.target.port, [token ? `token=${encodeURIComponent(token)}` : '', this.target.standing ? 'standing=1' : ''].filter(Boolean).join('&'));
    } else {
      url = this.target.url;
    }
    this.state({state: 'connecting'});
    const code = this.target.kind === 'relay' ? (this.target.pass ? dshPass.get() : this.target.accessCode) : undefined;
    if (this.target.kind === 'relay' && this.target.pass && !code) {
      // The pass comes with the call: it connects then (connect() listens for it).
      this.state({state: 'offline', reason: t('开始通话后连上云端')});
      return;
    }
    if (this.target.kind === 'relay' && code) {
      // The socket cannot carry the code in a header: it is traded for a one-time ticket first.
      const ticket = await this.ticket(this.target.url, code);
      if (this.closed) return;
      if ('reason' in ticket) return this.retry(ticket.reason);
      url = `${url}?ticket=${encodeURIComponent(ticket.ticket)}`;
    }
    let socket: WebSocket;
    try {
      socket = new this.env.WebSocket(url, [AGENT_PROTOCOL]);
    } catch {
      this.retry(this.target.kind === 'local' ? t('连不上这台电脑的 {app}', {app: DISTRIBUTION.dshApp}) : this.cloud ? t('连不上云端') : t('连不上网站服务'));
      return;
    }
    this.socket = socket;
    this.online = false;
    const ready = setTimeout(() => {
      if (this.socket === socket && !this.online) socket.close();
    }, READY_TIMEOUT_MS);
    socket.addEventListener('message', event => {
      if (this.socket !== socket) return;
      const frame = parseAgentFrame(event.data);
      if (frame) this.receive(frame);
    });
    socket.addEventListener('close', async event => {
      clearTimeout(ready);
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.online = false;
      if (this.closed) return;
      if (this.target.kind === 'relay') {
        this.retry(
          event.code === RELAY_CLOSE_BUSY
            ? this.target.accessCode ? t('云端正忙，稍后会自动重试') : t('AmphionLive 正在帮别的访客办事，稍后再试')
            : event.code === LINK_CLOSE_UNAUTHORIZED || event.code === RELAY_CLOSE_UNAVAILABLE
              ? this.cloud ? t('云端暂时不可用') : t('网站服务暂时不可用')
              : this.cloud ? t('和云端断开了') : t('和网站服务断开了')
        );
        return;
      }
      if (event.code === LINK_CLOSE_UNAUTHORIZED) {
        await this.env.storage.set(TOKEN_KEY, undefined);
        await this.env.storage.set(TRUSTED_KEY, undefined);
        this.state({state: 'pairing'});
        return;
      }
      this.retry(t('{app} 没有打开（打开后会自动连上）', {app: DISTRIBUTION.dshApp}));
    });
  }

  private async ticket(url: string, accessCode: string): Promise<{ticket: string} | {reason: string}> {
    try {
      const response = await this.env.fetch(url.replace(/^ws/, 'http').replace(/\/dsh$/, '/ticket'), {method: 'POST', headers: {Authorization: `Bearer ${accessCode}`}});
      if (response.status === 401 || response.status === 403)
        return {reason: this.target.kind === 'relay' && this.target.pass ? t('云端没认出这次通话，重新开始通话再试') : refusedText(accessCode)};
      if (response.status === 429) return {reason: t('请求太频繁，稍后再试')};
      const body = (await response.json().catch(() => ({}))) as {ticket?: string};
      return response.ok && body.ticket ? {ticket: body.ticket} : {reason: t('云端暂时不可用')};
    } catch {
      return {reason: t('连不上云端')};
    }
  }

  private retry(reason: string): void {
    if (this.closed) return;
    const inMs = BACKOFF[Math.min(this.attempt, BACKOFF.length - 1)]!;
    this.attempt += 1;
    this.state({state: 'offline', reason, retryInMs: inMs});
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.open(), inMs);
  }

  private send(frame: LinkFrame): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== 1) return false;
    socket.send(JSON.stringify(frame));
    return true;
  }

  private receive(frame: AgentFrame): void {
    switch (frame.type) {
      case 'agent.hello':
        this.attempt = 0;
        this.sessionId = `s-${Date.now().toString(36)}`;
        this.send({type: 'agent.ready'});
        this.send({type: 'session.attach', session_id: this.sessionId, mode: 'delegation'});
        this.online = true;
        if (this.target.kind === 'local') void this.env.storage.get(TOKEN_KEY).then(token => token ? undefined : this.env.storage.set(TRUSTED_KEY, '1'));
        this.sendCapabilities();
        this.state({
          state: 'online',
          name: this.target.kind === 'relay' ? (this.cloud ? t('云端') : t('网站服务')) : frame.workspace ? `${DISTRIBUTION.dshApp} · ${frame.workspace}` : `${DISTRIBUTION.dshApp}`,
        });
        return;
      case 'input.text':
        this.emit({type: 'tool', event: readToolEvent(frame.text)});
        return;
      case 'task.update':
        this.emit({
          type: 'task',
          update: {
            taskId: frame.task_id,
            status: frame.status,
            title: frame.title,
            detail: frame.detail,
            steps: frame.steps ?? [],
            ...(frame.summary ? {summary: frame.summary} : {}),
            ...(frame.open ? {openable: true} : {}),
          },
        });
        return;
      case 'confirm.request':
        this.emit({type: 'confirm', confirmId: frame.confirm_id, taskId: frame.task_id, summary: frame.summary});
        return;
      case 'browser.open':
        this.emit({type: 'open', what: frame.what});
        return;
      case 'browser.allow':
        this.emit({type: 'allow', origin: frame.origin});
        return;
      case 'browser.inspect':
        this.emit({type: 'inspect', callId: frame.call_id, request: frame.request});
        return;
      case 'confirm.cancel':
        this.emit({type: 'confirm-cancel', confirmId: frame.confirm_id, ...(frame.approve === undefined ? {} : {approved: frame.approve})});
        return;
      case 'browser.request':
        this.emit({type: 'browser', request: frame});
        return;
      case 'session.memories':
        return;
    }
  }

  delegate(kind: DelegateKind, text: string): void {
    if (!this.online) return;
    this.send({
      type: 'tool_call',
      session_id: this.sessionId,
      frame: ++this.frameSeq,
      name: 'delegate',
      arguments: {kind, text},
      text: JSON.stringify({name: 'delegate', arguments: {kind, text}}),
    });
  }

  answerConfirm(confirmId: string, approve: boolean): void {
    this.send({type: 'confirm.response', confirm_id: confirmId, approve});
  }

  openTask(taskId: string): void {
    this.send({type: 'task.open', session_id: this.sessionId, task_id: taskId});
  }

  sendInspected(callId: string, sensitive: Sensitive | undefined): void {
    this.send({type: 'browser.inspected', call_id: callId, ...(sensitive ? {sensitive: {title: sensitive.title, detail: sensitive.detail, target: sensitive.target}} : {})});
  }

  sendBrowserResult(result: BrowserResult): void {
    this.send({...result, session_id: this.sessionId});
  }

  describePage(page: {origin: string; title: string; permitted: boolean} | undefined): void {
    this.page = page;
    if (this.online) this.sendCapabilities();
  }

  private sendCapabilities(): void {
    this.send({
      type: 'browser.capabilities',
      session_id: this.sessionId,
      protocol: BROWSER_PROTOCOL,
      actions: [...BROWSER_ACTIONS],
      tools: this.env.browserConversation ? conversationTools : BROWSER_TOOLS,
      ...(this.page ? {page: this.page} : {}),
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.retryTimer);
    this.offPass?.();
    this.offPass = undefined;
    const socket = this.socket;
    this.socket = undefined;
    if (socket && this.online) {
      try {
        socket.send(JSON.stringify({type: 'session.detach', session_id: this.sessionId} satisfies LinkFrame));
      } catch {
        // Closing anyway.
      }
    }
    this.online = false;
    socket?.close(1000, 'session ended');
  }
}

export const localDshExecutor: ImplFactory<Executor> = {
  meta: {
    id: 'local-dsh',
    slot: 'executor',
    // Getters: the words are those of the language shown when they are read.
    get label() {
      return t('这台电脑的 {app}', {app: DISTRIBUTION.dshApp});
    },
    get summary() {
      return t('交给这台电脑上的 {app} 执行，{add}即可。', {app: DISTRIBUTION.dshApp, add: t(DISTRIBUTION.dshAdd)});
    },
    dataFlow: () => t('页面内容只发送给这台电脑的 {app}，由它调用你在 {app} 里用的模型。', {app: DISTRIBUTION.dshApp}),
    get fields() {
      return [{key: 'port', label: t('本机端口'), kind: 'text' as const, placeholder: String(LOCAL_LINK_PORT), help: t('一般不用改')}];
    },
  },
  create: (config, env) => new LocalDshExecutor({kind: 'local', port: portOf(config), ...(config.standing === '1' ? {standing: true} : {})}, env),
};

/** The ws(s) URL of a site relay: absolute, or a path on this page's origin. */
function relayUrl(value: string | undefined): string {
  const raw = value?.trim();
  if (!raw) throw new Error(t('网站服务需要中转地址'));
  const base = typeof location === 'undefined' ? undefined : location.href;
  const url = new URL(raw, base);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  if (url.protocol === 'https:') url.protocol = 'wss:';
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') throw new Error(t('网站服务的中转地址要以 ws(s):// 或 / 开头'));
  return url.href;
}

export const siteDshExecutor: ImplFactory<Executor> = {
  meta: {
    id: 'site-dsh',
    slot: 'executor',
    get label() {
      return t('云端');
    },
    get summary() {
      return t('交给服务器上的执行端，经网站自己的代理中转，不需要配对。');
    },
    dataFlow: () => t('页面内容经网站的代理发送给服务器上的执行端，由它调用网站配置的模型。'),
    get fields() {
      return [{key: 'url', label: t('中转地址'), kind: 'text' as const, required: true, placeholder: 'https://…/xiaoan/dsh'}, {key: 'accessCode', label: t('访问码'), kind: 'secret' as const}];
    },
  },
  create: (config, env) =>
    new LocalDshExecutor({kind: 'relay', url: relayUrl(config.url), ...(config.pass === '1' ? {pass: true} : config.accessCode ? {accessCode: config.accessCode} : {})}, env),
};

export type {KeyValueStore};
