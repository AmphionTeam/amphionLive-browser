/**
 * The browser session core: turns, barge-in, one task at a time, confirmations and the page.
 *
 * It follows the semantics of liveCode's Orchestrator (pi-livecode-core) without depending on it:
 * the user's own words are handed over verbatim, a new utterance while a task runs steers it,
 * control words act only as the whole utterance, and a confirmation accepts only yes or no.
 * 「退下」 ends the conversation once it has said goodbye: there is no wake word, a click starts it again.
 * It knows the slots only by their interfaces (types.ts) and never names an implementation.
 */
import {boundedResult, browserError, type BrowserRequest, type BrowserResult, type DelegateKind, type ToolEvent} from '@littlea/protocol';
import {runModelTool} from './page/model-tools.js';
import type {
  Activity,
  ConfirmView,
  Entry,
  Exchange,
  Executor,
  ExecutorEvent,
  Issue,
  PageBridge,
  Phase,
  Recognizer,
  RecognizerEvent,
  SessionView,
  Speaker,
  TaskUpdate,
  Turn,
  Understander,
  Unsubscribe,
} from './types.js';
import {DISTRIBUTION} from './distribution.js';
import {t} from './i18n.js';

export const CONFIRM_TIMEOUT_MS = 120_000;
const MAX_TRANSCRIPT = 200;
/** How long after speech the recognizer may still be hearing it (room echo, recognizer latency). */
const ECHO_TAIL_MS = 3000;
const MAX_HISTORY = 20;
/** What is spoken of an executor's result when no understander summarizes it. */
const SPOKEN_RESULT_CHARS = 120;

export interface SessionParts {
  recognizer: Recognizer;
  understander: Understander;
  speaker: Speaker;
  executor?: Executor;
  page: PageBridge;
  browserConversation?: boolean;
  chain: SessionView['chain'];
  now?: () => number;
  confirmTimeoutMs?: number;
  log?: (message: string) => void;
}

interface PendingConfirm {
  view: ConfirmView;
  resolve(approved: boolean): void;
  timer: ReturnType<typeof setTimeout>;
}

const strip = (text: string) => text.replace(/[\s。．.,，、！!？?；;：:~～…"'“”‘’「」]/g, '').toLowerCase();
// Match an explicit search scope in the user's words, never text from the page.
const SITE_SEARCH = /(?:本站|站内|本页|(?:当前|这个|本)(?:网站|网页|页面|站点|邮箱)).{0,12}(?:搜|查找|查询|检索)|(?:搜|查找|查询|检索).{0,8}(?:本站|站内|本页|这个网站|当前页面)|(?:search|find|lookup).{0,32}(?:thissite|thiswebsite|thispage|currentsite|myinbox|mymailbox|thismailbox)/i;
const CANCEL_WORDS = new Set(['停', '停止', '停下', '停下来', '取消', '别做了', '不做了', '算了', '不用了', 'stop', 'cancel']);
const APPROVE_SEND = new Set(['发送', '确认发送', '发吧', '发出去', 'send', 'sendit', 'confirmsend']);
const DECLINE_SEND = new Set(['不发送', '不要发送', '别发送', '先不发', '先别发', '先别发送', '不发', '别发', '别发了', '取消发送', 'dontsend', 'donotsend', 'dontsendit']);
const APPROVE_WORDS = new Set(['确认', '确定', '可以', '好', '好的', '行', '是', '是的', '同意', '没问题', '确认提交', '提交', '允许', 'yes', 'ok', 'approve',
  // English, as strip() leaves it (lower case, no spaces or punctuation): 「go ahead」 → goahead.
  'yeah', 'yep', 'okay', 'sure', 'confirm', 'goahead', 'doit', 'submit', 'allow', 'agree', 'yesplease', 'open']);
/** 「退下」 and the like, without a trailing 吧/了: the conversation ends. */
const DISMISS_WORDS = new Set([
  // 推下, 腿下: how recognition sometimes writes 退下.
  '退下', '推下', '腿下', '退吓', '你退下', '先退下', '你先退下', '退下去', '你可以退下', '下去', '你下去', '你先下去',
  '休息', '你休息', '去休息', '你去休息', '休息一下', '你休息一下', '先休息', '你先休息',
  '待机', '进入待机', '没事', '没你事', '你可以走', '你走吧',
  'standby', 'gotosleep', 'takeabreak', 'dismissed',
]);
/** 「不提交」, 「先别提交了」, 「不要提交」: a no to submitting, said before it is even asked. */
const REFUSE_SUBMIT = /^(?:先|还是|那就|那)?(?:不|别|不要|不用)(?:要)?(?:先)?提交/;
const DENY_WORDS = new Set(['不要', '不', '不用', '不行', '取消', '拒绝', '算了', '别', '不同意', '不提交', '不允许', '不可以', 'no', 'deny',
  // English; 「stop」 is not here: it stops the task (CANCEL_WORDS), as before.
  'nope', 'nothanks', 'cancel', 'dont', 'donot', 'dontsubmit', 'donotsubmit', 'dontallow', 'reject', 'decline']);

export class SessionCore {
  private running = false;
  private starting = false;
  private muted = false;
  /** Dismissed: only the wake words are heard. */
  private standby = false;
  private deciding: AbortController | undefined;
  private speaking: AbortController | undefined;
  private speakingText = '';
  /** What was spoken lately: a recognizer hears the speaker for a moment after it stops. */
  private recentSpeech: {text: string; until: number}[] = [];
  /** What the page executor did in the current task, in the user's words (「填写「出差城市」」). */
  private pageSteps: string[] = [];
  /** The words being worked on, for the activity line. */
  private heard = {text: '', since: 0, updatedAt: 0};
  /** The page action under way, including while it waits for the user's yes. */
  private acting: BrowserRequest | undefined;
  private siteAsk: Promise<string | undefined> | undefined;
  /** The page in front of the user, and the one the last task ended on: the executor remembers that one. */
  private pageNow: {key: string; host: string} | undefined;
  private workedOn: string | undefined;
  /** The last words added to a running task, and when the page was last acted on: words added just as DSH ended its turn may never reach it. */
  private added: {text: string; at: number} | undefined;
  private actedAt = 0;
  private speechGeneration = 0;
  private speechChain: Promise<void> = Promise.resolve();
  private transcript: Entry[] = [];
  private history: Exchange[] = [];
  private partial = '';
  private task: TaskUpdate | undefined;
  private pending: PendingConfirm | undefined;
  /** The confirmation open now was asked for the executor's request (not the model's own step). */
  private pendingForTask = false;
  /** The user's words so far (counted), and the last of them, stripped. */
  private said = {turn: 0, word: ''};
  /** The last confirmation ended because the user said something new instead of answering. */
  private newWords = false;
  /** Those words, told to the executor with the confirmation they replaced (they reach it a moment later). */
  private newWordsText = '';
  /** What the user said no to, and in which turn: asked for again before they say anything else, it is no again. */
  private sendAttemptTurn = -1;
  private declined: {target: string; turn: number} | undefined;
  /** The executor's question now on show, and those answered elsewhere (DSH's window, a phone). */
  private executorConfirm: {confirmId: string; pendingId: string | undefined} | undefined;
  private readonly answeredElsewhere = new Set<string>();
  private issue: Issue | undefined;
  private begun = false;
  private executorState: SessionView['executor'];
  private lastTurn: Turn | undefined;
  private entrySeq = 0;
  private confirmSeq = 0;
  private readonly listeners = new Set<(view: SessionView) => void>();
  private readonly unsubscribe: Unsubscribe[] = [];
  private readonly now: () => number;
  private readonly log: (message: string) => void;

  constructor(private readonly parts: SessionParts) {
    this.now = parts.now ?? Date.now;
    this.log = parts.log ?? (() => undefined);
  }

  subscribe(listener: (view: SessionView) => void): Unsubscribe {
    this.listeners.add(listener);
    listener(this.view());
    return () => this.listeners.delete(listener);
  }

  /** Counts the stops: a start that was stopped while it connected knows it. */
  private epoch = 0;

  /** Ended while connecting counts as ended: a new conversation may begin at once. */
  get active(): boolean {
    return this.running || (this.starting && this.startEpoch === this.epoch);
  }
  private startEpoch = 0;

  /** It got as far as listening. */
  get started(): boolean {
    return this.begun;
  }

  /** A task is under way, about to be, or waits for the user's yes: the page it is about must not change under it. */
  get busy(): boolean {
    return this.pending !== undefined || this.acting !== undefined || this.deciding !== undefined || (this.task !== undefined && isOpen(this.task));
  }

  get currentIssue(): Issue | undefined {
    return this.issue;
  }

  /** A line of the host's own in the conversation. */
  remark(text: string): void {
    this.note(text);
  }

  async start(): Promise<void> {
    if (this.running || this.starting) return;
    this.starting = true;
    this.startEpoch = this.epoch;
    this.standby = false;
    this.issue = undefined;
    this.emit();
    const {recognizer, executor} = this.parts;
    this.unsubscribe.push(recognizer.on(event => this.onRecognizer(event)));
    if (executor) {
      this.unsubscribe.push(executor.on(event => void this.onExecutor(event)));
      // The executor connects in the background: talking does not wait for it.
      executor.connect().catch(error => this.log(`executor: ${String(error)}`));
    }
    const delegation = this.parts.understander.delegation;
    if (delegation?.pageTools && DISTRIBUTION.modelPageTools) delegation.pageTools((name, args) => this.modelTool(name, args));
    if (delegation && executor) {
      delegation.enable();
      this.unsubscribe.push(
        delegation.on((kind, text) => this.onModelDelegation(kind, text)),
        delegation.onReply(chunks => {
          if (this.running && !this.standby) void this.streamReply(chunks, new AbortController().signal).catch(() => undefined);
        })
      );
    }
    const epoch = this.epoch;
    try {
      await recognizer.start();
      // Ended while it was still connecting: that stands, it does not begin after all.
      if (epoch !== this.epoch) {
        await this.teardown();
        return;
      }
      this.running = true;
      this.begun = true;
    } catch (error) {
      if (epoch !== this.epoch) return;
      // Keep the recognizer's own code (mic-denied, auth, …): the hosts act on it, e.g. ask for the mic.
      this.setIssue({slot: 'recognizer', code: startIssueCode(error), message: errorText(error), fatal: true});
      await this.teardown();
    } finally {
      this.starting = false;
      this.emit();
    }
    if (this.running && executor) void this.describePage();
  }

  async stop(why = t('对话已结束')): Promise<void> {
    if (!this.active) return;
    this.epoch += 1;
    this.running = false;
    this.standby = false;
    this.note(why);
    await this.teardown();
    this.emit();
  }

  private async teardown(): Promise<void> {
    this.deciding?.abort();
    this.stopSpeech();
    this.settle(false);
    if (this.task && (this.task.status === 'running' || this.task.status === 'needs_confirm'))
      this.parts.executor?.delegate('cancel', 'cancel');
    for (const off of this.unsubscribe.splice(0)) off();
    this.parts.recognizer.stop();
    this.partial = '';
    await this.parts.executor?.close().catch(() => undefined);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.parts.recognizer.setMuted(muted);
    if (muted) this.partial = '';
    this.emit();
  }

  /** Typed text: the same path as a spoken utterance. Typing is deliberate, so it also wakes. */
  submitText(text: string): void {
    if (!this.running) return;
    if (this.standby) this.wake('');
    void this.onUtterance(text, 'typed');
  }

  get onStandby(): boolean {
    return this.standby;
  }

  /** Back from standby (a click). Nothing puts it on standby now: 「退下」 ends the conversation. */
  wake(rest = ''): void {
    if (!this.running || !this.standby) return;
    this.standby = false;
    this.parts.speaker.hush?.(false);
    this.partial = '';
    this.note(t('已唤醒'));
    if (rest.trim()) void this.onUtterance(rest, 'voice');
    // A model answers by itself.
    else if (!this.parts.understander.delegation) this.say(t('我在。'));
    this.emit();
  }

  /**
   * 「退下」: the task stops, an open question is declined, and once the goodbye has been said the
   * conversation ends. With no wake word, listening on would only use up the person's minutes.
   */
  private dismiss(): void {
    this.deciding?.abort();
    this.stopSpeech();
    this.settle(false);
    if (this.task && isOpen(this.task)) this.parts.executor?.delegate('cancel', 'cancel');
    this.say(t('好的，有事再点我。'));
    const epoch = this.epoch;
    void this.speechChain.then(() => {
      if (this.epoch === epoch) void this.stop(t('对话已结束，点一下形象可以再开始'));
    });
  }

  /** `id`: the question it answers; one that was answered meanwhile is not answered twice. */
  answerConfirm(approve: boolean, id?: string): void {
    if (id !== undefined && id !== this.pending?.view.id) return;
    this.settle(approve);
  }

  /** Shows the task where it runs (a conversation in Amphion Work), when it can be. */
  openTask(): void {
    if (this.task?.openable) this.parts.executor?.openTask?.(this.task.taskId);
  }

  cancelTask(): void {
    // Still deciding: nothing has been handed over, so there is nothing more to stop.
    if (this.deciding) {
      this.deciding.abort();
      this.note(t('已停止'));
    }
    if (this.task && isOpen(this.task)) {
      this.parts.executor?.delegate('cancel', 'cancel');
      this.note(t('已请求停止任务'));
    }
    this.stopSpeech();
  }

  /** The tab the session works on changed; the executor hears about it. */
  async describePage(): Promise<void> {
    const page = await this.parts.page.describe().catch(() => undefined);
    this.pageNow = page && {key: page.url.split('#')[0]!, host: page.origin.replace(/^https?:\/\//, '')};
    this.parts.executor?.describePage(
      page ? {origin: page.origin, title: page.title, permitted: page.permitted} : undefined
    );
  }

  // ---- recognizer ---------------------------------------------------------------------------

  private onRecognizer(event: RecognizerEvent): void {
    if (!this.running) return;
    switch (event.type) {
      case 'speech.start':
        return;
      case 'partial':
        // On standby nothing is shown or interrupted until the wake words are final.
        if (this.muted || this.standby || this.isEcho(event.text)) return;
        if (this.speaking && strip(event.text).length >= 2) this.stopSpeech();
        this.partial = event.text;
        this.emit();
        return;
      case 'final':
        this.partial = '';
        if (this.muted || (this.isEcho(event.text) && !this.refusesPending(event.text))) {
          this.emit();
          return;
        }
        if (this.standby) {
          this.log('standby: ignored an utterance');
          return;
        }
        void this.onUtterance(event.text, 'voice');
        return;
      case 'error':
        this.setIssue({slot: 'recognizer', code: event.code, message: event.message, fatal: event.fatal});
        if (event.fatal) void this.stop();
        return;
    }
  }

  /**
   * The recognizer heard the speaker: what it heard matches, loosely, what is being said or was
   * said in the last few seconds. Loosely because recognition garbles it (差旅 → 差与).
   */
  private isEcho(text: string): boolean {
    if (this.parts.speaker.silent) return false;
    const heard = strip(text);
    if (!heard) return false;
    const now = this.now();
    this.recentSpeech = this.recentSpeech.filter(item => item.until > now);
    const candidates = [...(this.speaking ? [this.speakingText] : []), ...this.recentSpeech.map(item => item.text)];
    return candidates.some(said => echoes(heard, strip(said)));
  }

  /**
   * 「不提交」 just after the question finished: the question holds the very words, but a no is
   * taken anyway. Taking an echo for a no only means nothing is done; a yes is never let through.
   */
  private refusesPending(text: string): boolean {
    if (!this.pending || this.speaking) return false;
    const word = strip(text);
    return DENY_WORDS.has(word) || (this.pending.view.approveLabel === t('确认发送') && DECLINE_SEND.has(word));
  }

  // ---- turns --------------------------------------------------------------------------------

  private async onUtterance(raw: string, how: 'voice' | 'typed'): Promise<void> {
    const text = raw.trim();
    if (!text) return;
    this.push({role: 'user', text});
    this.remember({role: 'user', text});
    const word = strip(text);
    this.said = {turn: this.said.turn + 1, word};
    if (isDismissal(word)) return this.dismiss();

    if (this.pending) {
      if (this.pending.view.source === 'page' && this.pending.view.approveLabel === t('确认发送')) {
        if (APPROVE_SEND.has(word)) return this.settle(true);
        if (DECLINE_SEND.has(word)) return this.settle(false);
        // A short, ambiguous transcription is neither consent nor an edit. Keep the same card.
        if (how === 'voice' && /^确认发.{0,2}$/.test(word)) {
          const retry = t('还没发送。请说「确认」或点击发送按钮。');
          this.parts.understander.delegation?.report({kind: 'progress', text: retry});
          this.say(retry);
          return;
        }
      }
      if (APPROVE_WORDS.has(word)) return this.settle(true);
      if (DENY_WORDS.has(word)) return this.settle(false);
      // A sound, not an answer: asked again.
      if (word.length < 2) {
        this.say(t('请说「{approve}」或者「{deny}」。', {approve: this.pending.view.approveLabel, deny: this.pending.view.denyLabel}));
        return;
      }
      // Anything else is something new (「等一下，金额改成 2400」): what waited is not done, so it can
      // never go ahead with what was there before, and the words are taken as they are.
      this.newWordsText = text;
      this.settle(false, t('你有新的要求'));
    }
    if (isCancel(word)) {
      if (this.task && isOpen(this.task)) {
        this.parts.executor?.delegate('cancel', text);
        this.note(t('已请求停止任务'));
      }
      this.stopSpeech();
      return;
    }
    this.stopSpeech();
    this.heard = {text, since: this.now(), updatedAt: this.now()};
    const executor = this.parts.executor;
    // A model that hands tasks over by itself also decides what these words mean for a running one.
    if (this.task && isOpen(this.task) && executor && !this.parts.understander.delegation) {
      executor.delegate('task', text);
      this.added = {text, at: this.now()};
      this.note(t('已补充给正在执行的任务'));
      return;
    }

    this.deciding?.abort();
    const controller = new AbortController();
    this.deciding = controller;
    this.emit();
    const page = await this.parts.page.describe().catch(() => undefined);
    const turn: Turn = {
      text,
      history: this.history.slice(0, -1),
      taskRunning: false,
      executorAvailable: executor !== undefined && this.executorState?.state === 'online',
      ...(page ? {page: {title: page.title, url: page.url}} : {}),
    };
    this.lastTurn = turn;
    try {
      const decision = await this.parts.understander.decide(turn, controller.signal);
      if (controller.signal.aborted) return;
      if (decision.kind === 'delegate') {
        if (!executor) {
          this.say(t('现在没有连接执行端，没法替你操作。可以在设置里选择执行方式。'));
          return;
        }
        if (this.executorState?.state !== 'online') {
          this.say(t('{app} 还没连上，我现在办不了事。打开 {app} 后再跟我说一次。', {app: DISTRIBUTION.dshApp}));
          return;
        }
        this.added = undefined;
        executor.delegate('task', this.handOver(decision.text));
        this.pageSteps = [];
        this.task = {taskId: 'pending', status: 'running', title: clip(text, 60), detail: '', steps: []};
        return;
      }
      await this.streamReply(decision.chunks, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      this.setIssue({slot: 'understander', code: issueCodeOf(error), message: errorText(error), fatal: false});
    } finally {
      if (this.deciding === controller) this.deciding = undefined;
      this.emit();
    }
    void how;
  }

  /** A streamed reply: shown as it arrives, spoken sentence by sentence. */
  private async streamReply(chunks: AsyncIterable<string>, signal: AbortSignal): Promise<void> {
    const entry = this.push({role: 'assistant', text: '', live: true});
    let pending = '';
    let all = '';
    for await (const chunk of chunks) {
      if (signal.aborted) break;
      all += chunk;
      pending += chunk;
      entry.text = all;
      const [sentences, rest] = splitSentences(pending);
      for (const sentence of sentences) this.say(sentence, {quiet: true});
      pending = rest;
      this.emit();
    }
    if (!signal.aborted && pending.trim()) this.say(pending, {quiet: true});
    entry.live = false;
    // Nothing was said (an answer that was dropped): no empty line.
    if (!all.trim()) this.transcript = this.transcript.filter(line => line !== entry);
    if (all.trim()) this.remember({role: 'assistant', text: all.trim()});
    this.emit();
  }

  // ---- speech -------------------------------------------------------------------------------

  /** Queues `text` to be spoken; `quiet` when it is already in the transcript. */
  private say(text: string, options: {quiet?: boolean} = {}): void {
    const spoken = text.trim();
    if (!spoken) return;
    if (!options.quiet) {
      this.push({role: 'assistant', text: spoken});
      this.remember({role: 'assistant', text: spoken});
    }
    // On standby it stays quiet: a late task result is written down, not spoken.
    if (this.standby) return;
    const generation = this.speechGeneration;
    this.speechChain = this.speechChain.then(async () => {
      if (!this.running || generation !== this.speechGeneration) return;
      const controller = new AbortController();
      this.speaking = controller;
      this.speakingText = spoken;
      this.emit();
      try {
        await this.parts.speaker.speak(spoken, controller.signal);
      } catch (error) {
        this.setIssue({slot: 'speaker', code: 'other', message: errorText(error), fatal: false});
      } finally {
        this.recentSpeech.push({text: spoken, until: this.now() + ECHO_TAIL_MS});
        if (this.speaking === controller) {
          this.speaking = undefined;
          this.speakingText = '';
          this.emit();
        }
      }
    });
  }

  private stopSpeech(): void {
    this.speechGeneration += 1;
    if (!this.speaking) return;
    this.speaking.abort();
    this.recentSpeech.push({text: this.speakingText, until: this.now() + ECHO_TAIL_MS});
    this.speaking = undefined;
    this.speakingText = '';
    this.parts.speaker.stop();
    this.emit();
  }

  // ---- executor -----------------------------------------------------------------------------

  private async onExecutor(event: ExecutorEvent): Promise<void> {
    switch (event.type) {
      case 'state': {
        const was = this.executorState?.state;
        this.executorState = event.state;
        if (event.state.state === 'online') {
          if (this.issue?.slot === 'executor') this.issue = undefined;
          if (was !== 'online') void this.describePage();
        } else if (event.state.state === 'offline') {
          // The executor cancels its task when the browser goes away, so it does not go on after a reconnect.
          if (was === 'online' && this.task && isOpen(this.task)) {
            this.finishTask('stopped');
            this.acting = undefined;
            this.parts.understander.delegation?.report({kind: 'stopped'});
            if (this.running) this.say(t('和 {app} 断开了，这件事停下了。等它连上（打开 {app} 就会自动连），再跟我说一次。', {app: DISTRIBUTION.dshApp}));
          }
          this.setIssue({slot: 'executor', code: 'offline', message: event.state.reason, fatal: false});
        } else if (event.state.state === 'pairing') {
          this.setIssue({slot: 'executor', code: 'pairing', message: t('还没和这台电脑的 {app} 连上：{add}', {app: DISTRIBUTION.dshApp, add: t(DISTRIBUTION.dshAdd)}), fatal: false});
        }
        this.emit();
        return;
      }
      case 'task':
        if (event.update.status !== this.task?.status) this.log(`task ${event.update.taskId} ${event.update.status}`);
        if (event.update.taskId !== this.task?.taskId && this.task?.taskId !== 'pending') this.pageSteps = [];
        if (event.update.status !== this.task?.status || event.update.taskId !== this.task?.taskId || event.update.steps.length !== this.task.steps.length || event.update.detail !== this.task.detail) this.moved();
        this.task = event.update;
        if (!isOpen(event.update)) this.workedOn = this.pageNow?.key;
        this.emit();
        return;
      case 'tool':
        await this.onToolEvent(event.event);
        return;
      case 'confirm': {
        const asking = this.ask({
          source: 'executor',
          title: t('需要你确认'),
          detail: event.summary,
          approveLabel: t('同意'),
          denyLabel: t('不同意'),
        });
        this.executorConfirm = {confirmId: event.confirmId, pendingId: this.pending?.view.id};
        const approved = await asking;
        // Answered in DSH's own window or on a phone first: nothing more to say from here.
        if (this.answeredElsewhere.delete(event.confirmId)) return;
        this.parts.executor?.answerConfirm(event.confirmId, approved);
        return;
      }
      case 'confirm-cancel': {
        const mine = this.executorConfirm;
        if (mine?.confirmId !== event.confirmId || !this.pending || this.pending.view.id !== mine.pendingId) return;
        this.answeredElsewhere.add(event.confirmId);
        const pending = this.pending;
        this.pending = undefined;
        this.pendingForTask = false;
        this.newWords = false;
        clearTimeout(pending.timer);
        pending.resolve(event.approved === true);
        this.note(event.approved === true ? t('已在别处同意') : event.approved === false ? t('已在别处拒绝') : t('已在别处处理'));
        this.emit();
        return;
      }
      case 'browser':
        await this.onBrowser(event.request);
        return;
    }
  }

  /** The user's words as the executor gets them: told when the page is another than the one it last worked on, which it would answer from otherwise. */
  private handOver(text: string): string {
    if (this.siteSearch()) {
      text += '\n（仅在当前网站内检索。先用 browser_snapshot 找到站内搜索框，填写关键词、点击搜索，再读结果。找不到入口就告知用户，不要跳转到外部搜索引擎。）';
    }
    // Words in English get answers in English: DSH writes in Chinese by default, and the voice
    // model then speaks what DSH wrote (the English film went Chinese, 2026-12-17).
    if (/[a-z]{2}/i.test(text) && !/[\u3400-\u9fff]/.test(text)) text += '\n(The user speaks English. Write every progress message, question and result in English.)';
    const page = this.pageNow;
    if (!page || this.workedOn === undefined || this.workedOn === page.key) return text;
    return `${text}\n（用户现在看的网页已经换了，当前是 ${page.host}。之前看到的内容是别的页面，请用 browser_snapshot 或 browser_read 重新查看。）`;
  }

  /** The model handed a task over. Nothing is taken while dismissed, muted or waiting for a yes or no. */
  private onModelDelegation(kind: DelegateKind, text: string): void {
    if (!this.running || this.standby || this.muted || this.pending) return this.log(`ignored a delegation (${kind})`);
    const {executor, understander} = this.parts;
    if (!executor || this.executorState?.state !== 'online') {
      this.note(t('执行端还没连上，这件事没有开始'));
      understander.delegation?.report({kind: 'failed'});
      return;
    }
    const open = this.task && isOpen(this.task);
    if (kind === 'cancel' && !open) return;
    executor.delegate(kind, kind === 'task' && !open ? this.handOver(text) : text);
    this.log(`to the executor: ${kind}${open ? ' (more words)' : ''}`);
    if (kind === 'task' && open) this.added = {text, at: this.now()};
    else if (kind === 'task') this.added = undefined;
    if (kind === 'cancel') this.note(t('已请求停止任务'));
    else if (open) this.note(t('已补充给正在执行的任务'));
    else {
      this.heard = {text, since: this.now(), updatedAt: this.now()};
      this.pageSteps = [];
      this.task = {taskId: 'pending', status: 'running', title: clip(text, 60), detail: '', steps: []};
    }
    this.emit();
  }

  /**
   * DSH ended its turn asking, without acting on the page since the user's last added words: it most
   * likely never saw them (they came as it was finishing). They go again, and its question is not passed on.
   */
  private resendAdded(event: ToolEvent): boolean {
    const added = this.added;
    this.added = undefined;
    const executor = this.parts.executor;
    if (event.kind !== 'done' || !added || !executor || this.actedAt >= added.at || !asksForMore(event.text)) return false;
    this.log('the words added last were not acted on; they go again');
    executor.delegate('task', this.handOver(added.text));
    this.pageSteps = [];
    this.task = {taskId: 'pending', status: 'running', title: clip(added.text, 60), detail: '', steps: []};
    this.note(t('补充的话再交给 {app} 一次', {app: DISTRIBUTION.dshApp}));
    this.emit();
    return true;
  }

  private async onToolEvent(event: ToolEvent): Promise<void> {
    if (event.kind !== 'progress' && event.kind !== 'other' && this.resendAdded(event)) return;
    const delegation = this.parts.understander.delegation;
    if (delegation) {
      // The model is told, and says it in its own words; on standby it is only written down.
      if (event.kind === 'progress' && this.task) {
        this.moved();
        this.task = {...this.task, detail: event.text};
      }
      if (event.kind === 'done') {
        this.finishTask('done');
        if (event.text.trim()) this.push({role: 'note', text: clip(event.text.trim(), 2000)});
      }
      if (event.kind === 'failed') this.finishTask('failed');
      if (event.kind === 'stopped') this.finishTask('stopped');
      if (event.kind !== 'other' && !this.standby) delegation.report(event);
      this.emit();
      return;
    }
    switch (event.kind) {
      case 'progress':
        this.moved();
        if (this.task) this.task = {...this.task, detail: event.text};
        this.emit();
        return;
      case 'done': {
        this.finishTask('done');
        const full = event.text.trim();
        if (!full) return this.say(t('好了。'));
        this.push({role: 'assistant', text: clip(full, 2000)});
        this.remember({role: 'assistant', text: clip(full, 600)});
        const summarize = this.parts.understander.summarize;
        let spoken: string | undefined;
        if (summarize && this.lastTurn) {
          const controller = new AbortController();
          spoken = await summarize.call(this.parts.understander, full, this.lastTurn, controller.signal).catch(() => undefined);
        }
        this.say(spoken ?? speakable(full), {quiet: true});
        return;
      }
      case 'failed':
        this.finishTask('failed');
        this.say(t('这件事没做成，详细原因在侧边栏的任务卡里。'));
        return;
      case 'stopped':
        this.finishTask('stopped');
        if (!this.standby) this.say(t('已经停下了。'));
        return;
      case 'other':
        return;
    }
  }

  private finishTask(status: 'done' | 'failed' | 'stopped'): void {
    if (this.task && isOpen(this.task)) {
      this.task = {...this.task, status};
      this.workedOn = this.pageNow?.key;
    }
    if (this.pending?.view.source === 'executor' || (this.pending && this.pendingForTask)) this.settle(false);
  }

  private async onBrowser(request: BrowserRequest): Promise<void> {
    const executor = this.parts.executor;
    if (!executor) return;
    executor.sendBrowserResult(boundedResult(await this.actOnPage(request)));
  }

  /** The model's own page tool (read_page, fill_fields, click, scroll): the same checks as DSH's requests. */
  private modelTool(name: string, args: unknown): Promise<string> {
    if (!this.running || this.standby || this.muted) return Promise.resolve(JSON.stringify({error: 'Not now: the user has paused the assistant.'}));
    if (this.parts.browserConversation && this.pending?.view.approveLabel === t('确认发送'))
      return Promise.resolve(JSON.stringify({error: 'A send is awaiting confirmation. Wait for the browser result.'}));
    this.log(`model tool: ${name}`);
    return runModelTool(name, args, request => this.actOnPage(request, true));
  }

  private siteSearch(): boolean {
    return !!this.parts.browserConversation && SITE_SEARCH.test(strip(this.partial) || this.said.word);
  }

  /** One request on the page: the site has to be allowed, and what may submit, pay, send or delete is confirmed first. */
  private async actOnPage(request: BrowserRequest, byModel = false): Promise<BrowserResult> {
    // The model's own step is about the page the user has in front, even while a delegated task is open.
    if (byModel) await this.parts.page.catchUp?.().catch(() => undefined);
    this.actedAt = this.now();
    this.acting = request;
    this.moved();
    this.emit();
    const refused = await this.siteRefused();
    if (refused) {
      this.acted(request, t('{step}（你没有同意）', {step: stepWord(request.action)}), byModel);
      return browserError(request.call_id, 'denied', `The user did not allow the assistant on ${refused}. Do not try another way; tell the user it was not done.`);
    }
    if (request.action === 'navigate' && this.siteSearch()) {
      const page = await this.parts.page.describe().catch(() => undefined);
      const url = request.args.url;
      if (!page || !URL.canParse(url, page.url) || new URL(url, page.url).origin !== page.origin) {
        this.acted(request, t('{step}（没成功）', {step: stepWord(request.action)}), byModel);
        return browserError(request.call_id, 'denied', 'The user requested an on-site search. Stay here. Read this page and use its own search box.');
      }
    }
    let sensitive;
    try {
      sensitive = await this.parts.page.inspect(request);
    } catch {
      this.acted(request, t('{step}（没成功）', {step: stepWord(request.action)}), byModel);
      return browserError(request.call_id, 'failed', 'Could not check this action. Read the page again before continuing.');
    }
    if (sensitive) {
      const send = this.parts.browserConversation && sensitive.approveLabel === t('确认发送');
      if (send && (this.pending || this.sendAttemptTurn === this.said.turn)) {
        this.acted(request, t('{step}（没成功）', {step: stepWord(request.action)}), byModel);
        return browserError(request.call_id, 'denied', 'Send already requested. Wait for the result. Do not send again.');
      }
      // Said no to this very thing, and nothing since: no again, without asking. So is a submit asked for
      // right after the user's own 「不提交」 (the model takes it for 「提交」 now and then).
      const saidNo =
        (this.declined?.turn === this.said.turn && this.declined.target === sensitive.target) ||
        (sensitive.approveLabel === t('确认发送') && DECLINE_SEND.has(this.said.word)) ||
        (sensitive.approveLabel === t('确认提交') && REFUSE_SUBMIT.test(this.said.word));
      const approved = saidNo ? false : await this.askFor(byModel, {source: 'page', ...sensitive});
      // Declined then (a plain no, the button, or no answer in time; not new words, which are a request of their own).
      if (!approved && !saidNo && !this.newWords) this.declined = {target: sensitive.target, turn: this.said.turn};
      if (!approved && !saidNo && this.newWords) {
        // New words in place of an answer are no refusal: told so, the executor applies them and
        // asks again (a "declined" here made it stop for good, and the user's later yes had no card).
        this.acted(request, t('{step}（你没有同意）', {step: stepWord(request.action)}), byModel);
        return browserError(request.call_id, 'denied', `Not done yet: instead of answering "${sensitive.title}" the user said: "${this.newWordsText.slice(0, 300)}". First do exactly that (for a draft, edit it and check the page), and only then click it once more to ask them again.`);
      }
      if (!approved) {
        this.acted(request, t('{step}（你没有同意）', {step: stepWord(request.action)}), byModel);
        return browserError(request.call_id, 'denied', `The user declined: ${sensitive.title} It was NOT done. Do not ask again or try another way; tell the user it was not done.`);
      }
      if (send) this.sendAttemptTurn = this.said.turn;
    }
    const result = await this.parts.page
      .execute(request)
      .catch(error => browserError(request.call_id, 'failed', errorText(error)));
    this.acted(request, result.ok ? pageStep(request, result.data) : t('{step}（没成功）', {step: stepWord(request.action)}), byModel);
    return result;
  }

  /** A confirmation for the executor's task ends with the task; one for the model's own step does not. */
  private async askFor(byModel: boolean, view: Omit<ConfirmView, 'id' | 'deadline'>): Promise<boolean> {
    const answer = this.ask(view);
    this.pendingForTask = !byModel;
    return answer;
  }

  /** Asks before the first look at a site the user has not allowed; the site when they did not. Requests that come together share the question. */
  private siteRefused(): Promise<string | undefined> {
    return (this.siteAsk ??= this.askSite().finally(() => (this.siteAsk = undefined)));
  }

  private async askSite(): Promise<string | undefined> {
    const {page} = this.parts;
    const access = await page.access?.().catch(() => undefined);
    if (!access || access.state === 'allowed') return undefined;
    if (access.state === 'denied') return access.origin;
    const approved = await this.ask({
      source: 'page',
      title: t('要让我查看和操作 {site} 这个网页吗？', {site: access.origin.replace(/^https?:\/\//, '')}),
      detail: t('这个网站这次对话还没用过。'),
      target: t('允许后，这次对话都可以；提交、付款、发送、删除仍会再问你。'),
      approveLabel: t('允许'),
      denyLabel: t('不允许'),
      // Told the long question, the model answered it instead of asking.
    }, '需要用户先点「允许」，才能看这个网页。请告诉用户：要看这个网页，请先点允许。');
    page.allow?.(access.origin, approved);
    return approved ? undefined : access.origin;
  }

  /** One entry per page action, whatever came of it: the executor's steps are matched to them in order. */
  private acted(request: BrowserRequest, text: string, byModel = false): void {
    if (this.acting === request) this.acting = undefined;
    // The model's own steps are not a task's: they show in the conversation (all but looking).
    if (byModel) {
      if (request.action !== 'snapshot' && request.action !== 'read') this.note(text);
      else this.emit();
      return;
    }
    this.pageSteps.push(text);
    if (this.pageSteps.length > 50) this.pageSteps.splice(0, this.pageSteps.length - 50);
    this.moved();
    this.emit();
  }

  // ---- confirmations ------------------------------------------------------------------------

  /** Shows a confirmation and waits for yes or no; unanswered in time is no. One at a time. */
  private ask(view: Omit<ConfirmView, 'id' | 'deadline'>, tell = `在等用户确认：${view.title}${view.detail ? `（${view.detail}）` : ''}`): Promise<boolean> {
    this.settle(false);
    const timeout = this.parts.confirmTimeoutMs ?? CONFIRM_TIMEOUT_MS;
    return new Promise<boolean>(resolve => {
      const id = `c-${++this.confirmSeq}`;
      const timer = setTimeout(() => {
        this.note(t('确认已超时，未执行'));
        this.settle(false);
      }, timeout);
      this.pending = {view: {...view, id, deadline: this.now() + timeout}, resolve, timer};
      this.stopSpeech();
      this.parts.understander.delegation?.report({kind: 'progress', text: tell});
      this.say(view.source === 'page' ? t('{title}说「{approve}」或「{deny}」。', {title: view.title, approve: view.approveLabel, deny: view.denyLabel}) : t('{detail}，可以吗？', {detail: view.detail}));
      this.emit();
    });
  }

  private settle(approved: boolean, why?: string): void {
    const pending = this.pending;
    if (!pending) return;
    this.newWords = why !== undefined;
    this.pending = undefined;
    this.pendingForTask = false;
    clearTimeout(pending.timer);
    pending.resolve(approved);
    if (this.running) this.note(approved ? t('已确认：{label}', {label: pending.view.approveLabel}) : why ? t('未执行（{why}）', {why}) : t('未执行：{label}', {label: pending.view.denyLabel}));
    this.emit();
  }

  // ---- view ---------------------------------------------------------------------------------

  private setIssue(issue: Issue): void {
    this.issue = issue;
    this.log(`${issue.slot}: ${issue.code} ${issue.message}`);
    this.emit();
  }

  private push(entry: Omit<Entry, 'id' | 'at'>): Entry {
    const full: Entry = {...entry, id: ++this.entrySeq, at: this.now()};
    this.transcript.push(full);
    if (this.transcript.length > MAX_TRANSCRIPT) this.transcript.splice(0, this.transcript.length - MAX_TRANSCRIPT);
    this.emit();
    return full;
  }

  private note(text: string): void {
    this.push({role: 'note', text});
  }

  private remember(exchange: Exchange): void {
    this.history.push(exchange);
    if (this.history.length > MAX_HISTORY) this.history.splice(0, this.history.length - MAX_HISTORY);
  }

  private phase(): Phase {
    if (this.starting && this.startEpoch === this.epoch) return 'starting';
    if (!this.running) return this.issue?.fatal ? 'error' : 'off';
    if (this.issue?.fatal) return 'error';
    if (this.standby) return this.speaking ? 'speaking' : 'standby';
    if (this.pending) return 'confirm';
    if (this.speaking) return 'speaking';
    if (this.deciding) return 'thinking';
    if (this.task && isOpen(this.task)) return 'working';
    return 'listening';
  }

  private moved(): void {
    this.heard.updatedAt = this.now();
  }

  private steps(task: TaskUpdate): TaskUpdate['steps'] {
    return withPageSteps(task.steps, this.pageSteps, this.acting !== undefined);
  }

  private activity(): Activity | undefined {
    if (!this.running || this.standby || this.pending) return undefined;
    const task = this.task;
    const make = (stage: Activity['stage'], text: string): Activity => ({stage, text, heard: this.heard.text, since: this.heard.since, updatedAt: this.heard.updatedAt, ...(task?.openable ? {elsewhere: true} : {})});
    if (task && isOpen(task)) {
      if (this.acting) return make('working', t('正在{step}', {step: stepWord(this.acting.action)}));
      if (task.taskId === 'pending') return make('handed', t('已交给 {app}，等它开始', {app: DISTRIBUTION.dshApp}));
      const last = this.steps(task).at(-1);
      if (!last) return make('working', t('{app} 在想怎么做', {app: DISTRIBUTION.dshApp}));
      // The browser carries out page actions itself, so it knows they are over.
      const pageStepsDone = task.steps.filter(step => PAGE_STEP_TEXTS.has(step.text)).length <= this.pageSteps.length;
      if (PAGE_STEP_TEXTS.has(task.steps.at(-1)!.text) && pageStepsDone)
        return make('working', UNDONE_STEP.test(last.text) ? t('{step}，在想下一步', {step: last.text}) : t('已{step}，在想下一步', {step: last.text}));
      return make('working', t('第 {n} 步：{step}', {n: task.steps.length, step: last.text}));
    }
    return this.deciding ? make('thinking', t('听到了，正在想')) : undefined;
  }

  view(): SessionView {
    const activity = this.activity();
    return {
      phase: this.phase(),
      ...(activity ? {activity} : {}),
      muted: this.muted,
      transcript: this.transcript.map(entry => ({...entry})),
      partial: this.partial,
      ...(this.task ? {task: {...this.task, steps: this.steps(this.task)}} : {}),
      ...(this.pending ? {confirm: {...this.pending.view}} : {}),
      ...(this.executorState ? {executor: this.executorState} : {}),
      ...(this.issue ? {issue: this.issue} : {}),
      chain: this.parts.chain,
    };
  }

  private emit(): void {
    if (this.listeners.size === 0) return;
    const view = this.view();
    for (const listener of this.listeners) listener(view);
  }
}

/** 「退下」, 「AmphionLive，你先退下吧」, 「休息吧」 … as the whole utterance. */
/** A result that ends by asking the user for something. */
function asksForMore(text: string): boolean {
  const last = text.trim().split(/[。！!\n]/).filter(s => s.trim()).at(-1) ?? '';
  return /[？?]\s*$/.test(last) || /(?:请|麻烦)(?:你|您)?.{0,6}(?:告诉|说|提供|补充)|还(?:差|缺|需要)/.test(text);
}

/**
 * 「停」, 「好了，停一下」, 「先别做了吧」, 「AmphionLive，算了」 … as the whole utterance: the running task stops.
 * 听一下 / 挺一下: how recognition sometimes writes 停一下. 「等一下，金额改成 2400」 is not one (more words).
 */
export function isCancel(word: string): boolean {
  const said = word
    .replace(/^(?:[小晓筱][安按鞍岸]|xiaoan|amphionlive|安菲翁)+/, '')
    .replace(/^(?:好了|好啦|好|行了|行|那|那就|就|你|你先|先|快|赶紧)+/, '');
  const core = said.replace(/[吧了啦呀啊哈嘛]+$/, '');
  return CANCEL_WORDS.has(said) || CANCEL_WORDS.has(core) || CANCEL_WORDS.has(`${core}了`) ||
    /^(?:[停听挺](?:一下|一停|下来?)|暂停(?:一下)?|(?:别|不要|不用|不)(?:再)?(?:做|弄|填|干|操作|继续))$/.test(core);
}

export function isDismissal(word: string): boolean {
  const core = word.replace(/^(?:[小晓筱][安按鞍岸]|xiaoan|amphionlive|安菲翁)+/, '').replace(/[吧了啦呀哈嘛]+$/, '');
  return DISMISS_WORDS.has(core);
}

/** Whether `heard` is mostly a piece of `said`: its characters appear in order, allowing misrecognition. */
export function echoes(heard: string, said: string): boolean {
  if (!heard || !said) return false;
  if (said.includes(heard)) return true;
  if (heard.length < 2) return false;
  // Longest common subsequence, as a share of what was heard.
  let previous = new Array<number>(said.length + 1).fill(0);
  for (let i = 1; i <= heard.length; i++) {
    const current = new Array<number>(said.length + 1).fill(0);
    for (let j = 1; j <= said.length; j++)
      current[j] = heard[i - 1] === said[j - 1] ? previous[j - 1]! + 1 : Math.max(previous[j]!, current[j - 1]!);
    previous = current;
  }
  return previous[said.length]! / heard.length >= 0.7;
}

/** The executor's own names for page steps (dsh-plugin): matched, so they stay Chinese. */
const PAGE_STEP_TEXTS = new Set(['查看页面', '读取页面内容', '填写', '点击', '打开网页', '滚动页面']);
/** A page step that did not happen (「点击（你没有同意）」), in either language. */
const UNDONE_STEP = /(?:（(?:没成功|你没有同意)）|\((?:didn't work|you didn't allow it)\))$/;

/** A page step's word, as shown. */
function stepWord(action: BrowserRequest['action']): string {
  switch (action) {
    case 'snapshot':
      return t('查看页面');
    case 'read':
      return t('读取页面内容');
    case 'fill':
      return t('填写');
    case 'click':
      return t('点击');
    case 'navigate':
      return t('打开网页');
    case 'scroll':
      return t('滚动页面');
  }
}

/** The executor names page steps generically; the browser knows which element: use its words. */
function withPageSteps(steps: TaskUpdate['steps'], pageSteps: string[], acting: boolean): TaskUpdate['steps'] {
  const generic = steps.filter(step => PAGE_STEP_TEXTS.has(step.text)).length;
  if (generic === 0 || pageSteps.length === 0) return [...steps];
  // Matched in order; the executor keeps only its latest steps, and the one under way has no name yet.
  let i = Math.max(0, pageSteps.length + (acting ? 1 : 0) - generic);
  return steps.map(step => {
    if (!PAGE_STEP_TEXTS.has(step.text)) return step;
    const text = pageSteps[i++];
    return text ? {...step, text} : step;
  });
}

function pageStep(request: BrowserRequest, data: unknown): string {
  const target = typeof (data as {target?: unknown})?.target === 'string' ? (data as {target: string}).target : '';
  switch (request.action) {
    case 'snapshot':
      return stepWord('snapshot');
    case 'read':
      return stepWord('read');
    case 'fill':
      return target ? t('填写「{target}」', {target: clip(target, 20)}) : stepWord('fill');
    case 'click':
      return target ? t('点击「{target}」', {target: clip(target, 20)}) : stepWord('click');
    case 'navigate':
      try {
        return t('打开 {host}', {host: new URL(request.args.url).host});
      } catch {
        return stepWord('navigate');
      }
    case 'scroll':
      return stepWord('scroll');
  }
}

function isOpen(task: TaskUpdate): boolean {
  return task.status === 'running' || task.status === 'needs_confirm';
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** The complete sentences at the start of `text`, and what is left after them. */
function splitSentences(text: string): [string[], string] {
  const sentences: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (!'。！？!?；;\n'.includes(text[i]!)) continue;
    const sentence = text.slice(start, i + 1).trim();
    if (sentence) sentences.push(sentence);
    start = i + 1;
  }
  return [sentences, text.slice(start)];
}

/** Where the last full sentence of `text` ends, or 0. */
function lastSentenceEnd(text: string): number {
  let end = 0;
  for (let i = 0; i < text.length; i++) if ('。！？!?；;\n'.includes(text[i]!)) end = i + 1;
  return end;
}

/** An executor's result as one or two spoken sentences: no code, links or markup. */
export function speakable(text: string): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^\s*[#>*\-|+]+\s*/gm, '')
    .replace(/[*_|#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= SPOKEN_RESULT_CHARS) return plain;
  const head = plain.slice(0, SPOKEN_RESULT_CHARS);
  const cut = lastSentenceEnd(head);
  return `${cut > 20 ? head.slice(0, cut) : `${head}…`}${t('详细内容在侧边栏。')}`;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

const START_CODES: ReadonlySet<string> = new Set(['mic-denied', 'mic-missing', 'unavailable', 'network', 'not-configured', 'auth']);

function startIssueCode(error: unknown): Issue['code'] {
  const code = (error as {code?: unknown})?.code;
  return typeof code === 'string' && START_CODES.has(code) ? (code as Issue['code']) : 'other';
}

function issueCodeOf(error: unknown): Issue['code'] {
  const code = (error as {code?: unknown})?.code;
  return code === 'auth' || code === 'network' || code === 'not-configured' ? code : 'other';
}
