/**
 * AmphionLive realtime voice (FlexiSLM duplex) through the AmphionLive service: one model hears, decides
 * and speaks, so one connection fills three slots. Pick `livecode-realtime` for the recognizer, the
 * understander and the speaker together; the three share the connection by their config.
 *
 *   POST {gateway}/auth/ws-ticket  (Authorization: Bearer <lck_ key | access token>)  → one-time ticket
 *   wss://{gateway}/v1/realtime?ticket=…   then  {"type":"session.start","mode":"qa","voice":…}
 *   up:   PCM16LE 16 kHz, sent without a pause (silence while muted): the audio is the model's clock
 *   down: PCM16LE 48 kHz; user.text (captions), reply.started / reply.text / reply.done, yield (barge-in)
 *
 * Without a key of the user's own the service (packages/server) trades its key for the ticket:
 *   POST {ticketUrl}  (Authorization: Bearer <access code>)  → {ticket, gateway}
 *
 * Or straight to a model service of one's own (AmphionLive-1.0, model_serving/amphionlive1/server.py),
 * modelUrl ws(s)://host:port: no key, no ticket, the same messages. It sends user.text only when
 * started with --user-asr; without it a spoken 「确认」 is not heard and the transcript stays empty.
 *
 * The gateway accepts browser origins listed in DUPLEX_ALLOWED_ORIGINS only; the extension's
 * chrome-extension:// origin has to be added there before this works in the extension.
 *
 * With an executor the session starts in mode "delegation", naming no computer (no agent_id): the
 * gateway then hands the model's `delegate` calls to this client, which gives them to the executor
 * (DSH on this computer, or on a server) and returns how it went as input.text role "tool", exactly
 * as a computer's executor would. Without one the model only answers (mode "qa").
 *
 * The model is trained as the voice of a coding assistant whose agent works in a workspace: told
 * nothing else, it answers "I cannot see or operate your page" instead of delegating. PAGE_NOTES
 * says otherwise, as this call's `memories` (the gateway adds them to the account's, and does not
 * store them). It still answers some by itself, so a request about the page (page-request.ts) that it
 * has not delegated is handed over here, and what it was saying instead is not heard. So are words
 * said while a task runs or after DSH asked something, as in the staged conversation.
 *
 * With page tools (enablePageTools, the open-source build) the model is given read_page,
 * fill_fields, click, navigate and scroll as session_tools and calls them itself for small steps, delegating
 * the rest; their results go back as input.text role "tool". Then nothing is handed over for it and
 * nothing it says is held back: what it decides, and says, is AmphionLive's own.
 */
import {refusedText} from '../../presets.js';
import {DISTRIBUTION} from '../../distribution.js';
import {t} from '../../i18n.js';
import {asksUser, bare, covers, isCutShort, isDenial, isFollowUp, isPageRequest, isUnclear, mentions, WAKE_WORDS} from './page-request.js';
import {PcmPlayer, openMicrophone, MicrophoneError, type Microphone} from '../../audio/pcm.js';
import type {DelegateKind, ToolEvent} from '@littlea/protocol';
import {dshPass} from '../../dsh-pass.js';
import {MODEL_PAGE_NOTES, MODEL_PAGE_NOTES_ALONE, MODEL_PAGE_TOOLS, BROWSER_MODEL_TOOLS, BROWSER_NOTES, BROWSER_NOTES_ALONE} from '../../page/model-tools.js';
import type {Decision, FieldSpec, ImplConfig, ImplEnv, ImplFactory, ImplMeta, IssueCode, Recognizer, RecognizerEvent, Speaker, Turn, Understander, Unsubscribe} from '../../types.js';

/** '' in a build without the company's services: a connection link (its gateway) is then needed. */
export const LIVECODE_DEFAULT_GATEWAY = DISTRIBUTION.gateway;
const IN_RATE = 16000;
const OUT_RATE = 48000;
const FRAME_MS = 80;
const READY_TIMEOUT_MS = 90_000;
/** How long the understander waits for the model to start a reply to what was just said. */
const REPLY_WAIT_MS = 10_000;
/** A reply nobody waited for by then was not an answer to the user's words. */
const UNPROMPTED_AFTER_MS = 2000;
/** The model sometimes repeats a call on its next frames; one is enough. */
const SAME_CALL_MS = 3000;
/** The model delegates 0.6 to 1.4 s after the words end (measured); a request about the page it has not by then is handed over for it. */
const CALL_WAIT_MS = 1800;
/** The first reply after waking is held this long at most before it is heard. */
const WAKE_REPLY_MS = 6000;
/** How long what DSH asked counts as just asked. */
const ASKED_MS = 60_000;

/**
 * What the model is told about its executor. The wording was picked by trying several on the real
 * model: close variants, also in Chinese, left it answering by itself.
 */
export const PAGE_NOTES: readonly string[] = [
  'The user is talking to you inside their web browser. The background agent works on the web page the user has open: it can read it, fill in forms, click, scroll and open pages. You cannot see the page yourself.',
  "Whenever the user asks what is on the page, what you see, or asks to read, summarize, find, fill, click, open, scroll or submit anything, call delegate with the user's own words. Never answer about the page from yourself, and never say you cannot operate it.",
  'You are AmphionLive, a browser assistant. Asked what you can do, say you can read the current web page, fill in forms, click and scroll for the user.',
];

/** Added when the background agent is the DSH on the user's own computer, which can do more than the page. */
export const COMPUTER_NOTE =
  "The background agent also works on the user's computer: it can handle files, run commands and use the apps there. When the user asks for something on their computer, call delegate with the user's own words as well.";

interface GatewayEvent {
  type: string;
  delta?: string;
  final?: boolean;
  text?: string;
  reason?: string;
  message?: string;
  code?: string;
  position?: number;
  name?: string;
  arguments?: unknown;
  delegate_mode?: string;
  /** session.littlea (a 4Hz account through APIHub): the pass for DSH and the trial left. */
  dsh_pass?: string;
  expires_in?: number;
  call_seconds?: number | null;
  daily_seconds_left?: number | null;
}

/** 4Hz's APIHub: Amphion Live with the user's own 4Hz account (fourhz.cn, or fourhz.ai abroad). */
export const FOURHZ_APIS = {cn: 'https://api.fourhz.cn', ai: 'https://api.fourhz.ai'} as const;
export type FourHzRegion = keyof typeof FOURHZ_APIS;

class Reply {
  readonly parts: string[] = [];
  done = false;
  private wake: (() => void) | undefined;
  push(delta: string): void {
    this.parts.push(delta);
    this.wake?.();
  }
  finish(): void {
    this.done = true;
    this.wake?.();
  }
  async *chunks(signal: AbortSignal): AsyncGenerator<string> {
    let read = 0;
    while (!signal.aborted) {
      while (read < this.parts.length) yield this.parts[read++]!;
      if (this.done) return;
      await new Promise<void>(resolve => {
        this.wake = resolve;
        signal.addEventListener('abort', () => resolve(), {once: true});
      });
      this.wake = undefined;
    }
  }
}

/** One conversation with the gateway, shared by the three slot objects of the same config. */
export class RealtimeLink {
  private socket: WebSocket | undefined;
  private mic: Microphone | undefined;
  private readonly player = new PcmPlayer(OUT_RATE);
  private muted = false;
  /** After a barge-in, model audio is dropped until the next reply starts. */
  private dropping = false;
  private userLine = '';
  private lastHeard = '';
  private current: Reply | undefined;
  private readonly unclaimed: Reply[] = [];
  private readonly waiters: ((reply: Reply) => void)[] = [];
  private readonly listeners = new Set<(event: RecognizerEvent) => void>();
  private starting: Promise<void> | undefined;
  private delegating = false;
  /** How the call ended, as the service said (APIHub's Termination reason). */
  private ended: string | undefined;
  /** Runs one of the model's page tools (page/model-tools.ts); undefined: it has none. */
  private pageTool: ((name: string, args: unknown) => Promise<string>) | undefined;
  private held = false;
  private lastCall = {key: '', at: 0};
  /** What the user is asking now: whether it is about the page, and who handed it over. */
  private asking = {text: '', page: false, called: false, handed: false, reported: false, early: '', rest: false};
  /** The start of a reply to a request about the page, kept back until it is known to be delegated. */
  private kept: {reply: Reply; texts: string[]; audio: Uint8Array[]; over: boolean} | undefined;
  private callTimer: ReturnType<typeof setTimeout> | undefined;
  /** What was said while on standby, which the model heard too; and after waking, its first reply, until it is known not to be about them. */
  private asleep: string[] = [];
  private woke: {words: string[]; reply?: Reply; texts: string[]; audio: Uint8Array[]; over: boolean} | undefined;
  /** The task at the executor: under way, or over with a question. */
  private task: {state: 'open' | 'asked'; at: number} | undefined;
  private readonly delegations = new Set<(kind: DelegateKind, text: string) => void>();
  private readonly unprompted = new Set<(chunks: AsyncIterable<string>) => void>();

  constructor(
    private readonly gateway: string,
    private readonly key: string,
    private readonly voice: string,
    private readonly env: ImplEnv,
    private readonly service?: {ticketUrl: string; accessCode: string},
    /** The executor is DSH on the user's computer. */
    private readonly computer = false,
    /** A model service of one's own, ws(s)://: reached as it is, no ticket. */
    private readonly direct = '',
    /** The user's own 4Hz account: through APIHub, which bills and limits it; the gateway sets the page tools. */
    private readonly fourhz?: {key: string; region: FourHzRegion}
  ) {}

  on(listener: (event: RecognizerEvent) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: RecognizerEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  start(): Promise<void> {
    this.starting ??= this.open().catch(error => {
      this.starting = undefined;
      this.close();
      const issue = describe(error);
      this.emit({type: 'error', ...issue, fatal: true});
      throw Object.assign(new Error(issue.message), {code: issue.code});
    });
    return this.starting;
  }

  /** The service's ticket: its answers name what the user can do about it, never the service's key. */
  private async serviceTicket({ticketUrl, accessCode}: {ticketUrl: string; accessCode: string}): Promise<string> {
    let response: Response;
    try {
      response = await this.env.fetch(ticketUrl, {method: 'POST', headers: {Authorization: `Bearer ${accessCode}`}});
    } catch {
      throw new Fatal('network', t('云端服务连不上'));
    }
    if (response.status === 401 || response.status === 403) throw new Fatal('auth', refusedText(accessCode));
    if (response.status === 429) throw new Fatal('unavailable', t('请求太频繁，请稍后再试'));
    if (!response.ok) {
      // Not set up on that service: no use trying again; whoever runs it has to.
      const said = String(((await response.json().catch(() => ({}))) as {error?: unknown}).error ?? '');
      if (/not configured/.test(said)) throw new Fatal('other', t('这个服务还没有接上全双工语音，请联系给你连接链接的管理员'));
      if (/seat/.test(said)) throw new Fatal('unavailable', t('这个服务的全双工通话已满，请稍后再试'));
      throw new Fatal('unavailable', t('云端服务的全双工语音暂时不可用'));
    }
    const body = (await response.json().catch(() => ({}))) as {ticket?: string; gateway?: string};
    // The gateway, or (a path) the service itself passing the call on (proxy.mjs XIAOAN_VOICE_RELAY).
    const gateway = body.gateway?.startsWith('/') ? new URL(body.gateway, ticketUrl).href : body.gateway;
    if (!body.ticket || !/^https?:\/\//.test(gateway ?? '')) throw new Fatal('other', t('云端服务没有返回语音凭证'));
    return `${gateway!.replace(/\/+$/, '').replace(/^http/, 'ws')}/v1/realtime?ticket=${encodeURIComponent(body.ticket)}`;
  }

  /** A one-time token of the user's 4Hz account for Amphion Live; its answers say what to do about a refusal. */
  private async fourhzToken({key, region}: {key: string; region: FourHzRegion}): Promise<string> {
    const site = region === 'cn' ? 'fourhz.cn' : 'fourhz.ai';
    let response: Response;
    try {
      response = await this.env.fetch(`${FOURHZ_APIS[region]}/auth/v1/ephemeral-tokens`, {
        method: 'POST',
        // 4Hz takes the key as it is, without Bearer.
        headers: {'Content-Type': 'application/json', Authorization: key},
        body: JSON.stringify({resource: 'speech.realtime', expires_in_seconds: 60}),
      });
    } catch {
      throw new Fatal('network', t('连不上 4Hz（{site}）', {site}));
    }
    const text = response.ok ? '' : await response.text().catch(() => '');
    if (response.status === 401 || response.status === 403) throw new Fatal('auth', t('4Hz 的 API Key 无效：请在 {site} 控制台的「API Keys」里新建一个，填到设置里', {site}));
    if (response.status === 402 || /balance|credit|余额/i.test(text)) throw new Fatal('auth', t('4Hz 账号余额不足，Amphion Live 用不了：请在 {site} 充值或领取体验额度', {site}));
    if (response.status === 429) throw new Fatal('unavailable', t('4Hz 请求太频繁，请稍后再试'));
    if (!response.ok) throw new Fatal('unavailable', t('4Hz 的 Amphion Live 暂时不可用（HTTP {status}）', {status: response.status}));
    const body = (await response.json().catch(() => ({}))) as {access_token?: string};
    if (!body.access_token) throw new Fatal('other', t('4Hz 没有返回语音凭证'));
    return body.access_token;
  }

  private async ticketUrl(): Promise<string> {
    if (this.direct) return this.direct;
    if (this.fourhz) return `${FOURHZ_APIS[this.fourhz.region].replace(/^http/, 'ws')}/v1/speech/realtime`;
    if (this.service) return this.serviceTicket(this.service);
    const base = this.gateway.replace(/^http/, 'ws');
    let response: Response;
    try {
      response = await this.env.fetch(`${this.gateway}/auth/ws-ticket`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${this.key}`},
        body: JSON.stringify({purpose: 'voice'}),
      });
    } catch {
      throw new Fatal('network', t('AmphionLive 服务连不上'));
    }
    // A gateway without tickets yet takes the key on the socket.
    if (response.status === 404 || response.status === 405) return `${base}/v1/realtime?access_token=${encodeURIComponent(this.key)}`;
    if (response.status === 403 && (await response.clone().text().catch(() => '')).includes('origin_not_allowed')) throw new Fatal('unavailable', t('AmphionLive 托管服务没有放行这个插件：manifest.json 里的 key 不要改（托管服务只认 AmphionLive Browser 的固定扩展 ID）'));
    if (response.status === 401 || response.status === 403) throw new Fatal('auth', t('AmphionLive 密钥无效或已过期'));
    if (!response.ok) throw new Fatal('network', t('AmphionLive 服务暂时不可用（HTTP {status}）', {status: response.status}));
    const body = (await response.json().catch(() => ({}))) as {ticket?: string; ws_ticket?: string};
    const ticket = body.ticket ?? body.ws_ticket;
    if (!ticket) throw new Fatal('other', t('AmphionLive 服务没有返回凭证'));
    return `${base}/v1/realtime?ticket=${encodeURIComponent(ticket)}`;
  }

  private async open(): Promise<void> {
    const url = await this.ticketUrl();
    const token = this.fourhz ? await this.fourhzToken(this.fourhz) : undefined;
    dshPass.clear();
    const socket = new this.env.WebSocket(url);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Fatal('network', t('AmphionLive 实时语音没有响应'))), READY_TIMEOUT_MS);
      let ready = false;
      socket.onopen = () => {
        // APIHub takes the token as the first message, then passes the call on to the gateway.
        if (token) socket.send(JSON.stringify({type: 'session.authenticate', access_token: token}));
        socket.send(JSON.stringify(this.sessionStart()));
      };
      socket.onmessage = message => {
        if (typeof message.data !== 'string') return this.onAudio(message.data as ArrayBuffer);
        let event: GatewayEvent;
        try {
          event = JSON.parse(message.data) as GatewayEvent;
        } catch {
          return;
        }
        if (event.type === 'session.littlea') return this.onTrial(event);
        if (event.type === 'Termination' || event.type === 'session.ended') this.ended = event.reason ?? event.type;
        if (event.type === 'session.ready') {
          ready = true;
          clearTimeout(timer);
          resolve();
        } else if (event.type === 'error' && !ready) {
          clearTimeout(timer);
          reject(refusal(event));
        } else this.onEvent(event);
      };
      socket.onerror = () => {
        if (!ready) reject(new Fatal('network', this.direct ? t('连不上自建的模型服务（{host}）：请确认它在运行、地址和端口对', {host: hostOf(this.direct)}) : t('连不上 AmphionLive 实时语音：服务可能还没有放行这个来源')));
      };
      socket.onclose = event => {
        clearTimeout(timer);
        if (!ready) reject(new Fatal('network', t('AmphionLive 实时语音拒绝了连接（{code}）', {code: event.code})));
        else if (this.socket === socket) {
          this.socket = undefined;
          const ended = this.ended === 'duration_limit_reached' || this.ended === 'max_duration' ? t('这次体验已到单次最长时长，可以再开始一次') : t('AmphionLive 实时语音已断开');
          this.emit({type: 'error', code: 'network', message: ended, fatal: true});
          this.close();
        }
      };
    });
    // The microphone is the model's clock: frames go out without a pause, silence while muted.
    this.mic = await openMicrophone({
      sampleRate: IN_RATE,
      frameMs: FRAME_MS,
      onFrame: frame => {
        if (this.socket?.readyState !== WebSocket.OPEN) return;
        this.socket.send(this.muted ? new ArrayBuffer(frame.byteLength) : frame);
      },
    });
  }

  /** The gateway's word on a 4Hz trial: the pass for DSH, and how long this call and today may still last. */
  private onTrial(event: GatewayEvent): void {
    if (event.dsh_pass) dshPass.set(event.dsh_pass, event.expires_in ?? 120);
    const left = [event.call_seconds, event.daily_seconds_left].filter((x): x is number => typeof x === 'number' && x > 0);
    if (left.length) this.env.log(`livecode realtime: 4Hz trial, this call up to ${Math.round(Math.min(...left))} s`);
  }

  private get pageTools() {
    return this.env.browserConversation ? BROWSER_MODEL_TOOLS : MODEL_PAGE_TOOLS;
  }

  /** What the call starts with: the mode, and what the model is told and given. */
  private sessionStart(): Record<string, unknown> {
    const base = {type: 'session.start', voice: this.voice, ...(this.fourhz ? {client_profile: 'littlea'} : {})};
    if (this.pageTool) {
      const browser = this.env.browserConversation;
      const taskNotes = browser ? BROWSER_NOTES : MODEL_PAGE_NOTES;
      const soloNotes = browser ? BROWSER_NOTES_ALONE : MODEL_PAGE_NOTES_ALONE;
      const notes = this.delegating ? [...taskNotes, ...(this.computer ? [COMPUTER_NOTE] : [])] : soloNotes;
      // New servers use instructions in place of account context. Keep named accounts'
      // memories and guidelines, and keep the notes as a fallback for older servers.
      const instructions = browser && (this.direct || browser === 'trial') ? notes.join('\n') : undefined;
      return {
        ...base, mode: 'delegation', instructions, memories: notes, session_tools: this.pageTools,
        ...(this.delegating ? {} : {without_tools: ['delegate']}),
      };
    }
    if (!this.delegating) return {...base, mode: 'qa'};
    return {...base, mode: 'delegation', memories: this.computer ? [...PAGE_NOTES, COMPUTER_NOTE] : PAGE_NOTES};
  }

  /** The model called one of its page tools: carried out, and the result told to it. */
  private async runPageTool(name: string, args: unknown): Promise<void> {
    const run = this.pageTool;
    if (!run) return;
    const socket = this.socket;
    const text = await run(name, args).catch(error => JSON.stringify({error: String(error)}));
    if (socket && socket === this.socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({type: 'input.text', role: 'tool', text}));
  }

  private onAudio(data: ArrayBuffer): void {
    if (this.dropping || this.held || !(data instanceof ArrayBuffer)) return;
    if (this.woke?.reply && this.woke.reply === this.current) this.woke.audio.push(new Uint8Array(data));
    else if (this.kept) this.kept.audio.push(new Uint8Array(data));
    else this.player.enqueue(new Uint8Array(data));
  }

  /** The user starts saying (or typed) something new. */
  private newRequest(): void {
    clearTimeout(this.callTimer);
    // Spoken on before the model had delegated it: not lost.
    if (this.asking.page && !this.asking.called && !this.asking.handed) this.handOver();
    this.release();
    this.giveRest();
    this.asking = {text: '', page: false, called: false, handed: false, reported: false, early: '', rest: false};
  }

  /** The model called with the first words of what was said, and not again: the executor gets all of it, as more words for the task. */
  private giveRest(): void {
    const {text, rest} = this.asking;
    this.asking.rest = false;
    if (!rest || this.held || this.muted || !this.task) return;
    this.env.log('livecode realtime: delegated before the words were over; the rest was handed over');
    this.delegated('task', text.slice(0, 4000));
  }

  /** For the executor whatever the model makes of it. */
  private isForExecutor(text: string): boolean {
    if (!this.delegating || this.pageTool || this.held || !text.trim()) return false;
    if (this.task?.state === 'asked' && Date.now() - this.task.at > ASKED_MS) this.task = undefined;
    return isPageRequest(text) || (this.task !== undefined && isFollowUp(text, this.task.state));
  }

  private delegated(kind: DelegateKind, text: string): void {
    this.env.log(`livecode realtime: to the session ${kind} 「${text.slice(0, 30)}」`);
    if (kind !== 'cancel') this.task = {state: 'open', at: Date.now()};
    for (const listener of this.delegations) listener(kind, text);
  }

  /** What the user asked is complete. */
  private expectCall(text: string): void {
    this.asking.text = text;
    // With page tools the model decides alone: nothing is handed over for it.
    if (this.pageTool) return this.release();
    if (this.asking.early && this.task && isCutShort(this.asking.early, text) && isFollowUp(text, this.task.state)) {
      this.asking.rest = true;
      clearTimeout(this.callTimer);
      this.callTimer = setTimeout(() => this.giveRest(), CALL_WAIT_MS);
      return this.release();
    }
    if (!this.isForExecutor(text)) {
      this.env.log(`livecode realtime: left to the model 「${text.slice(0, 30)}」 (task ${this.task?.state ?? 'none'})`);
      return this.release();
    }
    this.asking.page = true;
    // What the model passed on while these words were said, which was about earlier ones: these still go.
    if (this.asking.called && this.asking.early && !covers(this.asking.early, text)) {
      this.env.log('livecode realtime: delegated meanwhile was about earlier words; these go as well');
      this.asking.called = false;
    }
    if (this.asking.called) return;
    if (this.current && !this.current.done && !this.kept) this.keep(this.current);
    clearTimeout(this.callTimer);
    this.callTimer = setTimeout(() => this.handOver(), CALL_WAIT_MS);
  }

  private keep(reply: Reply): void {
    const kept = {reply, texts: [], audio: [], over: false};
    this.kept = kept;
    // The end of the words never came: not kept for ever.
    setTimeout(() => this.kept === kept && !this.asking.page && this.release(), CALL_WAIT_MS);
  }

  /** It was delegated: what the model says about it is heard after all. */
  private release(): void {
    const kept = this.kept;
    this.kept = undefined;
    if (!kept) return;
    for (const text of kept.texts) kept.reply.push(text);
    if (kept.over) kept.reply.finish();
    for (const chunk of kept.audio) this.player.enqueue(chunk);
  }

  /** What was kept back is never heard, nor what still comes of it. */
  private discard(): void {
    const kept = this.kept;
    this.kept = undefined;
    if (!kept) return;
    kept.reply.finish();
    if (this.current === kept.reply) this.current = undefined;
    this.stopAudio();
  }

  /** The model answered a request about the page by itself: the executor gets it, the answer goes. */
  private handOver(): void {
    const {text, called} = this.asking;
    if (called || this.held || this.muted || !text) return this.release();
    this.asking.handed = true;
    this.discard();
    this.env.log('livecode realtime: a request about the page was not delegated; handed over');
    this.delegated('task', text.slice(0, 4000));
  }

  private onEvent(event: GatewayEvent): void {
    switch (event.type) {
      case 'user.text': {
        if (this.muted) return;
        if (event.final && this.held) {
          // Not for it: neither answered nor done after waking. The wake words themselves are.
          const text = (this.userLine + (event.delta ?? '')).trim();
          if (text && !WAKE_WORDS.test(bare(text))) this.asleep = [...this.asleep, text].slice(-10);
        }
        if (!this.userLine && event.delta) {
          if (!this.held) this.settleWake();
          this.newRequest();
          this.emit({type: 'speech.start'});
        }
        this.userLine += event.delta ?? '';
        if (event.final) {
          const text = this.userLine.trim();
          this.userLine = '';
          if (text) {
            this.lastHeard = text;
            this.expectCall(text);
            this.emit({type: 'final', text});
          } else this.release();
        } else if (this.userLine.trim()) this.emit({type: 'partial', text: this.userLine.trim()});
        return;
      }
      case 'reply.started': {
        this.current?.finish();
        if (this.held) {
          // Said to the room while dismissed: neither heard nor shown, not even its end after waking.
          this.dropping = true;
          this.current = undefined;
          return;
        }
        // Handed over without the model: what it still says of its own about it goes as well.
        this.dropping = this.asking.handed && !this.asking.reported;
        const reply = new Reply();
        if (this.dropping) {
          this.current = undefined;
          return;
        }
        const {page, called, handed} = this.asking;
        if (this.woke && !this.woke.reply) {
          this.woke.reply = reply;
          setTimeout(() => this.settleWake(), WAKE_REPLY_MS);
        } else if (!called && !handed && (page || this.isForExecutor(this.userLine))) this.keep(reply);
        this.current = reply;
        const waiter = this.waiters.shift();
        if (waiter) waiter(reply);
        else {
          this.unclaimed.push(reply);
          setTimeout(() => {
            const at = this.unclaimed.indexOf(reply);
            if (at < 0) return;
            this.unclaimed.splice(at, 1);
            for (const listener of this.unprompted) listener(reply.chunks(new AbortController().signal));
          }, UNPROMPTED_AFTER_MS);
        }
        return;
      }
      case 'reply.text':
        if (event.delta && this.woke?.reply && this.woke.reply === this.current) this.woke.texts.push(event.delta);
        else if (event.delta && this.kept && this.kept.reply === this.current) this.kept.texts.push(event.delta);
        else if (event.delta) this.current?.push(event.delta);
        return;
      case 'reply.done':
        if (this.woke?.reply && this.woke.reply === this.current) {
          this.woke.over = true;
          this.settleWake();
        } else if (this.kept && this.kept.reply === this.current) this.kept.over = true;
        else this.current?.finish();
        return;
      case 'yield':
        // The user spoke over the model: everything not yet played goes.
        this.env.log('livecode realtime: spoken over; the rest of the answer is not played');
        this.dropping = true;
        this.player.stop();
        this.kept = undefined;
        this.current?.finish();
        return;
      case 'tool_call': {
        if (this.pageTool && event.name && this.pageTools.some(tool => tool.name === event.name)) {
          if (this.held || this.muted) return;
          void this.runPageTool(event.name, event.arguments);
          return;
        }
        if (!this.delegating || event.name !== 'delegate') return; // memory is the gateway's
        const {kind: named, text} = (event.arguments ?? {}) as {kind?: unknown; text?: unknown};
        // The steer contract's delegate has only a text: a new task, or more words for the running one.
        // A kind the model adds there anyway does not count (the gateway's own executors do the same).
        const kind = event.delegate_mode === 'steer' ? 'task' : named;
        if (kind !== 'task' && kind !== 'interrupt' && kind !== 'cancel') return;
        let words = typeof text === 'string' ? text.trim().slice(0, 4000) : '';
        // Something said on standby, taken up after waking: not done.
        if (this.woke && mentions(words, this.woke.words)) {
          this.env.log('livecode realtime: a delegation of words said on standby was dropped');
          return;
        }
        // More words for a task, of which the model passed on only a piece (「填好后提交」 of 「费用类型住宿，事由…，填好后提交」): all of them.
        // With page tools the words go as the model gave them.
        const said = this.userLine.trim() || this.pageTool ? '' : this.asking.text;
        if (kind === 'task' && said && this.task && !this.asking.called && isCutShort(words, said) && isFollowUp(said, this.task.state)) {
          this.env.log('livecode realtime: the model passed on a piece of what was said; all of it goes');
          words = said.slice(0, 4000);
        }
        // A word or two that is no request: likely misheard, and the executor is told so instead of guessing.
        if (kind === 'task' && said && !this.task && isUnclear(said) && bare(words).length <= bare(said).length + 4) words = `${words}\n（用户原话只有「${said}」，可能是语音识别听错了。意思不清楚就先用一句话问用户，不要猜着操作页面。）`;
        if (!words && kind !== 'cancel') return;
        const key = `${kind} ${words}`;
        if (key === this.lastCall.key && Date.now() - this.lastCall.at < SAME_CALL_MS) return;
        this.lastCall = {key, at: Date.now()};
        // The model's own call for what was already handed over.
        if (this.asking.handed && !this.asking.reported && kind !== 'cancel') return;
        this.asking.called = true;
        this.asking.early = this.userLine.trim() ? words : '';
        this.asking.rest = false;
        clearTimeout(this.callTimer);
        if (this.kept && isDenial(this.kept.texts.join(''))) this.discard();
        else this.release();
        this.delegated(kind, words || 'cancel');
        return;
      }
      case 'error':
        this.env.log(`livecode realtime: ${event.code ?? ''} ${event.message ?? ''}`);
        if (event.code) this.emit({type: 'error', code: 'unavailable', message: gatewayMessage(event.code), fatal: true});
        return;
    }
  }

  /** The model's reply to what was just said or typed: the one in progress, or the next to start. */
  async reply(turn: Turn, signal: AbortSignal): Promise<Reply | undefined> {
    // Typed words have to be given to the model; spoken ones it has already heard.
    if (turn.text !== this.lastHeard && this.socket?.readyState === WebSocket.OPEN) {
      this.newRequest();
      this.socket.send(JSON.stringify({type: 'input.text', role: 'user', text: turn.text}));
      this.expectCall(turn.text);
    }
    const waiting = this.unclaimed.splice(0);
    const latest = waiting.at(-1);
    // Short replies can be over before the words they answer are handed on.
    if (latest) return latest;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        const at = this.waiters.indexOf(take);
        if (at >= 0) this.waiters.splice(at, 1);
        resolve(undefined);
      }, REPLY_WAIT_MS);
      const take = (reply: Reply) => {
        clearTimeout(timer);
        resolve(reply);
      };
      this.waiters.push(take);
      signal.addEventListener(
        'abort',
        () => {
          // Not left in line: the next reply belongs to the next turn.
          const at = this.waiters.indexOf(take);
          if (at >= 0) this.waiters.splice(at, 1);
          take(new Reply());
        },
        {once: true}
      );
    });
  }

  /** Before start(): the model may hand tasks over. */
  enableDelegation(): void {
    this.delegating = true;
  }

  /** Before start(): the model may operate the page itself (page/model-tools.ts). */
  enablePageTools(run: (name: string, args: unknown) => Promise<string>): void {
    this.pageTool = run;
  }

  onDelegation(listener: (kind: DelegateKind, text: string) => void): Unsubscribe {
    this.delegations.add(listener);
    return () => this.delegations.delete(listener);
  }

  onUnprompted(listener: (chunks: AsyncIterable<string>) => void): Unsubscribe {
    this.unprompted.add(listener);
    return () => this.unprompted.delete(listener);
  }

  /** How a task goes, in the words the model was trained to read. */
  report(event: ToolEvent): void {
    if (event.kind !== 'progress' && event.kind !== 'other') {
      this.asking.reported = true;
      this.task = event.kind === 'done' && asksUser(event.text) ? {state: 'asked', at: Date.now()} : undefined;
    }
    if (this.socket?.readyState !== WebSocket.OPEN || event.kind === 'other') return;
    const text =
      event.kind === 'progress' ? `progress\n${event.text}` : event.kind === 'done' ? `result done\n${event.text}` : `result ${event.kind}`;
    this.socket.send(JSON.stringify({type: 'input.text', role: 'tool', text}));
  }

  /** Its first reply after waking: heard, unless it takes up what was said on standby. */
  private settleWake(): void {
    const woke = this.woke;
    if (!woke) return;
    this.woke = undefined;
    if (!woke.reply) return;
    const text = woke.texts.join('');
    if (mentions(text, woke.words)) {
      this.env.log('livecode realtime: after waking the model spoke of words said on standby; not heard');
      woke.reply.finish();
      if (this.current === woke.reply) this.current = undefined;
      this.stopAudio();
      return;
    }
    for (const t of woke.texts) woke.reply.push(t);
    if (woke.over) woke.reply.finish();
    for (const chunk of woke.audio) this.player.enqueue(chunk);
  }

  /** On standby the model still hears (its captions carry the wake words), but is not heard. */
  hold(on: boolean): void {
    this.held = on;
    if (!on) {
      const words = this.asleep.splice(0);
      if (words.length) this.woke = {words, texts: [], audio: [], over: false};
      return;
    }
    clearTimeout(this.callTimer);
    this.kept = undefined;
    this.asking.page = false;
    this.dropping = true;
    this.player.stop();
  }

  /** Resolves when the model's audio queued so far has played. */
  drained(signal: AbortSignal): Promise<void> {
    return this.player.drained(signal);
  }

  stopAudio(): void {
    this.dropping = true;
    this.player.stop();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  close(): void {
    this.mic?.close();
    this.mic = undefined;
    const socket = this.socket;
    this.socket = undefined;
    this.starting = undefined;
    this.held = false;
    clearTimeout(this.callTimer);
    this.kept = undefined;
    this.task = undefined;
    this.player.stop();
    try {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({type: 'session.end'}));
      socket?.close();
    } catch {
      // Already closed.
    }
    links.forEach((link, key) => link === this && links.delete(key));
  }
}

class Fatal extends Error {
  constructor(
    readonly code: IssueCode,
    message: string
  ) {
    super(message);
  }
}

function refusal(event: GatewayEvent): Fatal {
  return new Fatal(event.code === 'revoked' || event.code === 'user_limit' ? 'auth' : 'unavailable', gatewayMessage(event.code, event.message));
}

function gatewayMessage(code?: string, message?: string): string {
  switch (code) {
    case 'busy':
    case 'queue_timeout':
      return t('AmphionLive 实时语音现在太忙，请稍后再试');
    case 'user_limit':
      return t('这个账号的实时语音用量已达上限');
    case 'revoked':
      return t('AmphionLive 密钥已被撤销');
    case 'idle_timeout':
      return t('太久没有说话，实时语音已结束');
    case 'max_duration':
    case 'duration_limit_reached':
      return t('这次实时语音已达到最长时长');
    case 'daily_limit':
      return t('今天的体验时长已经用完，明天再来');
    case 'insufficient_balance':
      return t('4Hz 账号余额不足，Amphion Live 用不了');
    case 'capacity_exceeded':
      return t('体验的人太多，请稍后再试');
    case 'upstream_unavailable':
      return t('AmphionLive 语音模型暂时不可用');
    default:
      return message ? t('AmphionLive 实时语音：{message}', {message}) : t('AmphionLive 实时语音出错了');
  }
}

function describe(error: unknown): {code: IssueCode; message: string} {
  if (error instanceof Fatal || error instanceof MicrophoneError) return {code: error.code, message: error.message};
  return {code: 'other', message: t('AmphionLive 实时语音出错了')};
}

/** One link per gateway, key and voice: the three slots of a session share it. */
const links = new Map<string, RealtimeLink>();

function link(config: ImplConfig, env: ImplEnv): RealtimeLink {
  const gateway = (config.gateway?.trim() || LIVECODE_DEFAULT_GATEWAY).replace(/\/+$/, '');
  const key = config.apiKey?.trim() ?? '';
  const ticketUrl = config.ticketUrl?.trim();
  const direct = config.modelUrl?.trim().replace(/\/+$/, '') ?? '';
  if (direct && !/^wss?:\/\/[^\s/]+/.test(direct)) throw new Error(t('自建模型服务的地址要以 ws:// 或 wss:// 开头'));
  const fourhzKey = direct ? '' : config.fourhzKey?.trim() ?? '';
  const fourhz = fourhzKey ? {key: fourhzKey, region: (config.fourhzRegion === 'cn' ? 'cn' : 'ai') as FourHzRegion} : undefined;
  if (!key && !ticketUrl && !direct && !fourhz) throw new Error(t('AmphionLive 实时语音还需要填写密钥'));
  const voice = config.voice?.trim() || 'serena';
  const service = !direct && !key && ticketUrl ? {ticketUrl, accessCode: config.accessCode ?? ''} : undefined;
  const computer = config.computer === '1';
  const id = `${direct || (fourhz && FOURHZ_APIS[fourhz.region]) || service?.ticketUrl || gateway}\n${direct ? '' : fourhz?.key || key || service?.accessCode}\n${voice}\n${computer}\n${env.browserConversation ?? ''}`;
  let existing = links.get(id);
  if (!existing) {
    existing = new RealtimeLink(gateway, key, voice, env, fourhz ? undefined : service, computer, direct, fourhz);
    links.set(id, existing);
  }
  return existing;
}

// Functions: the words are those of the language shown when they are read.
const fourhzFields = (): FieldSpec[] => [
  {key: 'fourhzKey', label: '4Hz API Key', kind: 'secret' as const, placeholder: 'sk-…', help: t('用 4Hz 账号体验 Amphion Live：在 fourhz.cn（国内）或 fourhz.ai（海外）注册，到控制台「API Keys」新建一个。限时体验：单次和每天的时长、同时通话数都有限，是否计费以 4Hz 的说明为准')},
  {key: 'fourhzRegion', label: t('4Hz 站点'), kind: 'text' as const, placeholder: 'cn', help: t('cn：fourhz.cn 注册的账号；ai：fourhz.ai 注册的账号')},
];
const fields = (): FieldSpec[] => {
  const list: FieldSpec[] = [
    {key: 'apiKey', label: t('AmphionLive 密钥'), kind: 'secret' as const, required: true, requiredUnless: ['ticketUrl', 'modelUrl', 'fourhzKey'], placeholder: 'lck_…', help: t('在 AmphionLive 托管服务（live.amphiondev.com）「设置 → 账号 → API / SK」里申请的个人密钥')},
    {key: 'voice', label: t('声音'), kind: 'text' as const, placeholder: 'serena', help: t('serena、vivian、sohee、ono_anna 或 ryan')},
    {key: 'gateway', label: t('网关地址'), kind: 'url' as const, placeholder: LIVECODE_DEFAULT_GATEWAY || 'https://…', ...(LIVECODE_DEFAULT_GATEWAY ? {} : {required: true, requiredUnless: ['ticketUrl', 'modelUrl', 'fourhzKey']})},
    {key: 'modelUrl', label: t('自建模型服务地址'), kind: 'text' as const, placeholder: 'ws://127.0.0.1:8765', help: t('自己部署的 AmphionLive-1.0 模型服务（ws:// 或 wss://）：填了就直接连它，不用密钥和网关地址。启动它时加 --user-asr，说「确认」「不提交」才听得懂')},
  ];
  // A 4Hz account is offered only by a build with AmphionLive's hosted DSH for it (the open-source one).
  if (DISTRIBUTION.fourhzDsh) list.splice(2, 0, ...fourhzFields());
  return list;
};
const dataFlow = (config: ImplConfig) =>
  config.modelUrl?.trim()
    ? t('你的声音会持续发送到你自建的模型服务（{host}），回答也由它生成和朗读；它默认把每次通话（录音和事件）存在服务器的 --record-dir 里，设为空就不存。选了执行端时，要办的事由它转交执行端去做。', {host: hostOf(config.modelUrl.trim())})
    : config.fourhzKey?.trim()
      ? t('你的声音会持续发送到 4Hz（{host}），由它转给 AmphionLive 的实时语音模型，回答也由它生成和朗读；是否计费以 4Hz 的说明为准。要办的复杂事会交给 AmphionLive 托管的执行端，在这个网页上做。', {host: config.fourhzRegion === 'cn' ? 'api.fourhz.cn' : 'api.fourhz.ai'})
      : t('你的声音会持续发送到 AmphionLive 服务（{host}）上的实时语音模型，回答也由它生成和朗读，通话会在服务器上录音。选了执行端时，要办的事由它转交执行端去做。', {host: hostOf(config.gateway?.trim() || LIVECODE_DEFAULT_GATEWAY)});
/** The same for the three slots it fills. */
const meta = (slot: 'recognizer' | 'understander' | 'speaker'): ImplMeta => ({
  id: 'livecode-realtime',
  slot,
  get label() {
    return t('AmphionLive 实时语音');
  },
  get summary() {
    return t('AmphionLive 端到端实时语音：一个模型同时听、想、说，可以随时打断。识别、理解、播报三项要一起选它。');
  },
  dataFlow,
  get fields() {
    return fields();
  },
  group: 'livecode-realtime',
});
const supported = () => typeof globalThis.WebSocket !== 'undefined' && typeof globalThis.AudioContext !== 'undefined';

export const realtimeRecognizer: ImplFactory<Recognizer> = {
  meta: meta('recognizer'),
  supported,
  create: (config, env) => {
    const shared = link(config, env);
    return {
      start: () => shared.start(),
      stop: () => shared.close(),
      setMuted: muted => shared.setMuted(muted),
      on: listener => shared.on(listener),
    };
  },
};

export const realtimeUnderstander: ImplFactory<Understander> = {
  meta: meta('understander'),
  supported,
  create: (config, env) => {
    const shared = link(config, env);
    return {
      async decide(turn: Turn, signal: AbortSignal): Promise<Decision> {
        const reply = await shared.reply(turn, signal);
        async function* none(): AsyncGenerator<string> {}
        return {kind: 'reply', chunks: reply ? reply.chunks(signal) : none()};
      },
      delegation: {
        enable: () => shared.enableDelegation(),
        on: listener => shared.onDelegation(listener),
        onReply: listener => shared.onUnprompted(listener),
        report: event => shared.report(event),
        pageTools: run => shared.enablePageTools(run),
      },
    };
  },
};

export const realtimeSpeaker: ImplFactory<Speaker> = {
  meta: meta('speaker'),
  supported,
  create: (config, env) => {
    const shared = link(config, env);
    // The model speaks by itself: a sentence "is spoken" once the model's audio so far has played.
    return {speak: (_text, signal) => shared.drained(signal), stop: () => shared.stopAudio(), hush: on => shared.hold(on)};
  },
};

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
