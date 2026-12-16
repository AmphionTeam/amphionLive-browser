/**
 * First run: one page, one button. Without DSH on this computer (a customer trying AmphionLive, most people)
 * it asks for nothing but a trial link or connection code, or the company login; installed from the
 * trial page (#trial) it already has the code. DSH on this computer is looked for and, when found, used.
 * The microphone is asked for by the button.
 * The microphone is granted on this extension page because the offscreen document that later
 * listens cannot ask for it.
 */
import {AVATAR_CSS, createAvatar, parseService, type AvatarKind} from '@littlea/kit';
import {pairLocalDsh, probeLocalDsh, type LinkProbe} from '@littlea/kit/impl/exec-local-dsh';
import {AccountBox} from './shared/account-box.js';
import {extensionEnv} from './shared/catalog.js';
import {h, icon} from './shared/dom.js';
import type {WorkerMessage} from './shared/messages.js';
import {LINK_NAME, inviteCode, pastedService} from './shared/trial.js';
import {HAS_ACCOUNT, loginOffered, redeemInvite, startTrial, trialOffered} from './shared/account.js';
import {brandHeader} from './shared/brand.js';
import {saveAccount} from './shared/account-store.js';
import {fetchDefaultWhale, loadWhale} from './shared/whale.js';
import {adoptInstalledService, effectiveSlots, loadSettings, saveSettings, type Settings} from './shared/settings.js';
import {DISTRIBUTION, htmlLang, t} from '@littlea/kit';
import {followUiLang} from './shared/ui-lang.js';

followUiLang('reload');

const app = document.getElementById('app')!;
document.body.prepend(brandHeader());
document.documentElement.lang = htmlLang();
document.title = t('欢迎使用 AmphionLive Browser');
let settings: Settings;
let view: 'setup' | 'mic' | 'done' = 'setup';
/** The user has no DSH here and pastes a link instead. */
let linking = false;
let service = '';
/** The stored link is in use; its field is not asked for again. */
let connected = false;
let code = '';
let pairingOpen = false;
let busy = false;
let error = '';
let link: LinkProbe | 'checking' = 'checking';
/** Came from the trial page: its service (or invite), and the tab to go back to. */
let trial: {link?: string; invite?: string; tabId?: number} | undefined;
/** An invite (from the trial page or pasted) makes an account: the name it is made with. */
let inviteName = '';
const invite = () => trial?.invite ?? inviteCode(service);
/** The trial the service offers without signing up (minutes a day); undefined: none, or not known yet. */
let trialMinutes: number | undefined;
let trialBusy = false;
let trialError = '';
/** 「其他方式」 is unfolded. */
let moreOpen = false;
/** The service offers an account login on this first page (it says which extensions get one). */
let loginShown = false;
/** A model service of one's own (AmphionLive deployed on one's own machine), as typed. */
let modelDraft = '';
let modelError = '';
let micState: 'idle' | 'asking' | 'granted' | 'denied' | 'missing' = 'idle';
let meterTimer = 0;

const toWorker = (message: WorkerMessage) => chrome.runtime.sendMessage(message);
document.head.append(h('style', {}, AVATAR_CSS));

const account = new AccountBox(async name => {
  // Signed in from the short first page: nothing else to choose, on to the microphone.
  const fromSimple = view === 'setup' && simple();
  settings = await loadSettings();
  if (name) linking = false;
  if (name && fromSimple) return onToMic();
  render();
}, () => document.getElementById('account-box')?.replaceWith(accountBox() ?? ''));

/** The way in without a link: shown unless one is in use or being pasted. */
const accountBox = (): HTMLElement | null =>
  !HAS_ACCOUNT || connected || trial || pastedService(service) || invite() || (simple() && !loginShown) ? null : account.element(settings.account, simple() ? t('登录后用你自己的账号和时长。') : t('不用装 {app}，不用连接码，直接用全双工对话。第一次登录自动开通。', {app: DISTRIBUTION.dshApp}), false, simple() && trialMinutes !== undefined, settings.accountId);

const plan = () => effectiveSlots({...settings, ...(invite() ? {account: 'invite'} : {}), service: trial?.link ?? pastedService(service) ?? ''});
const usesLocalDsh = () => !invite() && !pastedService(service) && plan().slots.executor?.id === 'local-dsh';
/** DSH on this computer is in use: the code field folds away behind a link. */
const dshFound = () => link === 'linked' && !linking;

/**
 * The open edition's first page while nothing is chosen yet: try it, or sign in; everything else
 * (a pasted link, a model service of one's own, DSH on this computer) folded under 「其他方式」.
 */
const simple = () => DISTRIBUTION.duplexOnly && HAS_ACCOUNT && !settings.account && !connected && !trial && !invite() && !pastedService(service) && link !== 'linked';

async function onToMic(): Promise<void> {
  settings = await saveSettings({onboarded: true});
  view = 'mic';
  await askMic();
}

async function tryIt(): Promise<void> {
  trialBusy = true;
  trialError = '';
  render();
  try {
    await saveAccount(await startTrial());
  } catch (e) {
    trialError = (e as Error).message;
    trialBusy = false;
    return render();
  }
  trialBusy = false;
  settings = await loadSettings();
  await onToMic();
}

function trialBox(): HTMLElement | null {
  if (trialMinutes === undefined) return null;
  return h('div', {class: 'box box-main'},
    h('h2', {}, t('免注册试用')),
    h('p', {class: 'small'}, trialMinutes ? t('不用注册，点一下就能说话。每天可以用 {n} 分钟。', {n: trialMinutes}) : t('不用注册，点一下就能说话。')),
    h('button', {class: 'btn btn-primary btn-44', id: 'trial', disabled: trialBusy, onclick: () => void tryIt()}, trialBusy ? t('正在准备…') : t('开始试用')),
    trialError ? h('div', {class: 'error-text', role: 'alert'}, trialError) : null);
}

const MODEL_URL = /^wss?:\/\/[^\s/]+(\/\S*)?$/;

/** The other way: AmphionLive deployed on one's own machine, the extension talking to it directly. */
async function useOwnModel(): Promise<void> {
  const url = modelDraft.trim().replace(/\/+$/, '');
  if (!MODEL_URL.test(url)) {
    modelError = t('请填 ws:// 或 wss:// 开头的地址，例如 ws://127.0.0.1:8765');
    return render();
  }
  modelError = '';
  const own = settings.presetConfig['livecode-realtime'] ?? {};
  settings = await saveSettings({presetConfig: {...settings.presetConfig, 'livecode-realtime': {...own, modelUrl: url}}, preset: 'auto'});
  await onToMic();
}

function ownModelBox(): HTMLElement {
  return h('div', {class: 'box'},
    h('b', {}, t('用自己部署的 AmphionLive')),
    h('p', {class: 'small'}, t('在你自己的 GPU 机器上启动 AmphionLive 模型服务（加 --user-asr），把地址填在这里。不用账号，声音只发给你的模型服务。')),
    h('div', {class: 'row'},
      h('input', {class: 'input', id: 'model-url', autocomplete: 'off', spellcheck: 'false', placeholder: 'ws://127.0.0.1:8765', value: modelDraft, 'aria-label': t('模型服务地址'),
        oninput: (e: Event) => { modelDraft = (e.target as HTMLInputElement).value; },
        onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === 'Enter') void useOwnModel(); }}),
      h('button', {class: 'btn btn-quiet', type: 'button', onclick: () => void useOwnModel()}, t('连接'))),
    modelError ? h('div', {class: 'error-text', role: 'alert'}, modelError) : null);
}

function renderSimple(): void {
  const pet = createAvatar(settings.avatar.startsWith('pack:') ? DISTRIBUTION.avatar : (settings.avatar as AvatarKind));
  pet.update({phase: 'off'});
  const dsh = dshBox();
  const more = h('details', {class: 'more'}, h('summary', {}, t('其他方式：自己部署的 AmphionLive{dsh}', {dsh: dsh ? t('、这台电脑的 {app}', {app: DISTRIBUTION.dshApp}) : ''})),
    h('div', {class: 'stack'}, ownModelBox(), dsh));
  (more as HTMLDetailsElement).open = moreOpen || Boolean(modelError);
  more.addEventListener('toggle', () => { moreOpen = (more as HTMLDetailsElement).open; });
  document.body.classList.add('split');
  app.replaceChildren(h('div', {class: 'welcome'},
    h('div', {class: 'intro'},
      h('div', {class: 'hero'}, pet.element),
      h('h1', {}, t('你好，我是 AmphionLive')),
      h('p', {class: 'lead'}, t('你说话，我回答；也能帮你读当前网页、填表、找入口。')),
      h('p', {class: 'small', id: 'how'}, t('全双工对话：可以边听边说、随时打断。声音发送到 AmphionLive 托管服务处理并录音；用自己部署的模型服务时只发给它。'))),
    h('div', {class: 'card panel'}, ...[trialBox(), accountBox(), more].filter((node): node is HTMLElement => node !== null))));
}

/** What still keeps the button from working, in words; undefined when ready. */
function missing(): string | undefined {
  if (invite()) return inviteName.trim() ? undefined : t('填上你的名字就能开始');
  if (trial || pastedService(service)) return undefined;
  if (service.trim()) return t('不是完整的{name}，请粘贴收到的一整行', {name: LINK_NAME});
  if (usesLocalDsh() && link !== 'linked') return HAS_ACCOUNT ? t('粘贴{name}，或用{login}', {name: LINK_NAME, login: DISTRIBUTION.login}) : t('粘贴{name}', {name: LINK_NAME});
  return undefined;
}

function refreshButton(): void {
  const why = missing();
  const button = document.getElementById('go') as HTMLButtonElement | null;
  if (button) button.disabled = why !== undefined || busy;
  const note = document.getElementById('why');
  if (note) note.textContent = why ?? '';
  document.getElementById('how')?.replaceWith(howNote());
}

/** Looks for DSH; it may still be starting (the installer restarts it), so it looks again by itself. */
async function look(): Promise<void> {
  link = await probeLocalDsh(extensionEnv());
  // Found and trusted: the standing link (DSH using this browser when nobody talks to AmphionLive) may start.
  if (link === 'linked') void chrome.runtime.sendMessage({type: 'core.ensure'}).then(() => chrome.runtime.sendMessage({target: 'offscreen', type: 'standing'})).catch(() => undefined);
  // Typing a pairing code or a key is not interrupted by a redraw that changes nothing.
  if (view === 'setup' && (link === 'linked' || !document.activeElement?.matches('input, #account-box *'))) render();
  if (link === 'offline' && view === 'setup') setTimeout(() => void look(), 3000);
}

function render(): void {
  document.body.classList.remove('split');
  if (view === 'setup' && simple()) renderSimple();
  else if (view === 'setup') renderSetup();
  else if (view === 'mic') renderMic();
  else renderDone();
}

function dshBox(): HTMLElement | null {
  if (!usesLocalDsh()) return null;
  if (link === 'linked') return h('div', {class: 'box ok-row'}, h('span', {class: 'dot ok'}), h('div', {}, h('b', {}, t('已连接 {app}', {app: DISTRIBUTION.dshApp})), h('p', {class: 'small'}, t('你交代的事会在 {app} 里一个单独的会话中完成。', {app: DISTRIBUTION.dshApp}))));
  // No DSH here (most people): nothing about it; the code and the login are the way in.
  if (link === 'checking' || link === 'offline' || trial || linking) return null;
  const input = h('input', {class: 'input otp', inputmode: 'numeric', maxlength: 6, placeholder: '000000', 'aria-label': t('配对码'), value: code, autocomplete: 'off',
    oninput: (e: Event) => { code = (e.target as HTMLInputElement).value.replace(/\D/g, ''); (document.getElementById('pair') as HTMLButtonElement).disabled = code.length !== 6 || busy; }});
  return h('div', {class: 'box'},
    h('b', {}, t('这台电脑有 {app}，还不认识 AmphionLive（可选）', {app: DISTRIBUTION.dshApp})),
    h('p', {class: 'small'}, t('想让 AmphionLive 用这台电脑的 {app} 办事：{how}。不需要的话不用管。', {app: DISTRIBUTION.dshApp, how: DISTRIBUTION.dshAdd})),
    h('div', {class: 'row'},
      h('button', {class: 'btn btn-quiet', onclick: () => { link = 'checking'; render(); void look(); }}, t('重新检测'))),
    pairingOpen
      ? h('div', {class: 'row'}, input, h('button', {class: 'btn btn-primary', id: 'pair', disabled: code.length !== 6 || busy, onclick: pair}, busy ? t('正在配对…') : t('配对')))
      : h('button', {class: 'link', onclick: () => { pairingOpen = true; render(); document.querySelector<HTMLInputElement>('.otp')?.focus(); }}, t('手动安装的？用配对码连接')),
    error ? h('div', {class: 'error-text'}, error) : null);
}

/** The name an invite's account is made with (the gateway asks for one). */
function nameField(): HTMLElement {
  return h('label', {style: 'display:block;margin-top:10px'}, h('span', {class: 'label'}, t('你的名字')),
    h('input', {class: 'input', id: 'invite-name', maxlength: 64, autocomplete: 'name', placeholder: t('别人会看到这个名字'), value: inviteName, 'aria-label': t('你的名字'),
      oninput: (e: Event) => { inviteName = (e.target as HTMLInputElement).value; refreshButton(); }}));
}

/** Someone else's link, for those signed out: a line that opens the box. */
function foldedLink(): HTMLElement | null {
  const box = linkBox();
  if (!box || box.tagName === 'P') return box;
  return h('details', {class: 'more'}, h('summary', {}, t('收到了{name}？', {name: LINK_NAME})), box);
}

function linkBox(): HTMLElement | null {
  // The open edition has no connection links: its way in is the account box (or AmphionLive of one's own).
  if (DISTRIBUTION.duplexOnly && !trial?.invite) return null;
  if (trial?.invite) {
    return h('div', {class: 'box'}, h('b', {}, t('你收到了邀请')),
      h('p', {class: 'small'}, t('填上名字，就会为你建一个自己的账号，不用装别的软件。')), nameField(),
      error ? h('div', {class: 'error-text', role: 'alert'}, error) : null);
  }
  if (trial) {
    const before = settings.account || (settings.service && settings.service !== trial.link);
    return h('div', {class: 'box ok-row'}, h('span', {class: 'dot ok'}), h('div', {}, h('b', {}, t('服务已就绪')),
      h('p', {class: 'small'}, before ? t('AmphionLive 会改用这个连接链接（原来的登录或连接码不再使用）。') : t('不用装别的软件，也不用登录。'))));
  }
  // Connected by the installer, or before: nothing to paste.
  if (connected) return h('div', {class: 'box ok-row'}, h('span', {class: 'dot ok'}), h('div', {}, h('b', {}, t('已连接云端服务')), h('p', {class: 'small'}, t('不用装别的软件，也不用登录。'))));
  if (dshFound()) return h('p', {class: 'small'}, h('button', {class: 'link', onclick: () => { linking = true; render(); }}, t('我有{name}', {name: LINK_NAME})));
  return h('div', {class: 'box'}, h('label', {style: 'display:block'}, h('b', {}, t('收到了{name}？', {name: LINK_NAME})),
    h('span', {class: 'small', style: 'display:block'}, t('把它整行粘贴到这里。')),
    h('input', {class: 'input', type: 'password', autocomplete: 'off', placeholder: t('粘贴整行'), value: service, 'aria-label': LINK_NAME,
      oninput: (e: Event) => {
        const was = Boolean(inviteCode(service));
        service = (e.target as HTMLInputElement).value.trim();
        // An invite asks for a name too: drawn again with its field (the pasted text stays).
        if (was !== Boolean(inviteCode(service))) { render(); document.querySelector<HTMLInputElement>('#invite-name')?.focus(); return; }
        if (DISTRIBUTION.duplexOnly && pastedService(service)) { render(); document.querySelector<HTMLInputElement>('input[type=password]')?.focus(); return; }
        refreshButton();
        document.getElementById('account-box')?.toggleAttribute('hidden', Boolean(pastedService(service)));
      }})),
    inviteCode(service) ? nameField() : null,
    error ? h('div', {class: 'error-text', role: 'alert'}, error) : null,
    linking ? h('button', {class: 'link', onclick: () => { linking = false; service = ''; render(); }}, t('返回，用这台电脑的 {app}', {app: DISTRIBUTION.dshApp})) : null);
}

/** How the conversation will go and where the voice goes, before the microphone is asked for. */
function howNote(): HTMLElement {
  const {duplex, missing: why} = plan();
  const pasted = trial || pastedService(service);
  // A build of full duplex only: what is still needed, or how the conversation goes.
  if (DISTRIBUTION.duplexOnly) {
    const where = pasted
      ? t('声音经这个服务转给它接的 AmphionLive 处理，通话会被记录。')
      : t('声音发送到 AmphionLive 托管服务处理并录音；用自建模型服务时只发给你的模型服务。');
    return h('p', {class: 'small', id: 'how'}, why && !pasted ? why : t('全双工对话：可以边听边说、随时打断。{where}', {where}));
  }
  // A build without the company's voice service: full duplex only where a service offers it, no login.
  if (!DISTRIBUTION.gateway) {
    return h('p', {class: 'small', id: 'how'}, pasted
      ? t('服务开通了实时语音时是全双工（边听边说、随时打断），没开通就是三段式（先听你说完，再回答）。')
      : t('三段式对话：先听你说完，再回答。识别用浏览器自带的，朗读用系统声音。'));
  }
  return h('p', {class: 'small', id: 'how'}, duplex || pasted
    ? t('全双工对话已打开：可以边听边说、随时打断，声音会发送到 AmphionLive 服务器处理并录音。在工具栏弹窗里可以关掉。')
    : why ? (usesLocalDsh() && link === 'linked' ? t('不登录也能用，是三段式对话。登录后自动用全双工：声音会发送到 AmphionLive 服务器处理并录音。') : t('登录后自动用全双工：声音会发送到 AmphionLive 服务器处理并录音。')) : t('三段式对话。可以在工具栏弹窗里打开全双工。'));
}

function renderSetup(): void {
  const pet = createAvatar(settings.avatar.startsWith('pack:') ? DISTRIBUTION.avatar : (settings.avatar as AvatarKind));
  pet.update({phase: missing() ? 'off' : 'listening'});
  app.replaceChildren(...[
    h('div', {class: 'hero'}, pet.element), h('h1', {}, t('你好，我是 AmphionLive')),
    h('p', {class: 'lead'}, t('你说话，我回答；也能帮你读当前网页、填表、找入口。')),
    // The company build: the login first; a link (from someone else) folded under it, and gone once signed in.
    ...(DISTRIBUTION.duplexOnly || trial || pastedService(service) || linking ? [linkBox(), accountBox()] : [accountBox(), settings.account ? null : foldedLink()]),
    dshBox(),
    howNote(),
    h('div', {class: 'foot-btns'}, h('span', {class: 'note', id: 'why', role: 'status'}, missing() ?? ''),
      h('button', {class: 'btn btn-primary', id: 'go', disabled: missing() !== undefined || busy, onclick: go}, t('允许麦克风，开始使用'))),
  ].filter((node): node is HTMLElement => node !== null));
}

async function pair(): Promise<void> {
  busy = true;
  error = '';
  render();
  try {
    await pairLocalDsh(code, extensionEnv());
    link = 'linked';
  } catch (e) {
    error = (e as Error).message;
  } finally {
    busy = false;
    render();
  }
}

/** Saves what was chosen and asks for the microphone; allowed, that was all. */
async function go(): Promise<void> {
  const code = invite();
  if (code) {
    busy = true;
    error = '';
    render();
    try {
      await saveAccount(await redeemInvite(code, inviteName));
    } catch (e) {
      error = (e as Error).message;
      return;
    } finally {
      busy = false;
      if (error) render();
    }
    // The account is the way in now: no service link, nothing pasted kept.
    settings = await saveSettings({service: '', preset: 'auto', onboarded: true});
    if (trial) await chrome.storage.local.remove('trial');
    view = 'mic';
    return askMic();
  }
  const chosen = trial?.link ?? pastedService(service);
  settings = await saveSettings({...(chosen ? {service: chosen, preset: 'auto' as const} : {}), onboarded: true});
  if (trial) await chrome.storage.local.remove('trial');
  view = 'mic';
  await askMic();
}

function renderMic(): void {
  if (micState === 'granted') {
    view = 'done';
    return renderDone();
  }
  const status = {
    idle: t('点击下面的按钮，浏览器会询问是否允许使用麦克风。'),
    asking: t('请在浏览器弹出的提示里选择「允许」。'),
    granted: '',
    denied: t('麦克风被拒绝了。点地址栏左侧的图标，把麦克风改为「允许」，然后再试一次。'),
    missing: t('没有找到可用的麦克风，请接上麦克风或耳机后再试。'),
  }[micState];
  app.replaceChildren(h('h1', {}, t('允许使用麦克风')), h('p', {class: 'lead', role: 'status'}, status),
    h('div', {class: 'foot-btns'}, h('span', {}),
      h('button', {class: 'btn btn-primary', disabled: micState === 'asking', onclick: askMic}, micState === 'denied' || micState === 'missing' ? t('再试一次') : t('允许麦克风'))));
}

async function askMic(): Promise<void> {
  micState = 'asking';
  render();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({audio: true});
    micState = 'granted';
    render();
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    const tick = () => {
      analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
      const fill = app.querySelector<HTMLElement>('.meter span');
      if (fill) fill.style.width = `${Math.min(100, (peak / 64) * 100)}%`;
      meterTimer = requestAnimationFrame(tick);
    };
    tick();
    window.addEventListener('beforeunload', () => stream.getTracks().forEach(t => t.stop()));
  } catch (e) {
    micState = (e as DOMException).name === 'NotFoundError' ? 'missing' : 'denied';
    render();
  }
}

/**
 * On a Mac: AmphionLive on the desktop as well, seen whatever program is in front. Said here, at the end of
 * the first steps, and where it is switched later — the pet itself comes with Amphion Work's 「添加 AmphionLive」.
 */
let petAsked = false;
function petOffer(): HTMLElement | null {
  // Where the desktop pet is not part of the install (the open edition: from the source), not offered here.
  if (!DISTRIBUTION.petSwitch || !/Mac/i.test(navigator.platform || navigator.userAgent)) return null;
  const on = settings.desktopPet;
  return h('div', {class: 'box'},
    h('b', {}, t('放到桌面上')),
    h('p', {class: 'small'}, on
      ? t('已经放到桌面上了：切到别的程序也看得见，点它就能说话。以后在 {where}工具栏的 AmphionLive 里开关。', {where: DISTRIBUTION.petSwitch})
      : t('切到别的程序也看得见，点它就能说话。以后在 {where}工具栏的 AmphionLive 里开关。', {where: DISTRIBUTION.petSwitch})),
    on ? null : h('button', {class: 'btn btn-quiet', id: 'pet-on', disabled: petAsked, onclick: () => {
      petAsked = true;
      void saveSettings({desktopPet: true}).then(next => {
        settings = next;
        renderDone();
      });
    }}, t('放到桌面上')));
}

function renderDone(): void {
  const pet = createAvatar(settings.avatar.startsWith('pack:') ? DISTRIBUTION.avatar : (settings.avatar as AvatarKind));
  pet.update({phase: 'listening'});
  const offer = petOffer();
  app.replaceChildren(h('div', {class: 'hero'}, pet.element), h('h1', {}, t('准备好了')),
    h('p', {class: 'lead'}, trial?.tabId !== undefined ? t('回到原来的网页，点右下角的形象，说「这页讲的是什么」或「帮我把表填好」。') : t('打开任意网页，点右下角的形象，直接说要做的事。')),
    h('p', {class: 'small'}, t('形象只出现在普通网页上：新标签页、Chrome 自己的页面（设置、扩展程序）和应用商店里没有。')),
    h('div', {class: 'box'}, h('span', {class: 'small'}, t('说句话试试麦克风，下面的条会动：')), h('div', {class: 'meter'}, h('span', {}))),
    ...(offer ? [offer] : []),
    h('div', {class: 'foot-btns'}, h('span', {class: 'note'}, t('右键点形象可以打开侧边栏和设置')),
      h('button', {class: 'btn btn-primary', id: 'done', onclick: () => {
        cancelAnimationFrame(meterTimer);
        if (trial?.tabId !== undefined) void chrome.tabs.update(trial.tabId, {active: true}).catch(() => undefined);
        else if (DISTRIBUTION.tryPage) void chrome.tabs.create({url: DISTRIBUTION.tryPage}).catch(() => undefined);
        window.close();
      }}, trial?.tabId !== undefined ? t('回到原来的网页试一试') : DISTRIBUTION.tryPage ? t('打开一个网页试一试') : t('知道了'))));
}

// 鲸鱼娘 first (a build without her pictures fetches them; at most a few seconds), then the page.
void adoptInstalledService().catch(() => undefined)
  .then(() => Promise.race([fetchDefaultWhale().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 4000))]))
  .then(() => loadWhale()).then(() => loadSettings()).then(async loaded => {
  settings = loaded;
  service = settings.service;
  connected = parseService(service) !== undefined;
  if (location.hash === '#trial') {
    const stored = (await chrome.storage.local.get('trial')).trial as typeof trial;
    if ((stored?.link && parseService(stored.link)) || stored?.invite) trial = stored;
  }
  // Opened because a conversation could not use the microphone: ask right away.
  if (location.hash === '#mic') {
    view = 'mic';
    void askMic();
    return;
  }
  render();
  void look();
  // Whether there is a trial: the first page is drawn again with it.
  if (DISTRIBUTION.duplexOnly) void Promise.all([trialOffered(), loginOffered()]).then(([minutes, login]) => { trialMinutes = minutes; loginShown = login; if (view === 'setup' && simple() && !document.activeElement?.matches('input')) render(); });
});
