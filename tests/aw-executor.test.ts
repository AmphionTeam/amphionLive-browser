/**
 * AmphionLive's tasks as Amphion Work conversations (packages/dsh-plugin/src/aw-executor.ts), against a fake
 * of Amphion Work's task service (amphion-work docs/xiaoan-tasks.md).
 */
import {describe, expect, it} from 'vitest';
import {AmphionWorkExecutor, CHOOSE_THERE, TASKS_SYMBOL, amphionWorkTasks, type AmphionWorkTasks, type TaskEvent} from '../packages/dsh-plugin/src/aw-executor.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function fakeTasks() {
  const calls: string[] = [];
  let push: ((event: TaskEvent) => void) | undefined;
  const queue: TaskEvent[] = [];
  const tasks: AmphionWorkTasks = {
    protocol: 1,
    available: () => ({ok: true, version: '0.6.29', protocol: 1}),
    async startTask({text, origin}) {
      calls.push(`start ${origin}: ${text}`);
      return {taskId: 'sess-1'};
    },
    async send(id, text) { calls.push(`send ${id}: ${text}`); },
    async cancel(id) { calls.push(`cancel ${id}`); },
    async confirm(id, confirmId, allow) { calls.push(`confirm ${id} ${confirmId} ${allow}`); },
    async openTask(id) { calls.push(`open ${id}`); },
    watch(id, signal) {
      calls.push(`watch ${id}`);
      return {
        async *[Symbol.asyncIterator]() {
          while (!signal.aborted) {
            const next = queue.shift() ?? (await new Promise<TaskEvent>(resolve => (push = resolve)));
            push = undefined;
            yield next;
          }
        },
      };
    },
  };
  const emit = (event: Partial<TaskEvent>) => {
    const full = {taskId: 'sess-1', title: 'AmphionLive：…', status: 'running', steps: [], ...event} as TaskEvent;
    if (push) push(full);
    else queue.push(full);
  };
  return {tasks, calls, emit};
}

function setUp() {
  const {tasks, calls, emit} = fakeTasks();
  const sent: Record<string, any>[] = [];
  const lent: string[] = [];
  let t = 0;
  const executor = new AmphionWorkExecutor(tasks, frame => sent.push(frame), {agentId: 'dsh-local', name: 'Mac · DSH', version: '1'}, async id => void lent.push(id), () => (t += 10_000));
  executor.receive({type: 'session.attach', session_id: 's1'});
  const say = (text: string, kind = 'task') => executor.receive({type: 'tool_call', name: 'delegate', arguments: {kind, text}});
  const of = (type: string) => sent.filter(f => f.type === type);
  const spoken = () => of('input.text').map(f => f.text);
  return {executor, calls, emit, sent, lent, say, of, spoken};
}

describe('Amphion Work tasks', () => {
  it('is used only when Amphion Work offers protocol 1', () => {
    const {tasks} = fakeTasks();
    expect(amphionWorkTasks({[TASKS_SYMBOL]: tasks})).toBe(tasks);
    expect(amphionWorkTasks({[TASKS_SYMBOL]: {...tasks, available: () => ({ok: true, version: '9', protocol: 2})}})).toBeUndefined();
    expect(amphionWorkTasks({[TASKS_SYMBOL]: {available: () => { throw new Error('x'); }}})).toBeUndefined();
    expect(amphionWorkTasks({})).toBeUndefined();
  });

  it('starts a conversation, lends it the page, shows its steps and says its result', async () => {
    const {calls, emit, lent, say, of, spoken} = setUp();
    say('下载文件夹最新的三个文件叫什么');
    await tick();
    expect(calls).toEqual(['start AmphionLive: 下载文件夹最新的三个文件叫什么', 'watch sess-1']);
    expect(lent).toEqual(['sess-1']);
    emit({steps: [{kind: 'run', text: '运行 ls -t ~/Downloads', at: 1}]});
    await tick();
    const card = of('task.update').at(-1)!;
    expect(card).toMatchObject({task_id: 'sess-1', status: 'running', open: true, steps: [{kind: 'run', text: '运行 ls -t ~/Downloads'}]});
    expect(spoken()).toContain('progress\n运行 ls -t ~/Downloads');
    emit({status: 'done', steps: [{kind: 'run', text: '运行 ls -t ~/Downloads', at: 1}], result: 'a.pdf、b.png、c.zip'});
    await tick();
    expect(of('task.update').at(-1)).toMatchObject({status: 'done', summary: 'a.pdf、b.png、c.zip', open: true});
    expect(spoken().at(-1)).toBe('result done\na.pdf、b.png、c.zip');
  });

  it('asks its confirmations here, and takes them away when answered in Amphion Work', async () => {
    const {executor, calls, emit, say, of} = setUp();
    say('在下载文件夹建一个 test-xiaoan.txt');
    await tick();
    emit({status: 'needs_confirm', confirm: {confirmId: 'evt/42#x', summary: '写入 test-xiaoan.txt', answerHere: true}});
    await tick();
    const ask = of('confirm.request')[0]!;
    expect(ask).toMatchObject({task_id: 'sess-1', summary: '将要执行：写入 test-xiaoan.txt'});
    expect(ask.confirm_id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/);
    executor.receive({type: 'confirm.response', confirm_id: ask.confirm_id, approve: true});
    await tick();
    expect(calls).toContain('confirm sess-1 evt/42#x true');
    // Another one, answered in Amphion Work's window.
    emit({status: 'needs_confirm', confirm: {confirmId: 'evt/43', summary: '删除 x', answerHere: true}});
    await tick();
    const second = of('confirm.request')[1]!;
    emit({status: 'running', confirmResolved: {confirmId: 'evt/43', by: 'elsewhere'}});
    await tick();
    expect(of('confirm.cancel').map(f => f.confirm_id)).toEqual([second.confirm_id]);
  });

  it('sends a choice it cannot make here to Amphion Work', async () => {
    const {emit, say, of, spoken} = setUp();
    say('整理一下桌面');
    await tick();
    emit({status: 'needs_confirm', confirm: {confirmId: 'q1', summary: '选一个文件夹', answerHere: false}});
    await tick();
    expect(of('confirm.request')).toEqual([]);
    expect(spoken()).toContain(`progress\n${CHOOSE_THERE}`);
    expect(of('task.update').at(-1)!.detail).toBe(CHOOSE_THERE);
  });

  it('continues the same conversation, stops, opens it, and says what went wrong in words', async () => {
    const {executor, calls, emit, say, spoken, of} = setUp();
    say('查一下天气');
    await tick();
    say('金额改成两千四'); // while it runs: more words
    await tick();
    say('停', 'cancel');
    executor.receive({type: 'task.open', session_id: 's1', task_id: 'sess-1'});
    await tick();
    expect(calls).toEqual(['start AmphionLive: 查一下天气', 'watch sess-1', 'send sess-1: 金额改成两千四', 'cancel sess-1', 'open sess-1']);
    emit({status: 'stopped'});
    await tick();
    expect(spoken().at(-1)).toBe('result stopped');
    // Done: the next words are a new turn there.
    say('再查一下明天的');
    await tick();
    expect(calls.at(-1)).toBe('send sess-1: 再查一下明天的');
    emit({status: 'failed', error: '模型暂时不可用'});
    await tick();
    expect(of('task.update').at(-1)).toMatchObject({status: 'failed', detail: '模型暂时不可用'});
    expect(spoken().at(-1)).toBe('result failed');
  });

  it('fails in words when Amphion Work cannot take the task', async () => {
    const {tasks} = fakeTasks();
    const sent: Record<string, any>[] = [];
    const executor = new AmphionWorkExecutor({...tasks, startTask: async () => { throw Object.assign(new Error('还没有可用的工作区'), {code: 'failed'}); }}, f => sent.push(f), {agentId: 'a', name: 'b', version: '1'});
    executor.receive({type: 'session.attach', session_id: 's1'});
    executor.receive({type: 'tool_call', name: 'delegate', arguments: {kind: 'task', text: '做点事'}});
    await tick();
    expect(sent.filter(f => f.type === 'task.update').at(-1)).toMatchObject({status: 'failed', detail: '还没有可用的工作区'});
    expect(sent.at(-1)).toMatchObject({type: 'input.text', text: 'result failed'});
  });

  it('puts words said while the conversation is being made into it', async () => {
    const {say, calls} = setUp();
    say('打开下载文件夹');
    say('按时间排');
    await tick();
    await tick();
    expect(calls.filter(c => c.startsWith('start'))).toHaveLength(1);
    expect(calls).toContain('send sess-1: 按时间排');
  });

  it('looks the task up when the watch falls silent, and says its result', async () => {
    const {tasks} = fakeTasks();
    let there: TaskEvent | null = null;
    const sent: Record<string, any>[] = [];
    const silent: AmphionWorkTasks = {
      ...tasks,
      // Says where the task was once, then nothing more.
      watch: (_id, signal) => ({
        async *[Symbol.asyncIterator]() {
          yield {taskId: 'sess-1', title: 'AmphionLive：…', status: 'running', steps: [{kind: 'run', text: '运行 ls', at: 1}]} as TaskEvent;
          await new Promise(resolve => signal.addEventListener('abort', resolve));
        },
      }),
      status: () => there,
    };
    let t = 0;
    const executor = new AmphionWorkExecutor(silent, f => sent.push(f), {agentId: 'a', name: 'b', version: '1'}, async () => undefined, () => t, 5);
    executor.receive({type: 'session.attach', session_id: 's1'});
    executor.receive({type: 'tool_call', name: 'delegate', arguments: {kind: 'task', text: '列一下目录'}});
    await tick();
    there = {taskId: 'sess-1', title: 'AmphionLive：…', status: 'running', steps: [{kind: 'run', text: '运行 ls', at: 1}]};
    t = 1000;
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(sent.filter(f => f.text?.startsWith('result'))).toEqual([]);
    there = {...there, status: 'done', result: '10 个子目录'};
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(sent.filter(f => f.type === 'input.text').at(-1)).toMatchObject({text: 'result done\n10 个子目录'});
    expect(sent.filter(f => f.text?.startsWith('result'))).toHaveLength(1);
    executor.dispose();
  });

  it('looks the task up when the watch ends by itself', async () => {
    const {tasks} = fakeTasks();
    const sent: Record<string, any>[] = [];
    const ending: AmphionWorkTasks = {
      ...tasks,
      watch: () => ({async *[Symbol.asyncIterator]() {}}),
      status: () => ({taskId: 'sess-1', title: 'AmphionLive：…', status: 'done', steps: [], result: '好了'}),
    };
    const executor = new AmphionWorkExecutor(ending, f => sent.push(f), {agentId: 'a', name: 'b', version: '1'});
    executor.receive({type: 'session.attach', session_id: 's1'});
    executor.receive({type: 'tool_call', name: 'delegate', arguments: {kind: 'task', text: '做点事'}});
    await tick();
    await tick();
    expect(sent.at(-1)).toMatchObject({type: 'input.text', text: 'result done\n好了'});
    executor.dispose();
  });
});
