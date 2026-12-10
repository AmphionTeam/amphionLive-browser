/** The toolbar popup: what is in use, this site's switches, and one button to talk. */
import {newerNote} from './shared/version.js';
import {type SessionView} from '@littlea/kit';
import {isLinked} from '@littlea/kit/impl/exec-local-dsh';
import {catalog, implStorage} from './shared/catalog.js';
import {h, icon} from './shared/dom.js';
import {PORT_NAME, type Command, type OffscreenMessage, type ViewMessage, type WorkerMessage} from './shared/messages.js';
import {PET_STATE_TEXT, onPetState, petState, type PetState} from './shared/pet-state.js';
import {allowSite, effectiveSlots, settingsProblems, loadSettings, originOf, saveSettings, siteAllowed, type Settings} from './shared/settings.js';
import {DISTRIBUTION} from '@littlea/kit';

const app = document.getElementById('app')!;
let settings: Settings;
let view: SessionView | undefined;
let tab: chrome.tabs.Tab | undefined;
/** A newer 小安 on the download site, in words (version.ts). */
let newer: string | undefined;
let port: chrome.runtime.Port | undefined;
/** The chosen use hands work to DSH on this computer, but it was never paired ("稍后配对"). */
let unpaired = false;
let pet: PetState = 'off';

const toWorker = (message: WorkerMessage) => chrome.runtime.sendMessage(message);
const send = (command: Command) => port?.postMessage(command);
const active = () => view !== undefined && view.phase !== 'off' && view.phase !== 'error';

function render(): void {
  const origin = originOf(tab?.url);
  const plan = effectiveSlots(settings);
  const label = plan.label;
  const problems = settingsProblems(catalog(), settings);
  const executor = view?.executor;
  const reach = executor?.state === 'online' ? `${executor.name}已连接` : executor?.state === 'offline' ? '执行端没连上' : executor?.state === 'pairing' ? '执行端还没配对' : '';
  const tone = executor?.state === 'online' ? 'ok' : executor?.state === 'offline' || executor?.state === 'pairing' ? 'bad' : '';
  const head = h('div', {class: 'popup-head'},
    h('div', {class: 'title'}, h('b', {}, '小安'), h('small', {}, h('span', {class: `dot ${tone}`}), [label, reach].filter(Boolean).join(' · '))),
    h('button', {class: 'icon-btn', 'aria-label': '设置', title: '设置', onclick: () => { void toWorker({type: 'open.options'}); window.close(); }}, icon('settings')));
  if (!settings.onboarded || problems.length) {
    app.replaceChildren(head, h('div', {class: 'sec'},
      h('p', {style: 'margin:0;color:var(--text-2)'}, problems.length && settings.onboarded ? `还差一步：${problems[0]}` : '还没有完成设置，一步就好。'),
      h('button', {class: 'btn btn-primary', onclick: () => { void toWorker({type: settings.onboarded ? 'open.options' : 'open.welcome'}); window.close(); }}, '完成设置')));
    return;
  }
  const toggleRow = (title: string, sub: string, checked: boolean, onchange: (on: boolean) => void) =>
    h('label', {class: 'sw-row'}, h('div', {}, title, sub ? h('small', {}, sub) : null),
      h('input', {type: 'checkbox', class: 'sw', checked, onchange: (e: Event) => onchange((e.target as HTMLInputElement).checked)}));
  const site = origin ? new URL(origin).host : '';
  const pairPrompt = unpaired
    ? h('div', {class: 'sec'},
        h('p', {style: 'margin:0;color:var(--text-2)'}, `还没有连上这台电脑的 ${DISTRIBUTION.dshApp}：小安现在办不了事。先打开 ${DISTRIBUTION.dshApp}。`),
        h('button', {class: 'btn btn-primary', onclick: () => { void toWorker({type: 'open.options', section: 'pair'}); window.close(); }}, '查看连接'))
    : null;
  // The login ran out: said first, with the one button that fixes it.
  const loginPrompt = settings.account && settings.accountExpired
    ? h('div', {class: 'sec'},
        h('p', {style: 'margin:0;color:var(--text-2)'}, `${DISTRIBUTION.login}（${settings.account}）过期了，小安现在不能对话。`),
        h('button', {class: 'btn btn-primary', disabled: loggingIn, onclick: () => void loginAgain()}, loggingIn ? '正在打开登录窗口…' : '重新登录'),
        loginError ? h('div', {class: 'error-text', role: 'alert'}, loginError) : null)
    : null;
  const talk = h('div', {class: 'sec'}, active()
      ? h('button', {class: 'talk end', onclick: () => send({cmd: 'stop'})}, icon('x', 16), '结束对话')
      : h('button', {class: 'talk start', onclick: () => { if (tab?.id !== undefined) send({cmd: 'start', tabId: tab.id}); }}, icon('mic', 16), '开始对话'));
  const sec = h('div', {class: 'sec'},
    // A build of full duplex only has no switch: what is still needed, if anything, is said.
    settings.preset === 'auto' && DISTRIBUTION.duplexOnly && plan.missing ? h('div', {class: 'small'}, plan.missing) : null,
    settings.preset === 'auto' && !DISTRIBUTION.duplexOnly ? toggleRow('全双工对话',
      plan.missing ?? `${settings.duplex ? '边听边说，随时打断' : '三段式：先听完，再想，再说'}`,
      settings.duplex, on => void update({duplex: on}).then(tellModeChanged)) : null,
    settings.preset === 'auto' && plan.missing ? h('button', {class: 'btn btn-quiet', onclick: () => { void toWorker({type: 'open.options', section: 'account'}); window.close(); }}, DISTRIBUTION.login || '去设置') : null,
    origin ? toggleRow('允许操作本站', site, siteAllowed(settings, origin), on => void update(allowSite(settings, origin, on))) : null,
    toggleRow('桌面宠物', settings.desktopPet ? PET_STATE_TEXT[pet] : '小安放到桌面上，不占网页', settings.desktopPet, on => void update({desktopPet: on})),
    settings.desktopPet && pet === 'on' ? null : toggleRow('在网页上显示宠物', '关掉后，对话时只显示状态条和确认卡', !settings.avatarHidden, on => void update({avatarHidden: !on})),
    origin ? toggleRow('在本站显示小安', '', !settings.hiddenSites.includes(origin), on => void update({hiddenSites: on ? settings.hiddenSites.filter(o => o !== origin) : [...new Set([...settings.hiddenSites, origin])]})) : null);
  const links = h('div', {class: 'links'},
    h('button', {onclick: () => { if (tab?.windowId !== undefined) void chrome.sidePanel.open({windowId: tab.windowId}); window.close(); }}, icon('panel', 16), '打开侧边栏'),
    h('button', {onclick: () => { void toWorker({type: 'open.options'}); window.close(); }}, icon('settings', 16), '设置'));
  const newerSec = newer ? h('div', {class: 'sec'}, h('p', {style: 'margin:0;color:var(--text-2);font-size:13px'}, newer)) : null;
  app.replaceChildren(...[head, newerSec, loginPrompt, pairPrompt, talk, sec, links].filter((node): node is HTMLDivElement => node !== null));
}

let loggingIn = false;
let loginError = '';
async function loginAgain(): Promise<void> {
  loggingIn = true;
  loginError = '';
  render();
  const answer = (await toWorker({type: 'account.login'}).catch(() => undefined)) as {ok?: boolean; error?: string} | undefined;
  loggingIn = false;
  if (!answer?.ok) loginError = answer?.error || '登录没有完成，请再试一次';
  settings = await loadSettings();
  render();
}

/** A conversation going on changes over now (after the task at hand). */
const tellModeChanged = () => chrome.runtime.sendMessage({target: 'offscreen', type: 'mode.changed'} satisfies OffscreenMessage).catch(() => undefined);

async function update(patch: Partial<Settings>): Promise<void> {
  settings = await saveSettings(patch);
  render();
}

void (async () => {
  // A newer 小安 on disk is taken up now (the installer just ran, say).
  void chrome.runtime.sendMessage({type: 'update.check'}).catch(() => undefined);
  [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  settings = await loadSettings();
  newer = await newerNote();
  pet = await petState();
  onPetState(state => {
    pet = state;
    void loadSettings().then(next => {
      settings = next;
      render();
    });
  });
  unpaired = effectiveSlots(settings).slots.executor?.id === 'local-dsh' && !(await isLinked(implStorage()));
  render();
  await toWorker({type: 'core.ensure'});
  port = chrome.runtime.connect({name: PORT_NAME});
  port.onMessage.addListener((message: ViewMessage) => {
    if (message.type !== 'view') return;
    view = message.view;
    render();
  });
})();
