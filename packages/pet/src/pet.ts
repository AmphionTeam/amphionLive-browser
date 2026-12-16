/**
 * AmphionLive on the desktop, as a device: shows the state, the caption and the question, and passes on
 * what the user does. It decides nothing; the conversation is the extension's.
 */
import {connectDevice, type Device, type Question} from '@littlea/device/client';
import type {DeviceTransport} from '@littlea/device/host';
import {AVATAR_CSS, PHASE_LABEL, createAvatar, isBuiltinAvatar, onAssistedClick, type AvatarKind, type AvatarPack, type AvatarRenderer, type Phase} from '@littlea/kit';
import {DISTRIBUTION, t} from '@littlea/kit';

export interface PetWindow {
  /** The size it needs, the avatar's own, and where it can be clicked: the rest lets clicks through. */
  fit(size: {w: number; h: number; aw: number; ah: number}, boxes: number[][]): void;
  drag(): void;
  /** Alone on the desktop (the browser quit): opens it again. */
  open?(): void;
  /** Goes away for now; it comes back with the browser. */
  quit?(): void;
  /** Back to the bottom right corner of the main screen (an older program ignores it). */
  home?(): void;
}

declare const __PET_VERSION__: string | undefined;
/** Its release, told to the extension (and so to Amphion Work) in its own module's configuration. */
export const PET_VERSION = typeof __PET_VERSION__ === 'string' ? __PET_VERSION__ : '0.0.0';

export const MANIFEST = {
  schema: 'xiaoan-device/1',
  id: 'xiaoan-pet',
  name: '桌面宠物',
  description: 'macOS 桌面上的 AmphionLive，经 Chrome 原生消息接入',
  owner: '安菲翁',
  modules: {state: {captions: true}, sensors: {events: ['tap']}, confirm: {}, 'x-xiaoan.pet': {version: PET_VERSION}},
};

/** Said for a moment before it hides: where it comes back from. */
export const HIDE_NOTE = t('好的，先藏起来。想叫我回来：{where}Chrome 工具栏里的 AmphionLive', {where: DISTRIBUTION.petSwitch});
const HIDE_NOTE_MS = 4000;
/** After the reason, when a tap on a pet that has a problem tries again. */
export const RETRY_NOTE = t('我再试一次；还不行的话，右键我选「设置」看看。');

/** As on a page: a reply stays this long after it is complete. */
const LINGER_MS = 12_000;
const ISSUE_MS = 15_000;
/** "正在打开 Chrome…" stays this long; then it says "点我打开" again. */
const OPENING_MS = 15_000;
const DRAG_PX = 4;

const CSS = `
html, body { margin: 0; background: transparent; overflow: hidden; -webkit-user-select: none; user-select: none; cursor: default; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.root { position: absolute; display: flex; flex-direction: column; gap: 8px; padding: 8px; width: max-content; max-width: 336px;
  font: 14px/1.6 "PingFang SC", system-ui, sans-serif; color: #1D2129; }
.root[data-side="right"] { right: 0; align-items: flex-end; }
.root[data-side="left"] { left: 0; align-items: flex-start; }
.root[data-stack="above"] { bottom: 0; }
.root[data-stack="below"] { top: 0; flex-direction: column-reverse; }
.row { display: flex; align-items: center; gap: 8px; }
.root[data-side="left"] .row { flex-direction: row-reverse; }
.pill { min-height: 28px; padding: 4px 12px; border-radius: 14px; background: #FFFFFF; color: #3D4450; font-size: 13px; line-height: 20px; max-width: 260px;
  white-space: normal; overflow-wrap: anywhere; border: 1px solid #E2E5EA; }
.pill[data-tone="bad"] { color: #B3261E; }
.box { background: #FFFFFF; border: 1px solid #E2E5EA; box-shadow: 0 4px 14px rgba(16,24,40,.12); border-radius: 14px; padding: 10px 14px; max-width: 320px; word-break: break-word; }
.who { font-size: 11px; color: #5F6773; }
.text { max-height: 160px; overflow-y: auto; white-space: pre-wrap; }
.card { width: 300px; border-color: #F1D29A; box-shadow: 0 8px 24px rgba(16,24,40,.14); }
.card b { color: #8A5200; font-size: 15px; }
.card p { margin: 6px 0 12px; font-size: 13px; color: #3D4450; white-space: pre-wrap; max-height: 130px; overflow-y: auto; }
.card .btns { display: flex; gap: 8px; }
button { font: 500 13px/1 "PingFang SC", system-ui, sans-serif; border: 0; border-radius: 10px; min-height: 36px; padding: 0 12px; background: #F0F2F5; color: #1D2129; }
button:focus-visible { outline: 2px solid #B86A00; outline-offset: 1px; }
.card button { flex: 1; border: 1px solid #CBD1D9; }
.card button.yes { background: #F2A93B; border-color: #F2A93B; color: #2B1A00; }
.menu { padding: 6px; width: 170px; display: flex; flex-direction: column; border-radius: 12px; }
.menu button { text-align: left; background: transparent; color: #3D4450; font-weight: 400; border-radius: 8px; }
.menu button:hover { background: #E2E5EA; color: #1D2129; }
.avatar { flex: none; }
${AVATAR_CSS}`;

interface Status {
  label: string;
  issue: string;
  muted: boolean;
  busy: boolean;
  /** The task is a conversation in Amphion Work: the menu offers to show it there. */
  openable: boolean;
  /** Something only the user can fix stands until it is fixed (the account login ran out): its issue stays. */
  need?: 'login';
}

export class DesktopPet {
  private readonly root: HTMLElement;
  private readonly bubble: HTMLElement;
  private readonly who: HTMLElement;
  private readonly text: HTMLElement;
  private readonly card: HTMLElement;
  private readonly menu: HTMLElement;
  private readonly pill: HTMLElement;
  private readonly row: HTMLElement;
  private avatar: AvatarRenderer;
  private device: Device | undefined;
  private phase: Phase = 'off';
  private status: Status = {label: '', issue: '', muted: false, busy: false, openable: false};
  private question: {id: string; answer(approve: boolean): void} | undefined;
  private linger: ReturnType<typeof setTimeout> | undefined;
  private issueTimer: ReturnType<typeof setTimeout> | undefined;
  private issueSeen = '';
  /** The browser quit: its name while the pet stays alone, and whether it is being opened. */
  private aloneWith = '';
  private opening = false;
  private openingTimer: ReturnType<typeof setTimeout> | undefined;
  private wakeWhenJoined = false;

  constructor(
    private readonly doc: Document,
    private readonly transport: DeviceTransport,
    private readonly frame: PetWindow
  ) {
    const make = (className: string, parent?: HTMLElement) => {
      const element = doc.createElement('div');
      element.className = className;
      parent?.append(element);
      return element;
    };
    const style = doc.createElement('style');
    style.textContent = CSS;
    doc.head.append(style);
    this.root = make('root', doc.body);
    this.root.dataset.side = 'right';
    this.root.dataset.stack = 'above';
    this.menu = make('box menu', this.root);
    this.menu.setAttribute('role', 'menu');
    this.menu.hidden = true;
    this.card = make('box card', this.root);
    this.card.setAttribute('role', 'alertdialog');
    this.card.hidden = true;
    this.bubble = make('box', this.root);
    this.bubble.hidden = true;
    this.bubble.setAttribute('aria-live', 'polite');
    this.who = make('who', this.bubble);
    this.text = make('text', this.bubble);
    this.row = make('row', this.root);
    this.pill = make('pill', this.row);
    this.pill.setAttribute('role', 'status');
    this.pill.hidden = true;
    this.avatar = createAvatar('whale', doc);
    this.row.append(this.avatar.element);
    this.bind();
    // The menu goes when the window is left or something else is clicked.
    doc.addEventListener('pointerdown', event => {
      if (!this.menu.hidden && !this.menu.contains(event.target as Node)) this.closeMenu();
    });
    doc.addEventListener('keydown', event => {
      if (event.key === 'Escape') this.closeMenu();
    });
    doc.addEventListener('contextmenu', event => event.preventDefault());
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => this.fit()).observe(this.root);
    // The window takes its new size after the boxes were told: what hangs from its corner has moved by then.
    doc.defaultView?.addEventListener('resize', () => this.fit());
    this.draw();
  }

  async join(): Promise<void> {
    this.device = await connectDevice({
      manifest: MANIFEST,
      transport: this.transport,
      onState: state => {
        this.phase = state as Phase;
        if (state === 'off') this.bubble.hidden = true;
        this.draw();
      },
      onCaption: caption => this.caption(caption),
      onConfirm: question => this.ask(question),
      onConfirmCancel: id => {
        if (this.question?.id === id) this.answer(false);
      },
    });
    this.device.peer.on('x-xiaoan.pet/status', status => {
      this.status = {label: String(status.label ?? ''), issue: String(status.issue ?? ''), muted: status.muted === true, busy: status.busy === true, openable: status.openable === true, ...(status.need === 'login' ? {need: 'login' as const} : {})};
      this.draw();
    });
    this.device.peer.on('x-xiaoan.pet/look', look => this.dress(look.avatar));
    // Asked for from Amphion Work: wherever she is, she comes back to the corner and says so.
    this.device.peer.on('x-xiaoan.pet/home', ({say}) => {
      this.frame.home?.();
      if (typeof say === 'string' && say) this.caption({text: say.slice(0, 40)});
    });
    if (this.wakeWhenJoined) this.wakeOnJoin();
  }

  /** The browser quit: what it can still do is open it again. */
  alone(browser: string): void {
    this.aloneWith = browser || 'Chrome';
    this.opening = false;
    this.device = undefined;
    this.answer(false);
    this.phase = 'off';
    this.bubble.hidden = true;
    this.status = {label: '', issue: '', muted: false, busy: false, openable: false};
    this.closeMenu();
    this.draw();
  }

  /** Opened from the desktop: the click that did it begins the conversation once joined. */
  wakeOnJoin(): void {
    this.wakeWhenJoined = !this.device;
    if (this.device) this.device.sensor('tap', 1);
  }

  private openBrowser(): void {
    this.opening = true;
    this.frame.open?.();
    this.draw();
    // The browser's pet takes over when it comes; if it does not, the click can be tried again.
    clearTimeout(this.openingTimer);
    this.openingTimer = setTimeout(() => {
      if (!this.opening) return;
      this.opening = false;
      this.draw();
    }, OPENING_MS);
  }

  /** Which way it opens, so that it stays on the screen. */
  setSide(side: 'left' | 'right', stack: 'above' | 'below'): void {
    this.root.dataset.side = side;
    this.root.dataset.stack = stack;
    this.fit();
  }

  private dress(look: unknown): void {
    // A pack was checked when it was added (readAvatarPack).
    const next = typeof look === 'string' ? (isBuiltinAvatar(look) ? look : undefined) : look && typeof look === 'object' ? (look as AvatarPack) : undefined;
    if (!next) return;
    const avatar = createAvatar(next as AvatarKind | AvatarPack, this.doc);
    this.avatar.element.replaceWith(avatar.element);
    this.avatar.destroy();
    this.avatar = avatar;
    this.bind();
    this.draw();
  }

  private bind(): void {
    const element = this.avatar.element;
    let from: {x: number; y: number} | undefined;
    element.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      from = {x: event.clientX, y: event.clientY};
      // A fast drag is outside it with the first move.
      element.setPointerCapture?.(event.pointerId);
    });
    element.addEventListener('pointermove', event => {
      if (!from || Math.hypot(event.clientX - from.x, event.clientY - from.y) < DRAG_PX) return;
      from = undefined;
      // Carried while the window moves; put down when the pointer is back or after a while.
      this.avatar.carry?.(true);
      const down = () => this.avatar.carry?.(false);
      setTimeout(down, 2500);
      element.addEventListener('pointerover', down, {once: true});
      this.frame.drag();
    });
    element.addEventListener('pointerup', event => {
      if (event.button !== 0 || !from) return;
      from = undefined;
      this.tap();
    });
    onAssistedClick(element, () => this.tap());
    element.addEventListener('contextmenu', () => this.openMenu());
    element.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') this.tap();
    });
  }

  private tap(): void {
    if (!this.menu.hidden) return this.closeMenu();
    if (this.aloneWith) return this.openBrowser();
    // Something is wrong (not the login, which the tap itself fixes): the tap always answers — the
    // whole reason and what happens next, and it tries again.
    if (this.status.issue && !this.status.need && (this.phase === 'off' || this.phase === 'error')) this.explain(this.status.issue);
    this.device?.sensor('tap', 1);
  }

  /** The whole of what went wrong, in the bubble (the pill is short), and that it is tried again. */
  private explain(issue: string): void {
    clearTimeout(this.linger);
    this.who.textContent = t('AmphionLive');
    this.text.textContent = `${issue}\n${RETRY_NOTE}`;
    this.bubble.hidden = false;
    this.fit();
    this.linger = setTimeout(() => {
      this.bubble.hidden = true;
      this.fit();
    }, LINGER_MS);
  }

  private act(name: string): void {
    (this.device?.peer as {notify(m: string, p: object): void} | undefined)?.notify('x-xiaoan.pet/action', {name});
  }

  /** Says where it comes back from, then asks to be hidden (the extension's switch goes off). */
  private hide(): void {
    clearTimeout(this.linger);
    this.who.textContent = t('AmphionLive');
    this.text.textContent = HIDE_NOTE;
    this.bubble.hidden = false;
    this.fit();
    setTimeout(() => this.act('hide'), HIDE_NOTE_MS);
  }

  private openMenu(): void {
    const on = this.phase !== 'off' && this.phase !== 'error';
    const items: [string, () => void][] = this.aloneWith ? [
      ...(this.avatar.actions ?? []).map(a => [a.label, () => this.avatar.play?.(a.id)] as [string, () => void]),
      [t('打开 {browser}', {browser: this.aloneWith}), () => this.openBrowser()],
      [t('先关掉（下次打开浏览器再出现）'), () => this.frame.quit?.()],
    ] : [
      // What she can be asked to do, while nobody is talking.
      ...(on ? [] : (this.avatar.actions ?? []).map(a => [a.label, () => this.avatar.play?.(a.id)] as [string, () => void])),
      ...(this.phase === 'standby' ? ([[t('唤醒'), () => this.device?.sensor('tap', 1)]] as [string, () => void][]) : []),
      on ? [t('结束对话'), () => this.act('end')] : [t('开始对话'), () => this.device?.sensor('tap', 1)],
      ...(on ? ([[this.status.muted ? t('取消静音') : t('静音'), () => this.act('mute')]] as [string, () => void][]) : []),
      ...(this.status.openable ? ([[t('在 {app} 里看', {app: DISTRIBUTION.dshApp}), () => this.act('open-task')]] as [string, () => void][]) : []),
      ...(this.status.busy ? ([[t('停止正在做的事'), () => this.act('stop-task')]] as [string, () => void][]) : []),
      [t('回到右下角'), () => this.frame.home?.()],
      [t('设置'), () => this.act('settings')],
      [t('隐藏桌面宠物'), () => this.hide()],
    ];
    this.menu.replaceChildren(...items.map(([label, run]) => {
      const button = this.doc.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'menuitem');
      button.textContent = label;
      button.addEventListener('click', () => {
        this.closeMenu();
        run();
      });
      return button;
    }));
    this.menu.hidden = false;
    this.fit();
  }

  private closeMenu(): void {
    this.menu.hidden = true;
    this.fit();
  }

  private caption(caption: Record<string, unknown>): void {
    const text = String(caption.text ?? '');
    clearTimeout(this.linger);
    this.bubble.hidden = !text;
    this.who.textContent = caption.role === 'user' ? t('你') : t('AmphionLive');
    this.text.textContent = text;
    if (caption.live !== true) this.linger = setTimeout(() => this.fadeCaption(), LINGER_MS);
    this.fit();
  }

  private fadeCaption(): void {
    // Not while it is still being said.
    if (this.phase === 'speaking') this.linger = setTimeout(() => this.fadeCaption(), 1000);
    else this.bubble.hidden = true;
    this.fit();
  }

  private ask(question: Question): Promise<boolean> {
    this.answer(false);
    return new Promise(resolve => {
      const title = this.doc.createElement('b');
      title.textContent = question.title;
      const detail = this.doc.createElement('p');
      detail.textContent = question.detail ?? '';
      const buttons = this.doc.createElement('div');
      buttons.className = 'btns';
      const button = (label: string, approve: boolean) => {
        const b = this.doc.createElement('button');
        b.type = 'button';
        b.textContent = label;
        if (approve) b.className = 'yes';
        b.addEventListener('click', () => this.answer(approve));
        return b;
      };
      buttons.append(button(String(question.denyLabel ?? t('不同意')), false), button(String(question.approveLabel ?? t('同意')), true));
      this.card.replaceChildren(title, detail, buttons);
      this.card.setAttribute('aria-label', question.title);
      this.card.hidden = false;
      this.question = {id: question.id, answer: resolve};
      this.draw();
    });
  }

  private answer(approve: boolean): void {
    const question = this.question;
    if (!question) return;
    this.question = undefined;
    this.card.hidden = true;
    question.answer(approve);
    this.draw();
  }

  private draw(): void {
    const {status, phase} = this;
    this.avatar.update({phase, ...(phase === 'error' || status.issue ? {badge: 'error' as const} : this.question ? {badge: 'warn' as const} : {})});
    this.avatar.element.setAttribute('aria-label', this.aloneWith ? t('AmphionLive：{browser} 已退出，点击打开', {browser: this.aloneWith}) : phase === 'standby' ? t('AmphionLive：待机中，点击唤醒') : phase === 'off' || phase === 'error' ? t('AmphionLive：点击开始对话') : t('AmphionLive：{state}，点击结束对话', {state: PHASE_LABEL[phase]}));
    // What went wrong is shown for a while after the conversation ended, not for ever.
    if (status.issue !== this.issueSeen) {
      this.issueSeen = status.issue;
      clearTimeout(this.issueTimer);
      if (status.issue && !status.need) this.issueTimer = setTimeout(() => {
        if (this.phase === 'off' || this.phase === 'error') this.status = {...this.status, issue: ''};
        this.draw();
      }, ISSUE_MS);
    }
    const label = this.aloneWith ? (this.opening ? t('正在打开 {browser}…', {browser: this.aloneWith}) : t('点我打开 {browser}', {browser: this.aloneWith}))
      : status.issue || (status.muted && phase === 'listening' ? t('已静音') : status.label || PHASE_LABEL[phase]);
    this.pill.hidden = !label || (phase === 'error' && !status.issue);
    this.pill.dataset.tone = status.issue ? 'bad' : '';
    if (this.pill.textContent !== label) this.pill.textContent = label;
    // While a question is up the bubble would only repeat it.
    if (this.question) this.bubble.hidden = true;
    this.fit();
  }

  private fit(): void {
    const avatar = this.avatar.element.getBoundingClientRect();
    const boxes = [this.avatar.element, this.pill, this.bubble, this.card, this.menu]
      .filter(element => !element.hidden)
      .map(element => element.getBoundingClientRect())
      .map(r => [r.left, r.top, r.width, r.height].map(Math.round));
    // The root is laid out at its natural size, whatever the window's is.
    this.frame.fit({w: Math.ceil(this.root.offsetWidth), h: Math.ceil(this.root.offsetHeight), aw: Math.round(avatar.width) + 16, ah: Math.round(avatar.height) + 16}, boxes);
  }
}
