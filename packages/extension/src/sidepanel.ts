/**
 * The side panel: the whole conversation, the task card, confirmations and what went wrong, with
 * typed input and the talk controls. Closing it never ends the conversation.
 */
import {SLOT_LABEL, activityTime, type Issue, type SessionView} from '@littlea/kit';
import {h, icon, time} from './shared/dom.js';
import {PORT_NAME, type Command, type ViewMessage, type WorkerMessage} from './shared/messages.js';
import {allowSite, loadSettings, originOf, saveSettings, siteAllowed, type Settings} from './shared/settings.js';
import {DISTRIBUTION} from '@littlea/kit';

const app = document.getElementById('app')!;
let port: chrome.runtime.Port | undefined;
let view: SessionView | undefined;
let bound: {tabId?: number; origin?: string; permitted?: boolean} = {};
let activeTab: chrome.tabs.Tab | undefined;
let sites: Pick<Settings, 'allSites' | 'allowedSites' | 'blockedSites'> = {allSites: DISTRIBUTION.allSites, allowedSites: [], blockedSites: []};
let draft = '';
let stickToBottom = true;

const toWorker = <T = unknown>(message: WorkerMessage) => chrome.runtime.sendMessage(message) as Promise<T>;

function send(command: Command): void {
  port?.postMessage(command);
}

async function connect(): Promise<void> {
  await toWorker({type: 'core.ensure'});
  const next = chrome.runtime.connect({name: PORT_NAME});
  port = next;
  next.onMessage.addListener((message: ViewMessage) => {
    if (message.type !== 'view') return;
    view = message.view;
    bound = {...(message.boundTabId !== undefined ? {tabId: message.boundTabId} : {}), ...(message.boundOrigin ? {origin: message.boundOrigin, permitted: message.boundPermitted === true} : {})};
    render();
  });
  next.onDisconnect.addListener(() => {
    port = undefined;
    setTimeout(() => void connect(), 1000);
  });
}

async function refreshTab(): Promise<void> {
  [activeTab] = await chrome.tabs.query({active: true, currentWindow: true});
  sites = await loadSettings();
  render();
}

const active = () => view !== undefined && view.phase !== 'off' && view.phase !== 'error';

function render(): void {
  const feedBefore = app.querySelector('.feed');
  if (feedBefore) stickToBottom = feedBefore.scrollHeight - feedBefore.scrollTop - feedBefore.clientHeight < 40;
  const origin = bound.origin ?? originOf(activeTab?.url);
  const host = origin ? new URL(origin).host : '这个页面不能操作';
  const permitted = origin !== undefined && ((origin === bound.origin && bound.permitted === true) || siteAllowed(sites, origin));
  const settingsButton = h('button', {class: 'icon-btn', 'aria-label': '设置', title: '设置', onclick: () => void toWorker({type: 'open.options'})}, icon('settings'));
  const head = h('div', {class: 'head'},
    h('div', {class: 'site'}, h('b', {}, host),
      h('span', {}, h('span', {class: `dot ${permitted ? 'ok' : ''}`}), permitted ? (active() ? '本次对话可操作本站' : '本站已允许操作') : active() ? '第一次用到会先问你' : '本站未允许操作')),
    settingsButton);

  const chips = h('div', {class: 'chain'});
  if (view?.chain.preset) {
    chips.append(h('span', {class: 'chip'}, view.chain.preset));
    if (view.chain.executor) {
      const state = view.executor?.state;
      const bad = state === 'offline' || state === 'pairing';
      chips.append(h('span', {class: `chip ${bad ? 'bad' : ''}`}, h('span', {class: `dot ${state === 'online' ? 'ok' : bad ? 'bad' : 'wait'}`}),
        state === 'online' ? view.executor && 'name' in view.executor ? view.executor.name : view.chain.executor
          : state === 'pairing' ? `${view.chain.executor}未配对` : state === 'offline' ? `${view.chain.executor}未连接` : `正在连接${view.chain.executor}`));
    }
  }

  const feed = h('div', {class: 'feed', 'aria-live': 'polite'});
  const entries = view?.transcript ?? [];
  if (!entries.length && !view?.partial && !view?.issue) {
    feed.append(h('div', {class: 'empty'}, h('b', {}, active() ? '在听，请说话' : '和小安说说话'),
      h('span', {}, active() ? '可以问问题，也可以让它在当前页面上做事。' : '点下方「开始对话」，或点页面右下角的小安。')));
  }
  for (const entry of entries) {
    const who = entry.role === 'user' ? '你' : entry.role === 'assistant' ? '小安' : '';
    feed.append(h('div', {class: `cap ${entry.role} ${entry.live ? 'live' : ''}`},
      who ? h('div', {class: 'cap-head'}, `${who} · ${time(entry.at)}`) : null,
      h('div', {class: 'cap-text'}, entry.text)));
  }
  if (view?.task) feed.append(taskCard(view));
  if (view?.activity) feed.append(activityLine());
  if (view?.confirm) feed.append(confirmCard(view));
  if (view?.issue) feed.append(issueCard(view.issue, view));
  if (view?.partial) feed.append(h('div', {class: 'cap now'}, h('div', {class: 'cap-head'}, '你 · 正在说'), h('div', {class: 'cap-text'}, view.partial)));
  if (active() && origin && !permitted && origin === bound.origin && !view?.confirm) feed.append(siteCard(origin));

  updateFoot();
  const top = app.querySelector('.top') ?? h('div', {class: 'top', style: 'display: contents'});
  top.replaceChildren(head, chips, feed);
  if (!top.isConnected) app.replaceChildren(top, foot);
  if (stickToBottom) feed.scrollTop = feed.scrollHeight;
}

// The footer is built once, so typing (and an input method's composition) survives every update.
const input = h('input', {class: 'input', 'aria-label': '输入文字',
  oninput: (e: Event) => { draft = (e.target as HTMLInputElement).value; },
  onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === 'Enter' && !(e as KeyboardEvent).isComposing) submit(); }});
const sendButton = h('button', {class: 'icon-btn', 'aria-label': '发送', onclick: submit}, icon('send'));
const muteButton = h('button', {class: 'round', onclick: () => send({cmd: 'mute', muted: !view?.muted})});
const talkButton = h('button', {class: 'talk start', onclick: () => (active() ? send({cmd: 'stop'}) : start())});
const foot = h('div', {class: 'foot'}, h('div', {class: 'typed'}, input, sendButton), h('div', {class: 'row'}, muteButton, talkButton));

function updateFoot(): void {
  const on = active();
  input.disabled = !on;
  input.placeholder = on ? '输入文字补充…' : '开始对话后可以输入文字';
  sendButton.disabled = !on;
  muteButton.disabled = !on;
  muteButton.setAttribute('aria-pressed', String(Boolean(view?.muted)));
  muteButton.setAttribute('aria-label', view?.muted ? '取消静音' : '静音');
  muteButton.replaceChildren(icon(view?.muted ? 'mic-off' : 'mic'));
  talkButton.className = `talk ${on ? 'end' : 'start'}`;
  talkButton.disabled = view?.phase === 'starting';
  talkButton.replaceChildren(...(on ? [icon('x', 16), '结束对话'] : [icon('mic', 16), view?.phase === 'starting' ? '正在连接…' : '开始对话']));
}

function submit(): void {
  const text = draft.trim();
  if (!text) return;
  send({cmd: 'text', text});
  draft = '';
  input.value = '';
}

function start(): void {
  if (activeTab?.id !== undefined) send({cmd: 'start', tabId: activeTab.id});
  else send({cmd: 'start'});
}

const STATUS: Record<string, [string, string]> = {
  running: ['进行中', 'run'], needs_confirm: ['等你确认', 'run'], done: ['已完成', 'ok'], failed: ['没做成', 'bad'], stopped: ['已停止', ''],
};

function activityLine(): HTMLElement {
  const activity = view!.activity!;
  return h('div', {class: `activity ${activity.stage}`}, icon('loader', 16),
    h('span', {}, activity.text), h('span', {class: 'act-time', 'aria-hidden': 'true'}, activityTime(activity, Date.now())));
}
setInterval(() => {
  const time = app.querySelector('.act-time');
  if (time && view?.activity) time.textContent = activityTime(view.activity, Date.now());
}, 1000);

function taskCard(v: SessionView): HTMLElement {
  const task = v.task!;
  const [label, tone] = STATUS[task.status] ?? ['', ''];
  const open = task.status === 'running' || task.status === 'needs_confirm';
  return h('div', {class: 'card'},
    h('div', {class: 'task-top'}, h('b', {}, task.title || '任务'), h('span', {class: `status ${tone}`}, label)),
    task.steps.length ? h('ol', {class: 'steps'}, ...task.steps.map((step, i) => {
      // The last step of a task that was not done is not known to be over.
      const last = i === task.steps.length - 1 && task.status !== 'done';
      return h('li', last && open ? {class: 'current'} : {}, icon(last ? (open ? 'loader' : 'square') : 'check', 14), step.text);
    })) : null,
    task.detail ? h('div', {class: 'detail'}, task.detail) : null,
    task.openable || open ? h('div', {class: 'row'},
      task.openable ? h('button', {class: 'btn btn-quiet', onclick: () => send({cmd: 'open-task'})}, `在 ${DISTRIBUTION.dshApp} 里看`) : null,
      open ? h('button', {class: 'btn btn-quiet', onclick: () => send({cmd: 'cancel-task'})}, icon('square', 14), '停止任务') : null) : null);
}

function confirmCard(v: SessionView): HTMLElement {
  const c = v.confirm!;
  return h('div', {class: 'card warn', role: 'alertdialog', 'aria-label': c.title},
    h('div', {class: 't'}, icon('shield'), c.title),
    c.detail ? h('p', {}, c.detail) : null,
    c.target ? h('p', {}, c.target) : null,
    h('div', {class: 'row'},
      h('button', {class: 'btn btn-quiet grow', onclick: () => send({cmd: 'confirm', approve: false})}, c.denyLabel),
      h('button', {class: 'btn btn-primary grow', onclick: () => send({cmd: 'confirm', approve: true})}, c.approveLabel)));
}

const ISSUE_TITLE: Partial<Record<Issue['code'], string>> = {
  'mic-denied': '麦克风没有授权', 'mic-missing': '没有找到麦克风', pairing: `还没有和 ${DISTRIBUTION.dshApp} 连上`, offline: '连不上执行端',
  'not-configured': '还差一步设置', auth: '密钥被拒绝', network: '网络连不上',
};

function issueCard(issue: Issue, v: SessionView): HTMLElement {
  const title = ISSUE_TITLE[issue.code] ?? `${issue.slot in SLOT_LABEL ? SLOT_LABEL[issue.slot as keyof typeof SLOT_LABEL] : ''}出了问题`;
  const actions: HTMLElement[] = [];
  if (issue.code === 'mic-denied' || issue.code === 'mic-missing')
    actions.push(h('button', {class: 'btn btn-primary grow', onclick: () => void toWorker({type: 'open.welcome'})}, '查看如何允许'));
  else if (issue.code === 'pairing')
    actions.push(h('button', {class: 'btn btn-primary grow', onclick: () => void toWorker({type: 'open.options', section: 'pair'})}, '去配对'));
  else if (issue.slot !== 'session' && issue.slot !== 'site')
    actions.push(h('button', {class: 'btn btn-quiet grow', onclick: () => void toWorker({type: 'open.options', section: issue.slot})}, `更换${SLOT_LABEL[issue.slot]}方式`));
  else actions.push(h('button', {class: 'btn btn-primary grow', onclick: () => void toWorker({type: 'open.options'})}, '打开设置'));
  const retry = v.executor?.state === 'offline' && v.executor.retryInMs ? h('p', {}, `会在 ${Math.round(v.executor.retryInMs / 1000)} 秒后自动重试。`) : null;
  return h('div', {class: 'card err', role: 'status'}, h('div', {class: 't'}, icon('alert'), title), h('p', {}, issue.message), retry, h('div', {class: 'row'}, ...actions));
}

function siteCard(origin: string): HTMLElement {
  return h('div', {class: 'card warn'},
    h('div', {class: 't'}, icon('shield'), '这个网站还没允许'),
    h('p', {}, `第一次要在 ${new URL(origin).host} 上查看或操作时，小安会先问你。始终允许后不再问，提交和发送仍会先问。`),
    h('div', {class: 'row'}, h('button', {class: 'btn btn-primary grow', onclick: async () => {
      sites = await saveSettings(allowSite(sites, origin, true));
      render();
    }}, '始终允许本站')));
}

chrome.tabs.onActivated.addListener(() => void refreshTab());
chrome.tabs.onUpdated.addListener((_id, info) => { if (info.status === 'complete') void refreshTab(); });
chrome.storage.onChanged.addListener(() => void refreshTab());
void refreshTab();
void connect();
