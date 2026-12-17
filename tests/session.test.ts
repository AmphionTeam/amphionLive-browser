import {describe, expect, it, vi} from 'vitest';
import {DISTRIBUTION} from '@littlea/kit';
import {SessionCore, echoes, isCancel, isDismissal, type Executor, type ExecutorEvent, type PageBridge, type Recognizer, type RecognizerEvent, type Speaker, type Understander} from '@littlea/kit';
import type {BrowserRequest, BrowserResult, DelegateKind} from '@littlea/protocol';

class FakeRecognizer implements Recognizer {
  listeners = new Set<(e: RecognizerEvent) => void>();
  muted = false;
  async start() {}
  stop() {}
  setMuted(m: boolean) { this.muted = m; }
  on(l: (e: RecognizerEvent) => void) { this.listeners.add(l); return () => this.listeners.delete(l); }
  hear(e: RecognizerEvent) { for (const l of this.listeners) l(e); }
}

class FakeSpeaker implements Speaker {
  spoken: string[] = [];
  stops = 0;
  pending: (() => void) | undefined;
  hold = false;
  speak(text: string, signal: AbortSignal) {
    this.spoken.push(text);
    if (!this.hold) return Promise.resolve();
    return new Promise<void>(resolve => {
      this.pending = resolve;
      signal.addEventListener('abort', () => resolve());
    });
  }
  stop() { this.stops += 1; this.pending?.(); }
}

class FakeExecutor implements Executor {
  listeners = new Set<(e: ExecutorEvent) => void>();
  delegated: [DelegateKind, string][] = [];
  answers: [string, boolean][] = [];
  results: BrowserResult[] = [];
  async connect() { this.emit({type: 'state', state: {state: 'online', name: '本机 DSH'}}); }
  async close() {}
  delegate(kind: DelegateKind, text: string) { this.delegated.push([kind, text]); }
  answerConfirm(id: string, approve: boolean) { this.answers.push([id, approve]); }
  sendBrowserResult(r: BrowserResult) { this.results.push(r); }
  describePage() {}
  on(l: (e: ExecutorEvent) => void) { this.listeners.add(l); return () => this.listeners.delete(l); }
  emit(e: ExecutorEvent) { for (const l of this.listeners) l(e); }
}

function page(overrides: Partial<PageBridge> = {}): PageBridge {
  return {
    inspect: async () => undefined,
    execute: async (r: BrowserRequest) => ({type: 'browser.result', call_id: r.call_id, ok: true, data: {done: true}}),
    describe: async () => ({origin: 'https://oa.example.com', title: '报销', url: 'https://oa.example.com/new', permitted: true}),
    ...overrides,
  };
}

const chain = {preset: '测试', recognizer: 'r', understander: 'u', speaker: 's'};
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function replying(text: string): Understander {
  return {
    async decide() {
      return {kind: 'reply', chunks: (async function* () { yield text; })()};
    },
  };
}

describe('SessionCore', () => {
  it('answers a question by streaming and speaking the reply', async () => {
    const recognizer = new FakeRecognizer();
    const speaker = new FakeSpeaker();
    const core = new SessionCore({recognizer, speaker, understander: replying('你好。我是 AmphionLive。'), page: page(), chain});
    await core.start();
    recognizer.hear({type: 'final', text: '你是谁'});
    await flush(); await flush();
    expect(speaker.spoken).toEqual(['你好。', '我是 AmphionLive。']);
    const view = core.view();
    expect(view.transcript.map(e => [e.role, e.text])).toEqual([['user', '你是谁'], ['assistant', '你好。我是 AmphionLive。']]);
    expect(view.phase).toBe('listening');
  });

  it('keeps the recognizer\'s reason when it cannot start, so the host can ask for the microphone', async () => {
    const recognizer = new FakeRecognizer();
    recognizer.start = async () => { throw Object.assign(new Error('麦克风没有授权'), {code: 'mic-denied'}); };
    const core = new SessionCore({recognizer, speaker: new FakeSpeaker(), understander: replying(''), page: page(), chain});
    await core.start();
    expect(core.view()).toMatchObject({phase: 'error', issue: {slot: 'recognizer', code: 'mic-denied', fatal: true}});
    recognizer.start = async () => { throw new Error('boom'); };
    await core.start();
    expect(core.view().issue?.code).toBe('other');
  });

  it('takes the executor\'s question away when it was answered elsewhere, and answers nothing from here', async () => {
    const recognizer = new FakeRecognizer();
    const executor = new FakeExecutor();
    const core = new SessionCore({recognizer, speaker: new FakeSpeaker(), understander: replying(''), executor, page: page(), chain});
    await core.start();
    executor.emit({type: 'confirm', confirmId: 'c-1', taskId: 't-1', summary: '将要执行：删除 build'});
    await flush();
    expect(core.view().confirm?.source).toBe('executor');
    executor.emit({type: 'confirm-cancel', confirmId: 'c-1', approved: true});
    await flush();
    expect(core.view().confirm).toBeUndefined();
    expect(executor.answers).toEqual([]);
    expect(core.view().transcript.at(-1)?.text).toBe('已在别处同意');
    await core.stop();
  });

  it('stays ended when it is ended while still connecting, and lets the next one begin at once', async () => {
    const recognizer = new FakeRecognizer();
    let connected!: () => void;
    let stops = 0;
    recognizer.start = () => new Promise<void>(resolve => (connected = resolve));
    recognizer.stop = () => void stops++;
    const core = new SessionCore({recognizer, speaker: new FakeSpeaker(), understander: replying(''), page: page(), chain});
    const phases: string[] = [];
    core.subscribe(v => phases.push(v.phase));
    const starting = core.start();
    await flush();
    expect(core.view().phase).toBe('starting');
    await core.stop();
    expect([core.active, core.view().phase]).toEqual([false, 'off']);
    connected();
    await starting;
    expect([core.active, core.view().phase, phases.at(-1)]).toEqual([false, 'off', 'off']);
    expect(phases).not.toContain('listening');
    expect(stops).toBe(2);
  });

  it('hands work to the executor verbatim and steers the running task with the next words', async () => {
    const recognizer = new FakeRecognizer();
    const executor = new FakeExecutor();
    const core = new SessionCore({
      recognizer, speaker: new FakeSpeaker(), executor, page: page(), chain,
      understander: {decide: async turn => ({kind: 'delegate', text: turn.text})},
    });
    await core.start();
    await flush();
    recognizer.hear({type: 'final', text: '帮我填一下报销单'});
    await flush(); await flush();
    expect(executor.delegated).toEqual([['task', '帮我填一下报销单']]);
    expect(core.view().phase).toBe('working');
    recognizer.hear({type: 'final', text: '日期是十七号到十九号'});
    await flush();
    expect(executor.delegated.at(-1)).toEqual(['task', '日期是十七号到十九号']);
    recognizer.hear({type: 'final', text: '好了，停一下'});
    await flush();
    expect(executor.delegated.at(-1)).toEqual(['cancel', '好了，停一下']);
    recognizer.hear({type: 'final', text: '停。'});
    await flush();
    expect(executor.delegated.at(-1)).toEqual(['cancel', '停。']);
  });

  it('gives added words again when DSH ended asking without acting on them, and only then', async () => {
    const recognizer = new FakeRecognizer();
    const executor = new FakeExecutor();
    const speaker = new FakeSpeaker();
    const core = new SessionCore({
      recognizer, speaker, executor, page: page(), chain,
      understander: {decide: async turn => ({kind: 'delegate', text: turn.text})},
    });
    await core.start();
    await flush();
    recognizer.hear({type: 'final', text: '帮我填这张报销单'});
    await flush(); await flush();
    executor.emit({type: 'task', update: {taskId: 't1', status: 'running', title: '', detail: '', steps: []}});
    recognizer.hear({type: 'final', text: '申请人王一鸣'});
    await flush();
    // It had begun its answer before the words came.
    executor.emit({type: 'tool', event: {kind: 'done', text: '表单是空的，请告诉我申请人和城市。'}});
    await flush();
    expect(executor.delegated.at(-1)?.[1]).toBe('申请人王一鸣');
    expect(executor.delegated.length).toBe(3);
    expect(speaker.spoken.join('')).not.toContain('请告诉我');
    expect(core.view().phase).toBe('working');
    // Acted on: its question is the user's to answer.
    executor.emit({type: 'task', update: {taskId: 't2', status: 'running', title: '', detail: '', steps: []}});
    recognizer.hear({type: 'final', text: '出差城市上海'});
    await flush();
    executor.emit({type: 'browser', request: {type: 'browser.request', call_id: 'c1', action: 'fill', args: {ref: 'e1', text: '上海'}} as BrowserRequest});
    await flush(); await flush();
    executor.emit({type: 'tool', event: {kind: 'done', text: '城市填好了。金额是多少？'}});
    await flush(); await flush();
    expect(executor.delegated.length).toBe(4);
    expect(speaker.spoken.join('')).toContain('金额是多少');
  });

  it('speaks a clipped result when no understander summarizes it', async () => {
    const recognizer = new FakeRecognizer();
    const speaker = new FakeSpeaker();
    const executor = new FakeExecutor();
    const core = new SessionCore({recognizer, speaker, executor, page: page(), chain,
      understander: {decide: async turn => ({kind: 'delegate', text: turn.text})}});
    await core.start();
    await flush();
    recognizer.hear({type: 'final', text: '读一下这页'});
    await flush(); await flush();
    executor.emit({type: 'tool', event: {kind: 'done', text: '## 结论\n这页讲储能。`code` https://x.example 不读。'}});
    await flush(); await flush();
    expect(speaker.spoken.at(-1)).toBe('结论 这页讲储能。code 不读。');
    expect(core.view().phase).toBe('listening');
  });

  it('stops speaking when the user talks over it, but not on its own echo', async () => {
    const recognizer = new FakeRecognizer();
    const speaker = new FakeSpeaker();
    speaker.hold = true;
    const core = new SessionCore({recognizer, speaker, understander: replying('今天上海晴，最高二十度。'), page: page(), chain});
    await core.start();
    recognizer.hear({type: 'final', text: '天气'});
    await flush(); await flush(); await flush();
    expect(core.view().phase).toBe('speaking');
    recognizer.hear({type: 'partial', text: '上海晴'});
    expect(speaker.stops).toBe(0);
    recognizer.hear({type: 'partial', text: '等一下'});
    expect(speaker.stops).toBe(1);
    expect(core.view().phase).toBe('listening');
  });

  it('says what is being done: heard, handed over, each step, and only while it is', async () => {
    let time = 1000;
    const recognizer = new FakeRecognizer(), executor = new FakeExecutor(), speaker = new FakeSpeaker();
    let finish!: (r: BrowserResult) => void;
    const core = new SessionCore({recognizer, speaker, executor, chain, now: () => time, understander: {async decide(t) { return {kind: 'delegate', text: t.text}; }},
      page: page({execute: () => new Promise(resolve => { finish = resolve; })})});
    await core.start();
    const act = () => core.view().activity;
    core.subscribe(() => undefined);
    expect(act()).toBeUndefined();
    recognizer.hear({type: 'final', text: '填报销单'});
    expect(act()).toMatchObject({stage: 'thinking', heard: '填报销单', since: 1000});
    await flush();
    expect(act()).toMatchObject({stage: 'handed', text: `已交给 ${DISTRIBUTION.dshApp}，等它开始`});
    const update = (steps: {kind: 'edit' | 'read'; text: string}[], status: 'running' | 'done' = 'running') =>
      executor.emit({type: 'task', update: {taskId: 't-1', status, title: '填报销单', detail: '', steps}});
    time = 5000;
    update([]);
    expect(act()).toMatchObject({stage: 'working', text: `${DISTRIBUTION.dshApp} 在想怎么做`, since: 1000, updatedAt: 5000});
    time = 9000;
    update([]);
    expect(act()!.updatedAt).toBe(5000);
    update([{kind: 'edit', text: '填写'}]);
    executor.emit({type: 'browser', request: {type: 'browser.request', session_id: 's', call_id: 'c', action: 'fill', args: {ref: 'e1', text: 'x'}} as BrowserRequest});
    await flush();
    expect(act()!.text).toBe('正在填写');
    finish({type: 'browser.result', call_id: 'c', ok: true, data: {target: '申请人'}} as BrowserResult);
    await flush();
    expect(act()!.text).toBe('已填写「申请人」，在想下一步');
    update([{kind: 'edit', text: '填写'}, {kind: 'read', text: '读取 a.txt'}]);
    expect(act()!.text).toBe('第 2 步：读取 a.txt');
    update([], 'done');
    expect(act()).toBeUndefined();
  });

  it('names each step by its own action, also while one waits for approval, fails or is refused', async () => {
    const recognizer = new FakeRecognizer(), executor = new FakeExecutor();
    let ok = true;
    const core = new SessionCore({recognizer, executor, speaker: new FakeSpeaker(), chain, understander: {async decide(t) { return {kind: 'delegate', text: t.text}; }},
      page: page({
        inspect: async r => r.action === 'click' ? {title: '要提交吗？', detail: '', target: '', approveLabel: '确认提交', denyLabel: '不提交'} : undefined,
        execute: async r => ({type: 'browser.result', call_id: r.call_id, ok, ...(ok ? {data: {target: '事由'}} : {error: {code: 'failed', message: 'x'}})}) as BrowserResult,
      })});
    await core.start();
    recognizer.hear({type: 'final', text: '填好并提交'});
    await flush();
    const texts: string[] = [];
    const step = async (action: string, text: string) => {
      texts.push(text);
      executor.emit({type: 'task', update: {taskId: 't-1', status: 'running', title: '', detail: '', steps: texts.map(x => ({kind: 'edit' as const, text: x}))}});
      executor.emit({type: 'browser', request: {type: 'browser.request', session_id: 's', call_id: `c${texts.length}`, action, args: {ref: 'e'}} as BrowserRequest});
      await flush();
    };
    const shown = () => core.view().task!.steps.map(x => x.text);
    await step('snapshot', '查看页面');
    await step('fill', '填写');
    ok = false;
    await step('fill', '填写');
    ok = true;
    await step('click', '点击');
    expect(shown()).toEqual(['查看页面', '填写「事由」', '填写（没成功）', '点击']);
    expect(core.view().phase).toBe('confirm');
    core.answerConfirm(false);
    await flush();
    expect(shown().at(-1)).toBe('点击（你没有同意）');
    expect(core.view().activity!.text).toBe('点击（你没有同意），在想下一步');
  });

  it('ends the task and says so when the executor drops, instead of staying busy', async () => {
    const recognizer = new FakeRecognizer(), executor = new FakeExecutor(), speaker = new FakeSpeaker();
    const core = new SessionCore({recognizer, speaker, executor, chain, page: page(), understander: {async decide(t) { return {kind: 'delegate', text: t.text}; }}});
    await core.start();
    recognizer.hear({type: 'final', text: '填报销单'});
    await flush();
    executor.emit({type: 'state', state: {state: 'offline', reason: '断开了', retryInMs: 1000}});
    await flush();
    expect(core.view().task?.status).toBe('stopped');
    expect(core.view().activity).toBeUndefined();
    expect(speaker.spoken.at(-1)).toContain('再跟我说一次');
    // Named as this build names it (the company's never says DSH).
    expect(speaker.spoken.at(-1)).toContain(DISTRIBUTION.dshApp);
  });

  it('stops while still deciding, without handing anything over', async () => {
    const recognizer = new FakeRecognizer(), executor = new FakeExecutor();
    let decided!: () => void;
    const core = new SessionCore({recognizer, speaker: new FakeSpeaker(), executor, chain, page: page(),
      understander: {decide: t => new Promise(resolve => { decided = () => resolve({kind: 'delegate', text: t.text}); })}});
    await core.start();
    recognizer.hear({type: 'final', text: '填报销单'});
    await flush();
    core.cancelTask();
    decided();
    await flush();
    expect(executor.delegated).toEqual([]);
    expect(core.view().activity).toBeUndefined();
  });

  it('handles a correction or refusal before sending and sends only after confirmation', async () => {
    const recognizer = new FakeRecognizer();
    const executor = new FakeExecutor();
    const execute = vi.fn(async (request: BrowserRequest) => ({type: 'browser.result' as const, call_id: request.call_id, ok: true as const, data: {}}));
    const core = new SessionCore({browserConversation: true, recognizer, speaker: new FakeSpeaker(), executor, chain, understander: replying('好'),
      page: page({
        inspect: async () => ({title: '发送邮件？', detail: '', target: '发送', approveLabel: '确认发送', denyLabel: '不发送'}),
        execute,
      })});
    await core.start();
    await flush();
    for (const text of ['把时间改成周四', '先别发', '确认发送']) {
      core.submitText('请发送邮件');
      await flush();
      executor.emit({type: 'browser', request: {type: 'browser.request', call_id: text, action: 'click', args: {ref: 'send'}}});
      await flush();
      expect(core.view().confirm?.approveLabel).toBe('确认发送');
      if (text === '确认发送') {
        const id = core.view().confirm?.id;
        recognizer.hear({type: 'final', text: '确认发颂'});
        await flush();
        expect(core.view().confirm?.id).toBe(id);
        expect(execute).not.toHaveBeenCalled();
      }
      core.submitText(text);
      await flush();
      expect(execute).toHaveBeenCalledTimes(text === '确认发送' ? 1 : 0);
    }
    executor.emit({type: 'browser', request: {type: 'browser.request', call_id: 'again', action: 'click', args: {ref: 'send'}}});
    await flush();
    expect(core.view().confirm).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(1);
    await core.stop();
  });

  it('asks before a sensitive page action and reports a refusal to the executor', async () => {
    const recognizer = new FakeRecognizer();
    const executor = new FakeExecutor();
    const execute = vi.fn();
    const core = new SessionCore({recognizer, speaker: new FakeSpeaker(), executor, chain,
      understander: replying('好'),
      page: page({
        inspect: async () => ({title: '要提交「差旅报销」吗？', detail: '可能无法撤回。', target: '将点击：「提交」', approveLabel: '确认提交', denyLabel: '不提交'}),
        execute,
      })});
    await core.start();
    await flush();
    executor.emit({type: 'browser', request: {type: 'browser.request', call_id: 'b-1', action: 'click', args: {ref: 's1e9'}}});
    await flush();
    expect(core.view().phase).toBe('confirm');
    expect(core.view().confirm?.approveLabel).toBe('确认提交');
    recognizer.hear({type: 'final', text: '嗯'});
    await flush();
    expect(core.view().phase).toBe('confirm');
    recognizer.hear({type: 'final', text: '不要'});
    await flush(); await flush();
    expect(execute).not.toHaveBeenCalled();
    expect(executor.results[0]).toMatchObject({ok: false, error: {code: 'denied'}});
  });

  it('does not ask again what the user just said no to, asks once they say more, and drops a task\'s question when the task ends', async () => {
    const recognizer = new FakeRecognizer();
    const executor = new FakeExecutor();
    const execute = vi.fn(async (r: BrowserRequest) => ({type: 'browser.result', call_id: r.call_id, ok: true, data: {}}) as BrowserResult);
    // Full duplex: the model's own voice, so what the user says is never taken for an echo of it.
    const core = new SessionCore({recognizer, speaker: Object.assign(new FakeSpeaker(), {silent: true}), executor, chain,
      understander: replying('好'),
      page: page({
        inspect: async () => ({title: '要提交「差旅报销单」吗？', detail: '', target: '将点击：「提交」', approveLabel: '确认提交', denyLabel: '不提交'}),
        execute,
      })});
    await core.start();
    await flush();
    const click = (id: string) => executor.emit({type: 'browser', request: {type: 'browser.request', call_id: id, action: 'click', args: {ref: 'submit'}}});
    executor.emit({type: 'task', update: {taskId: 't-1', status: 'running', title: '填表', detail: '', steps: []}});
    click('b-1');
    await flush();
    expect(core.view().phase).toBe('confirm');
    recognizer.hear({type: 'final', text: '不提交'});
    await flush(); await flush();
    // Asked again right away (the executor, or the model that heard 「提交」): no, without a second card.
    click('b-2');
    await flush(); await flush();
    expect(core.view().confirm).toBeUndefined();
    expect(executor.results.map(r => r.call_id + (r.ok ? ':ok' : ':' + r.error.code))).toEqual(['b-1:denied', 'b-2:denied']);
    // Said again: asked again.
    recognizer.hear({type: 'final', text: '提交吧'});
    await flush(); await flush();
    click('b-3');
    await flush();
    expect(core.view().phase).toBe('confirm');
    // The task ends while its question waits: the question goes with it.
    executor.emit({type: 'tool', event: {kind: 'done', text: '填好了，没有提交。'}});
    await flush(); await flush();
    expect(core.view().confirm).toBeUndefined();
    expect(execute).not.toHaveBeenCalledWith(expect.objectContaining({action: 'click'}));
  });

  it('takes a no to something else as no reason to refuse a submit asked for later', async () => {
    const recognizer = new FakeRecognizer();
    const executor = new FakeExecutor();
    const core = new SessionCore({recognizer, speaker: Object.assign(new FakeSpeaker(), {silent: true}), executor, chain,
      understander: replying('好'),
      page: page({inspect: async () => ({title: '要提交「差旅报销单」吗？', detail: '', target: '将点击：「提交」', approveLabel: '确认提交', denyLabel: '不提交'})})});
    await core.start();
    await flush();
    // 「要不要顺便填交通费？」 「不用」, and then the submit the user did ask for: asked, not refused.
    recognizer.hear({type: 'final', text: '不用'});
    await flush(); await flush();
    executor.emit({type: 'browser', request: {type: 'browser.request', call_id: 'b-1', action: 'click', args: {ref: 'submit'}}});
    await flush();
    expect(core.view().phase).toBe('confirm');
  });

  it('takes other words while a confirmation waits as something new: what waited is not done, the words go on', async () => {
    const recognizer = new FakeRecognizer();
    const executor = new FakeExecutor();
    const execute = vi.fn();
    const core = new SessionCore({recognizer, speaker: new FakeSpeaker(), executor, chain,
      understander: {decide: async turn => ({kind: 'delegate', text: turn.text})},
      page: page({
        inspect: async () => ({title: '要提交「差旅报销单」吗？', detail: '', target: '将点击：「提交」', approveLabel: '确认提交', denyLabel: '不提交'}),
        execute,
      })});
    await core.start();
    await flush();
    executor.emit({type: 'browser', request: {type: 'browser.request', call_id: 'b-1', action: 'click', args: {ref: 'submit'}}});
    await flush();
    expect(core.view().phase).toBe('confirm');
    recognizer.hear({type: 'final', text: '等一下，住宿费改成两千四百元'});
    await flush(); await flush();
    expect(execute).not.toHaveBeenCalled();
    expect(executor.results[0]).toMatchObject({call_id: 'b-1', ok: false, error: {code: 'denied'}});
    expect(core.view().confirm).toBeUndefined();
    expect(core.view().transcript.some(e => e.text === '未执行（你有新的要求）')).toBe(true);
    expect(executor.delegated.map(d => d[1])).toEqual([expect.stringContaining('住宿费改成两千四百元')]);
  });

  it('executes after approval and treats silence as a refusal', async () => {
    vi.useFakeTimers();
    try {
      const recognizer = new FakeRecognizer();
      const executor = new FakeExecutor();
      const core = new SessionCore({recognizer, speaker: new FakeSpeaker(), executor, chain, confirmTimeoutMs: 1000,
        understander: replying('好'),
        page: page({inspect: async () => ({title: '要提交吗？', detail: '', target: '', approveLabel: '确认', denyLabel: '不要'})})});
      await core.start();
      executor.emit({type: 'browser', request: {type: 'browser.request', call_id: 'b-1', action: 'click', args: {ref: 'a'}}});
      await vi.advanceTimersByTimeAsync(0);
      core.answerConfirm(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(executor.results[0]).toMatchObject({call_id: 'b-1', ok: true});
      executor.emit({type: 'browser', request: {type: 'browser.request', call_id: 'b-2', action: 'click', args: {ref: 'a'}}});
      await vi.advanceTimersByTimeAsync(1500);
      expect(executor.results[1]).toMatchObject({call_id: 'b-2', ok: false, error: {code: 'denied'}});
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes a yes or no in English too, whatever the case and punctuation', async () => {
    const answer = async (said: string) => {
      const recognizer = new FakeRecognizer();
      const executor = new FakeExecutor();
      const execute = vi.fn(async (r: BrowserRequest) => ({type: 'browser.result', call_id: r.call_id, ok: true, data: {}}) as BrowserResult);
      // Silent: the question it says holds the very words, and would be taken for its own echo.
      const speaker = Object.assign(new FakeSpeaker(), {silent: true});
      const core = new SessionCore({recognizer, speaker, executor, chain,
        understander: {decide: async turn => ({kind: 'delegate', text: turn.text})},
        page: page({inspect: async () => ({title: 'Submit?', detail: '', target: '', approveLabel: 'confirm', denyLabel: "don't submit"}), execute})});
      await core.start();
      await flush();
      executor.emit({type: 'browser', request: {type: 'browser.request', call_id: 'b-1', action: 'click', args: {ref: 'submit'}}});
      await flush();
      expect(core.view().phase).toBe('confirm');
      recognizer.hear({type: 'final', text: said});
      await flush(); await flush();
      expect(core.view().confirm).toBeUndefined();
      // An answer, not new words for the executor.
      expect(executor.delegated).toEqual([]);
      return executor.results[0]!.ok;
    };
    for (const said of ['Confirm.', 'Sure!', 'Go ahead', 'OK', 'Yes, please', 'Submit', 'Allow']) expect(await answer(said), said).toBe(true);
    for (const said of ["Don't submit.", 'Do not submit', 'No.', "Don't", 'Cancel', 'Nope']) expect(await answer(said), said).toBe(false);
  });

  it('takes 「不提交」 said right after the question, though the question holds it, but never its echoed yes', async () => {
    const setup = async () => {
      const recognizer = new FakeRecognizer(), executor = new FakeExecutor(), speaker = new FakeSpeaker();
      const core = new SessionCore({recognizer, speaker, executor, chain,
        understander: {decide: async turn => ({kind: 'delegate', text: turn.text})},
        page: page({inspect: async () => ({title: '提交报销单。', detail: '', target: '提交', approveLabel: '确认提交', denyLabel: '不提交'})})});
      await core.start();
      await flush();
      executor.emit({type: 'browser', request: {type: 'browser.request', call_id: 'b-1', action: 'click', args: {ref: 'submit'}}});
      await flush(); await flush();
      expect(core.view().phase).toBe('confirm');
      expect(speaker.spoken.at(-1)).toContain('不提交');
      return {recognizer, executor, core};
    };
    const no = await setup();
    no.recognizer.hear({type: 'final', text: '不提交。'});
    await flush(); await flush();
    expect(no.executor.results[0]).toMatchObject({call_id: 'b-1', ok: false});
    const yes = await setup();
    yes.recognizer.hear({type: 'final', text: '确认提交'});
    await flush(); await flush();
    expect(yes.executor.results).toEqual([]);
    expect(yes.core.view().phase).toBe('confirm');
  });

  it('says there is no executor instead of pretending', async () => {
    const recognizer = new FakeRecognizer();
    const speaker = new FakeSpeaker();
    const core = new SessionCore({recognizer, speaker, page: page(), chain,
      understander: {decide: async turn => ({kind: 'delegate', text: turn.text})}});
    await core.start();
    recognizer.hear({type: 'final', text: '点一下提交'});
    await flush(); await flush();
    expect(speaker.spoken[0]).toContain('没有连接执行端');
  });

  it('ignores its own speech heard back, even garbled and just after it stopped', async () => {
    const recognizer = new FakeRecognizer();
    const speaker = new FakeSpeaker();
    const understander = {decide: vi.fn(async () => ({kind: 'reply' as const, chunks: (async function* () { yield '要提交「差旅报销」吗？'; })()}))};
    const core = new SessionCore({recognizer, speaker, understander, page: page(), chain});
    await core.start();
    recognizer.hear({type: 'final', text: '提交吧'});
    await flush(); await flush(); await flush();
    expect(core.view().phase).toBe('listening');
    recognizer.hear({type: 'final', text: '要提交差与报销吗'});
    await flush();
    expect(understander.decide).toHaveBeenCalledTimes(1);
    expect(core.view().transcript.filter(e => e.role === 'user').map(e => e.text)).toEqual(['提交吧']);
    expect(echoes('要提交差与报销吗', '要提交差旅报销吗')).toBe(true);
    expect(echoes('要', '要提交差旅报销吗')).toBe(true);
    expect(echoes('帮我改一下金额', '要提交差旅报销吗')).toBe(false);
  });

  it('names page steps by the element the browser acted on', async () => {
    const recognizer = new FakeRecognizer();
    const executor = new FakeExecutor();
    const core = new SessionCore({recognizer, speaker: new FakeSpeaker(), executor, chain,
      understander: {decide: async turn => ({kind: 'delegate', text: turn.text})},
      page: page({execute: async r => ({type: 'browser.result', call_id: r.call_id, ok: true, data: r.action === 'fill' ? {filled: true, target: '出差城市'} : {}})})});
    await core.start();
    await flush();
    recognizer.hear({type: 'final', text: '填表'});
    await flush(); await flush();
    executor.emit({type: 'browser', request: {type: 'browser.request', call_id: 'b-1', action: 'snapshot', args: {}}});
    executor.emit({type: 'browser', request: {type: 'browser.request', call_id: 'b-2', action: 'fill', args: {ref: 'a', text: '上海'}}});
    await flush(); await flush();
    executor.emit({type: 'task', update: {taskId: 't-1', status: 'running', title: '填表', detail: '', steps: [
      {kind: 'read', text: '查看页面'}, {kind: 'edit', text: '填写'}, {kind: 'run', text: '运行命令'}]}});
    expect(core.view().task?.steps.map(s => s.text)).toEqual(['查看页面', '填写「出差城市」', '运行命令']);
  });

  it('ends the conversation on 「退下」 once it has said goodbye: there is no wake word', async () => {
    const recognizer = new FakeRecognizer();
    const speaker = new FakeSpeaker();
    const executor = new FakeExecutor();
    const decided: string[] = [];
    const core = new SessionCore({recognizer, speaker, executor, page: page(), chain,
      understander: {decide: async turn => { decided.push(turn.text); return {kind: 'delegate', text: turn.text}; }}});
    await core.start();
    await flush();
    recognizer.hear({type: 'final', text: '帮我填一下报销单'});
    await flush(); await flush();
    recognizer.hear({type: 'final', text: '你先退下吧。'});
    await flush(); await flush(); await flush();
    expect(executor.delegated.at(-1)).toEqual(['cancel', 'cancel']);
    expect(speaker.spoken.at(-1)).toBe('好的，有事再点我。');
    expect(core.active).toBe(false);
    expect(core.onStandby).toBe(false);
    // Heard after it ended: nothing.
    recognizer.hear({type: 'final', text: '把金额改成三千'});
    await flush(); await flush();
    expect(decided).toEqual(['帮我填一下报销单']);
    // A click starts it again.
    await core.start();
    await flush();
    expect(core.active).toBe(true);
  });

  it('ends on 「休息吧」 typed too', async () => {
    const recognizer = new FakeRecognizer();
    const core = new SessionCore({recognizer, speaker: new FakeSpeaker(), understander: replying('好。'), page: page(), chain});
    await core.start();
    core.submitText('休息吧');
    await flush(); await flush(); await flush();
    expect(core.active).toBe(false);
    expect(core.onStandby).toBe(false);
  });

  it('takes 「停一下」 and the like, as the whole utterance, as stopping the task', () => {
    const strip = (t: string) => t.replace(/[\s。．.,，、！!？?；;：:~～…"'“”‘’「」]/g, '').toLowerCase();
    for (const said of ['停', '停一下', '好了，停一下', '好了, 听一下', '先停下吧', '小安，停下来', 'AmphionLive，停下来', '安菲翁，停一下', '算了', '算了吧', '不用了', '别做了', '先别填了', '不做了', '取消', '暂停一下', 'Stop', 'cancel'])
      expect(isCancel(strip(said)), said).toBe(true);
    for (const said of ['等一下，住宿费改成两千四百元', '停车场在哪里', '帮我把停止按钮点了', '听一下这首歌', '好', '小安', '别忘了提交'])
      expect(isCancel(strip(said)), said).toBe(false);
  });

  it('takes only whole dismissals, not sentences that mention them', () => {
    for (const word of ['退下', '小安退下吧', 'amphionlive你先退下', '你先退下', '休息一下吧', '没事了']) expect(isDismissal(word)).toBe(true);
    for (const word of ['帮我把退下按钮点了', '休息日是哪天', '小安']) expect(isDismissal(word)).toBe(false);
    // As strip() leaves English: lower case, no spaces.
    for (const word of ['standby', 'xiaoangotosleep']) expect(isDismissal(word)).toBe(true);
    for (const word of ['xiaoan', 'whatisstandbytime']) expect(isDismissal(word)).toBe(false);
  });
});
describe('a site the user has not allowed', () => {
  const request = (id: string, action = 'snapshot') => ({type: 'browser.request', call_id: id, action, args: {}}) as BrowserRequest;
  async function working(state: 'allowed' | 'ask' | 'denied') {
    const executor = new FakeExecutor(), recognizer = new FakeRecognizer(), speaker = new FakeSpeaker();
    const allowed: [string, boolean][] = [], executed: string[] = [];
    let now = state;
    const core = new SessionCore({recognizer, speaker, executor, chain, understander: {decide: async turn => ({kind: 'delegate', text: turn.text})},
      page: page({
        access: async () => ({origin: 'https://mail.example.com', state: now}),
        allow: (origin, yes) => { allowed.push([origin, yes]); now = yes ? 'allowed' : 'denied'; },
        execute: async r => { executed.push(r.call_id); return {type: 'browser.result', call_id: r.call_id, ok: true, data: {}}; },
      })});
    await core.start(); await flush();
    recognizer.hear({type: 'final', text: '看看这页'});
    await flush(); await flush();
    return {core, executor, recognizer, speaker, allowed, executed};
  }

  it('is asked about once, also when requests come together', async () => {
    const t = await working('ask');
    t.executor.emit({type: 'browser', request: request('1')});
    t.executor.emit({type: 'browser', request: request('2', 'read')});
    await flush(); await flush();
    expect(t.core.view().confirm).toMatchObject({title: '要让我查看和操作 mail.example.com 这个网页吗？', approveLabel: '允许'});
    expect(t.core.busy).toBe(true);
    expect(t.executed).toEqual([]);
    t.recognizer.hear({type: 'final', text: '可以'});
    await flush(); await flush(); await flush();
    expect(t.allowed).toEqual([['https://mail.example.com', true]]);
    expect(t.executed.sort()).toEqual(['1', '2']);
  });

  it('is left alone when they say no, without asking again', async () => {
    const t = await working('ask');
    t.executor.emit({type: 'browser', request: request('1')});
    await flush(); await flush();
    // What AmphionLive itself just said is not an answer.
    t.recognizer.hear({type: 'final', text: '允许'});
    expect(t.core.view().confirm).toBeDefined();
    t.recognizer.hear({type: 'final', text: '不行'});
    await flush(); await flush();
    t.executor.emit({type: 'browser', request: request('2')});
    await flush(); await flush();
    expect(t.core.view().confirm).toBeUndefined();
    expect(t.executed).toEqual([]);
    expect(t.executor.results.map(r => !r.ok && r.error.code)).toEqual(['denied', 'denied']);
  });

  it('a late answer does not answer the next question', async () => {
    const t = await working('ask');
    t.executor.emit({type: 'browser', request: request('1')});
    await flush(); await flush();
    const id = t.core.view().confirm!.id;
    t.core.answerConfirm(true, 'c-99');
    expect(t.core.view().confirm?.id).toBe(id);
    t.core.answerConfirm(true, id);
    expect(t.core.view().confirm).toBeUndefined();
  });
});

it('tells the executor when the page is another than the one it last worked on', async () => {
  const executor = new FakeExecutor(), recognizer = new FakeRecognizer();
  let url = 'https://a.example.com/one';
  const core = new SessionCore({recognizer, speaker: new FakeSpeaker(), executor, chain, understander: {decide: async turn => ({kind: 'delegate', text: turn.text})},
    page: page({describe: async () => ({origin: new URL(url).origin, title: '', url, permitted: true})})});
  await core.start(); await flush();
  const ask = async (text: string) => {
    recognizer.hear({type: 'final', text});
    await flush(); await flush();
    executor.emit({type: 'task', update: {taskId: text, status: 'running', title: text, detail: '', steps: []}});
    // In this order, as DSH sends them.
    executor.emit({type: 'task', update: {taskId: text, status: 'done', title: text, detail: '', steps: []}});
    executor.emit({type: 'tool', event: {kind: 'done', text: '好了。'}});
    await flush(); await flush();
  };
  await ask('读一下这页');
  await ask('再读一遍');
  url = 'https://b.example.com/two';
  await core.describePage();
  await ask('这页讲了什么');
  await ask('还有呢');
  expect(executor.delegated.map(([, text]) => text.includes('b.example.com'))).toEqual([false, false, true, false]);
  expect(executor.delegated[2]![1].startsWith('这页讲了什么\n')).toBe(true);
});

describe("the model's own page steps", () => {
  it('keeps explicit site queries on the same origin for extension conversations only', async () => {
    for (const browserConversation of [true, false]) {
      const executor = new FakeExecutor();
      const core = new SessionCore({browserConversation, executor, recognizer: new FakeRecognizer(),
        speaker: new FakeSpeaker(), understander: replying('好'), chain,
        page: page({describe: async () => ({origin: 'https://shop.example', url: 'https://shop.example/', title: '', permitted: true})})});
      await core.start();
      for (const [words, url, allowed] of [
        ['在这个网站搜索蓝莓', 'https://www.bing.com/search?q=blueberry', false],
        ['Search this site for fruit', 'https://other.example/', false],
        ['在本站搜苹果', 'https://shop.example/search?q=apple', true],
        ['帮我上网搜一下天气', 'https://www.bing.com/search?q=weather', true],
      ] as const) {
        core.submitText(words);
        await flush();
        executor.emit({type: 'browser', request: {type: 'browser.request', call_id: words, action: 'navigate', args: {url}}});
        await flush();
        expect(executor.results.at(-1)?.ok).toBe(!browserConversation || allowed);
      }
      await core.stop();
    }
  });

  it('catch up with the tab in front first, and a task handed over does not', async () => {
    const was = DISTRIBUTION.modelPageTools;
    (DISTRIBUTION as {modelPageTools: boolean}).modelPageTools = true;
    try {
      let run: ((name: string, args: unknown) => Promise<string>) | undefined;
      const order: string[] = [];
      const understander: Understander = {
        ...replying(''),
        delegation: {enable() {}, on: () => () => {}, onReply: () => () => {}, report() {}, pageTools: r => { run = r; }},
      };
      const core = new SessionCore({recognizer: new FakeRecognizer(), speaker: new FakeSpeaker(), understander, chain,
        page: page({catchUp: async () => { order.push('catchUp'); }, access: async () => (order.push('access'), {origin: 'https://oa.example.com', state: 'allowed'})})});
      await core.start();
      await run!('read_page', {});
      expect(order.slice(0, 2)).toEqual(['catchUp', 'access']);
      await core.stop();
    } finally {
      (DISTRIBUTION as {modelPageTools: boolean}).modelPageTools = was;
    }
  });
});
