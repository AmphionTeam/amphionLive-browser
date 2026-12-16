/**
 * One attached browser: its task executor and the page tools it announced, registered for its own
 * agent, and for the others it is lent to (an Amphion Work conversation doing its task; on a standing
 * link, the sessions in use). Each tool call is relayed to that browser's page as `browser.request`.
 */
import type {WebSocket} from 'ws';
import type {DshAgent, DshContext, SessionController, ToolDefinition, ToolRuntime, ToolValue} from './dsh.js';
import {LocalExecutor} from './executor.js';
import {AmphionWorkExecutor, amphionWorkTasks} from './aw-executor.js';

export const BROWSER_PROTOCOL = 'livecode.browser.v1';
const CALL_TIMEOUT_MS = 60_000;
const BROWSER_ACTIONS = new Set(['snapshot', 'read', 'click', 'fill', 'navigate', 'scroll']);

interface AnnouncedTool {
  name: string;
  action: string;
  description: string;
  parameters: {properties: Record<string, {type: string; description?: string; enum?: string[]}>; required: string[]};
}

export class Peer {
  private readonly executor: LocalExecutor | AmphionWorkExecutor;
  private readonly toolDisposers: (() => void)[] = [];
  private announced: AnnouncedTool[] = [];
  /** Other sessions with the page tools: Amphion Work's doing this browser's tasks, or, standing, the ones in use. */
  private readonly lent = new Map<string, {agent: DshAgent; disposers: (() => void)[]}>();
  private toolNames = '';
  private readonly calls = new Map<string, {resolve(value: ToolValue): void}>();
  private callSeq = 0;
  private gone = false;

  /** The page in front of the user, as the browser last described it. */
  private page: {origin: string; title: string; permitted: boolean} | undefined;
  /** Standing link: sites DSH's approval allowed, and what each page tool does. */
  private readonly allowedOrigins = new Set<string>();
  private readonly actions = new Map<string, string>();
  private readonly inspections = new Map<string, (sensitive: Sensitive | undefined) => void>();
  private inspectSeq = 0;
  private offPreExecute: (() => void) | undefined;
  /** Told when the page in front changes (the link's status stream). */
  onChange: (() => void) | undefined;

  constructor(
    private readonly ctx: DshContext,
    readonly agent: DshAgent,
    readonly ws: WebSocket,
    identity: {agentId: string; name: string; version: string},
    private readonly log: (message: string) => void,
    /** No conversation of the browser's own: what the page tools do is asked through DSH's approval. */
    readonly standing = false
  ) {
    const send = (frame: Record<string, unknown>) => {
      if (ws.readyState === 1) ws.send(JSON.stringify(frame));
    };
    // In Amphion Work, a conversation of the browser's own becomes one of Amphion Work's (aw-executor.ts).
    const tasks = standing ? undefined : amphionWorkTasks();
    this.executor = tasks ? new AmphionWorkExecutor(tasks, send, identity, taskId => this.lend(taskId)) : new LocalExecutor(ctx, agent, send, identity);
    if (tasks) log('tasks go to Amphion Work conversations');
    ws.on('message', (data, binary) => {
      if (binary || this.gone) return;
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (frame.type === 'browser.capabilities') return this.announce(frame);
      if (frame.type === 'browser.result') return this.result(frame);
      if (frame.type === 'browser.inspected') return this.inspected(frame);
      this.executor.receive(frame);
    });
    // Nobody is at the browser: before a page tool runs, DSH asks (in its window and on a phone).
    if (standing) this.offPreExecute = ctx.on('tools/pre-execute', (exec: ToolExec, next: () => Promise<PreDecision>) => this.preExecute(exec, next), {prepend: true}) as () => void;
  }

  hello(): void {
    this.executor.hello();
  }

  /**
   * Standing link: a session whose turn is starting can use the page too. Synchronous, so the tools
   * are there when DSH collects the turn's tools. Nothing for a conversation: someone is at the browser.
   */
  follow(agent: DshAgent): void {
    if (this.gone || !this.standing || agent === this.agent || this.lent.has(agent.session.id)) return;
    this.lent.set(agent.session.id, {agent, disposers: this.registerOn(agent)});
  }

  /** The session of a lent agent closed. */
  drop(agent: DshAgent): void {
    const lent = this.lent.get(agent.session.id);
    if (lent?.agent !== agent) return;
    this.lent.delete(agent.session.id);
    for (const dispose of lent.disposers.splice(0)) safely(dispose);
  }

  dispose(): void {
    if (this.gone) return;
    this.gone = true;
    this.offPreExecute?.();
    for (const done of [...this.inspections.values()]) done(undefined);
    this.executor.dispose();
    this.unregisterTools();
    for (const lent of this.lent.values()) for (const dispose of lent.disposers.splice(0)) safely(dispose);
    this.lent.clear();
    for (const [id, call] of this.calls) {
      this.calls.delete(id);
      call.resolve({ok: false, text: 'The browser disconnected before answering.'});
    }
  }

  // ---- page tools ---------------------------------------------------------------------------

  private announce(frame: Record<string, unknown>): void {
    const page = frame.page as {origin?: unknown; title?: unknown; permitted?: unknown} | undefined;
    this.page = page && typeof page.origin === 'string' ? {origin: page.origin, title: String(page.title ?? ''), permitted: page.permitted === true} : undefined;
    this.onChange?.();
    if (frame.protocol !== BROWSER_PROTOCOL || !Array.isArray(frame.tools)) return;
    const tools = frame.tools.filter(validTool);
    const names = tools.map(t => t.name).sort().join(',');
    if (names === this.toolNames) return; // a page change re-announces the same tools
    this.unregisterTools();
    this.announced = tools;
    for (const tool of tools) this.actions.set(tool.name, tool.action);
    this.toolDisposers.push(...this.registerOn(this.agent));
    for (const lent of this.lent.values()) {
      for (const dispose of lent.disposers.splice(0)) safely(dispose);
      lent.disposers.push(...this.registerOn(lent.agent));
    }
    this.toolNames = names;
  }

  /** This browser's page tools, registered in an agent's own context (they exist for that agent only). */
  private registerOn(agent: DshAgent): (() => void)[] {
    if (!this.announced.length) return [];
    let registry: ToolRuntime | undefined;
    try {
      registry = agent.ctx.get('tools') as ToolRuntime | undefined;
    } catch {
      registry = undefined;
    }
    if (!registry) {
      this.log('no tool runtime on the agent; page tools are unavailable');
      return [];
    }
    const disposers: (() => void)[] = [];
    for (const tool of this.announced) {
      try {
        disposers.push(registry.register(this.toolDefinition(tool)));
      } catch (error) {
        this.log(`could not register ${tool.name}: ${String(error)}`);
      }
    }
    this.log(`registered ${disposers.length} page tools`);
    return disposers;
  }

  /** The Amphion Work conversation doing this browser's task can use its page too. */
  private async lend(sessionId: string): Promise<void> {
    if (this.gone || this.lent.has(sessionId)) return;
    let sessions: SessionController | undefined;
    try {
      sessions = this.ctx.get('sessionController') as SessionController | undefined;
    } catch {
      sessions = undefined;
    }
    const resolved = await sessions?.resolveAgent(sessionId).catch(() => undefined);
    if (!resolved || !('agent' in resolved) || this.gone) return;
    this.lent.set(sessionId, {agent: resolved.agent, disposers: this.registerOn(resolved.agent)});
  }

  private unregisterTools(): void {
    for (const dispose of this.toolDisposers.splice(0)) safely(dispose);
    this.toolNames = '';
  }

  /** The definition DSH registers for one announced tool; arguments are checked before relaying. */
  toolDefinition(tool: AnnouncedTool): ToolDefinition {
    const properties = Object.fromEntries(
      Object.entries(tool.parameters.properties).map(([key, spec]) => [
        key,
        {
          type: 'string' as const,
          ...(spec.description ? {description: spec.description} : {}),
          ...(Array.isArray(spec.enum) ? {enum: [...spec.enum]} : {}),
        },
      ])
    );
    const required = tool.parameters.required;
    return {
      name: tool.name,
      description: tool.description,
      parameters: {type: 'object', properties, ...(required.length ? {required: [...required]} : {})},
      output: {
        schema: {
          type: 'object',
          properties: {ok: {type: 'boolean'}, text: {type: 'string'}},
          required: ['ok', 'text'],
          additionalProperties: false,
        },
        render: (_args, value) => [{type: 'text', text: value.ok ? value.text : `Failed: ${value.text}`}],
      },
      timeoutMs: CALL_TIMEOUT_MS + 5000,
      execute: async (args, exec) => {
        const problem = argumentProblem(args, properties, required);
        if (problem) return {ok: false, text: `invalid arguments: ${problem}`};
        // Asked and allowed through DSH (preExecute): the browser may act on the site from now on.
        const origin = this.page?.origin;
        if (this.standing && origin && !this.page?.permitted && !this.allowedOrigins.has(origin)) {
          this.allowedOrigins.add(origin);
          this.sendFrame({type: 'browser.allow', session_id: 'standing', origin});
        }
        return this.call(tool.action, args as Record<string, string>, exec?.signal);
      },
    };
  }

  private call(action: string, args: Record<string, string>, signal?: AbortSignal): Promise<ToolValue> {
    const browser = this.ws;
    if (browser.readyState !== 1) return Promise.resolve({ok: false, text: 'The browser is not connected.'});
    const callId = `b-${++this.callSeq}`;
    return new Promise(resolve => {
      const timer = setTimeout(() => finish({ok: false, text: 'The page did not answer in time.'}), CALL_TIMEOUT_MS);
      const abort = () => finish({ok: false, text: 'Cancelled.'});
      const finish = (value: ToolValue) => {
        if (!this.calls.has(callId)) return;
        this.calls.delete(callId);
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        resolve(value);
      };
      this.calls.set(callId, {resolve: finish});
      signal?.addEventListener('abort', abort, {once: true});
      browser.send(JSON.stringify({type: 'browser.request', call_id: callId, action, args, timeout_ms: CALL_TIMEOUT_MS}));
    });
  }

  /** The page in front of the user, for the link's status (never what is on it). */
  currentPage(): {origin: string; title: string} | null {
    return this.page ? {origin: this.page.origin, title: this.page.title.slice(0, 120)} : null;
  }

  private sendFrame(frame: Record<string, unknown>): void {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(frame));
  }

  /**
   * Standing link: the first use of a site, and a click that would submit, pay, send or delete,
   * become DSH's own approval ({kind: 'ask'}); anything else runs as it would with someone watching.
   */
  private async preExecute(exec: ToolExec, next: () => Promise<PreDecision>): Promise<PreDecision> {
    const action = this.actions.get(exec.name);
    if (!action || this.gone) return next();
    const asks: string[] = [];
    const page = this.page;
    if (page?.origin && !page.permitted && !this.allowedOrigins.has(page.origin)) asks.push(`让 AmphionLive 在这台电脑的浏览器上查看和操作 ${page.origin.replace(/^https?:\/\//, '')}`);
    if (action === 'click' || action === 'fill' || action === 'navigate') {
      const sensitive = await this.inspect(action, argsOf(exec.arguments));
      if (sensitive) asks.push(`${sensitive.title.replace(/[？?]$/, '')}（${sensitive.target}）。${sensitive.detail}`);
    }
    if (!asks.length) return next();
    const text = asks.join('；');
    return {kind: 'ask', reason: text, displayReason: text};
  }

  /** What the browser says the action would do; nothing when it does not answer in time. */
  private inspect(action: string, args: Record<string, string>): Promise<Sensitive | undefined> {
    if (this.ws.readyState !== 1) return Promise.resolve(undefined);
    const callId = `i-${++this.inspectSeq}`;
    return new Promise(resolve => {
      const timer = setTimeout(() => done(undefined), 5000);
      const done = (value: Sensitive | undefined) => {
        clearTimeout(timer);
        this.inspections.delete(callId);
        resolve(value);
      };
      this.inspections.set(callId, done);
      this.sendFrame({type: 'browser.inspect', session_id: 'standing', call_id: callId, request: {type: 'browser.request', call_id: callId, action, args, timeout_ms: CALL_TIMEOUT_MS}});
    });
  }

  private inspected(frame: Record<string, unknown>): void {
    const done = this.inspections.get(typeof frame.call_id === 'string' ? frame.call_id : '');
    if (!done) return;
    const s = frame.sensitive as Partial<Sensitive> | undefined;
    done(s && typeof s.title === 'string' ? {title: s.title, detail: String(s.detail ?? ''), target: String(s.target ?? '')} : undefined);
  }

  private result(frame: Record<string, unknown>): void {
    const pending = this.calls.get(typeof frame.call_id === 'string' ? frame.call_id : '');
    if (!pending) return;
    if (frame.ok === true) {
      pending.resolve({ok: true, text: JSON.stringify(frame.data ?? null)});
    } else {
      const error = (frame.error ?? {}) as {code?: unknown; message?: unknown};
      pending.resolve({ok: false, text: `${String(error.code ?? 'failed')}: ${String(error.message ?? '')}`});
    }
  }
}

interface Sensitive {
  title: string;
  detail: string;
  target: string;
}

/** The slice of DSH's tool execution the standing link reads (dsh-tools pipeline). */
interface ToolExec {
  readonly name: string;
  readonly arguments?: unknown;
}

type PreDecision = {kind: 'allow'} | {kind: 'deny'; reason: string} | {kind: 'ask'; reason: string; displayReason: string} | {kind: 'cancel'};

/** A tool call's arguments as strings (DSH gives an object, or its JSON). */
function argsOf(raw: unknown): Record<string, string> {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  if (typeof value !== 'object' || value === null) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
}

function validTool(tool: unknown): tool is AnnouncedTool {
  if (typeof tool !== 'object' || tool === null) return false;
  const t = tool as Record<string, unknown>;
  if (typeof t.name !== 'string' || !/^browser_[a-z]{1,20}$/.test(t.name)) return false;
  if (typeof t.description !== 'string' || t.description.length > 1000) return false;
  if (typeof t.action !== 'string' || !BROWSER_ACTIONS.has(t.action)) return false;
  const p = t.parameters as {properties?: unknown; required?: unknown} | undefined;
  if (!p || typeof p.properties !== 'object' || p.properties === null || !Array.isArray(p.required)) return false;
  const declared = p.properties as Record<string, unknown>;
  const entries = Object.entries(declared);
  return (
    entries.length <= 8 &&
    entries.every(([key, spec]) => /^[a-z_]{1,32}$/.test(key) && (spec as {type?: unknown})?.type === 'string') &&
    p.required.every(key => typeof key === 'string' && key in declared)
  );
}

/** Checks a model's arguments against the announced schema: known keys, strings, required present. */
function argumentProblem(args: unknown, properties: Record<string, {enum?: string[]}>, required: string[]): string | undefined {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return 'expected an object';
  const record = args as Record<string, unknown>;
  for (const [key, value] of Object.entries(record)) {
    const spec = properties[key];
    if (!spec) return `unknown argument ${key}`;
    if (typeof value !== 'string') return `${key} must be a string`;
    if (spec.enum && !spec.enum.includes(value)) return `${key} must be one of ${spec.enum.join(', ')}`;
  }
  const missing = required.find(key => typeof record[key] !== 'string');
  return missing ? `${missing} is required` : undefined;
}

function safely(dispose: () => void): void {
  try {
    dispose();
  } catch {
    // Already gone with the agent.
  }
}
