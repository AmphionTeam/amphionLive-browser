/**
 * The DSH plugin (packages/dsh-plugin): a real WebSocket client plays the extension against fake
 * DSH objects — pairing, the agent protocol, task cards and results, approvals, and the page tools.
 */
import {spawn} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {WebSocket} from 'ws';
import {BROWSER_TOOLS} from '@littlea/protocol';
import {BrowserLink, PLUGIN_VERSION} from '../packages/dsh-plugin/src/link.js';
import type {DshAgent, ToolDefinition} from '../packages/dsh-plugin/src/dsh.js';

const EXTENSION = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

class FakeContext {
  readonly listeners = new Map<string, ((...args: any[]) => unknown)[]>();
  readonly services = new Map<string, unknown>();
  on(event: string, listener: (...args: any[]) => unknown, options?: {prepend?: boolean}) {
    const list = this.listeners.get(event) ?? [];
    if (options?.prepend) list.unshift(listener);
    else list.push(listener);
    this.listeners.set(event, list);
    return () => this.listeners.set(event, (this.listeners.get(event) ?? []).filter(l => l !== listener));
  }
  get(name: string) {
    return this.services.get(name);
  }
  emit(event: string, ...args: unknown[]) {
    for (const listener of this.listeners.get(event) ?? []) void listener(...args);
  }
  first(event: string) {
    return this.listeners.get(event)?.[0];
  }
}

class FakeAgent {
  readonly id = 'agent-1';
  readonly session = {id: 'session-1', header: {cwd: '/work/proj'}};
  readonly inbox = {nextTurn: [] as unknown[], nextStep: [] as unknown[]};
  readonly ctx = new FakeContext();
  readonly followups: string[] = [];
  readonly steers: string[] = [];
  cancels = 0;
  followup(message: {content: {text: string}[]}) {
    this.followups.push(message.content[0]!.text);
  }
  steer(message: {content: {text: string}[]}) {
    this.steers.push(message.content[0]!.text);
  }
  cancel() {
    this.cancels += 1;
  }
  async whenIdle() {}
}

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

function setup() {
  const host = new FakeContext();
  const agent = new FakeAgent();
  const registered: ToolDefinition[] = [];
  const removed: string[] = [];
  agent.ctx.services.set('tools', {
    register(definition: ToolDefinition) {
      registered.push(definition);
      return () => removed.push(definition.name);
    },
  });
  const dir = mkdtempSync(join(tmpdir(), 'dsh-browser-'));
  const link = new BrowserLink(host, {port: 0, storePath: join(dir, 'browser-link.json')});
  cleanup.push(() => rmSync(dir, {recursive: true, force: true}));
  cleanup.push(() => link.stop());
  const event = (type: string, data: unknown) => host.emit('session/event', agent.session, {type, data});
  return {host, agent, link, registered, removed, dir, event};
}

interface Client {
  ws: WebSocket;
  frames: Record<string, any>[];
  closed: Promise<number>;
  send(frame: Record<string, unknown>): void;
  next(type: string, nth?: number): Promise<Record<string, any>>;
}

function connect(link: BrowserLink, query: string, origin = EXTENSION): Client {
  const ws = new WebSocket(`ws://127.0.0.1:${link.port}/link?${query}`, ['livecode.agent.v1'], {origin});
  const frames: Record<string, any>[] = [];
  ws.on('message', data => frames.push(JSON.parse(String(data))));
  ws.on('error', () => undefined);
  const closed = new Promise<number>(resolve => ws.on('close', code => resolve(code)));
  cleanup.push(() => ws.close());
  const of = (type: string) => frames.filter(f => f.type === type);
  return {
    ws,
    frames,
    closed,
    send: frame => ws.send(JSON.stringify(frame)),
    next: async (type, nth = 0) => {
      await vi.waitFor(() => expect(of(type).length).toBeGreaterThan(nth), {timeout: 3000});
      return of(type)[nth]!;
    },
  };
}

async function paired(context: ReturnType<typeof setup>): Promise<Client> {
  const reply = await context.link.command(context.agent, 'pair');
  const code = /(\d{6})/.exec(reply)![1]!;
  const client = connect(context.link, `pair=${code}`);
  await client.next('link.paired');
  const hello = await client.next('agent.hello');
  expect(hello).toMatchObject({workspace: 'proj', version: '0.2.0'});
  client.send({type: 'agent.ready'});
  client.send({type: 'session.attach', session_id: 's-1', mode: 'delegation'});
  await client.next('session.memories');
  return client;
}

const delegate = (client: Client, kind: string, text: string) =>
  client.send({type: 'tool_call', session_id: 's-1', frame: 1, name: 'delegate', arguments: {kind, text}, text: '{}'});

describe('DSH plugin: the local link', () => {
  it('refuses web pages, unpaired browsers, and a wrong or reused pairing code', async () => {
    const context = setup();
    const reply = await context.link.command(context.agent, 'pair');
    const code = /(\d{6})/.exec(reply)![1]!;
    const page = connect(context.link, 'token=x', 'https://evil.example');
    const status = await new Promise<number>(resolve => page.ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0)));
    expect(status).toBe(403);
    expect(await connect(context.link, 'token=not-a-token').closed).toBe(4401);
    expect(await connect(context.link, `pair=${code === '000000' ? '111111' : '000000'}`).closed).toBe(4401);
    expect(await connect(context.link, `pair=${code}`).closed).toBe(4401); // one attempt per code
  });

  it('keeps only a hash of the token, reconnects with it, and revokes it on forget', async () => {
    const context = setup();
    const first = await paired(context);
    const {token} = first.frames.find(f => f.type === 'link.paired')!;
    const store = join(context.dir, 'browser-link.json');
    expect(readFileSync(store, 'utf8')).not.toContain(token);
    expect(statSync(store).mode & 0o777).toBe(0o600);
    first.ws.close();
    await first.closed;
    const again = connect(context.link, `token=${encodeURIComponent(token)}`);
    await again.next('agent.hello');
    expect(context.link.describe()).toContain('插件已连接');
    await context.link.command(context.agent, 'forget');
    expect(await again.closed).toBe(4401);
  });
});

describe('DSH plugin: no pairing, no command', () => {
  it('lets in the extension the installer trusted, without a token, and nobody else', async () => {
    const context = setup();
    writeFileSync(join(context.dir, 'browser-link.json'), JSON.stringify({tokens: [], trusted: [EXTENSION]}));
    await context.link.command(context.agent, 'on');
    const trusted = connect(context.link, '');
    await trusted.next('agent.hello');
    trusted.ws.close();
    await trusted.closed;
    expect(await connect(context.link, '', 'chrome-extension://pppppppppppppppppppppppppppppppp').closed).toBe(4401);
    expect(await connect(context.link, '', '').closed).toBe(4401); // a local program still pairs
    await context.link.command(context.agent, 'forget');
    expect(await connect(context.link, '').closed).toBe(4401);
  });

  it('opens on its own and gives the browser a session: the remembered one, or a new one beside the latest', async () => {
    const context = setup();
    writeFileSync(join(context.dir, 'browser-link.json'), JSON.stringify({tokens: [], trusted: [EXTENSION]}));
    const created: unknown[] = [];
    const agents = new Map<string, FakeAgent>();
    context.host.services.set('sessionController', {
      async list() {
        return {items: [
          {sessionId: 'old', updatedAt: 1, cwd: '/work/old'},
          {sessionId: 'sub', updatedAt: 9, cwd: '/tmp/sub', origin: 'subagent'},
          {sessionId: 'recent', updatedAt: 5, cwd: '/work/recent'},
        ]};
      },
      async create(request: unknown) {
        created.push(request);
        return {sessionId: 'new-1'};
      },
      async resolveAgent(id: string) {
        const agent = agents.get(id);
        if (agent) return {agent};
        if (id !== 'new-1') return {error: {code: 'session/not-found'}};
        const fresh = Object.assign(new FakeAgent(), {session: {id: 'new-1', header: {cwd: '/work/recent'}}});
        agents.set(id, fresh);
        return {agent: fresh};
      },
    });
    await context.link.open();
    const first = connect(context.link, '');
    await first.next('agent.hello');
    expect(created).toEqual([{cwd: '/work/recent'}]);
    expect(JSON.parse(readFileSync(join(context.dir, 'browser-link.json'), 'utf8')).session).toBe('new-1');
    first.ws.close();
    await first.closed;
    // DSH restarts: a new link finds the remembered session instead of making another.
    await context.link.stop();
    const again = new BrowserLink(context.host, {port: 0, storePath: join(context.dir, 'browser-link.json')});
    cleanup.push(() => again.stop());
    await again.open();
    const second = connect(again, '');
    await second.next('agent.hello');
    expect(created).toHaveLength(1);
    // Its session closes: the browser is let go and gets it back on reconnecting.
    again.forgetAgent(agents.get('new-1')! as never);
    expect(await second.closed).toBe(1012);
  });
});

describe('DSH plugin: tasks', () => {
  it('runs a task, shows its steps, and returns the final answer', async () => {
    const context = setup();
    const client = await paired(context);
    delegate(client, 'task', '帮我填一下报销单');
    await vi.waitFor(() => expect(context.agent.followups).toHaveLength(1));
    expect(context.agent.followups[0]).toMatch(/^［来自浏览器里的 AmphionLive.*不要用 ask_user_question.*］\n\n帮我填一下报销单$/s);
    expect(await client.next('task.update')).toMatchObject({task_id: 't-1', status: 'running', title: '帮我填一下报销单'});
    context.event('turn/start', {turn: 1});
    context.event('tool/call', {turn: 1, step: 1, callId: 'x', name: 'browser_fill', arguments: '{"ref":"s1e2","text":"王一鸣"}'});
    const card = await client.next('task.update', 1);
    expect(card.steps).toEqual([{kind: 'edit', text: '填写'}]);
    expect(JSON.stringify(card)).not.toContain('王一鸣');
    context.event('assistant/message', {turn: 1, step: 2, stream: [{type: 'text-chunks', texts: ['已填好 7 项，', '等你确认提交。']}]});
    context.event('turn/end', {turn: 1, reason: {kind: 'completed'}});
    await vi.waitFor(() => expect(client.frames.some(f => f.type === 'input.text' && f.text.startsWith('result done'))).toBe(true));
    const result = client.frames.find(f => f.type === 'input.text' && f.text.startsWith('result done'))!;
    expect(result.text).toBe('result done\n已填好 7 项，等你确认提交。');
  });

  it('steers a running task with new words, and cancels it on request', async () => {
    const context = setup();
    const client = await paired(context);
    delegate(client, 'task', '填报销单');
    await vi.waitFor(() => expect(context.agent.followups).toHaveLength(1));
    context.event('turn/start', {turn: 1});
    delegate(client, 'task', '日期是十七号');
    await vi.waitFor(() => expect(context.agent.steers).toEqual(['日期是十七号']));
    delegate(client, 'cancel', 'cancel');
    await vi.waitFor(() => expect(context.agent.cancels).toBe(1));
    context.event('turn/end', {turn: 1, reason: {kind: 'aborted', reason: {kind: 'user'}}});
    await vi.waitFor(() => expect(client.frames.some(f => f.type === 'input.text' && f.text === 'result stopped')).toBe(true));
  });

  it("asks the browser before what DSH's approval policy asks, and passes its answer back", async () => {
    const context = setup();
    const client = await paired(context);
    delegate(client, 'task', '清理构建目录');
    await vi.waitFor(() => expect(context.agent.followups).toHaveLength(1));
    const handler = context.agent.ctx.first('approval/request')!;
    const outcome = handler({toolName: 'bash', reason: 'Run rm -rf build'}, async () => 'unavailable') as Promise<string>;
    const ask = await client.next('confirm.request');
    expect(ask).toMatchObject({task_id: 't-1', summary: '将要执行：Run rm -rf build'});
    client.send({type: 'confirm.response', confirm_id: ask.confirm_id, approve: false});
    expect(await outcome).toBe('rejected');
  });

  it('asks in DSH as well: the browser answers first and the question in DSH\'s window and on phones is taken away', async () => {
    const context = setup();
    const client = await paired(context);
    delegate(client, 'task', '清理构建目录');
    await vi.waitFor(() => expect(context.agent.followups).toHaveLength(1));
    const handler = context.agent.ctx.first('approval/request')!;
    const request: {toolName: string; reason: string; signal?: AbortSignal} = {toolName: 'bash', reason: 'Run rm -rf build'};
    let windowSignal: AbortSignal | undefined;
    // DSH's window: holds the question until its signal says it is gone.
    const outcome = handler(request, () => new Promise((_, reject) => { windowSignal = request.signal; request.signal!.addEventListener('abort', () => reject(new Error('gone'))); })) as Promise<string>;
    const ask = await client.next('confirm.request');
    expect(windowSignal?.aborted).toBe(false);
    client.send({type: 'confirm.response', confirm_id: ask.confirm_id, approve: true});
    expect(await outcome).toBe('allowed-once');
    expect(windowSignal?.aborted).toBe(true);
  });

  it('asks in DSH as well: DSH\'s window or a phone answers first and the browser\'s question is taken away', async () => {
    const context = setup();
    const client = await paired(context);
    delegate(client, 'task', '清理构建目录');
    await vi.waitFor(() => expect(context.agent.followups).toHaveLength(1));
    const handler = context.agent.ctx.first('approval/request')!;
    let answer!: (outcome: string) => void;
    const outcome = handler({toolName: 'bash', reason: 'Run rm -rf build'}, () => new Promise(resolve => (answer = resolve))) as Promise<string>;
    const ask = await client.next('confirm.request');
    answer('rejected');
    expect(await outcome).toBe('rejected');
    expect(await client.next('confirm.cancel')).toMatchObject({confirm_id: ask.confirm_id, approve: false});
    // A late answer from the browser changes nothing.
    client.send({type: 'confirm.response', confirm_id: ask.confirm_id, approve: true});
  });

  it('lets approvals through to DSH when no browser task is running', async () => {
    const context = setup();
    await paired(context);
    const handler = context.agent.ctx.first('approval/request')!;
    expect(await handler({toolName: 'bash'}, async () => 'allowed-once')).toBe('allowed-once');
  });
});

describe('DSH plugin: the standing link (DSH and a phone use the browser while nobody talks to AmphionLive)', () => {
  let token = '';
  async function standing(context: ReturnType<typeof setup>): Promise<Client> {
    const first = await paired(context);
    token = first.frames.find(f => f.type === 'link.paired')!.token as string;
    first.ws.close();
    await first.closed;
    const client = connect(context.link, `token=${encodeURIComponent(token)}&standing=1`);
    await client.next('agent.hello');
    client.send({type: 'browser.capabilities', session_id: 's-1', protocol: 'livecode.browser.v1', actions: [], tools: BROWSER_TOOLS,
      page: {origin: 'https://oa.example.com', title: '报销', permitted: false}});
    await vi.waitFor(() => expect(context.registered.length).toBeGreaterThanOrEqual(BROWSER_TOOLS.length));
    return client;
  }
  const preExecute = (context: ReturnType<typeof setup>) => context.host.first('tools/pre-execute') as (exec: unknown, next: () => Promise<unknown>) => Promise<any>;

  it('asks through DSH before the first use of a site, lets the browser act on it after, and asks no more', async () => {
    const context = setup();
    const client = await standing(context);
    const decide = preExecute(context);
    const decision = await decide({name: 'browser_snapshot', arguments: {}}, async () => ({kind: 'allow'}));
    expect(decision).toMatchObject({kind: 'ask'});
    expect(decision.displayReason).toContain('oa.example.com');
    const snapshot = context.registered.find(t => t.name === 'browser_snapshot')!;
    const running = snapshot.execute({}, {});
    expect(await client.next('browser.allow')).toMatchObject({origin: 'https://oa.example.com'});
    const request = await client.next('browser.request');
    client.send({type: 'browser.result', call_id: request.call_id, ok: true, data: {elements: []}});
    expect((await running).ok).toBe(true);
    expect(await decide({name: 'browser_snapshot', arguments: {}}, async () => ({kind: 'allow'}))).toEqual({kind: 'allow'});
  });

  it('asks through DSH before a click the browser finds sensitive, and lets an ordinary one through', async () => {
    const context = setup();
    const client = await standing(context);
    client.send({type: 'browser.capabilities', session_id: 's-1', protocol: 'livecode.browser.v1', actions: [], tools: BROWSER_TOOLS,
      page: {origin: 'https://oa.example.com', title: '报销', permitted: true}});
    await new Promise(r => setTimeout(r, 50));
    const decide = preExecute(context);
    const submit = decide({name: 'browser_click', arguments: {ref: 'e7'}}, async () => ({kind: 'allow'}));
    const inspect = await client.next('browser.inspect');
    expect(inspect.request).toMatchObject({action: 'click', args: {ref: 'e7'}});
    client.send({type: 'browser.inspected', call_id: inspect.call_id, sensitive: {title: '要提交这张报销单吗？', detail: '提交后可能无法撤回。', target: '「提交」按钮'}});
    expect(await submit).toMatchObject({kind: 'ask', displayReason: '要提交这张报销单吗（「提交」按钮）。提交后可能无法撤回。'});
    const plain = decide({name: 'browser_click', arguments: {ref: 'e3'}}, async () => ({kind: 'allow'}));
    const second = await client.next('browser.inspect', 1);
    client.send({type: 'browser.inspected', call_id: second.call_id});
    expect(await plain).toEqual({kind: 'allow'});
    expect(await decide({name: 'bash', arguments: {}}, async () => ({kind: 'allow'}))).toEqual({kind: 'allow'});
  });

  it('tells other plugins where AmphionLive stands (livecodeBrowser/status), and opens its settings when asked', async () => {
    const context = setup();
    const {LinkStatusRemote} = await import('../packages/dsh-plugin/src/link.js');
    const remote = new LinkStatusRemote(context.link);
    const abort = new AbortController();
    const views: unknown[] = [];
    const reading = (async () => { for await (const view of remote.status(abort.signal)) views.push(view); })();
    expect(await context.link.command(context.agent, 'settings')).toContain('没有连着');
    expect(remote.openSettings()).toMatchObject({ok: false});
    const client = await standing(context);
    await vi.waitFor(() => expect(views.at(-1)).toEqual({link: 'attached', mode: 'standing', page: {origin: 'https://oa.example.com', title: '报销'}, pet: null, petLive: null, account: null, versions: null}));
    expect(await context.link.command(context.agent, 'settings')).toBe('已在 Chrome 里打开 AmphionLive 设置。');
    expect(await client.next('browser.open')).toMatchObject({what: 'settings'});
    expect(remote.openSettings()).toEqual({ok: true});
    await client.next('browser.open', 1);
    abort.abort();
    await reading;
  });

  it('never takes over from a conversation, and gives way to one', async () => {
    const context = setup();
    const client = await standing(context);
    const conversation = connect(context.link, `token=${encodeURIComponent(token)}`);
    await conversation.next('agent.hello');
    expect(await client.closed).toBe(1000);
    const again = connect(context.link, `token=${encodeURIComponent(token)}&standing=1`);
    expect(await again.closed).toBe(4409);
  });

  /** Another session of the same DSH, with its own tool registry. */
  function another(id: string, header: Record<string, unknown> = {}) {
    const tools = new Set<string>();
    const ctx = new FakeContext();
    ctx.services.set('tools', {
      register(definition: ToolDefinition) {
        expect(tools.has(definition.name)).toBe(false);
        tools.add(definition.name);
        return () => tools.delete(definition.name);
      },
    });
    const agent = Object.assign(new FakeAgent(), {id, session: {id, header: {cwd: '/work/other', ...header}}, ctx});
    return {agent: agent as unknown as DshAgent, tools};
  }

  it('gives its page tools to each session that starts a turn, one that connects later included, and takes them back', async () => {
    const context = setup();
    const early = another('session-early');
    context.link.turnStarted(early.agent);
    const client = await standing(context);
    await vi.waitFor(() => expect(early.tools.size).toBe(BROWSER_TOOLS.length));
    const later = another('session-later');
    context.link.turnStarted(later.agent);
    context.link.turnStarted(later.agent);
    // At once: DSH collects the turn's tools right after the status change.
    expect(later.tools.size).toBe(BROWSER_TOOLS.length);
    expect(early.tools.size).toBe(BROWSER_TOOLS.length);
    context.link.forgetAgent(later.agent);
    expect(later.tools.size).toBe(0);
    client.ws.close();
    await vi.waitFor(() => expect(early.tools.size).toBe(0));
  });

  it('leaves subagents and a browser with a conversation of its own alone', async () => {
    const context = setup();
    await standing(context);
    const child = another('session-child', {origin: 'subagent', parentSession: 'session-1'});
    context.link.turnStarted(child.agent);
    expect(child.tools.size).toBe(0);
    const conversation = connect(context.link, `token=${encodeURIComponent(token)}`);
    await conversation.next('agent.hello');
    conversation.send({type: 'browser.capabilities', session_id: 's-1', protocol: 'livecode.browser.v1', actions: [], tools: BROWSER_TOOLS, page: {origin: 'https://oa.example.com', title: '报销', permitted: true}});
    const other = another('session-other');
    context.link.turnStarted(other.agent);
    await new Promise(r => setTimeout(r, 50));
    context.link.turnStarted(other.agent);
    expect(other.tools.size).toBe(0);
  });
});

describe('DSH plugin: managed from Amphion Work (the management link)', () => {
  const state = {type: 'browser.state', pet: 'hidden', account: {state: 'expired', name: '王一鸣'}, versions: {extension: '0.6.20', pet: '0.6.20'}};

  async function managed(context: ReturnType<typeof setup>, query = '') {
    writeFileSync(join(context.dir, 'browser-link.json'), JSON.stringify({tokens: [], trusted: [EXTENSION]}));
    await context.link.open();
    const {LinkStatusRemote} = await import('../packages/dsh-plugin/src/link.js');
    const remote = new LinkStatusRemote(context.link);
    const client = connect(context.link, query || 'manage=1');
    await new Promise(resolve => client.ws.once('open', resolve));
    return {remote, client};
  }

  it('shows how AmphionLive stands as the extension tells it, without a session or page tools, and forgets it when it goes', async () => {
    const context = setup();
    const {remote, client} = await managed(context);
    const abort = new AbortController();
    const views: any[] = [];
    const reading = (async () => { for await (const view of remote.status(abort.signal)) views.push(view); })();
    await vi.waitFor(() => expect(views.length).toBeGreaterThan(0));
    client.send(state);
    await vi.waitFor(() => expect(views.at(-1)).toMatchObject({link: 'waiting', mode: null, pet: 'hidden', account: {state: 'expired', name: '王一鸣'}, versions: {plugin: PLUGIN_VERSION, extension: '0.6.20', pet: '0.6.20'}}));
    expect(client.frames.filter(f => f.type === 'agent.hello')).toEqual([]);
    expect(context.registered).toEqual([]);
    // Nothing that is not the documented shape is taken.
    client.send({...state, pet: 'dancing'});
    client.send({...state, account: {state: 'ok', name: 'x'.repeat(65)}});
    client.send({type: 'ping'});
    await client.next('pong');
    expect(views.at(-1).pet).toBe('hidden');
    client.ws.close();
    await vi.waitFor(() => expect(views.at(-1)).toMatchObject({pet: null, account: null, versions: null}));
    abort.abort();
    await reading;
  });

  it('asks the extension to show or hide the pet and to log in, and passes on its answer', async () => {
    const context = setup();
    const {remote, client} = await managed(context);
    client.send(state);
    client.ws.on('message', data => {
      const frame = JSON.parse(String(data));
      if (frame.type === 'browser.settings') client.send({type: 'browser.settings.result', id: frame.id, ...(frame.op === 'login' ? {ok: false, message: '登录没有完成'} : {ok: true})});
    });
    await vi.waitFor(() => expect(context.link.view().pet).toBe('hidden'));
    expect(await remote.setPet({show: true})).toEqual({ok: true});
    expect(await client.next('browser.settings')).toMatchObject({op: 'pet', show: true});
    expect(await remote.login()).toEqual({ok: false, message: '登录没有完成'});
    expect(await remote.setPet({show: 'yes'})).toEqual({ok: false, message: '参数不对'});
    expect(remote.openSettings()).toEqual({ok: true});
    expect(await client.next('browser.open')).toMatchObject({what: 'settings'});
  });

  it('says why when nothing answers: Chrome not connected, or an extension too old to know the question', async () => {
    const context = setup();
    const {LinkStatusRemote} = await import('../packages/dsh-plugin/src/link.js');
    const remote = new LinkStatusRemote(context.link);
    expect(await remote.setPet({show: true})).toEqual({ok: false, message: 'AmphionLive 现在没有连着：请先打开 Chrome'});
    expect(remote.openSettings()).toMatchObject({ok: false});
    const {client} = await managed(context);
    client.send(state);
    await vi.waitFor(() => expect(context.link.view().pet).toBe('hidden'));
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const answer = remote.login();
      await vi.advanceTimersByTimeAsync(3100);
      expect(await answer).toEqual({ok: false, message: '请先更新 AmphionLive'});
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets only a paired or trusted extension manage, like the other links', async () => {
    const context = setup();
    await context.link.open();
    expect(await connect(context.link, 'manage=1').closed).toBe(4401);
    expect(await connect(context.link, 'manage=1', 'https://evil.example').closed).not.toBe(1000);
  });

  it('keeps its version in step with the package', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '../packages/dsh-plugin/package.json'), 'utf8')) as {version: string};
    return import('../packages/dsh-plugin/src/link.js').then(({PLUGIN_VERSION}) => expect(PLUGIN_VERSION).toBe(pkg.version));
  });
});

describe('DSH plugin: page tools', () => {
  it('registers the announced tools for the agent, relays calls, and removes them with the browser', async () => {
    const context = setup();
    const client = await paired(context);
    const bogus = {name: 'browser_eval', action: 'eval', description: 'x', parameters: {type: 'object', properties: {}, required: []}};
    client.send({type: 'browser.capabilities', session_id: 's-1', protocol: 'livecode.browser.v1', actions: [], tools: [...BROWSER_TOOLS, bogus]});
    await vi.waitFor(() => expect(context.registered).toHaveLength(BROWSER_TOOLS.length));
    const click = context.registered.find(t => t.name === 'browser_click')!;
    expect(click.parameters).toEqual({type: 'object', properties: {ref: {type: 'string', description: 'Element ref from the latest browser_snapshot.'}}, required: ['ref']});
    expect(await click.execute({ref: 1}, {})).toEqual({ok: false, text: 'invalid arguments: ref must be a string'});
    expect(await click.execute({}, {})).toEqual({ok: false, text: 'invalid arguments: ref is required'});

    const pending = click.execute({ref: 's1e3'}, {});
    const request = await client.next('browser.request');
    expect(request).toMatchObject({action: 'click', args: {ref: 's1e3'}});
    client.send({type: 'browser.result', call_id: request.call_id, ok: true, data: {clicked: true}});
    expect(await pending).toEqual({ok: true, text: '{"clicked":true}'});

    const denied = click.execute({ref: 's1e4'}, {});
    const second = await client.next('browser.request', 1);
    client.send({type: 'browser.result', call_id: second.call_id, ok: false, error: {code: 'denied', message: 'The user declined.'}});
    expect(await denied).toEqual({ok: false, text: 'denied: The user declined.'});

    client.ws.close();
    await vi.waitFor(() => expect(context.removed).toHaveLength(BROWSER_TOOLS.length));
  });
});

describe('DSH plugin: on a server', () => {
  it('gives every visitor a session of their own with page tools only, and ends it with the visit', async () => {
    const host = new FakeContext();
    const created: {agent: FakeAgent; guards: ((call: {name: string}) => string | undefined)[]; disposed: boolean; id: string}[] = [];
    host.services.set('agents', {
      async create({sessionId}: {sessionId: string}) {
        const entry = {agent: new FakeAgent(), guards: [] as ((call: {name: string}) => string | undefined)[], disposed: false, id: sessionId};
        (entry.agent.session as {id: string}).id = sessionId;
        entry.agent.ctx.services.set('tools', {register: () => () => undefined, guard: (g: (call: {name: string}) => string | undefined) => (entry.guards.push(g), () => undefined)});
        created.push(entry);
        return {agent: entry.agent, dispose: () => (entry.disposed = true)};
      },
    });
    const token = 'server-token-of-enough-length-000';
    const link = new BrowserLink(host, {port: 0, storePath: '/nonexistent/never-written.json', server: {token, maxVisitors: 2}});
    cleanup.push(() => link.stop());
    await link.open();
    expect(await connect(link, 'token=wrong', '').closed).toBe(4401);
    expect(await connect(link, `token=${token}`).closed).toBe(4401); // not from an extension directly
    const a = connect(link, `token=${token}`, '');
    const b = connect(link, `token=${token}`, '');
    await a.next('agent.hello');
    await b.next('agent.hello');
    expect(new Set(created.map(c => c.id)).size).toBe(2);
    expect(await connect(link, `token=${token}`, '').closed).toBe(4409);
    expect(created[0]!.guards[0]!({name: 'browser_fill'})).toBeUndefined();
    for (const name of ['bash', 'read', 'browser_fill;bash', 'web_fetch']) expect(created[0]!.guards[0]!({name})).toBeTruthy();
    a.ws.close();
    await vi.waitFor(() => expect(created.filter(c => c.disposed)).toHaveLength(1), {timeout: 3000});
    const again = connect(link, `token=${token}`, '');
    await again.next('agent.hello');
    expect(created).toHaveLength(3);
  });
});

describe('site proxy: access codes (the extension without a DSH or keys of its own)', () => {
  it('serves the right code only, and lets a ticket open the DSH socket once', async () => {
    const context = setup();
    const code = /(\d{6})/.exec(await context.link.command(context.agent, 'pair'))![1]!;
    const paired = connect(context.link, `pair=${code}`);
    const token = (await paired.next('link.paired')).token as string;
    paired.ws.close();
    const access = 'a'.repeat(32);
    const child = spawn(process.execPath, [join(__dirname, '../packages/server/proxy.mjs'), '--dsh', '--port', '0'], {
      env: {...process.env, XIAOAN_ACCESS_CODES: access, DSH_LINK_URL: `ws://127.0.0.1:${context.link.port}/link`, DSH_LINK_TOKEN: token}, stdio: ['ignore', 'pipe', 'pipe']});
    cleanup.push(() => child.kill());
    const port = await new Promise<number>(resolve => child.stdout.on('data', chunk => {
      const match = /127\.0\.0\.1:(\d+)/.exec(String(chunk));
      if (match) resolve(Number(match[1]));
    }));
    const ask = (headers: Record<string, string>) => fetch(`http://127.0.0.1:${port}/xiaoan/ticket`, {method: 'POST', headers});
    expect((await ask({})).status).toBe(403);
    expect((await ask({Origin: EXTENSION, Authorization: `Bearer ${'b'.repeat(32)}`})).status).toBe(401);
    expect((await ask({Origin: 'https://evil.example', Authorization: `Bearer ${access}`})).status).toBe(401);
    const {ticket} = (await (await ask({Origin: EXTENSION, Authorization: `Bearer ${access}`})).json()) as {ticket: string};
    const open = () => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/xiaoan/dsh?ticket=${ticket}`, ['livecode.agent.v1'], {origin: EXTENSION});
      ws.on('error', () => undefined);
      cleanup.push(() => ws.close());
      return new Promise<string | number>(resolve => {
        ws.on('message', data => resolve(JSON.parse(String(data)).type));
        ws.on('unexpected-response', (_q, res) => resolve(res.statusCode!));
      });
    };
    expect(await open()).toBe('agent.hello');
    expect(await open()).toBe(403);
  });
});

describe('the connection link of the cloud service', async () => {
  const {DISTRIBUTION, parseService, planVoice, serviceSlots} = await import('@littlea/kit');
  it('takes https (or this computer) with a code, and fills every slot from it', () => {
    const code = 'c'.repeat(32);
    expect(parseService(`https://x.example/xiaoan/#${code}`)).toEqual({base: 'https://x.example/xiaoan', code});
    expect(parseService(`http://127.0.0.1:1/xiaoan#${code}`)).toBeTruthy();
    for (const bad of ['', 'x', `http://x.example/xiaoan#${code}`, 'https://x.example/xiaoan', 'https://x.example/xiaoan#short', `javascript:1#${code}`]) expect(parseService(bad)).toBeUndefined();
    expect(serviceSlots({base: 'https://x.example/xiaoan', code}).executor).toEqual({id: 'site-dsh', config: {url: 'https://x.example/xiaoan/dsh', accessCode: code}});
  });
  const service = {base: 'https://x.example/xiaoan', code: 'c'.repeat(32)};
  const shape = (p: ReturnType<typeof planVoice>) => [p.duplex, p.slots.recognizer.id, p.slots.speaker.id, p.slots.executor?.id];
  it('full duplex: tickets from the service, or a key of one\'s own, and DSH for what needs doing', () => {
    const viaService = planVoice(true, service);
    expect(shape(viaService)).toEqual([true, 'livecode-realtime', 'livecode-realtime', 'site-dsh']);
    expect(viaService.slots.recognizer.config).toEqual({ticketUrl: 'https://x.example/xiaoan/voice-ticket', accessCode: service.code});
    const own = {'livecode-realtime': {apiKey: 'lck_x'}};
    expect(shape(planVoice(true, undefined, own))).toEqual([true, 'livecode-realtime', 'livecode-realtime', 'local-dsh']);
    // A key of one's own comes first, and the service's code does not go with it.
    expect(planVoice(true, service, own).slots.recognizer.config).toEqual({});
    expect(planVoice(true, service, own).slots.executor?.id).toBe('site-dsh');
    // A model service of one's own does too, with no key.
    expect(shape(planVoice(true, undefined, {'livecode-realtime': {modelUrl: 'ws://127.0.0.1:8765'}}))).toEqual([true, 'livecode-realtime', 'livecode-realtime', 'local-dsh']);
    // An account login or a connection link is the full experience: a 4Hz key (the limited trial) waits.
    const fourhz = {'livecode-realtime': {fourhzKey: 'sk-x'}};
    expect(planVoice(true, service, fourhz).slots.recognizer.config).toEqual({ticketUrl: 'https://x.example/xiaoan/voice-ticket', accessCode: service.code});
    expect(planVoice(true, service, fourhz).slots.executor?.config).toEqual({url: 'https://x.example/xiaoan/dsh', accessCode: service.code});
    if (DISTRIBUTION.fourhzDsh) expect(planVoice(true, undefined, fourhz).slots.executor?.config).toEqual({url: DISTRIBUTION.fourhzDsh, pass: '1'});
  });
  it.skipIf(!DISTRIBUTION.ttsBase)('off, or not to be had: in stages, spoken by a cloud voice, never the system one', () => {
    expect(shape(planVoice(false, service))).toEqual([false, 'fourhz', 'amphion-tts', 'site-dsh']);
    expect(shape(planVoice(false, undefined, {fourhz: {apiKey: 'k'}}))).toEqual([false, 'fourhz', 'amphion-tts', 'local-dsh']);
    expect(shape(planVoice(false, undefined))).toEqual([false, 'webspeech', 'amphion-tts', 'local-dsh']);
    const without = planVoice(true, undefined);
    expect(shape(without)).toEqual([false, 'webspeech', 'amphion-tts', 'local-dsh']);
    expect(without.missing).toContain('账号登录');
    expect(planVoice(false, undefined).missing).toBeUndefined();
  });
  // A build without the company's voice (open source): the browser hears, the system speaks.
  it.skipIf(Boolean(DISTRIBUTION.ttsBase) || DISTRIBUTION.duplexOnly)('off, without a cloud voice: the browser hears and the system speaks, the service still does', () => {
    expect(shape(planVoice(false, service))).toEqual([false, 'webspeech', 'system', 'site-dsh']);
    expect(shape(planVoice(false, undefined))).toEqual([false, 'webspeech', 'system', 'local-dsh']);
    expect(planVoice(true, undefined).missing).toContain('自建模型服务地址');
  });
});

describe('the proxy: tickets for full duplex', () => {
  it('trades its own key for one, only for a code, and says nothing of the key', async () => {
    const {createServer} = await import('node:http');
    const seen: string[] = [];
    let status = 200;
    const gateway = createServer((req, res) => {
      seen.push(`${req.method} ${req.url} ${req.headers.authorization} ${req.headers.origin ?? ''}`);
      res.writeHead(status, {'content-type': 'application/json'}).end(JSON.stringify(status === 200 ? {ok: true, ticket: 'lct_1'} : {error: 'invalid'}));
    }).listen(0, '127.0.0.1');
    cleanup.push(() => gateway.close());
    await new Promise(resolve => gateway.once('listening', resolve));
    const base = `http://127.0.0.1:${(gateway.address() as {port: number}).port}`;
    const access = 'a'.repeat(32);
    const other = 'o'.repeat(32);
    const start = async (extra: Record<string, string>) => {
      const child = spawn(process.execPath, [join(__dirname, '../packages/server/proxy.mjs'), '--port', '0'], {
        env: {...process.env, XIAOAN_ACCESS_CODES: `${access},${other}`, XIAOAN_CODE_ONLY: '1', LIVECODE_GATEWAY: base, XIAOAN_VOICE_RELAY: '0', ...extra}, stdio: ['ignore', 'pipe', 'pipe']});
      cleanup.push(() => child.kill());
      const port = await new Promise<number>(resolve => child.stdout.on('data', chunk => {
        const match = /127\.0\.0\.1:(\d+)/.exec(String(chunk));
        if (match) resolve(Number(match[1]));
      }));
      return (headers: Record<string, string>) => fetch(`http://127.0.0.1:${port}/xiaoan/voice-ticket`, {method: 'POST', headers});
    };
    const ask = await start({LIVECODE_API_KEYS: 'lck_server'});
    const good = {Origin: EXTENSION, Authorization: `Bearer ${access}`};
    expect((await ask({})).status).toBe(403);
    expect((await ask({...good, Authorization: `Bearer ${'b'.repeat(32)}`})).status).toBe(401);
    expect(seen).toEqual([]);
    expect(await (await ask(good)).json()).toEqual({ticket: 'lct_1', gateway: base});
    expect(seen).toEqual(['POST /auth/ws-ticket Bearer lck_server ']);
    // Another person's code has no account yet: never the first one's.
    expect((await ask({...good, Authorization: `Bearer ${other}`})).status).toBe(503);
    expect(seen).toHaveLength(1);
    const both = await start({LIVECODE_API_KEYS: 'lck_server,lck_other'});
    await both({...good, Authorization: `Bearer ${other}`});
    expect(seen.at(-1)).toBe('POST /auth/ws-ticket Bearer lck_other ');
    status = 401;
    const refused = await ask(good);
    expect([refused.status, (await refused.text()).includes('lck_')]).toEqual([502, false]);
    const unset = await start({});
    expect((await unset(good)).status).toBe(503);
  });

  it('passes the call on itself when told to (XIAOAN_VOICE_RELAY): no origin at the gateway, frames both ways as they are', async () => {
    const {createServer} = await import('node:http');
    const {WebSocketServer} = await import('ws');
    const origins: (string | undefined)[] = [];
    const tickets: (string | null)[] = [];
    const gateway = createServer((_req, res) => res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({ticket: 'lct_relay1'}))).listen(0, '127.0.0.1');
    cleanup.push(() => gateway.close());
    await new Promise(resolve => gateway.once('listening', resolve));
    const wss = new WebSocketServer({server: gateway});
    wss.on('connection', (socket, req) => {
      origins.push(req.headers.origin);
      tickets.push(new URL(req.url ?? '/', 'http://x').searchParams.get('ticket'));
      socket.on('message', (data, binary) => socket.send(binary ? Buffer.concat([Buffer.from([9]), data as Buffer]) : `echo:${data}`, {binary}));
    });
    const base = `http://127.0.0.1:${(gateway.address() as {port: number}).port}`;
    const access = 'a'.repeat(32);
    const child = spawn(process.execPath, [join(__dirname, '../packages/server/proxy.mjs'), '--port', '0'], {
      env: {...process.env, XIAOAN_ACCESS_CODES: access, XIAOAN_CODE_ONLY: '1', LIVECODE_GATEWAY: base, LIVECODE_API_KEYS: 'lck_server', XIAOAN_VOICE_RELAY: '1'}, stdio: ['ignore', 'pipe', 'pipe']});
    cleanup.push(() => child.kill());
    const port = await new Promise<number>(resolve => child.stdout.on('data', chunk => {
      const match = /127\.0\.0\.1:(\d+)/.exec(String(chunk));
      if (match) resolve(Number(match[1]));
    }));
    const answer = await (await fetch(`http://127.0.0.1:${port}/xiaoan/voice-ticket`, {method: 'POST', headers: {Origin: EXTENSION, Authorization: `Bearer ${access}`}})).json();
    expect(answer).toEqual({ticket: 'lct_relay1', gateway: '/xiaoan/voice'});
    const socket = new WebSocket(`ws://127.0.0.1:${port}/xiaoan/voice/v1/realtime?ticket=${answer.ticket}`, {headers: {Origin: EXTENSION}});
    const got: string[] = [];
    socket.on('message', (data, binary) => got.push(binary ? `bin:${[...(data as Buffer)].join(',')}` : String(data)));
    await new Promise(resolve => socket.once('open', resolve));
    socket.send('{"type":"session.start"}');
    socket.send(Buffer.from([1, 2, 3]));
    for (let i = 0; i < 40 && got.length < 2; i++) await new Promise(r => setTimeout(r, 50));
    expect(got).toEqual(['echo:{"type":"session.start"}', 'bin:9,1,2,3']);
    expect(origins).toEqual([undefined]);
    expect(tickets).toEqual(['lct_relay1']);
    socket.close();
    // Another site's page is not let through.
    const stranger = new WebSocket(`ws://127.0.0.1:${port}/xiaoan/voice/v1/realtime?ticket=lct_relay1`, {headers: {Origin: 'https://evil.example'}});
    expect(await new Promise(resolve => stranger.once('unexpected-response', (_q, r) => resolve(r.statusCode)))).toBe(403);
    wss.close();
  });

  it('reaches a model service of its own (AMPHIONLIVE_MODEL_URL): its own one-time tickets, the call passed on with none, one seat', async () => {
    const {createServer} = await import('node:http');
    const {WebSocketServer} = await import('ws');
    const urls: (string | undefined)[] = [];
    const model = createServer().listen(0, '127.0.0.1');
    cleanup.push(() => model.close());
    await new Promise(resolve => model.once('listening', resolve));
    const wss = new WebSocketServer({server: model});
    wss.on('connection', (socket, req) => {
      urls.push(req.url);
      socket.on('message', (data, binary) => socket.send(binary ? data : `echo:${data}`, {binary}));
    });
    const access = 'a'.repeat(32);
    const child = spawn(process.execPath, [join(__dirname, '../packages/server/proxy.mjs'), '--port', '0'], {
      env: {...process.env, XIAOAN_ACCESS_CODES: access, XIAOAN_CODE_ONLY: '1', LIVECODE_GATEWAY: '', LIVECODE_API_KEYS: '', XIAOAN_VOICE_RELAY: '', XIAOAN_MAX_DUPLEX: '', AMPHIONLIVE_MODEL_URL: `ws://127.0.0.1:${(model.address() as {port: number}).port}/`}, stdio: ['ignore', 'pipe', 'pipe']});
    cleanup.push(() => child.kill());
    const port = await new Promise<number>(resolve => child.stdout.on('data', chunk => {
      const match = /127\.0\.0\.1:(\d+)/.exec(String(chunk));
      if (match) resolve(Number(match[1]));
    }));
    const ask = () => fetch(`http://127.0.0.1:${port}/xiaoan/voice-ticket`, {method: 'POST', headers: {Origin: EXTENSION, Authorization: `Bearer ${access}`}});
    const answer = await (await ask()).json();
    expect(answer.gateway).toBe('/xiaoan/voice');
    expect(answer.ticket).toMatch(/^[\w-]{32}$/);
    const open = (ticket: string) => new WebSocket(`ws://127.0.0.1:${port}/xiaoan/voice/v1/realtime?ticket=${ticket}`, {headers: {Origin: EXTENSION}});
    const socket = open(answer.ticket);
    const got: string[] = [];
    socket.on('message', (data, binary) => got.push(binary ? 'bin' : String(data)));
    await new Promise(resolve => socket.once('open', resolve));
    socket.send('{"type":"session.start"}');
    for (let i = 0; i < 40 && !got.length; i++) await new Promise(r => setTimeout(r, 50));
    expect(got).toEqual(['echo:{"type":"session.start"}']);
    // As it is: no ticket, no path added.
    expect(urls).toEqual(['/']);
    // One use, and only tickets given here.
    for (const ticket of [answer.ticket, 'lct_madeup12345']) {
      expect(await new Promise(resolve => open(ticket).once('unexpected-response', (_q, r) => resolve(r.statusCode)))).toBe(403);
    }
    // The same code again (a reconnect) is not kept out of its own seat.
    expect((await ask()).status).toBe(200);
    socket.close();
    wss.close();
  });
});

describe('the installer: which extension DSH lets in', () => {
  it("trusts the id of the manifest's key in place of the folder's old id, and keeps the others", async () => {
    const {createHash} = await import('node:crypto');
    const {cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync} = await import('node:fs');
    const {tmpdir} = await import('node:os');
    const {execFileSync} = await import('node:child_process');
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'xiaoan-install-')));
    const at = (...parts: string[]) => join(dir, ...parts);
    for (const d of ['ext', 'config', 'home/profiles/desktop/node_modules', 'pkg/littlea-dsh/dist']) mkdirSync(at(d), {recursive: true});
    cpSync(join(__dirname, '../packages/dsh-plugin/install/install.mjs'), at('pkg/install.mjs'));
    writeFileSync(at('pkg/littlea-dsh/dist/index.js'), '');
    writeFileSync(at('pkg/littlea-dsh/package.json'), '{"version":"1"}');
    const linked = at('home/plugins/littlea-dsh');
    writeFileSync(at('home/profiles/desktop/package.json'), JSON.stringify({dependencies: {'littlea-dsh': `link:${linked}`}, dsh: {profile: {bundles: ['littlea-dsh']}}}));
    const {symlinkSync} = await import('node:fs');
    mkdirSync(linked, {recursive: true});
    symlinkSync(linked, at('home/profiles/desktop/node_modules/littlea-dsh'));
    // A manifest with a key of its own: the extension's id comes from it, not from the folder.
    const key = Buffer.from('a test public key').toString('base64');
    writeFileSync(at('ext/manifest.json'), JSON.stringify({manifest_version: 3, name: 'x', version: '1', key}));
    const letters = (bytes: string | Buffer) => `chrome-extension://${[...createHash('sha256').update(bytes).digest('hex').slice(0, 32)].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('')}`;
    const other = `chrome-extension://${'a'.repeat(32)}`;
    writeFileSync(at('config/browser-link.json'), JSON.stringify({tokens: [], trusted: [letters(at('ext')), other]}));
    execFileSync(process.execPath, [at('pkg/install.mjs'), '--trust-extension', at('ext'), '--quiet'], {env: {...process.env, DSH_HOME: at('home'), LIVECODE_CONFIG_DIR: at('config')}});
    expect(JSON.parse(readFileSync(at('config/browser-link.json'), 'utf8')).trusted).toEqual([other, letters(Buffer.from(key, 'base64'))]);
    (await import('node:fs')).rmSync(dir, {recursive: true, force: true});
  });
});

describe('the proxy with codes only (XIAOAN_CODE_ONLY)', () => {
  it('asks even a page of its own host for a code', async () => {
    const code = 'k'.repeat(32);
    const child = spawn(process.execPath, [join(__dirname, '../packages/server/proxy.mjs'), '--port', '0'], {
      env: {...process.env, XIAOAN_CODE_ONLY: '1', XIAOAN_ACCESS_CODES: code}, stdio: ['ignore', 'pipe', 'pipe']});
    cleanup.push(() => child.kill());
    const port = await new Promise<number>(resolve => child.stdout.on('data', c => { const m = /127\.0\.0\.1:(\d+)/.exec(String(c)); if (m) resolve(Number(m[1])); }));
    const ask = async (headers: Record<string, string>) => (await fetch(`http://127.0.0.1:${port}/xiaoan/ticket`, {method: 'POST', headers})).status;
    expect(await ask({origin: `https://127.0.0.1:${port}`})).toBe(403);
    expect(await ask({origin: `https://127.0.0.1:${port}`, authorization: `Bearer ${code}`})).toBe(401);
    expect(await ask({origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', authorization: `Bearer ${code}`})).toBe(200);
  });
});

describe.skip('site proxy: the DSH relay for website visitors (no website embed in this edition)', () => {
  const PROXY = join(__dirname, '../packages/server/proxy.mjs');
  const run = (args: string[], env: Record<string, string>) => {
    const child = spawn(process.execPath, [PROXY, ...args], {env: {...process.env, ...env}, stdio: ['ignore', 'pipe', 'pipe']});
    cleanup.push(() => child.kill());
    return child;
  };

  it('pairs once, relays one visitor to DSH without showing the token, and turns others away', async () => {
    const context = setup();
    const code = /(\d{6})/.exec(await context.link.command(context.agent, 'pair'))![1]!;
    const env = {DSH_LINK_URL: `ws://127.0.0.1:${context.link.port}/link`, DSH_LINK_TOKEN_FILE: join(context.dir, 'proxy.json')};
    const pairing = run(['--pair', code], env);
    expect(await new Promise(resolve => pairing.on('exit', resolve))).toBe(0);
    expect(statSync(env.DSH_LINK_TOKEN_FILE).mode & 0o777).toBe(0o600);

    const proxy = run(['--dsh', '--port', '0'], env);
    const port = await new Promise<number>(resolve =>
      proxy.stdout.on('data', chunk => {
        const match = /127\.0\.0\.1:(\d+)/.exec(String(chunk));
        if (match) resolve(Number(match[1]));
      })
    );
    const site = `http://127.0.0.1:${port}`;
    const visit = (origin: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/xiaoan/dsh`, ['livecode.agent.v1'], {origin});
      const frames: Record<string, any>[] = [];
      ws.on('message', data => frames.push(JSON.parse(String(data))));
      ws.on('error', () => undefined);
      cleanup.push(() => ws.close());
      const closed = new Promise<number>(resolve => ws.on('close', c => resolve(c)));
      return {ws, frames, closed};
    };

    const visitor = visit(site);
    await vi.waitFor(() => expect(visitor.frames.some(f => f.type === 'agent.hello')).toBe(true), {timeout: 3000});
    expect(JSON.stringify(visitor.frames)).not.toContain(readFileSync(env.DSH_LINK_TOKEN_FILE, 'utf8').slice(10, 30));
    visitor.ws.send(JSON.stringify({type: 'agent.ready'}));
    visitor.ws.send(JSON.stringify({type: 'session.attach', session_id: 's-1', mode: 'delegation'}));
    await vi.waitFor(() => expect(visitor.frames.some(f => f.type === 'session.memories')).toBe(true), {timeout: 3000});
    expect(context.link.attached).toBe(true);

    expect(await visit(site).closed).toBe(4409); // one visitor at a time
    const foreign = visit('https://evil.example');
    expect(await new Promise(resolve => foreign.ws.on('unexpected-response', (_q, res) => resolve(res.statusCode)))).toBe(403);

    visitor.ws.close();
    await vi.waitFor(() => expect(context.link.attached).toBe(false), {timeout: 3000});
  });
});

describe('the proxy with AmphionLive accounts (XIAOAN_ACCOUNT_SOURCES)', () => {
  it("takes an account's own access token, runs full duplex on it, and keeps others out", async () => {
    const {createServer} = await import('node:http');
    const seen: string[] = [];
    let down = false;
    const token = (who: string) => `lcv1.${who}.sig`;
    const users: Record<string, object> = {
      [token('feishu')]: {id: 'f_1', source: 'feishu', status: 'active'},
      [token('invited')]: {id: 'i_1', source: 'invite', status: 'active'},
      [token('off')]: {id: 'f_2', source: 'feishu', status: 'disabled'},
    };
    const gateway = createServer((req, res) => {
      const given = (req.headers.authorization ?? '').replace('Bearer ', '');
      seen.push(`${req.url} ${given}`);
      const answer = down ? {status: 502} : req.url === '/auth/me'
        ? users[given] ? {status: 200, body: {ok: true, user: users[given]}} : {status: 401}
        : {status: 200, body: {ok: true, ticket: `lct_for_${given}`}};
      res.writeHead(answer.status, {'content-type': 'application/json'}).end(JSON.stringify('body' in answer ? answer.body : {}));
    }).listen(0, '127.0.0.1');
    cleanup.push(() => gateway.close());
    await new Promise(resolve => gateway.once('listening', resolve));
    const base = `http://127.0.0.1:${(gateway.address() as {port: number}).port}`;
    const start = async (sources: string, extra: Record<string, string> = {}) => {
      const child = spawn(process.execPath, [join(__dirname, '../packages/server/proxy.mjs'), '--port', '0'], {
        env: {...process.env, XIAOAN_ACCESS_CODES: 'a'.repeat(32), XIAOAN_CODE_ONLY: '1', LIVECODE_API_KEYS: 'lck_code', LIVECODE_GATEWAY: base, XIAOAN_ACCOUNT_SOURCES: sources, XIAOAN_VOICE_RELAY: '0', ...extra}, stdio: ['ignore', 'pipe', 'pipe']});
      cleanup.push(() => child.kill());
      const port = await new Promise<number>(resolve => child.stdout.on('data', c => { const m = /127\.0\.0\.1:(\d+)/.exec(String(c)); if (m) resolve(Number(m[1])); }));
      return (path: string, bearer: string, origin = EXTENSION) => fetch(`http://127.0.0.1:${port}/xiaoan/${path}`, {method: 'POST', headers: {origin, authorization: `Bearer ${bearer}`}});
    };
    const ask = await start('feishu');
    expect(await (await ask('voice-ticket', token('feishu'))).json()).toEqual({ticket: `lct_for_${token('feishu')}`, gateway: base});
    expect((await ask('ticket', token('feishu'))).status).toBe(200);
    // One check per minute, not one per request.
    expect(seen.filter(line => line.startsWith('/auth/me'))).toHaveLength(1);
    expect((await ask('ticket', token('invited'))).status).toBe(401);
    expect((await ask('ticket', token('off'))).status).toBe(401);
    expect((await ask('ticket', token('unknown'))).status).toBe(401);
    expect((await ask('ticket', token('feishu'), 'https://evil.example')).status).toBe(401);
    // Long-lived keys are not for here: not even shown to the gateway.
    expect((await ask('ticket', 'lck_longlived')).status).toBe(401);
    expect(seen.some(line => line.includes('lck_longlived'))).toBe(false);
    // A code still runs on its own account.
    expect(await (await ask('voice-ticket', 'a'.repeat(32))).json()).toEqual({ticket: 'lct_for_lck_code', gateway: base});
    down = true;
    // The gateway cannot be asked: that is not a login that ended.
    expect((await ask('ticket', token('later'))).status).toBe(503);
    down = false;
    users[token('second')] = {id: 'f_3', source: 'feishu', status: 'active'};
    const few = await start('feishu', {XIAOAN_MAX_DUPLEX: '1'});
    const codes = [];
    for (const who of ['feishu', 'feishu', 'second']) codes.push((await few('voice-ticket', token(who))).status);
    // The same conversation may ask again; another one has no seat and goes on in stages.
    expect(codes).toEqual([200, 200, 503]);
    expect((await few('ticket', token('second'))).status).toBe(200);
    const closed = await start('');
    const before = seen.length;
    expect((await closed('ticket', token('feishu'))).status).toBe(401);
    expect(seen).toHaveLength(before);
  });
});

describe('the plan with an account', async () => {
  const {ACCOUNT_CODE, DISTRIBUTION, planVoice} = await import('@littlea/kit');
  it('is the service, with the account in place of a code', () => {
    const plan = planVoice(true, {base: 'https://x.example/xiaoan', code: ACCOUNT_CODE});
    expect(plan).toMatchObject({duplex: true, slots: {recognizer: {config: {ticketUrl: 'https://x.example/xiaoan/voice-ticket', accessCode: ACCOUNT_CODE}}, executor: {id: 'site-dsh'}}});
    expect(planVoice(true, undefined).missing).toContain(DISTRIBUTION.gateway && !DISTRIBUTION.fourhzDsh && !DISTRIBUTION.duplexOnly ? '账号登录' : '自建模型服务地址');
  });
});
