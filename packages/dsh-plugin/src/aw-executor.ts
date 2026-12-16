/**
 * Runs the browser's tasks as conversations of Amphion Work, through its in-process task service
 * (amphion-work frontend/desktop-plugin/src/tasks.ts, docs/xiaoan-tasks.md): what AmphionLive is asked to
 * do appears in Amphion Work's list as 「AmphionLive：…」, where the user can open it, follow it and answer
 * its questions; AmphionLive (the page, the desktop pet) shows its steps, asks its confirmations, says its
 * result, and can bring it to the front. Without the service (DSH on its own, an older Amphion Work)
 * the link uses LocalExecutor instead.
 *
 * It speaks the same livecode.agent.v1 frames as LocalExecutor. One AmphionLive conversation is one Amphion
 * Work conversation: later tasks in it continue there. Ending the AmphionLive conversation leaves the work
 * running in Amphion Work.
 */
import type {Outgoing} from './executor.js';

export const TASKS_SYMBOL = Symbol.for('amphion-work.tasks/v1');

type TaskStatus = 'running' | 'needs_confirm' | 'done' | 'failed' | 'stopped';
type StepKind = 'read' | 'edit' | 'run' | 'search' | 'web' | 'think' | 'other';

export interface TaskEvent {
  taskId: string;
  title: string;
  status: TaskStatus;
  steps: {kind: StepKind; text: string; at: number}[];
  confirm?: {confirmId: string; summary: string; answerHere: boolean};
  confirmResolved?: {confirmId: string; by: 'here' | 'elsewhere'};
  result?: string;
  error?: string;
}

/** What `globalThis[TASKS_SYMBOL]` holds (protocol 1); failures throw with a Chinese `message`. */
export interface AmphionWorkTasks {
  readonly protocol: number;
  available(): {ok: boolean; version: string; protocol: number};
  startTask(request: {text: string; origin?: string}): Promise<{taskId: string}>;
  send(taskId: string, text: string): Promise<void>;
  cancel(taskId: string): Promise<void>;
  confirm(taskId: string, confirmId: string, allow: boolean): Promise<void>;
  openTask(taskId: string): Promise<void>;
  watch(taskId: string, signal: AbortSignal): AsyncIterable<TaskEvent>;
  /** Where the task is now (null: not known there). */
  status?(taskId: string): TaskEvent | null;
}

/** Amphion Work's task service when this DSH is Amphion Work and has one we speak. */
export function amphionWorkTasks(scope: Record<symbol, unknown> = globalThis as unknown as Record<symbol, unknown>): AmphionWorkTasks | undefined {
  const tasks = scope[TASKS_SYMBOL] as AmphionWorkTasks | undefined;
  try {
    const answer = tasks?.available();
    return answer?.ok && answer.protocol === 1 ? tasks : undefined;
  } catch {
    return undefined;
  }
}

const MAX_RESULT_CHARS = 4000;
const MAX_DETAIL_CHARS = 2000;
const PROGRESS_GAP_MS = 8000;
/** Quiet this long while open, the task is looked up instead of only waited for. */
const CHECK_MS = 20_000;
const OPEN = new Set<TaskStatus>(['running', 'needs_confirm']);
/** The browser's step kinds (livecode.agent.v1). */
const KIND: Record<StepKind, 'read' | 'edit' | 'run' | 'search' | 'other'> = {read: 'read', edit: 'edit', run: 'run', search: 'search', web: 'search', think: 'other', other: 'other'};
export const CHOOSE_THERE = '要你在 Amphion Work 里选一下：右键点形象，点「在 Amphion Work 里看」。';

export class AmphionWorkExecutor {
  private sessionId = '';
  private taskId: string | undefined;
  private title = '';
  private status: TaskStatus | undefined;
  private watching: AbortController | undefined;
  private steps = 0;
  private lastProgressAt = 0;
  private told = '';
  /** Amphion Work's confirmation ids ↔ the ones sent to the browser (those follow ID_PATTERN). */
  private readonly confirmIds = new Map<string, string>();
  private readonly theirIds = new Map<string, string>();
  private confirmSeq = 0;
  private starting: Promise<void> | undefined;
  private lastEvent: TaskEvent | undefined;
  private lastEventAt = 0;
  private checker: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly tasks: AmphionWorkTasks,
    private readonly send: (frame: Outgoing) => void,
    private readonly identity: {agentId: string; name: string; version: string},
    /** Gives the conversation the page tools of this browser. */
    private readonly lend: (taskId: string) => Promise<void> = async () => undefined,
    private readonly now: () => number = Date.now,
    private readonly checkMs = CHECK_MS
  ) {}

  hello(): void {
    this.send({type: 'agent.hello', agent_id: this.identity.agentId, name: this.identity.name, workspace: 'Amphion Work', version: this.identity.version});
  }

  receive(frame: Record<string, unknown>): void {
    switch (frame.type) {
      case 'session.attach':
        this.sessionId = typeof frame.session_id === 'string' ? frame.session_id : '';
        this.stopWatching();
        this.taskId = undefined;
        this.status = undefined;
        this.send({type: 'session.memories', session_id: this.sessionId, memories: []});
        return;
      case 'session.detach':
        // The work goes on in Amphion Work; AmphionLive only stops following it.
        this.stopWatching();
        return;
      case 'tool_call': {
        if (frame.name !== 'delegate') return;
        const args = (frame.arguments ?? {}) as {kind?: unknown; text?: unknown};
        const text = typeof args.text === 'string' ? args.text.trim() : '';
        if (args.kind === 'cancel') return void this.cancel();
        if (!text || (args.kind !== 'task' && args.kind !== 'interrupt')) return;
        return void this.delegate(text);
      }
      case 'task.cancel':
        if (frame.task_id === this.taskId) void this.cancel();
        return;
      case 'task.open':
        if (typeof frame.task_id === 'string' && frame.task_id === this.taskId) void this.tasks.openTask(frame.task_id).catch(error => this.say(message(error)));
        return;
      case 'confirm.response': {
        const theirs = this.theirIds.get(String(frame.confirm_id));
        if (theirs && this.taskId) void this.tasks.confirm(this.taskId, theirs, frame.approve === true).catch(error => this.say(message(error)));
        return;
      }
    }
  }

  private async delegate(text: string): Promise<void> {
    // Words while the conversation is being made go to it once it is there.
    if (this.starting) await this.starting;
    const taskId = this.taskId;
    if (taskId) {
      // More words in the same conversation: steer what runs, or a new turn there.
      try {
        if (this.status && !OPEN.has(this.status)) this.reopen(text);
        await this.tasks.send(taskId, text);
        if (this.status && OPEN.has(this.status)) this.progress(`已补充：${clip(text, 60)}`, true);
      } catch (error) {
        this.fail(message(error));
      }
      return;
    }
    this.title = clip(text, 80);
    this.status = 'running';
    this.steps = 0;
    this.card({taskId: 'starting', title: this.title, status: 'running', steps: []});
    let started: () => void = () => undefined;
    this.starting = new Promise<void>(resolve => (started = resolve));
    try {
      const {taskId: id} = await this.tasks.startTask({text, origin: 'AmphionLive'});
      this.taskId = id;
      await this.lend(id).catch(() => undefined);
      this.follow(id);
    } catch (error) {
      this.fail(message(error));
    } finally {
      this.starting = undefined;
      started();
    }
  }

  /** A finished task asked for more: it is open again until its next result. */
  private reopen(text: string): void {
    this.status = 'running';
    this.steps = 0;
    this.title = clip(text, 80);
    this.told = '';
  }

  private async cancel(): Promise<void> {
    if (!this.taskId || !this.status || !OPEN.has(this.status)) return;
    await this.tasks.cancel(this.taskId).catch(error => this.say(message(error)));
  }

  private follow(taskId: string): void {
    this.stopWatching();
    const watching = new AbortController();
    this.watching = watching;
    this.lastEventAt = this.now();
    void (async () => {
      try {
        for await (const event of this.tasks.watch(taskId, watching.signal)) {
          if (watching.signal.aborted) return;
          this.onEvent(event);
        }
      } catch (error) {
        if (!watching.signal.aborted) this.fail(message(error));
        return;
      }
      // The watch ended by itself: what the task came to is looked up.
      if (!watching.signal.aborted) this.check(true);
    })();
    // A watch that falls silent (seen once in Amphion Work 0.6.29: a turn ended there, its end never
    // came here) is not waited on forever: the task is looked up now and then while it is open.
    this.checker = setInterval(() => this.check(), this.checkMs);
    (this.checker as {unref?: () => void}).unref?.();
  }

  /** Where the task is in Amphion Work, when the watch has said nothing for a while. */
  private check(now = false): void {
    if (!this.taskId || !this.tasks.status || !this.status || !OPEN.has(this.status)) return;
    if (!now && this.now() - this.lastEventAt < this.checkMs) return;
    let there: TaskEvent | null = null;
    try {
      there = this.tasks.status(this.taskId);
    } catch {
      return;
    }
    if (!there) return;
    const seen = this.lastEvent;
    if (seen && there.status === seen.status && there.steps.length === seen.steps.length && there.confirm?.confirmId === seen.confirm?.confirmId) return;
    this.onEvent(there);
  }

  private stopWatching(): void {
    this.watching?.abort();
    this.watching = undefined;
    clearInterval(this.checker);
    this.checker = undefined;
  }

  private onEvent(event: TaskEvent): void {
    this.lastEvent = event;
    this.lastEventAt = this.now();
    const was = this.status;
    this.status = event.status;
    if (event.confirmResolved) {
      const ours = this.confirmIds.get(event.confirmResolved.confirmId);
      if (ours && event.confirmResolved.by === 'elsewhere') this.send({type: 'confirm.cancel', session_id: this.sessionId, confirm_id: ours});
      if (ours) this.confirmIds.delete(event.confirmResolved.confirmId);
    }
    let detail = '';
    if (event.status === 'needs_confirm' && event.confirm) {
      if (!event.confirm.answerHere) {
        detail = CHOOSE_THERE;
        if (this.told !== event.confirm.confirmId) this.progress(CHOOSE_THERE, true);
      } else if (!this.confirmIds.has(event.confirm.confirmId)) {
        const ours = `aw-${++this.confirmSeq}`;
        this.confirmIds.set(event.confirm.confirmId, ours);
        this.theirIds.set(ours, event.confirm.confirmId);
        this.send({type: 'confirm.request', session_id: this.sessionId, task_id: event.taskId, confirm_id: ours, summary: `将要执行：${clip(event.confirm.summary, 160)}`});
      }
      this.told = event.confirm.confirmId;
    }
    if (event.status === 'failed') detail = event.error ?? '';
    this.card({...event, title: this.title || event.title}, detail);
    if (event.steps.length > 0 && event.steps.length !== this.steps) this.progress(event.steps.at(-1)!.text);
    this.steps = event.steps.length;
    // One result for each time the work comes to an end.
    if ((was === undefined || OPEN.has(was)) && !OPEN.has(event.status)) {
      for (const ours of this.confirmIds.values()) this.send({type: 'confirm.cancel', session_id: this.sessionId, confirm_id: ours});
      this.confirmIds.clear();
      this.result(event);
    }
  }

  private card(event: Pick<TaskEvent, 'taskId' | 'title' | 'status' | 'steps'> & {result?: string}, detail = ''): void {
    this.send({
      type: 'task.update',
      session_id: this.sessionId,
      task_id: event.taskId,
      status: event.status,
      title: event.title,
      detail: clip(detail, MAX_DETAIL_CHARS),
      steps: event.steps.map(step => ({kind: KIND[step.kind] ?? 'other', text: step.text})),
      ...(event.status === 'done' && event.result ? {summary: clip(event.result, MAX_DETAIL_CHARS)} : {}),
      ...(event.taskId === this.taskId ? {open: true} : {}),
    });
  }

  private result(event: TaskEvent): void {
    const text = event.status === 'done' ? `result done\n${clip(event.result?.trim() || '已完成。', MAX_RESULT_CHARS)}` : event.status === 'failed' ? 'result failed' : 'result stopped';
    this.send({type: 'input.text', session_id: this.sessionId, role: 'tool', text});
  }

  private progress(text: string, force = false): void {
    const now = this.now();
    if (!force && now - this.lastProgressAt < PROGRESS_GAP_MS) return;
    this.lastProgressAt = now;
    this.say(text);
  }

  private say(text: string): void {
    this.send({type: 'input.text', session_id: this.sessionId, role: 'tool', text: `progress\n${clip(text, 300)}`});
  }

  /** It could not be handed over or followed: said in words, the task ends. */
  private fail(why: string): void {
    this.status = 'failed';
    this.card({taskId: this.taskId ?? 'starting', title: this.title, status: 'failed', steps: []}, why);
    this.send({type: 'input.text', session_id: this.sessionId, role: 'tool', text: 'result failed'});
  }

  detach(): void {
    this.stopWatching();
  }

  dispose(): void {
    this.stopWatching();
  }
}

function message(error: unknown): string {
  const text = (error as {message?: unknown})?.message;
  return typeof text === 'string' && /[一-鿿]/.test(text) ? text : 'Amphion Work 没有接下这件事，请稍后再试。';
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
