/**
 * The management link to the DSH plugin on this computer (Amphion Work): /link?manage=1. No session
 * and no page tools; the extension tells how it stands (the desktop pet, the account login, versions)
 * when it connects and whenever that changes, and does the two things DSH may ask for: show or hide
 * the desktop pet, open the account login (protocol: browser.state / browser.settings).
 *
 * Kept by the service worker. A ping every 20 s keeps the connection, and with it the worker, alive
 * (Chrome 116+). While DSH is not running it is tried again with a growing pause; a refusal (not
 * paired, not trusted) ends the tries until `nudge()` is called (settings changed, a pairing).
 */
import {
  LINK_CLOSE_UNAUTHORIZED,
  LINK_MANAGE_QUERY,
  LINK_PATH,
  LOCAL_LINK_PORT,
  AGENT_PROTOCOL,
  parseBrowserHandoffResult,
  parseBrowserSettings,
  type BrowserSettings,
  type BrowserState,
  type ManagedPetLive,
} from '@littlea/protocol';
import {DISTRIBUTION} from '@littlea/kit';
import {localDshAvailable} from '@littlea/kit/impl/exec-local-dsh';

export const PING_MS = 20_000;
/** The DSH plugin waits 5 s for Amphion Work; one from before 0.6.22 never answers. */
export const HANDOFF_WAIT_MS = 7000;
export const RETRY_MS = [2000, 5000, 15_000, 30_000, 60_000];

export interface ManageLinkEnv {
  WebSocket: typeof WebSocket;
  /** The pairing token, when there is one (an installer-trusted extension needs none). */
  token(): Promise<string | undefined>;
  /** How the extension stands now. */
  state(): Promise<Omit<BrowserState, 'type'>>;
  /** Does what DSH asked for: {ok:false, message} in words for the user. */
  act(request: BrowserSettings): Promise<({ok: true} | {ok: false; message: string}) & {petLive?: ManagedPetLive}>;
  /** DSH asked for the settings page (browser.open what=settings). */
  openSettings(): void;
  /** Connected to a DSH plugin that can hand over the company login: it may be asked for now. */
  connected?(): void;
  port?: number;
  log?(message: string): void;
}

export class ManageLink {
  private socket: WebSocket | undefined;
  private opening = false;
  private attempt = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private ping: ReturnType<typeof setInterval> | undefined;
  /** Refused by DSH: no more tries until nudged. */
  private refused = false;
  private sent = '';
  private readonly handoffs = new Map<string, (given: {code: string; name?: string} | undefined) => void>();
  private handoffSeq = 0;
  /** The DSH plugin said it can hand over the company login (0.6.22 on); an older one is not asked. */
  private handoffReady = false;

  constructor(private readonly env: ManageLinkEnv) {}

  get connected(): boolean {
    return this.socket?.readyState === 1;
  }

  /** Connected to a DSH plugin that can hand over the company login. */
  get canHandOff(): boolean {
    return this.connected && this.handoffReady;
  }

  /** Connects when it is not connected (or trying); also after a refusal. */
  nudge(): void {
    if (this.opening || (DISTRIBUTION.probeDshHttp && this.retry)) return;
    this.refused = false;
    if (this.socket) return;
    clearTimeout(this.retry);
    this.retry = undefined;
    void this.open();
  }

  /** Tells DSH the state again if it changed. */
  async report(): Promise<void> {
    const socket = this.socket;
    if (!socket || socket.readyState !== 1) return;
    const frame = JSON.stringify({type: 'browser.state', ...(await this.env.state())});
    if (frame === this.sent || this.socket !== socket || socket.readyState !== 1) return;
    this.sent = frame;
    socket.send(frame);
  }

  /**
   * A one-time code for the company login from Amphion Work on this computer (protocol: browser.handoff),
   * for AmphionLive's server to redeem. undefined: none to be had (not connected, an older DSH plugin or Amphion
   * Work, not signed in there, too often). Never logged.
   */
  handoff(waitMs = HANDOFF_WAIT_MS): Promise<{code: string; name?: string} | undefined> {
    const socket = this.socket;
    if (!socket || socket.readyState !== 1 || !this.handoffReady) return Promise.resolve(undefined);
    const id = `h${++this.handoffSeq}`;
    return new Promise(resolve => {
      const timer = setTimeout(() => answer(undefined), waitMs);
      const answer = (given: {code: string; name?: string} | undefined) => {
        clearTimeout(timer);
        this.handoffs.delete(id);
        resolve(given);
      };
      this.handoffs.set(id, answer);
      socket.send(JSON.stringify({type: 'browser.handoff', id}));
    });
  }

  close(): void {
    clearTimeout(this.retry);
    clearInterval(this.ping);
    this.refused = true;
    this.socket?.close(1000, 'closed');
    this.socket = undefined;
  }

  private async open(): Promise<void> {
    if (this.socket || this.refused || this.opening) return;
    this.opening = true;
    let token: string | undefined;
    try {
      if (DISTRIBUTION.probeDshHttp && !(await localDshAvailable(this.env.port))) return this.later();
      token = await this.env.token();
    } finally {
      this.opening = false;
    }
    if (this.refused) return;
    const query = [token ? `token=${encodeURIComponent(token)}` : '', LINK_MANAGE_QUERY].filter(Boolean).join('&');
    let socket: WebSocket;
    try {
      socket = new this.env.WebSocket(`ws://127.0.0.1:${this.env.port ?? LOCAL_LINK_PORT}${LINK_PATH}?${query}`, [AGENT_PROTOCOL]);
    } catch {
      return this.later();
    }
    this.socket = socket;
    this.sent = '';
    this.handoffReady = false;
    // A failed connection is followed by close, which decides what next.
    socket.addEventListener('error', () => undefined);
    socket.addEventListener('open', () => {
      if (this.socket !== socket) return;
      this.attempt = 0;
      clearInterval(this.ping);
      this.ping = setInterval(() => {
        if (socket.readyState === 1) socket.send('{"type":"ping"}');
      }, PING_MS);
      void this.report();
    });
    socket.addEventListener('message', event => {
      if (this.socket !== socket) return;
      void this.receive(socket, event.data);
    });
    socket.addEventListener('close', event => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      clearInterval(this.ping);
      this.handoffReady = false;
      for (const answer of [...this.handoffs.values()]) answer(undefined);
      if (event.code === LINK_CLOSE_UNAUTHORIZED) {
        this.refused = true;
        this.env.log?.('management link refused: not paired');
        return;
      }
      this.later();
    });
  }

  private later(): void {
    if (this.refused) return;
    const wait = RETRY_MS[Math.min(this.attempt++, RETRY_MS.length - 1)]!;
    clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.open();
    }, wait);
  }

  private async receive(socket: WebSocket, data: unknown): Promise<void> {
    let frame: Record<string, unknown> | undefined;
    try {
      frame = JSON.parse(String(data)) as Record<string, unknown>;
    } catch {
      return;
    }
    if (frame?.type === 'browser.open' && frame.what === 'settings') return this.env.openSettings();
    if (frame?.type === 'browser.handoff.ready') {
      this.handoffReady = true;
      return this.env.connected?.();
    }
    if (frame?.type === 'browser.handoff.result') {
      const result = parseBrowserHandoffResult(frame);
      if (result) this.handoffs.get(result.id)?.(result.ok ? {code: result.code, ...(result.name ? {name: result.name} : {})} : undefined);
      return;
    }
    if (frame?.type !== 'browser.settings') return;
    const request = parseBrowserSettings(frame);
    const id = typeof frame.id === 'string' ? frame.id : '';
    const answer = request ? await this.env.act(request).catch(error => ({ok: false as const, message: String((error as Error).message || '没能完成')})) : {ok: false as const, message: 'AmphionLive 不接受这个操作'};
    if (socket.readyState === 1 && id) socket.send(JSON.stringify({type: 'browser.settings.result', id, ...answer}));
    void this.report();
  }
}
