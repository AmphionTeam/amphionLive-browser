/**
 * The slice of the DSH plugin API this plugin uses, written out so it depends on no DSH package
 * (the host provides the real objects). Shapes follow DSH 0.2.x: cordis contexts, the agent handle,
 * durable session events, the approval waterfall, the command runtime and the tool runtime.
 */

export type Listener = (...args: any[]) => unknown;

export interface DshContext {
  on(event: string, listener: Listener, options?: {prepend?: boolean}): () => void;
  get(name: string): unknown;
  effect?(body: () => () => unknown): void;
}

export interface DshUserMessage {
  readonly id: string;
  readonly role: 'user';
  readonly content: readonly {type: 'text'; text: string}[];
  readonly source: {readonly kind: string; readonly form?: string};
}

export interface DshAgent {
  readonly id: string;
  readonly session: {readonly id: string; readonly header?: Readonly<Record<string, unknown>>};
  readonly inbox?: {readonly nextTurn: readonly unknown[]; readonly nextStep: readonly unknown[]};
  readonly status?: string;
  readonly ctx: DshContext;
  cancel(cause: {kind: 'user'}): void;
  whenIdle(): Promise<void>;
  followup(message: DshUserMessage): void;
  steer(message: DshUserMessage): void;
}

export interface DshAnyEvent {
  readonly type: string;
  readonly seq?: number;
  readonly data: unknown;
}

export type AssistantStream = readonly (
  | {readonly type: 'text-chunks' | 'reasoning-chunks'; readonly texts: readonly string[]}
  | {readonly type: 'tool-call-chunks'; readonly id: string}
  | {readonly type: 'chunk'; readonly chunk: {readonly type: string; readonly text?: string}}
)[];

export type TurnEndReason =
  | {readonly kind: 'completed' | 'blocked' | 'max-tokens' | 'interrupted' | 'forked'}
  | {readonly kind: 'aborted'; readonly reason?: {readonly kind: string}}
  | {readonly kind: 'error'; readonly error?: {readonly message?: string; readonly code?: string}};

export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable';

export interface ApprovalRequest {
  readonly toolName: string;
  readonly callId?: string;
  readonly reason?: string;
  readonly displayReason?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}

export type CommandResult = {readonly kind: 'success'; readonly text?: string} | {readonly kind: 'error'; readonly text: string};

export interface CommandDefinition {
  readonly name: string;
  readonly description: string;
  readonly input?: {readonly hint: string};
  readonly handler: (invocation: {agent: DshAgent; rawInput: string}) => CommandResult | Promise<CommandResult>;
}

export interface CommandRuntime {
  register(definition: CommandDefinition): () => void;
}

/** A dsh-tools ToolDefinition: what its `defineTool` returns, as `ctx.tools.register` takes it. */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {type: 'object'; properties: Record<string, {type: 'string'; description?: string; enum?: string[]}>; required?: string[]};
  output: {
    schema: unknown;
    render(args: Record<string, unknown>, value: ToolValue): {type: 'text'; text: string}[];
  };
  timeoutMs: number;
  execute(args: unknown, exec: {signal?: AbortSignal}): Promise<ToolValue>;
}

export interface ToolValue {
  ok: boolean;
  text: string;
}

export interface ToolRuntime {
  register(definition: ToolDefinition): () => void;
  /** A final check before a tool of this agent runs; a returned string denies the call. */
  guard?(guard: (call: {readonly name: string}) => string | undefined): () => void;
}

/** `ctx.agents`: sessions a plugin owns. */
export interface AgentRegistry {
  create(request: {sessionId: string; meta?: {cwd: string}; agentOptions?: {provider?: string; model?: string}}): Promise<{agent: DshAgent; dispose(): unknown}>;
}

/** One row of `sessionController.list`. */
export interface SessionSummary {
  readonly sessionId: string;
  readonly updatedAt: number;
  readonly cwd?: string;
  readonly origin?: string;
  readonly parentSessionId?: string;
}

/** `ctx.sessionController` on the Host (the Remote namespace `session`), DSH 0.2.x. */
export interface SessionController {
  list(request: Record<string, never>, signal?: AbortSignal): Promise<{items: readonly SessionSummary[]}>;
  create(request: {cwd?: string; workspaceId?: string}): Promise<{sessionId: string}>;
  /** The running agent of a session, loading and starting it when needed. */
  resolveAgent(sessionId: string): Promise<{agent: DshAgent} | {error: {code?: string; message?: string}}>;
}
