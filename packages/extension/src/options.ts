/**
 * Settings: the full-duplex switch (or the four slots one by one), pairing with DSH on this computer, sites, and the
 * avatar. Only implementations this build bundles are listed; nothing here is a placeholder.
 */
import {AVATAR_CSS, DISTRIBUTION, t, offeredAvatars, MAX_PACK_BYTES, SLOT_LABEL, type AvatarKind, type AvatarPack, choiceProblems, createAvatar, parseService, type ImplMeta, type Slot, type SlotChoices} from '@littlea/kit';
import {TOKEN_KEY, TRUSTED_KEY, isLinked, pairLocalDsh, probeLocalDsh, type LinkProbe} from '@littlea/kit/impl/exec-local-dsh';
import {AccountBox} from './shared/account-box.js';
import {HAS_ACCOUNT, loginOffered, startTrial, trialOffered} from './shared/account.js';
import {saveAccount} from './shared/account-store.js';
import {brandHeader} from './shared/brand.js';
import {LINK_NAME, LINK_NAMES, inviteCode, trialService} from './shared/trial.js';
import {newerNote} from './shared/version.js';
import {catalog, extensionEnv, implStorage} from './shared/catalog.js';
import {h, icon} from './shared/dom.js';
import {type AvatarChoice, effectiveSlots, loadSettings, saveSettings, type Settings} from './shared/settings.js';
import {PET_STATE_TEXT, onPetState, petState, type PetState} from './shared/pet-state.js';
import {addPack, loadPacks, removePack} from './shared/avatar-packs.js';
import {loadWhale} from './shared/whale.js';
import type {OffscreenMessage, WorkerMessage} from './shared/messages.js';
import {DIAGNOSTICS_KEY} from './shared/diagnostics.js';
import {htmlLang} from '@littlea/kit';

const app = document.getElementById('app')!;
document.body.prepend(brandHeader(t('设置')));
document.documentElement.lang = htmlLang();
document.title = t('AmphionLive Browser · 设置');
// The words of the 「高级」 fold, which the style sheet shows.
document.documentElement.style.setProperty('--more-label', JSON.stringify(t('展开')));
document.documentElement.style.setProperty('--less-label', JSON.stringify(t('收起')));
const cat = catalog();
let settings: Settings;
let draft: Pick<Settings, 'preset' | 'custom' | 'presetConfig' | 'service'>;
let paired = false;
/** DSH on this computer as it is now (not only whether it was ever paired). */
let dshNow: LinkProbe | 'checking' = 'checking';
let pairMessage: {text: string; ok: boolean} | undefined;
let pairing = false;
let pairCode = '';
let saveNote = '';
/** A newer 小安 on the download site, in words (version.ts). */
let newer: string | undefined;
let pet: PetState = 'off';

const SLOT_HINT: Record<Slot, string> = {recognizer: t('把声音变成文字'), understander: t('决定直接回答还是去做'), speaker: t('把回答读出来'), executor: t('操作页面、完成任务')};

const dirty = () =>
  draft.preset !== settings.preset ||
  draft.service !== settings.service ||
  JSON.stringify(draft.custom) !== JSON.stringify(settings.custom) ||
  JSON.stringify(draft.presetConfig) !== JSON.stringify(settings.presetConfig);

const planNow = () => effectiveSlots({...draft, duplex: settings.duplex, account: settings.account});
const slotsInUse = (): SlotChoices => planNow().slots;

/** Older links (the popup, the side panel, the welcome page) name the sections they had. */
const SECTION_OF: Record<string, string> = {voice: 'general', pair: 'account', sites: 'advanced', recognizer: 'advanced', understander: 'advanced', speaker: 'advanced', executor: 'advanced'};
const sectionNow = () => SECTION_OF[location.hash.slice(1)] ?? location.hash.slice(1);
const SECTIONS: [string, string][] = [['general', t('常用')], ['account', t('账号')], ['avatar', t('形象')], ['advanced', t('高级')]];

function render(): void {
  const style = h('style', {}, AVATAR_CSS);
  const nav = h('nav', {'aria-label': t('设置分区')},
    ...SECTIONS.map(([id, label]) => h('a', {href: `#${id}`, 'aria-current': String(sectionNow() === id)}, label)));
  app.replaceChildren(style, nav, h('main', {}, statusStrip(), newerBanner(), generalSection(), accountSectionAll(), avatarSection(), advancedSection()));
  const target = sectionNow();
  if (target) document.getElementById(target)?.scrollIntoView();
}

const newerBanner = () => newer
  ? h('div', {class: 'box newer', role: 'status'}, h('p', {class: 'small'}, newer, ' ', DISTRIBUTION.updates.page ? h('a', {href: DISTRIBUTION.updates.page, target: '_blank', rel: 'noopener'}, t('打开下载页')) : null))
  : null;

const head = (title: string, lead?: string) => h('div', {class: 'sec-head'}, h('h1', {}, title), lead ? h('p', {class: 'lead'}, lead) : null);

/** Whether it works now, in three facts, each with where to change it. */
function statusStrip(): HTMLElement {
  const plan = effectiveSlots(settings);
  const service = parseService(settings.service);
  const executor = plan.slots.executor?.id;
  const item = (label: string, value: string, tone: 'ok' | 'wait' | 'bad', go: string) =>
    h('a', {class: 'stat', href: `#${go}`}, h('span', {class: 'k'}, label), h('span', {class: 'v'}, h('span', {class: `dot ${tone}`}), value));
  return h('div', {class: 'status', role: 'group', 'aria-label': t('现在的状态')},
    DISTRIBUTION.duplexOnly
      ? item(t('账号'), settings.account ? (settings.account === '试用' ? t('试用账号') : settings.account) : ownModel() ? t('自己部署的 AmphionLive') : t('未登录'), settings.account || ownModel() ? 'ok' : 'wait', 'account')
      : item(t('账号'), settings.account ? settings.account : service ? t('连接码') : t('未登录'), settings.account || service ? 'ok' : 'wait', 'account'),
    item(t('对话'), DISTRIBUTION.duplexOnly ? (plan.missing ? t('还不能对话') : t('全双工')) : plan.duplex ? t('全双工') : plan.missing ? t('三段式（登录后可全双工）') : t('三段式'), plan.duplex && !plan.missing ? 'ok' : 'wait', 'general'),
    item(t('办事'), executor === 'site-dsh' ? (settings.preferLocalDsh && dshNow === 'linked' ? t('这台电脑的 {app}', {app: DISTRIBUTION.dshApp}) : t('云端')) : executor === 'local-dsh' ? (dshNow === 'linked' ? t('这台电脑的 {app}', {app: DISTRIBUTION.dshApp}) : t('这台电脑的 {app} · 没开', {app: DISTRIBUTION.dshApp})) : t('只聊天，不办事'),
      executor === 'local-dsh' && dshNow !== 'linked' && dshNow !== 'checking' ? 'bad' : executor ? 'ok' : 'wait', 'account'));
}

/** Switches that take effect at once. */
function generalSection(): HTMLElement {
  return h('section', {id: 'general'},
    head(t('常用')),
    h('div', {class: 'group'},
      // A build of full duplex only has nothing to switch.
      DISTRIBUTION.duplexOnly ? null : duplexRow(),
      // Where the desktop pet is not part of the install (the open edition), only once it is on.
      DISTRIBUTION.petSwitch || settings.desktopPet ? switchRow(t('桌面宠物'), settings.desktopPet ? PET_STATE_TEXT[pet] : t('小安放到桌面上，网页上不再显示。'), settings.desktopPet, on => saveSettings({desktopPet: on})) : null,
      switchRow(t('跟随当前标签页'), settings.followTab ? t('你切到哪个标签页，小安就看哪个。') : t('一直看开始对话的那个标签页。'), settings.followTab, on => saveSettings({followTab: on}))),
    saveNote ? h('p', {class: 'note', role: 'status'}, saveNote) : null);
}

/** Two questions, each showing only what concerns this person: how 小安 gets in, and who does the work. */
function accountSectionAll(): HTMLElement {
  return h('section', {id: 'account'},
    head(t('账号')), signInPart(),
    DISTRIBUTION.duplexOnly ? null : h('h2', {class: 'sub'}, t('谁来帮你办事')),
    DISTRIBUTION.duplexOnly ? null : pairSection());
}

/** The way in now on top; the other way folded, with what it would give. */
function signInPart(): HTMLElement {
  if (DISTRIBUTION.duplexOnly && HAS_ACCOUNT) return openSignIn();
  const service = parseService(settings.service);
  if (settings.account) {
    return h('div', {class: 'stack'}, account.element(settings.account, '', settings.accountExpired === true),
      service ? h('details', {class: 'more'}, h('summary', {}, t('连接码（尾号 {tail}）先不用', {tail: service.code.slice(-4)})),
        h('p', {class: 'small'}, t('登录期间用你自己的账号；退出登录后再用它。')), serviceBox()) : null);
  }
  // A build without the account login (open source): the connection link only.
  if (!HAS_ACCOUNT) return h('div', {class: 'stack'}, serviceBox());
  if (service) {
    return h('div', {class: 'stack'}, serviceBox(),
      h('details', {class: 'more'}, h('summary', {}, t('有 AmphionLive 账号：改用{login}', {login: DISTRIBUTION.login})),
        account.element('', t('用你自己的账号：小安记住的内容、对话记录和用量都只算你的，不占这个连接码的名额。'))));
  }
  return h('div', {class: 'stack'},
    account.element('', t('用公司{login}，就有自己的账号。', {login: DISTRIBUTION.login})),
    h('details', {class: 'more'}, h('summary', {}, t('收到了{links}？', {links: LINK_NAMES})), serviceBox()));
}

/** The model service of one's own this extension talks to (高级 → 自建模型服务地址); '' none. */
const ownModel = () => settings.presetConfig['livecode-realtime']?.modelUrl?.trim() ?? '';
/** What the service offers here: a trial (its minutes a day), an account login. */
let offered: {trial?: number; login: boolean} | undefined;
let trialBusy = false;
let trialError = '';

/** The open edition: the hosted service (a trial, or an account), or AmphionLive deployed on one's own machine. */
function openSignIn(): HTMLElement {
  if (settings.account) return h('div', {class: 'stack'}, account.element(settings.account, '', settings.accountExpired === true, false, settings.accountId));
  if (!offered) void Promise.all([trialOffered(), loginOffered()]).then(([trial, login]) => { offered = {...(trial !== undefined ? {trial} : {}), login}; render(); });
  const model = ownModel();
  const tryIt = async () => {
    trialBusy = true;
    trialError = '';
    render();
    try {
      await saveAccount(await startTrial());
      settings = await loadSettings();
    } catch (e) {
      trialError = (e as Error).message;
    }
    trialBusy = false;
    render();
  };
  return h('div', {class: 'stack'},
    model ? h('div', {class: 'box'}, h('div', {class: 'row'}, h('span', {class: 'dot ok'}), h('b', {}, t('正在用自己部署的 AmphionLive'))),
      h('p', {class: 'small'}, t('对话直接连 {url}，不用账号。在下面「高级」里改地址或清空。', {url: model}))) : null,
    offered?.trial !== undefined ? h('div', {class: 'box'}, h('b', {}, t('免注册试用')),
      h('p', {class: 'small'}, offered.trial ? t('不用注册，每天可以用 {n} 分钟。', {n: offered.trial}) : t('不用注册，点一下就能说话。')),
      h('div', {class: 'row'}, h('button', {class: model ? 'btn btn-quiet' : 'btn btn-primary', disabled: trialBusy, onclick: () => void tryIt()}, trialBusy ? t('正在准备…') : t('开始试用'))),
      trialError ? h('div', {class: 'error-text', role: 'alert'}, trialError) : null) : null,
    offered?.login ? account.element('', t('登录后用你自己的账号和时长。'), false, true) : null,
    model ? null : h('p', {class: 'small'}, t('也可以用自己部署的 AmphionLive：在下面「高级」里填模型服务地址。')));
}

let serviceDraft: string | undefined;
let serviceProblem = '';

/** The connection link: shown by its end only, replaced or removed on its own. */
function serviceBox(): HTMLElement {
  const now = parseService(settings.service);
  const editing = serviceDraft !== undefined;
  const save = async () => {
    const raw = (serviceDraft ?? '').trim();
    // A trial link stands for a connection link (trial.ts); an invite needs a name: the welcome page asks.
    if (raw && inviteCode(raw)) {
      serviceProblem = t('这是邀请链接：请到欢迎页粘贴，它会让你填个名字、建自己的账号。');
      return render();
    }
    const value = trialService(raw) ?? raw;
    if (value && !parseService(value)) {
      serviceProblem = t('不是完整的{link}，请粘贴收到的一整行', {link: LINK_NAME});
      return render();
    }
    settings = await saveSettings({service: value});
    draft.service = settings.service;
    serviceDraft = undefined;
    serviceProblem = '';
    saveNote = value ? t('连接码已保存，下次开始对话时生效') : t('连接码已移除，下次开始对话时生效');
    render();
  };
  return h('div', {class: 'box', id: 'service'},
    h('div', {class: 'row spread'},
      h('div', {}, h('b', {}, now ? LINK_NAME.charAt(0).toUpperCase() + LINK_NAME.slice(1) : t('收到了{links}？', {links: LINK_NAMES})),
        h('p', {class: 'small'}, now ? t('正在用（尾号 {tail}）：别人发给你的，用的是对方开通的服务。', {tail: now.code.slice(-4)}) : t('整行粘贴进来就能用。邀请链接请在欢迎页里用（要填名字）。'))),
      editing ? null : h('div', {class: 'row'},
        h('button', {class: 'btn btn-quiet', onclick: () => { serviceDraft = ''; render(); document.getElementById('service-input')?.focus(); }}, now ? t('更换') : t('粘贴')),
        now ? h('button', {class: 'btn btn-quiet', onclick: () => { serviceDraft = ''; void save(); }}, t('移除')) : null)),
    editing ? h('div', {class: 'row wrap'},
      h('input', {class: 'input grow-input', id: 'service-input', type: 'password', autocomplete: 'off', 'aria-label': t('连接码'), placeholder: 'https://…/xiaoan#…',
        value: serviceDraft, oninput: (e: Event) => { serviceDraft = (e.target as HTMLInputElement).value; }}),
      h('button', {class: 'btn btn-primary', onclick: () => void save()}, t('保存连接码')),
      h('button', {class: 'btn btn-quiet', onclick: () => { serviceDraft = undefined; serviceProblem = ''; render(); }}, t('取消'))) : null,
    serviceProblem ? h('div', {class: 'error-text', role: 'alert'}, serviceProblem) : null);
}

/** Choosing each part, and keys of one's own: what most people never need. Saved by its own button. */
function advancedSection(): HTMLElement {
  const custom = draft.preset === 'custom';
  const seg = h('div', {class: 'seg', role: 'group', 'aria-label': t('对话由什么组成')},
    ...([['auto', t('自动选择（推荐）')], ['custom', t('自己选每一环')]] as const).map(([id, label]) =>
      h('button', {'aria-pressed': String(draft.preset === id), onclick: () => { draft.preset = id; render(); }}, label)));
  const slots = slotsInUse();
  const one = !custom && slots.recognizer.id === slots.speaker.id;
  const rows = (one ? (['recognizer', 'executor'] as const) : (['recognizer', 'understander', 'speaker', 'executor'] as const)).map(slot => slotRow(slot, slots, custom, one && slot === 'recognizer'));
  // Unchanged, a build of full duplex only says what is missing elsewhere (the status, the popup): no red here.
  const problems = choiceProblems(cat, slots);
  const saveBar = h('div', {class: 'save-bar'},
    h('span', {class: 'note'}, problems.length && (dirty() || !DISTRIBUTION.duplexOnly) ? h('span', {class: 'error-text'}, problems[0]!) : dirty() ? h('span', {}, h('span', {class: 'dot wait'}), ' ', t('高级设置有改动，还没保存')) : ''),
    h('div', {class: 'row'},
      h('button', {class: 'btn btn-quiet', disabled: !dirty(), onclick: () => { draft = {preset: settings.preset, custom: structuredClone(settings.custom), presetConfig: structuredClone(settings.presetConfig), service: settings.service}; render(); }}, t('还原')),
      h('button', {class: 'btn btn-primary', disabled: !dirty() || problems.length > 0, onclick: save}, t('保存高级设置'))));
  const open = custom || dirty() || sectionNow() === 'advanced' || location.hash === '#sites';
  return h('section', {id: 'advanced'},
    h('details', {class: 'advanced', ...(open ? {open: true} : {})},
      h('summary', {}, h('span', {class: 'sec-title'}, t('高级')), h('span', {class: 'lead'}, DISTRIBUTION.duplexOnly ? (DISTRIBUTION.fourhzDsh ? t('记住的网站、4Hz API Key、自建模型服务地址、执行端。一般不用动。') : t('自己部署的 AmphionLive、这台电脑的 {app}、记住的网站。一般不用动。', {app: DISTRIBUTION.dshApp})) : t('记住的网站、自己选识别和朗读方式、自己的密钥。一般不用动。'))),
      h('div', {class: 'adv-body'}, DISTRIBUTION.duplexOnly ? h('div', {class: 'stack'}, h('b', {class: 'sub'}, t('谁来帮你办事')), pairSection()) : null, sitesBox(), seg, ...rows, ...(custom ? [] : [keysBox()]), saveBar, diagnosticsBox())));
}

/** 复制诊断信息: the last conversations and the session host's log, with the settings that shape them. */
let diagNote: {text: string; ok: boolean} | undefined;
let diagCopying = false;
let diagFallback = '';

async function diagnosticsText(): Promise<string> {
  await chrome.runtime.sendMessage({type: 'core.ensure'} satisfies WorkerMessage).catch(() => undefined);
  const live = await chrome.runtime.sendMessage({target: 'offscreen', type: 'diagnostics'} satisfies OffscreenMessage).catch(() => undefined);
  const stored = (await chrome.storage.local.get(DIAGNOSTICS_KEY))[DIAGNOSTICS_KEY];
  const log = typeof live === 'string' && live ? live : Array.isArray(stored) ? stored.join('\n') : '';
  const plan = effectiveSlots(settings);
  const head = [
    `小安 ${chrome.runtime.getManifest().version}，${new Date().toLocaleString('zh-CN')}`,
    navigator.userAgent,
    `方式：${plan.label}${plan.duplex ? '，全双工' : '，三段式'}；${(['recognizer', 'understander', 'speaker', 'executor'] as const).map(slot => plan.slots[slot]?.id ?? '无').join(' / ')}`,
    `${DISTRIBUTION.login}：${settings.account ? '有' : '无'}；连接码：${settings.service ? '有' : '无'}；${DISTRIBUTION.dshApp}：${paired ? '已连接' : '未连接'}；本机优先：${settings.preferLocalDsh ? '开' : '关'}；${DISTRIBUTION.dshApp} 用浏览器：${settings.remoteBrowser ? '开' : '关'}；跟随标签页：${settings.followTab ? '开' : '关'}；桌面宠物：${settings.desktopPet ? PET_STATE_TEXT[pet] : '关'}；形象：${settings.avatar}`,
  ];
  return `${head.join('\n')}\n\n${log || t('（还没有记录：开始一次对话后再复制）')}\n`;
}

async function copyDiagnostics(): Promise<void> {
  if (diagCopying) return;
  diagCopying = true;
  diagNote = undefined;
  diagFallback = '';
  refreshDiag();
  try {
    const text = await diagnosticsText();
    try {
      await navigator.clipboard.writeText(text);
      diagNote = {text: t('已复制 {count} 行，可以粘贴到问题反馈里', {count: text.split('\n').length}), ok: true};
    } catch {
      // The clipboard refused (the page lost focus): the text is shown to be copied by hand.
      diagFallback = text;
      diagNote = {text: t('没能自动复制。下面的内容已全选，按 ⌘C 复制'), ok: false};
    }
  } catch (error) {
    diagNote = {text: t('读取记录失败：{error}。请重试', {error: String((error as Error).message ?? error)}), ok: false};
  } finally {
    diagCopying = false;
    refreshDiag();
  }
}

function diagnosticsBox(): HTMLElement {
  const box = h('div', {class: 'diag', id: 'diag'},
    h('h2', {}, t('诊断信息')),
    h('p', {class: 'lead'}, t('遇到问题时复制下来发给维护的同事：包括最近几次对话的文字、网站地址和运行记录，不含密钥和登录信息。只复制到剪贴板，不会自动发送。')),
    h('div', {class: 'row'},
      h('button', {class: 'btn btn-quiet', disabled: diagCopying, onclick: () => void copyDiagnostics()}, diagCopying ? t('正在读取…') : t('复制诊断信息')),
      diagNote ? h('span', {class: diagNote.ok ? 'note' : 'error-text', role: 'status'}, diagNote.text) : null),
    diagFallback ? h('textarea', {class: 'input diag-text', readonly: true, rows: '8', 'aria-label': t('诊断信息')}) : null);
  const area = box.querySelector('textarea');
  if (area) {
    area.value = diagFallback;
    queueMicrotask(() => { area.focus(); area.select(); });
  }
  return box;
}

const refreshDiag = () => document.getElementById('diag')?.replaceWith(diagnosticsBox());

const account = new AccountBox(async () => {
  settings = await loadSettings();
  saveNote = settings.account ? t('已登录：{name}，下次开始对话时生效', {name: settings.account}) : t('已退出登录，下次开始对话时生效');
  render();
}, () => render());


/** Takes effect by itself: a switch that had to be saved would look on and not be. */
function duplexRow(): HTMLElement {
  return h('label', {class: 'switch-row'},
    h('div', {}, h('b', {}, t('全双工对话')), h('small', {}, planNow().missing ?? (settings.duplex
      ? t('边听边说，可以随时打断。')
      : t('先听你说完，再想，再说。')))),
    h('input', {type: 'checkbox', class: 'sw', checked: settings.duplex, onchange: async (e: Event) => {
      settings = await saveSettings({duplex: (e.target as HTMLInputElement).checked});
      // A conversation going on changes over now, after the task at hand.
      void chrome.runtime.sendMessage({target: 'offscreen', type: 'mode.changed'} satisfies OffscreenMessage).catch(() => undefined);
      saveNote = settings.duplex ? t('已打开全双工，正在进行的对话马上切换') : t('已关闭全双工，正在进行的对话马上切换');
      render();
    }}));
}

/** What an administrator or an account of one's own gives; none of it is needed to talk. */
function keysBox(): HTMLElement {
  const key = (id: string, label: string, placeholder: string, field = 'apiKey') => h('label', {}, h('span', {class: 'label'}, label),
    h('input', {class: 'input', type: field === 'apiKey' || field === 'fourhzKey' ? 'password' : 'text', autocomplete: 'off', placeholder, value: draft.presetConfig[id]?.[field] ?? '',
      oninput: (e: Event) => {
        draft.presetConfig = {...draft.presetConfig, [id]: {...draft.presetConfig[id], [field]: (e.target as HTMLInputElement).value.trim()}};
        refreshBar();
      }}));
  // The open-source build: AmphionLive's hosted accounts above; here a 4Hz account's limited trial, or a
  // model service of one's own.
  if (DISTRIBUTION.fourhzDsh) {
    const region = draft.presetConfig['livecode-realtime']?.fourhzRegion === 'cn' ? 'cn' : 'ai';
    return h('div', {class: 'keys'}, h('h2', {}, t('没有账号时（选填）')),
      h('p', {class: 'small'}, t('在 fourhz.cn（国内）或 fourhz.ai（海外）注册 4Hz 账号，到控制台「API Keys」新建一个 Key，就能限时体验：单次和每天的时长、同时通话数都有限。登录了账号或用连接链接时，不用它。')),
      key('livecode-realtime', '4Hz API Key', 'sk-…', 'fourhzKey'),
      h('label', {}, h('span', {class: 'label'}, t('4Hz 账号在哪注册的')),
        h('select', {class: 'select', onchange: (e: Event) => {
          draft.presetConfig = {...draft.presetConfig, 'livecode-realtime': {...draft.presetConfig['livecode-realtime'], fourhzRegion: (e.target as HTMLSelectElement).value}};
          refreshBar();
        }}, h('option', {value: 'ai', selected: region === 'ai'}, t('fourhz.ai（海外）')), h('option', {value: 'cn', selected: region === 'cn'}, t('fourhz.cn（国内）')))),
      key('livecode-realtime', t('自建模型服务地址（全双工直接连它，不用账号和 Key）'), 'ws://127.0.0.1:8765', 'modelUrl'));
  }
  // The open edition: AmphionLive deployed on one's own machine, reached as it is.
  if (DISTRIBUTION.duplexOnly) {
    return h('div', {class: 'keys'}, h('h2', {}, t('自己部署的 AmphionLive（选填）')),
      h('p', {class: 'small'}, t('在自己的 GPU 机器上启动 AmphionLive 模型服务（一定要加 --user-asr），把地址填在这里：对话直接连它，不用账号。')),
      key('livecode-realtime', t('自建模型服务地址'), 'ws://127.0.0.1:8765', 'modelUrl'));
  }
  return h('div', {class: 'keys'}, h('h2', {}, t('自己的密钥（选填）')),
    // A build without the company's voice: a model service of one's own, reached as it is (a hosted
    // gateway lets in only the extensions it lists, so a key of one's own goes on a server, not here).
    DISTRIBUTION.gateway
      ? key('livecode-realtime', t('AmphionLive 密钥（SK，填了就用自己的账号）'), 'lck_…')
      : key('livecode-realtime', t('自建模型服务地址（全双工直接连它，不用密钥）'), 'ws://127.0.0.1:8765', 'modelUrl'),
    key('fourhz', t('四赫兹 API Key（没有连接码时，三段式用它识别）'), 'sk-…'));
}

const refreshBar = () => document.querySelector('.save-bar')?.replaceWith(advancedSection().querySelector('.save-bar')!);

function slotRow(slot: Slot, slots: SlotChoices, editable: boolean, whole = false): HTMLElement {
  const choice = slots[slot];
  const metas = cat.list(slot);
  const meta = choice ? metas.find(m => m.id === choice.id) : undefined;
  const name = h('div', {class: 'name'}, whole ? t('对话') : SLOT_LABEL[slot], h('small', {}, whole ? t('听、想、说由一个模型完成') : SLOT_HINT[slot]));
  if (!editable) {
    return h('div', {class: 'slot'}, name, h('div', {},
      h('div', {class: 'fixed'}, meta?.label ?? t('不使用')),
      meta ? h('div', {class: 'note', style: 'margin-top:6px'}, icon('info', 14), meta.dataFlow(choice!.config)) : null));
  }
  const select = h('select', {class: 'select', 'aria-label': t('{slot}方式', {slot: SLOT_LABEL[slot]}), onchange: (e: Event) => {
    const id = (e.target as HTMLSelectElement).value;
    if (slot === 'executor' && id === '') delete draft.custom.executor;
    else draft.custom[slot] = {id, config: {}};
    render();
  }},
  ...(slot === 'executor' ? [h('option', {value: '', selected: !choice}, t('不使用执行端（只能问答）'))] : []),
  ...metas.map(m => h('option', {value: m.id, selected: m.id === choice?.id}, m.label)));
  return h('div', {class: 'slot', id: slot}, name, h('div', {}, select,
    meta?.fields.length ? fields(slot, meta) : null,
    meta ? h('div', {class: 'note', style: 'margin-top:6px'}, icon('info', 14), meta.dataFlow(choice!.config)) : null));
}

function fields(slot: Slot, meta: ImplMeta): HTMLElement {
  const values = draft.custom[slot]!.config;
  const set = (key: string, value: string) => {
    draft.custom[slot] = {...draft.custom[slot]!, config: {...draft.custom[slot]!.config, [key]: value}};
  };
  return h('div', {class: 'fields'}, ...meta.fields.map(field =>
    h('label', {}, h('span', {class: 'label'}, field.required ? field.label : t('{label}（选填）', {label: field.label})),
      h('input', {class: 'input', type: field.kind === 'secret' ? 'password' : field.kind === 'url' ? 'url' : 'text', autocomplete: 'off',
        placeholder: field.placeholder ?? '', value: values[field.key] ?? '',
        oninput: (e: Event) => {
          set(field.key, (e.target as HTMLInputElement).value);
          // Re-render only the save bar state, so typing keeps focus.
          refreshBar();
        }}),
      field.help ? h('span', {class: 'label', style: 'margin-top:4px'}, field.help) : null)));
}

async function save(): Promise<void> {
  settings = await saveSettings({preset: draft.preset, custom: structuredClone(draft.custom), presetConfig: structuredClone(draft.presetConfig), service: draft.service});
  saveNote = t('高级设置已保存，下次开始对话时生效');
  render();
}

function pairSection(): HTMLElement {
  const executor = slotsInUse().executor?.id;
  // Without a service it is the only one; with one, it is preferred while it runs.
  const usesLocal = executor === 'local-dsh';
  const prefers = executor === 'site-dsh' && settings.preferLocalDsh;
  const live = dshNow === 'linked';
  // No DSH here and never paired (most people): one line, nothing to switch.
  if (!paired && dshNow !== 'unpaired' && dshNow !== 'linked') {
    return h('div', {class: 'box', id: 'pair'}, h('b', {}, t('云端')),
      h('p', {class: 'small'}, usesLocal
        ? t('先在上面选一种方式连上，之后由云端帮你读网页、填表、点按钮。')
        : t('帮你读网页、填表、点按钮。')),
      h('p', {class: 'small'}, t('想让小安也办电脑上的事（文件、命令、应用）：装上 {app}，{add}。', {app: DISTRIBUTION.dshApp, add: DISTRIBUTION.dshAdd})));
  }
  const about = dshNow === 'checking' ? t('正在看 {app} 开着没有…', {app: DISTRIBUTION.dshApp})
    : live ? (usesLocal || prefers ? t('开着，事情交给它办：网页和电脑上的事都能做。') : t('开着，但现在用的是云端（下面的开关可改）。'))
      : paired ? (usesLocal ? t('{app} 现在没开，小安办不了事：请打开 {app}。', {app: DISTRIBUTION.dshApp}) : t('{app} 现在没开，事情先交给云端办。', {app: DISTRIBUTION.dshApp}))
        : dshNow === 'unpaired' ? t('{app} 开着，但还不认识小安：{add}，或用下面的配对码连上。', {app: DISTRIBUTION.dshApp, add: DISTRIBUTION.dshAdd})
          : t('还没连上，现在小安办不了事：先打开 {app}。', {app: DISTRIBUTION.dshApp});
  const head = h('div', {class: 'row spread'},
    h('div', {}, h('b', {}, t('这台电脑的 {app}', {app: DISTRIBUTION.dshApp})), h('p', {class: 'small'}, about)),
    live ? h('span', {class: 'chip'}, h('span', {class: 'dot ok'}), t('开着')) : paired && dshNow === 'offline' ? h('span', {class: 'chip'}, h('span', {class: 'dot wait'}), t('没开')) : null);
  const prefer = executor === 'site-dsh' ? switchRow(t('有这台电脑的 {app} 时交给它', {app: DISTRIBUTION.dshApp}), settings.preferLocalDsh
    ? t('{app} 开着时交给它办，网页和电脑上的事都能做；关着时用服务器上的。', {app: DISTRIBUTION.dshApp})
    : t('总是交给云端，只能办网页上的事。'), settings.preferLocalDsh, on => saveSettings({preferLocalDsh: on})) : null;
  prefer?.classList.add('inset');
  const remote = switchRow(t('允许 {app} 使用这台电脑的浏览器', {app: DISTRIBUTION.dshApp}), settings.remoteBrowser
    ? t('没在对话时，电脑和手机上的 {app} 也能让小安操作网页；提交、付款之前先问你。', {app: DISTRIBUTION.dshApp})
    : t('只有和小安对话时，{app} 才能操作网页。', {app: DISTRIBUTION.dshApp}), settings.remoteBrowser, on => saveSettings({remoteBrowser: on}));
  remote.classList.add('inset');
  if (paired) {
    return h('div', {class: 'box', id: 'pair'}, head, prefer, remote,
      pairMessage?.ok ? h('div', {class: 'note', role: 'status'}, pairMessage.text) : null,
      h('details', {class: 'more'}, h('summary', {}, t('断开连接')),
        h('p', {class: 'small'}, t('断开后，要在 {app} 里执行 /browser-link pair 重新配对。', {app: DISTRIBUTION.dshApp})),
        h('button', {class: 'btn btn-danger', onclick: async () => { await implStorage().set(TOKEN_KEY, undefined); await implStorage().set(TRUSTED_KEY, undefined); paired = false; pairMessage = undefined; render(); }}, t('断开这台电脑的 {app}', {app: DISTRIBUTION.dshApp}))));
  }
  const code = h('input', {class: 'input otp', inputmode: 'numeric', maxlength: 6, placeholder: t('6 位数字'), 'aria-label': t('配对码'), autocomplete: 'off',
    value: pairCode, oninput: (e: Event) => { pairCode = (e.target as HTMLInputElement).value.replace(/\D/g, ''); }});
  const button = h('button', {class: 'btn btn-primary', disabled: pairing, onclick: async () => {
    pairing = true;
    pairMessage = undefined;
    render();
    try {
      const name = await pairLocalDsh(pairCode, extensionEnv(), localPort());
      pairCode = '';
      paired = true;
      pairMessage = {text: t('已连接这台电脑的 {app}（{name}）', {app: DISTRIBUTION.dshApp, name}), ok: true};
      // DSH may now use this browser when nobody talks to 小安 (if that is switched on).
      void chrome.runtime.sendMessage({target: 'offscreen', type: 'standing'} satisfies OffscreenMessage).catch(() => undefined);
    } catch (error) {
      pairMessage = {text: (error as Error).message, ok: false};
    } finally {
      pairing = false;
      render();
    }
  }}, pairing ? t('正在连接…') : t('连接'));
  return h('div', {class: 'box', id: 'pair'}, head, prefer, remote,
    h('details', {class: 'more', ...(usesLocal || pairMessage ? {open: true} : {})}, h('summary', {}, t('手动安装的：用配对码连接')),
      h('p', {class: 'small'}, t('在 {app} 里执行 /browser-link pair，把显示的 6 位数字填在这里。', {app: DISTRIBUTION.dshApp})),
      h('div', {class: 'row wrap'}, code, button)),
    pairMessage ? h('div', {class: pairMessage.ok ? 'note' : 'error-text', role: pairMessage.ok ? 'status' : 'alert'}, pairMessage.text) : null);
}

function localPort(): number | undefined {
  // The DSH on this computer: its own slot's port, or the one set for it while a service is in use.
  const port = Number(slotsInUse().executor?.config.port ?? draft.presetConfig['local-dsh']?.port);
  return Number.isInteger(port) && port > 1023 ? port : undefined;
}

/** Takes effect by itself. */
const switchRow = (title: string, about: string, checked: boolean, change: (on: boolean) => Promise<Settings>) => h('label', {class: 'switch-row'},
  h('div', {}, h('b', {}, title), h('small', {}, about)),
  h('input', {type: 'checkbox', class: 'sw', checked, onchange: async (e: Event) => {
    settings = await change((e.target as HTMLInputElement).checked);
    render();
  }}));

/** Which sites 小安 may operate, and the ones she was told about once: allowed, stopped, or not shown on. */
function sitesBox(): HTMLElement | null {
  const all = switchRow(t('所有网站都可以操作'), settings.allSites
    ? t('小安直接查看和操作你打开的网页，不用每个网站先允许；提交、付款、删除之前仍会先问你。')
    : t('每个网站第一次要查看或操作时先问你。'), settings.allSites, on => saveSettings({allSites: on}));
  const list = (title: string, sites: string[], remove: (origin: string) => Promise<Settings>) => sites.length
    ? h('div', {}, h('h2', {}, t('{title}（{count}）', {title, count: sites.length})),
      h('div', {class: 'list'}, ...sites.map(origin => h('div', {class: 'item'}, origin.replace(/^https?:\/\//, ''),
        h('button', {class: 'icon-btn', 'aria-label': t('移除 {site}', {site: origin}), onclick: async () => { settings = await remove(origin); render(); }}, icon('x', 16))))))
    : null;
  const allowed = settings.allSites ? null : list(t('不用再问就能操作的网站'), settings.allowedSites, origin => saveSettings({allowedSites: settings.allowedSites.filter(o => o !== origin)}));
  const blocked = list(t('不让小安操作的网站'), settings.blockedSites, origin => saveSettings({blockedSites: settings.blockedSites.filter(o => o !== origin)}));
  const hidden = list(t('不显示小安的网站'), settings.hiddenSites, origin => saveSettings({hiddenSites: settings.hiddenSites.filter(o => o !== origin)}));
  return h('div', {class: 'sites', id: 'sites'}, all, allowed, blocked, hidden);
}

let packs: AvatarPack[] = [];
let packProblems: string[] = [];

function avatarSection(): HTMLElement {
  const none = h('button', {class: 'avatar-card', 'aria-pressed': String(settings.avatarHidden), onclick: async () => {
    settings = await saveSettings({avatarHidden: true});
    render();
  }}, h('div', {class: 'stage'}, icon('eye-off', 36)), h('b', {}, t('网页上不显示')), h('small', {}, t('对话时只显示状态条和确认卡；点工具栏的小安或按快捷键开始对话')));
  const card = (choice: AvatarChoice, drawn: AvatarKind | AvatarPack, title: string, sub: string) => {
    const avatar = createAvatar(drawn);
    avatar.update({phase: 'listening'});
    avatar.element.tabIndex = -1;
    avatar.element.removeAttribute('role');
    return h('button', {class: 'avatar-card', 'aria-pressed': String(!settings.avatarHidden && settings.avatar === choice), onclick: async () => {
      settings = await saveSettings({avatar: choice, avatarPicked: true, avatarHidden: false});
      render();
    }}, h('div', {class: 'stage'}, avatar.element), h('b', {}, title), h('small', {}, sub));
  };
  const file = h('input', {type: 'file', accept: '.json,application/json', hidden: true, 'aria-label': t('形象文件')}) as HTMLInputElement;
  file.addEventListener('change', async () => {
    const chosen = file.files?.[0];
    if (!chosen) return;
    const added = chosen.size > MAX_PACK_BYTES ? {problems: [t('文件太大，最多 3 MB')]} : await addPack(await chosen.text());
    packProblems = 'problems' in added ? added.problems : [];
    packs = await loadPacks();
    if ('pack' in added) settings = await saveSettings({avatar: `pack:${added.pack.id}`, avatarPicked: true, avatarHidden: false});
    render();
  });
  const own = packs.map(pack => h('div', {class: 'avatar-own'},
    card(`pack:${pack.id}`, pack, pack.name, [pack.author ? t('作者：{name}', {name: pack.author}) : '', pack.license ?? ''].filter(Boolean).join(' · ') || t('自己添加的形象')),
    h('button', {class: 'btn btn-quiet', onclick: async () => {
      await removePack(pack.id);
      packs = await loadPacks();
      if (settings.avatar === `pack:${pack.id}`) settings = await saveSettings({avatar: DISTRIBUTION.avatar});
      render();
    }}, t('删除「{name}」', {name: pack.name}))));
  return h('section', {id: 'avatar'},
    head(t('形象'), DISTRIBUTION.petSwitch ? t('点一下就换，网页上和桌面宠物用同一个。') : undefined),
    h('div', {class: 'avatars'}, ...offeredAvatars().map(a => card(a.kind, a.kind, a.name, a.about)), none),
    ...(own.length ? [h('div', {class: 'avatars'}, ...own)] : []),
    h('details', {class: 'more', ...(packProblems.length ? {open: true} : {})}, h('summary', {}, t('添加自己做的形象')),
      h('p', {class: 'small'}, t('形象文件（.json，最多 3 MB），只存在这台电脑上。')),
      ...(packProblems.length ? [h('div', {class: 'problems', role: 'alert'}, h('b', {}, t('这个文件用不了')), h('ul', {}, ...packProblems.map(p => h('li', {}, p))))] : []),
      h('div', {class: 'row'}, h('button', {class: 'btn btn-quiet', onclick: () => file.click()}, t('添加形象文件')), file)));
}

window.addEventListener('hashchange', render);
void (async () => {
  // A newer 小安 on disk is taken up now (the installer just ran, say).
  void chrome.runtime.sendMessage({type: 'update.check'}).catch(() => undefined);
  settings = await loadSettings();
  packs = await loadPacks();
  await loadWhale();
  pet = await petState();
  onPetState(async state => {
    pet = state;
    // It can be hidden from its own menu.
    settings = await loadSettings();
    render();
  });
  draft = {preset: settings.preset, custom: structuredClone(settings.custom), presetConfig: structuredClone(settings.presetConfig), service: settings.service};
  paired = await isLinked(implStorage());
  newer = await newerNote();
  render();
  // Whether DSH is running now: looked at once the page shows.
  dshNow = await probeLocalDsh(extensionEnv(), localPort()).catch(() => 'offline' as const);
  render();
})();
