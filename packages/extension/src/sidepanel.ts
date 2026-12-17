/**
 * The side panel: the whole conversation, the task card, confirmations and what went wrong, with
 * typed input and the talk controls. Closing it never ends the conversation.
 */
import {SLOT_LABEL, activityTime, type Issue, type SessionView} from '@littlea/kit';
import {h, icon, time} from './shared/dom.js';
import {PORT_NAME, type Command, type ViewMessage, type WorkerMessage} from './shared/messages.js';
import {allowSite, loadSettings, originOf, saveSettings, siteAllowed, type Settings} from './shared/settings.js';
import {DISTRIBUTION, htmlLang, t} from '@littlea/kit';
import {followUiLang} from './shared/ui-lang.js';

followUiLang('reload');

const app = document.getElementById('app')!;
document.documentElement.lang = htmlLang();
document.title = t('AmphionLive Browser');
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
    void chrome.runtime.lastError;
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
  const host = origin ? new URL(origin).host : t('这个页面不能操作');
  const blocked = !!origin && sites.blockedSites.includes(origin);
  const permitted = !!origin && !blocked && ((origin === bound.origin && bound.permitted === true) || siteAllowed(sites, origin));
  const settingsButton = h('button', {class: 'icon-btn', 'aria-label': t('设置'), title: t('设置'), onclick: () => void toWorker({type: 'open.options'})}, icon('settings'));
  const head = h('div', {class: 'head'},
    h('div', {class: 'site'}, h('b', {}, host),
      h('span', {}, h('span', {class: `dot ${permitted ? 'ok' : ''}`}), permitted ? (active() ? t('本次对话可操作本站') : t('本站已允许操作')) : active() && !blocked && origin ? t('第一次用到会先问你') : t('本站未允许操作'))),
    settingsButton);

  const chips = h('div', {class: 'chain'});
  if (view?.chain.preset) {
    chips.append(h('span', {class: 'chip'}, view.chain.preset));
    if (view.chain.executor) {
      const state = view.executor?.state;
      const bad = state === 'offline' || state === 'pairing';
      chips.append(h('span', {class: `chip ${bad ? 'bad' : ''}`}, h('span', {class: `dot ${state === 'online' ? 'ok' : bad ? 'bad' : 'wait'}`}),
        state === 'online' ? view.executor && 'name' in view.executor ? view.executor.name : view.chain.executor
          : state === 'pairing' ? t('{name}未配对', {name: view.chain.executor}) : state === 'offline' ? t('{name}未连接', {name: view.chain.executor}) : t('正在连接{name}', {name: view.chain.executor})));
    }
  }

  const feed = h('div', {class: 'feed', 'aria-live': 'polite'});
  const entries = view?.transcript ?? [];
  if (!entries.length && !view?.partial && !view?.issue) {
    feed.append(h('div', {class: 'empty'}, h('b', {}, active() ? t('在听，请说话') : t('和 AmphionLive 说说话')),
      h('span', {}, active() ? t('可以问问题，也可以让它在当前页面上做事。') : t('点下方「开始对话」，或点页面右下角的形象。'))));
  }
  for (const entry of entries) {
    const who = entry.role === 'user' ? t('你') : entry.role === 'assistant' ? t('AmphionLive') : '';
    feed.append(h('div', {class: `cap ${entry.role} ${entry.live ? 'live' : ''}`},
      who ? h('div', {class: 'cap-head'}, `${who} · ${time(entry.at)}`) : null,
      h('div', {class: 'cap-text'}, entry.text)));
  }
  if (view?.task) feed.append(taskCard(view));
  if (view?.activity) feed.append(activityLine());
  if (view?.confirm) feed.append(confirmCard(view));
  if (view?.issue) feed.append(issueCard(view.issue, view));
  if (view?.partial) feed.append(h('div', {class: 'cap now'}, h('div', {class: 'cap-head'}, t('你 · 正在说')), h('div', {class: 'cap-text'}, view.partial)));
  if (active() && origin && !permitted && origin === bound.origin && !view?.confirm) feed.append(siteCard(origin, blocked));

  updateFoot();
  const top = app.querySelector('.top') ?? h('div', {class: 'top', style: 'display: contents'});
  top.replaceChildren(head, chips, feed);
  if (!top.isConnected) app.replaceChildren(top, foot);
  if (stickToBottom) feed.scrollTop = feed.scrollHeight;
}

// The footer is built once, so typing (and an input method's composition) survives every update.
const input = h('input', {class: 'input', 'aria-label': t('输入文字'),
  oninput: (e: Event) => { draft = (e.target as HTMLInputElement).value; },
  onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === 'Enter' && !(e as KeyboardEvent).isComposing) submit(); }});
const sendButton = h('button', {class: 'icon-btn', 'aria-label': t('发送'), onclick: submit}, icon('send'));
const muteButton = h('button', {class: 'round', onclick: () => send({cmd: 'mute', muted: !view?.muted})});
const talkButton = h('button', {class: 'talk start', onclick: () => (active() ? send({cmd: 'stop'}) : start())});
const foot = h('div', {class: 'foot'}, h('div', {class: 'typed'}, input, sendButton), h('div', {class: 'row'}, muteButton, talkButton));

function updateFoot(): void {
  const on = active();
  input.disabled = !on;
  input.placeholder = on ? t('输入文字补充…') : t('开始对话后可以输入文字');
  sendButton.disabled = !on;
  muteButton.disabled = !on;
  muteButton.setAttribute('aria-pressed', String(Boolean(view?.muted)));
  muteButton.setAttribute('aria-label', view?.muted ? t('取消静音') : t('静音'));
  muteButton.replaceChildren(icon(view?.muted ? 'mic-off' : 'mic'));
  talkButton.className = `talk ${on ? 'end' : 'start'}`;
  talkButton.disabled = view?.phase === 'starting';
  talkButton.replaceChildren(...(on ? [icon('x', 16), t('结束对话')] : [icon('mic', 16), view?.phase === 'starting' ? t('正在连接…') : t('开始对话')]));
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
  running: [t('进行中'), 'run'], needs_confirm: [t('等你确认'), 'run'], done: [t('已完成'), 'ok'], failed: [t('没做成'), 'bad'], stopped: [t('已停止'), ''],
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
    h('div', {class: 'task-top'}, h('b', {}, task.title || t('任务')), h('span', {class: `status ${tone}`}, label)),
    task.steps.length ? h('ol', {class: 'steps'}, ...task.steps.map((step, i) => {
      // The last step of a task that was not done is not known to be over.
      const last = i === task.steps.length - 1 && task.status !== 'done';
      return h('li', last && open ? {class: 'current'} : {}, icon(last ? (open ? 'loader' : 'square') : 'check', 14), step.text);
    })) : null,
    task.detail ? h('div', {class: 'detail'}, task.detail) : null,
    task.openable || open ? h('div', {class: 'row'},
      task.openable ? h('button', {class: 'btn btn-quiet', onclick: () => send({cmd: 'open-task'})}, t('在 {app} 里看', {app: DISTRIBUTION.dshApp})) : null,
      open ? h('button', {class: 'btn btn-quiet', onclick: () => send({cmd: 'cancel-task'})}, icon('square', 14), t('停止任务')) : null) : null);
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
  'mic-denied': t('麦克风没有授权'), 'mic-missing': t('没有找到麦克风'), pairing: t('还没有和 {app} 连上', {app: DISTRIBUTION.dshApp}), offline: t('连不上执行端'),
  'not-configured': t('还差一步设置'), auth: t('密钥被拒绝'), network: t('网络连不上'),
};

function issueCard(issue: Issue, v: SessionView): HTMLElement {
  const title = ISSUE_TITLE[issue.code] ?? (issue.slot in SLOT_LABEL ? t('{slot}出了问题', {slot: SLOT_LABEL[issue.slot as keyof typeof SLOT_LABEL]}) : t('出了问题'));
  const actions: HTMLElement[] = [];
  if (issue.code === 'mic-denied' || issue.code === 'mic-missing')
    actions.push(h('button', {class: 'btn btn-primary grow', onclick: () => void toWorker({type: 'open.welcome'})}, t('查看如何允许')));
  else if (issue.code === 'pairing')
    actions.push(h('button', {class: 'btn btn-primary grow', onclick: () => void toWorker({type: 'open.options', section: 'pair'})}, t('去配对')));
  else if (issue.slot !== 'session' && issue.slot !== 'site')
    actions.push(h('button', {class: 'btn btn-quiet grow', onclick: () => void toWorker({type: 'open.options', section: issue.slot})}, t('更换{slot}方式', {slot: SLOT_LABEL[issue.slot]})));
  else actions.push(h('button', {class: 'btn btn-primary grow', onclick: () => void toWorker({type: 'open.options'})}, t('打开设置')));
  const retry = v.executor?.state === 'offline' && v.executor.retryInMs ? h('p', {}, t('会在 {seconds} 秒后自动重试。', {seconds: Math.round(v.executor.retryInMs / 1000)})) : null;
  return h('div', {class: 'card err', role: 'status'}, h('div', {class: 't'}, icon('alert'), title), h('p', {}, issue.message), retry, h('div', {class: 'row'}, ...actions));
}

function siteCard(origin: string, blocked: boolean): HTMLElement {
  return h('div', {class: 'card warn'},
    h('div', {class: 't'}, icon('shield'), t('这个网站还没允许')),
    h('p', {}, blocked ? t('你已关闭本站操作。允许后，AmphionLive 才能读写这个网页。') : t('第一次要在 {site} 上查看或操作时，AmphionLive 会先问你。始终允许后不再问，提交和发送仍会先问。', {site: new URL(origin).host})),
    h('div', {class: 'row'}, h('button', {class: 'btn btn-primary grow', onclick: async () => {
      sites = await saveSettings(allowSite(sites, origin, true));
      render();
    }}, t('始终允许本站'))));
}

chrome.tabs.onActivated.addListener(() => void refreshTab());
chrome.tabs.onUpdated.addListener((_id, info) => { if (info.status === 'complete') void refreshTab(); });
chrome.storage.onChanged.addListener(() => void refreshTab());
void refreshTab();
void connect();
