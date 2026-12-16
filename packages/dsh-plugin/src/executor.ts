/**
 * Runs the browser's tasks in one DSH session. The browser speaks the gateway side of
 * livecode.agent.v1 (its `delegate` tool calls, confirmations, cancels); this answers as an executor
 * would: task cards with the agent's steps, progress, and one `result done|failed|stopped` per task.
 *
 * Semantics follow liveCode's remote executor: the user's words go to the agent verbatim; words
 * while a task runs steer it; `interrupt` stops the step and continues the same task; `cancel` ends
 * it. What DSH's approval policy asks goes to the browser while it is attached.
 */
import {randomUUID} from 'node:crypto';
import {basename} from 'node:path';
import type {ApprovalOutcome, ApprovalRequest, AssistantStream, DshAgent, DshAnyEvent, DshContext, TurnEndReason} from './dsh.js';

/** Frames to the browser. */
export type Outgoing = Record<string, unknown> & {type: string};

export const CONFIRM_TIMEOUT_MS = 120_000;
const PROGRESS_GAP_MS = 8000;
const MAX_STEPS = 8;
const MAX_RESULT_CHARS = 4000;
const MAX_DETAIL_CHARS = 2000;

type Status = 'running' | 'done' | 'failed' | 'stopped' | 'needs_confirm';
type StepKind = 'read' | 'edit' | 'run' | 'search' | 'other';

interface Task {
  id: string;
  title: string;
  status: Status;
  steps: {kind: StepKind; text: string}[];
  cancelled: boolean;
  /** A turn of this task has started in DSH. */
  started: boolean;
}

export class LocalExecutor {
  private sessionId = '';
  private task: Task | undefined;
  private taskSeq = 0;
  private confirmSeq = 0;
  private lastText = '';
  private lastProgressAt = 0;
  private readonly confirms = new Map<string, {resolve(approve: boolean): void; timer: NodeJS.Timeout}>();
  private readonly disposers: (() => void)[] = [];

  constructor(
    private readonly hostCtx: DshContext,
    private readonly agent: DshAgent,
    private readonly send: (frame: Outgoing) => void,
    private readonly identity: {agentId: string; name: string; version: string},
    private readonly now: () => number = Date.now
  ) {
    this.disposers.push(
      hostCtx.on('session/event', (session: {id: string}, event: DshAnyEvent) => {
        if (session?.id === agent.session.id) this.onSessionEvent(event);
      }),
      agent.ctx.on('approval/request', (request: ApprovalRequest, next: () => Promise<ApprovalOutcome>) => this.onApproval(request, next), {
        prepend: true,
      })
    );
  }

  /** The browser connected: introduce this DSH session as the gateway's executors do. */
  hello(): void {
    const cwd = typeof this.agent.session.header?.cwd === 'string' ? this.agent.session.header.cwd : process.cwd();
    this.send({type: 'agent.hello', agent_id: this.identity.agentId, name: this.identity.name, workspace: basename(cwd), version: this.identity.version});
  }

  /** One frame from the browser (browser.* frames are handled by the link). */
  receive(frame: Record<string, unknown>): void {
    switch (frame.type) {
      case 'agent.ready':
        return;
      case 'session.attach':
        this.sessionId = typeof frame.session_id === 'string' ? frame.session_id : '';
        this.send({type: 'session.memories', session_id: this.sessionId, memories: []});
        return;
      case 'session.detach':
        this.cancelTask();
        return;
      case 'tool_call': {
        if (frame.name !== 'delegate') return;
        const args = (frame.arguments ?? {}) as {kind?: unknown; text?: unknown};
        const text = typeof args.text === 'string' ? args.text.trim() : '';
        if (args.kind === 'cancel') return this.cancelTask();
        if (!text) return;
        if (args.kind === 'interrupt') return void this.interrupt(text);
        if (args.kind === 'task') return this.delegate(text);
        return;
      }
      case 'task.cancel':
        if (frame.task_id === this.task?.id) this.cancelTask();
        return;
      case 'confirm.response': {
        const pending = this.confirms.get(String(frame.confirm_id));
        pending?.resolve(frame.approve === true);
        return;
      }
    }
  }

  private delegate(text: string): void {
    const open = this.task && (this.task.status === 'running' || this.task.status === 'needs_confirm');
    if (open) {
      this.agent.steer(userMessage(text));
      this.progress(`已补充：${clip(text, 60)}`, true);
      return;
    }
    this.task = {id: `t-${++this.taskSeq}`, title: clip(text, 80), status: 'running', steps: [], cancelled: false, started: false};
    this.lastText = '';
    this.card();
    this.agent.followup(userMessage(`${BROWSER_CONTEXT}\n\n${text}`));
  }

  private async interrupt(text: string): Promise<void> {
    const task = this.task;
    if (!task || task.status !== 'running') return this.delegate(text);
    task.cancelled = true;
    this.agent.cancel({kind: 'user'});
    await this.agent.whenIdle().catch(() => undefined);
    if (this.task !== task) return;
    task.cancelled = false;
    task.started = false;
    this.agent.followup(userMessage(text));
  }

  private cancelTask(): void {
    const task = this.task;
    if (!task || (task.status !== 'running' && task.status !== 'needs_confirm')) return;
    task.cancelled = true;
    this.denyAll();
    if (task.started) this.agent.cancel({kind: 'user'});
    else this.finish('stopped');
  }

  // ---- what DSH does --------------------------------------------------------------------------

  private onSessionEvent(event: DshAnyEvent): void {
    const task = this.task;
    if (!task || (task.status !== 'running' && task.status !== 'needs_confirm')) return;
    const data = event.data as Record<string, any>;
    switch (event.type) {
      case 'turn/start':
        task.started = true;
        return;
      case 'assistant/message': {
        const text = streamText(data?.stream as AssistantStream).trim();
        if (!text) return;
        this.lastText = text;
        this.progress(text);
        return;
      }
      case 'tool/call': {
        const step = describeStep(String(data?.name ?? ''), String(data?.arguments ?? ''));
        task.steps = [...task.steps, step].slice(-MAX_STEPS);
        this.card(step.text);
        return;
      }
      case 'turn/end': {
        // Messages waiting for the next turn (a steer that arrived late) continue the same task.
        if ((this.agent.inbox?.nextTurn.length ?? 0) > 0 && !task.cancelled) return;
        const reason = data?.reason as TurnEndReason | undefined;
        if (task.cancelled || reason?.kind === 'aborted' || reason?.kind === 'interrupted') return this.finish('stopped');
        if (reason?.kind === 'error') return this.finish('failed', reason.error?.message ?? '');
        return this.finish('done');
      }
    }
  }

  private progress(text: string, force = false): void {
    if (!this.task) return;
    const now = this.now();
    if (!force && now - this.lastProgressAt < PROGRESS_GAP_MS) return;
    this.lastProgressAt = now;
    this.send({type: 'input.text', session_id: this.sessionId, role: 'tool', text: `progress\n${clip(text, 300)}`});
  }

  private card(detail = ''): void {
    const task = this.task;
    if (!task) return;
    this.send({
      type: 'task.update',
      session_id: this.sessionId,
      task_id: task.id,
      status: task.status,
      title: task.title,
      detail: clip(detail, MAX_DETAIL_CHARS),
      steps: task.steps,
      ...(task.status === 'done' && this.lastText ? {summary: clip(this.lastText, MAX_DETAIL_CHARS)} : {}),
    });
  }

  private finish(status: 'done' | 'failed' | 'stopped', error = ''): void {
    const task = this.task;
    if (!task) return;
    task.status = status;
    this.denyAll();
    this.card(status === 'failed' ? error : '');
    const text =
      status === 'done' ? `result done\n${clip(this.lastText || '已完成。', MAX_RESULT_CHARS)}` : status === 'failed' ? 'result failed' : 'result stopped';
    this.send({type: 'input.text', session_id: this.sessionId, role: 'tool', text});
  }

  // ---- approvals ----------------------------------------------------------------------------

  /**
   * A task of the browser needs a yes: asked in the browser and, through DSH's own approval, in DSH's
   * window and on any phone that follows the session (Amphion Work). The first answer counts; the
   * other place's question is taken away. DSH's forwarded question watches `request.signal`, so it
   * is given one that also ends when the browser answers first.
   */
  private async onApproval(request: ApprovalRequest, next: () => Promise<ApprovalOutcome>): Promise<ApprovalOutcome> {
    const task = this.task;
    if (!task || task.status !== 'running') return next();
    const confirmId = `c-${++this.confirmSeq}`;
    task.status = 'needs_confirm';
    this.card();
    const summary = request.displayReason?.['zh-CN'] ?? request.displayReason?.zh ?? request.displayReason?.en ?? request.reason ?? `使用 ${request.toolName}`;
    this.send({type: 'confirm.request', session_id: this.sessionId, task_id: task.id, confirm_id: confirmId, summary: `将要执行：${clip(summary, 160)}`});
    const elsewhere = new AbortController();
    const original = request.signal;
    try {
      (request as {signal?: AbortSignal}).signal = original ? AbortSignal.any([original, elsewhere.signal]) : elsewhere.signal;
    } catch {
      // A request that cannot take it is asked in DSH's window until it is answered there.
    }
    const browser = new Promise<boolean>(resolve => {
      const timer = setTimeout(() => settle(false), CONFIRM_TIMEOUT_MS);
      const settle = (value: boolean) => {
        clearTimeout(timer);
        this.confirms.delete(confirmId);
        original?.removeEventListener('abort', aborted);
        resolve(value);
      };
      const aborted = () => settle(false);
      original?.addEventListener('abort', aborted, {once: true});
      this.confirms.set(confirmId, {resolve: settle, timer});
    });
    // DSH's own answer; 'unavailable' when no window can ask, which leaves it to the browser.
    const native = next().then(outcome => outcome, () => undefined);
    const first = await Promise.race([
      browser.then(approve => ({from: 'browser' as const, approve})),
      native.then(outcome => ({from: 'dsh' as const, outcome})),
    ]);
    let outcome: ApprovalOutcome;
    if (first.from === 'dsh' && (first.outcome === 'allowed-once' || first.outcome === 'rejected')) {
      this.confirms.get(confirmId)?.resolve(false);
      this.send({type: 'confirm.cancel', session_id: this.sessionId, confirm_id: confirmId, approve: first.outcome === 'allowed-once'});
      outcome = first.outcome;
    } else {
      const approve = first.from === 'browser' ? first.approve : await browser;
      elsewhere.abort(new Error('answered in the browser'));
      outcome = original?.aborted ? 'cancelled' : approve ? 'allowed-once' : 'rejected';
    }
    if (this.task === task && task.status === 'needs_confirm') {
      task.status = 'running';
      this.card();
    }
    return outcome;
  }

  private denyAll(): void {
    for (const pending of [...this.confirms.values()]) pending.resolve(false);
  }

  /** The browser went away: its task stops, its open questions are refused. */
  detach(): void {
    this.cancelTask();
    this.denyAll();
  }

  dispose(): void {
    this.detach();
    for (const dispose of this.disposers.splice(0)) dispose();
  }
}

/**
 * Put before a new task's words. The user talks to AmphionLive in the browser: DSH's own question dialogs
 * (ask_user_question) never reach them, and their words went through speech recognition.
 */
export const BROWSER_CONTEXT =
  '［来自浏览器里的 AmphionLive：用户在浏览器中用语音或文字下达指令，看不到 DSH 窗口。需要问用户时，不要用 ask_user_question 等弹窗工具，' +
  '直接用一两句中文提问并结束本轮，用户的回答会作为下一条消息发来。指令可能经过语音识别，数字和同音字可能有误，按上下文判断，拿不准就问。' +
  '提交、付款、发送、删除这类操作，点击时浏览器会自己弹出确认卡问用户，所以用户说了要提交就直接点，不要再口头问一遍；用户没说要提交，就填好后停下。' +
  '回复会被朗读出来，请简短口语化。］';

function userMessage(text: string) {
  return {id: randomUUID(), role: 'user' as const, content: [{type: 'text' as const, text}], source: {kind: 'user'}};
}

function streamText(stream: AssistantStream | undefined): string {
  if (!Array.isArray(stream)) return '';
  return stream
    .map(record => (record.type === 'text-chunks' ? record.texts.join('') : record.type === 'chunk' && record.chunk.type === 'text-delta' ? record.chunk.text ?? '' : ''))
    .join('');
}

const STEP_NAMES: Record<string, [StepKind, string]> = {
  browser_snapshot: ['read', '查看页面'],
  browser_read: ['read', '读取页面内容'],
  browser_click: ['edit', '点击'],
  browser_fill: ['edit', '填写'],
  browser_navigate: ['other', '打开网页'],
  browser_scroll: ['other', '滚动页面'],
};

/** A step as the browser's task card shows it: what was done, never raw arguments. */
export function describeStep(name: string, rawArgs: string): {kind: StepKind; text: string} {
  const known = STEP_NAMES[name];
  if (known) return {kind: known[0], text: known[1]};
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(rawArgs);
  } catch {
    // Unparsable arguments are not shown.
  }
  const lower = name.toLowerCase();
  const path = typeof args.path === 'string' ? basename(args.path) : typeof args.file_path === 'string' ? basename(args.file_path) : '';
  if (/read|view|cat|open/.test(lower)) return {kind: 'read', text: path ? `读取 ${path}` : '读取文件'};
  if (/write|edit|patch|replace/.test(lower)) return {kind: 'edit', text: path ? `编辑 ${path}` : '编辑文件'};
  if (/bash|shell|exec|run|command/.test(lower)) return {kind: 'run', text: '运行命令'};
  if (/search|grep|find|glob|web/.test(lower)) return {kind: 'search', text: '搜索'};
  return {kind: 'other', text: `使用 ${clip(name, 30)}`};
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
