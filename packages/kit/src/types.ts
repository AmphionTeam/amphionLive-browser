/**
 * The five slots of a browser voice session. The core knows only these interfaces; each
 * implementation lives under impl/<id>/ with its own entry, and implementations never import each
 * other. A realtime voice (recognize + understand + speak in one model) fills three slots at once.
 */
import type {
  BrowserRequest,
  BrowserResult,
  DelegateKind,
  StepKind,
  TaskStatus,
  ToolEvent,
} from '@littlea/protocol';

export type Slot = 'recognizer' | 'understander' | 'speaker' | 'executor';

export type Unsubscribe = () => void;

/** A setting an implementation asks for; the settings page renders it, the core never reads it. */
export interface FieldSpec {
  key: string;
  label: string;
  kind: 'text' | 'url' | 'secret';
  placeholder?: string;
  required?: boolean;
  /** Not needed when this other field (or any of these) is filled (an API key, unless a token endpoint is given). */
  requiredUnless?: string | readonly string[];
  help?: string;
}

/** Whether `field` still has to be filled in `config`. */
export function fieldMissing(field: FieldSpec, config: Readonly<Record<string, string>>): boolean {
  if (!field.required || config[field.key]?.trim()) return false;
  const others = typeof field.requiredUnless === 'string' ? [field.requiredUnless] : (field.requiredUnless ?? []);
  return !others.some(key => config[key]?.trim());
}

export type ImplConfig = Readonly<Record<string, string>>;

export interface ImplMeta {
  id: string;
  slot: Slot;
  /** Shown to the user. */
  label: string;
  summary: string;
  /** Where the user's voice or words go with this configuration, in plain words. */
  dataFlow(config: ImplConfig): string;
  fields: FieldSpec[];
  /** The understander passes everything on: it is only valid with an executor. */
  needsExecutor?: boolean;
  /**
   * One system behind several slots (a realtime voice model hears, decides and speaks): every
   * implementation of the group has to be chosen for recognizer, understander and speaker together.
   */
  group?: string;
}

/** What the host environment lends an implementation. */
export interface ImplEnv {
  /** Set only by an open extension conversation started from the browser. */
  browserConversation?: 'trial' | 'standard';
  fetch: typeof fetch;
  WebSocket: typeof WebSocket;
  /** Private values an implementation keeps between sessions (a pairing token). */
  storage: KeyValueStore;
  log(message: string): void;
}

export interface KeyValueStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string | undefined): Promise<void>;
}

export interface ImplFactory<T> {
  meta: ImplMeta;
  /** Whether this environment can run it at all (an API missing in this browser, for instance). */
  supported?(): boolean;
  create(config: ImplConfig, env: ImplEnv): T;
}

// ---- recognizer -----------------------------------------------------------------------------

export type IssueCode =
  | 'mic-denied'
  | 'mic-missing'
  | 'unavailable'
  | 'network'
  | 'not-configured'
  | 'auth'
  | 'offline'
  | 'pairing'
  | 'site'
  | 'other';

export type RecognizerEvent =
  | {type: 'speech.start'}
  | {type: 'partial'; text: string}
  | {type: 'final'; text: string}
  | {type: 'error'; code: IssueCode; message: string; fatal: boolean};

export interface Recognizer {
  start(): Promise<void>;
  stop(): void;
  /** Muted: keep the device, drop what is heard. */
  setMuted(muted: boolean): void;
  on(listener: (event: RecognizerEvent) => void): Unsubscribe;
}

// ---- understander ---------------------------------------------------------------------------

export interface Exchange {
  role: 'user' | 'assistant';
  text: string;
}

export interface Turn {
  text: string;
  history: Exchange[];
  taskRunning: boolean;
  executorAvailable: boolean;
  page?: {title: string; url: string};
}

export type Decision =
  | {kind: 'reply'; chunks: AsyncIterable<string>}
  | {kind: 'delegate'; text: string};

export interface Understander {
  decide(turn: Turn, signal: AbortSignal): Promise<Decision>;
  /** Turns an executor's result into a sentence or two to speak; absent: the core clips it. */
  summarize?(result: string, turn: Turn, signal: AbortSignal): Promise<string>;
  /**
   * A model that hands tasks over by itself, whenever it decides to (a realtime voice). It then also
   * hears how they go, and speaks about them: the core neither steers a running task with the user's
   * words nor speaks its result.
   */
  readonly delegation?: {
    /** An executor is there to take tasks; called before the recognizer starts. */
    enable(): void;
    on(listener: (kind: DelegateKind, text: string) => void): Unsubscribe;
    /** Replies the user's words did not prompt, e.g. about a task that finished. */
    onReply(listener: (chunks: AsyncIterable<string>) => void): Unsubscribe;
    report(event: ToolEvent): void;
    /**
     * The model may operate the page itself with a few tools (page/model-tools.ts); `run` carries out
     * one call and gives the result text. Called before the recognizer starts, with or without an executor.
     */
    pageTools?(run: (name: string, args: unknown) => Promise<string>): void;
  };
}

// ---- speaker --------------------------------------------------------------------------------

export interface Speaker {
  /** Resolves when the text has been spoken, or at once when stopped or aborted. */
  speak(text: string, signal: AbortSignal): Promise<void>;
  stop(): void;
  /** On standby: a model that speaks by itself keeps quiet until released. */
  hush?(on: boolean): void;
  /** Captions only: the core keeps the reply on screen longer. */
  readonly silent?: boolean;
}

// ---- executor -------------------------------------------------------------------------------

export type ExecutorState =
  | {state: 'connecting'}
  | {state: 'online'; name: string}
  | {state: 'pairing'}
  | {state: 'offline'; reason: string; retryInMs?: number};

export interface TaskUpdate {
  taskId: string;
  status: TaskStatus;
  title: string;
  detail: string;
  steps: {kind: StepKind; text: string}[];
  summary?: string;
  /** A conversation in Amphion Work: the executor's openTask shows it there. */
  openable?: boolean;
}

export type ExecutorEvent =
  | {type: 'state'; state: ExecutorState}
  | {type: 'task'; update: TaskUpdate}
  | {type: 'tool'; event: ToolEvent}
  | {type: 'confirm'; confirmId: string; taskId: string; summary: string}
  /** Answered elsewhere: the question is taken away, and nothing is answered from here. */
  | {type: 'confirm-cancel'; confirmId: string; approved?: boolean}
  /** DSH asks the browser to show AmphionLive's settings. */
  | {type: 'open'; what: 'settings'}
  /** Standing link only: DSH's approval allowed this site. */
  | {type: 'allow'; origin: string}
  /** Standing link only: what would this action do (sensitive or not)? Answer with sendInspected. */
  | {type: 'inspect'; callId: string; request: BrowserRequest}
  | {type: 'browser'; request: BrowserRequest};

export interface Executor {
  connect(): Promise<void>;
  close(): Promise<void>;
  /** Hands the user's words over: `task` starts or steers, `interrupt` stops the step, `cancel` ends it. */
  delegate(kind: DelegateKind, text: string): void;
  answerConfirm(confirmId: string, approve: boolean): void;
  /** Brings the task's own conversation to the front (an `openable` task). */
  openTask?(taskId: string): void;
  /** Standing link only: the answer to an `inspect` event. */
  sendInspected?(callId: string, sensitive: Sensitive | undefined): void;
  sendBrowserResult(result: BrowserResult): void;
  /** Tells the executor which page the session works on (browser.capabilities). */
  describePage(page: {origin: string; title: string; permitted: boolean} | undefined): void;
  on(listener: (event: ExecutorEvent) => void): Unsubscribe;
}

// ---- the page ------------------------------------------------------------------------------

/** What the core needs of the page the session is bound to; the extension relays it to a tab. */
export interface PageBridge {
  /** Whether this request needs the user's approval first, and how to ask. */
  inspect(request: BrowserRequest): Promise<Sensitive | undefined>;
  execute(request: BrowserRequest): Promise<BrowserResult>;
  describe(): Promise<{origin: string; title: string; url: string; permitted: boolean} | undefined>;
  /** Whether the site the page is on may be looked at and operated; 'ask' is answered with allow(). */
  access?(): Promise<{origin: string; state: 'allowed' | 'ask' | 'denied'} | undefined>;
  allow?(origin: string, allowed: boolean): void;
  /** Before a step the voice model takes by itself: work on the tab in front now, if the user follows tabs (a task under way does not move). */
  catchUp?(): Promise<void>;
}

export interface Sensitive {
  /** 「要提交这张报销单吗？」 */
  title: string;
  /** Why it matters: 「提交后可能无法撤回。」 */
  detail: string;
  /** 「将点击：「提交」按钮 · oa.example.com」 */
  target: string;
  approveLabel: string;
  denyLabel: string;
}

// ---- what the UI renders ------------------------------------------------------------------

export type Phase =
  | 'off'
  | 'starting'
  | 'listening'
  /** On standby (no longer entered: 「退下」 ends the conversation). */
  | 'standby'
  | 'thinking'
  | 'working'
  | 'speaking'
  | 'confirm'
  | 'error';

export interface Entry {
  id: number;
  role: 'user' | 'assistant' | 'note';
  text: string;
  at: number;
  /** A reply still being spoken or streamed. */
  live?: boolean;
}

export interface ConfirmView {
  id: string;
  source: 'page' | 'executor';
  title: string;
  detail: string;
  target?: string;
  approveLabel: string;
  denyLabel: string;
  deadline: number;
}

export interface Issue {
  slot: Slot | 'site' | 'session';
  code: IssueCode;
  message: string;
  /** The session cannot go on until this is fixed. */
  fatal: boolean;
}

/** What is being done about the user's words right now; only what the core actually knows. */
export interface Activity {
  /** thinking: deciding what to do; handed: given to the executor, nothing back yet. */
  stage: 'thinking' | 'handed' | 'working';
  text: string;
  /** The words it is about. */
  heard: string;
  /** When those words were taken, and when something last moved. */
  since: number;
  updatedAt: number;
  /** The task runs in Amphion Work, where it can be looked at (no dialog on this computer waits for it). */
  elsewhere?: boolean;
}

export interface SessionView {
  phase: Phase;
  activity?: Activity;
  muted: boolean;
  transcript: Entry[];
  /** The user's words while they are still talking. */
  partial: string;
  task?: TaskUpdate;
  confirm?: ConfirmView;
  executor?: ExecutorState;
  issue?: Issue;
  /** The labels of what is plugged in, for the chain chips. */
  chain: {preset: string; recognizer: string; understander: string; speaker: string; executor?: string};
}
