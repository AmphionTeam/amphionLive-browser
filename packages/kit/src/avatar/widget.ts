/**
 * The floating widget a page carries: the avatar, its status pill, the caption bubble, the
 * avatar's menu, the in-page confirmation card and the highlight on the element being acted on.
 * It lives in a closed shadow root so the page's styles cannot reach it, and it renders a
 * SessionView; it never decides anything itself.
 */
import type {Highlighter} from '../page/executor.js';
import type {Activity, SessionView} from '../types.js';
import {AVATAR_CSS, PHASE_LABEL, createAvatar, onAssistedClick, type AvatarKind, type AvatarRenderer} from './avatars.js';
import type {AvatarPack} from './pack.js';
import {DISTRIBUTION} from '../distribution.js';
import {t, uiLang} from '../i18n.js';

export interface WidgetHandlers {
  /** A click on the avatar: start, end, or wake from standby. */
  onToggle(): void;
  /** 「结束对话」 in the menu; onToggle when not given. */
  onEnd?(): void;
  /** The menu items below are shown only when the host offers them (a website has no side panel). */
  onOpenPanel?(): void;
  onHideHere?(): void;
  onHideAvatar?(): void;
  /** 「停止」 on the status bar: ends what is being worked on, not the conversation. */
  onStop?(): void;
  onSettings?(): void;
  onConfirm(approve: boolean): void;
  onMove?(position: WidgetPosition): void;
}

export interface WidgetPosition {
  right: number;
  bottom: number;
}

/** A reply stays in its bubble this long after it is complete, as the desktop pet does. */
export const CAPTION_LINGER_MS = 12_000;
const CAPTION_CHARS = 120;
const HEARD_CHARS = 60;
const NOTICE_MS = 6000;
const STALLED_MS = 15_000;
const ASK_MS = 30_000;

/** 「12 秒」, and how long nothing has moved once that is worth saying. */
export function activityTime(activity: Activity, now: number): string {
  const seconds = Math.floor((now - activity.since) / 1000);
  const idle = Math.floor((now - activity.updatedAt) / 1000);
  // Long still: often a system dialog on the computer (macOS asking whether DSH may open a folder) waits for a click.
  if (idle * 1000 >= ASK_MS && activity.elsewhere) return t('{idle} 秒没有新进展，可以在 {app} 里看看', {idle, app: t(DISTRIBUTION.dshApp)});
  if (idle * 1000 >= ASK_MS) return t('{idle} 秒没动静，看看电脑上有没有要你点的弹窗', {idle});
  if (idle * 1000 >= STALLED_MS && idle >= 1) return t('{idle} 秒没有新进展', {idle});
  return seconds >= 2 ? t('{seconds} 秒', {seconds}) : '';
}

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.root { position: fixed; z-index: 2147483646; display: flex; flex-direction: column; align-items: flex-end; gap: 10px;
  font: 14px/1.6 "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif; color: #1D2129; }
.row { display: flex; align-items: center; gap: 10px; }
.pill { height: 30px; padding: 0 12px; border-radius: 15px; background: #FFFFFF; border: 1px solid #E2E5EA; color: #3D4450; font-size: 13px;
  display: flex; align-items: center; gap: 7px; box-shadow: 0 4px 12px rgba(16,24,40,.12); white-space: nowrap; max-width: min(440px, calc(100vw - 120px)); }
.pill .label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.pill[hidden], .pill [hidden] { display: none; }
.pill .time { color: #5F6773; flex: none; font-variant-numeric: tabular-nums; }
.pill button { all: unset; box-sizing: border-box; flex: none; height: 24px; padding: 0 9px; margin-right: -6px; border-radius: 12px; background: #F0F2F5;
  color: #1D2129; font-size: 12px; display: flex; align-items: center; cursor: pointer; }
.pill button + button { margin-left: 5px; }
.pill button:hover { background: #CBD1D9; }
.pill button:focus-visible { outline: 2px solid #2563EB; outline-offset: 1px; }
.root[data-bare="true"] .anchor { display: none; }
.dot { width: 7px; height: 7px; border-radius: 50%; background: #7D8592; flex: none; }
.pill[data-tone="live"] .dot { background: #1F9D55; }
.pill[data-tone="busy"] .dot { background: #2563EB; }
.pill[data-tone="bad"] .dot { background: #D93B30; }
.bubble { max-width: 320px; background: #FFFFFF; border: 1px solid #E2E5EA; border-radius: 14px 14px 4px 14px; padding: 10px 14px; pointer-events: none;
  box-shadow: 0 6px 18px rgba(16,24,40,.14); white-space: pre-wrap; word-break: break-word; }
.bubble[hidden] { display: none; }
.bubble .who { font-size: 11px; color: #7D8592; }
.bubble[data-live="true"] .text::after { content: ''; display: inline-block; width: 2px; height: 14px; margin-left: 3px;
  vertical-align: -2px; background: #2563EB; }
.menu { position: absolute; bottom: 100%; right: 0; margin-bottom: 8px; width: 188px; background: #FFFFFF; border: 1px solid #E2E5EA;
  border-radius: 12px; padding: 6px; box-shadow: 0 8px 24px rgba(16,24,40,.16); }
.menu[hidden] { display: none; }
.menu button { all: unset; box-sizing: border-box; width: 100%; height: 36px; padding: 0 10px; border-radius: 8px; color: #3D4450;
  font-size: 13px; display: flex; align-items: center; cursor: pointer; }
.menu button[hidden] { display: none; }
.menu button:hover, .menu button:focus-visible { background: #F0F2F5; color: #1D2129; }
.anchor { position: relative; }
.card { position: fixed; width: 340px; background: #FFFFFF; border: 1px solid #BFD3FB; border-radius: 14px; padding: 16px;
  box-shadow: 0 10px 30px rgba(16,24,40,.18); z-index: 2147483647; }
.card[hidden] { display: none; }
.card .t { font-weight: 600; font-size: 15px; color: #1D4FB8; }
.card p { margin: 8px 0 12px; font-size: 13px; color: #3D4450; }
.card .target { font-size: 12px; color: #5F6773; background: #F5F6F8; border: 1px solid #E2E5EA; border-radius: 8px; padding: 8px 10px;
  margin-bottom: 12px; word-break: break-all; }
.card .btns { display: flex; gap: 8px; }
.card button { all: unset; box-sizing: border-box; flex: 1; height: 36px; border-radius: 10px; display: flex; align-items: center;
  justify-content: center; font: 500 13px/1 inherit; cursor: pointer; }
.card button:focus-visible { outline: 2px solid #2563EB; outline-offset: 2px; }
.card .no { background: #F0F2F5; border: 1px solid #CBD1D9; color: #1D2129; }
.card .yes { background: #2563EB; color: #FFFFFF; }
.card .hint { font-size: 12px; color: #7D8592; margin-top: 10px; }
.hl { position: fixed; pointer-events: none; border: 2px solid #2563EB; border-radius: 6px; z-index: 2147483645;
  transition: border-color .2s; }
.hl[hidden] { display: none; }
.hl[data-done="true"] { border-color: rgba(31,157,85,.95); }
.hl .tag { position: absolute; left: -2px; top: -30px; height: 24px; padding: 0 9px; border-radius: 6px; background: #FFFFFF;
  color: #1D4FB8; font-size: 12px; display: flex; align-items: center; white-space: nowrap; }
.hl[data-done="true"] .tag { display: none; }
@media (prefers-reduced-motion: reduce) { .hl { transition: none; } }
${AVATAR_CSS}
`;

export class FloatingWidget implements Highlighter {
  readonly host: HTMLElement;
  private readonly shadow: ShadowRoot;
  private readonly root: HTMLElement;
  private readonly pill: HTMLElement;
  private readonly pillText: HTMLElement;
  private readonly pillTime: HTMLElement;
  private readonly stopButton: HTMLButtonElement;
  private readonly endButton: HTMLButtonElement;
  private readonly who: HTMLElement;
  private avatarHidden: boolean;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly bubble: HTMLElement;
  private readonly bubbleText: HTMLElement;
  private readonly menu: HTMLElement;
  private readonly endItem: HTMLButtonElement;
  private readonly anchor: HTMLElement;
  private readonly card: HTMLElement;
  private readonly hl: HTMLElement;
  private avatar: AvatarRenderer;
  private target: Element | undefined;
  private tracking = 0;
  private lingerUntil = 0;
  private captionId = 0;
  private lingerTimer: ReturnType<typeof setTimeout> | undefined;
  private lastView: SessionView | undefined;
  private shownConfirm: string | undefined;
  private position: WidgetPosition;

  constructor(
    private readonly doc: Document,
    private readonly handlers: WidgetHandlers,
    options: {avatar: AvatarKind | AvatarPack; position?: WidgetPosition; avatarHidden?: boolean}
  ) {
    this.position = options.position ?? {right: 24, bottom: 24};
    this.avatarHidden = options.avatarHidden ?? false;
    this.host = doc.createElement('livecode-widget');
    this.host.setAttribute('data-livecode-ui', '');
    this.shadow = this.host.attachShadow({mode: 'closed'});
    const style = doc.createElement('style');
    style.textContent = CSS;
    this.root = el(doc, 'div', 'root');
    this.bubble = el(doc, 'div', 'bubble');
    this.bubble.hidden = true;
    this.bubble.setAttribute('aria-live', 'polite');
    this.who = el(doc, 'div', 'who');
    this.bubbleText = el(doc, 'div', 'text');
    this.bubble.append(this.who, this.bubbleText);
    const row = el(doc, 'div', 'row');
    this.pill = el(doc, 'div', 'pill');
    this.pill.hidden = true;
    this.pillText = el(doc, 'span', 'label');
    this.pillText.setAttribute('role', 'status');
    this.pillTime = el(doc, 'span', 'time');
    this.pillTime.setAttribute('aria-hidden', 'true');
    const pillButton = (label: string, act: () => void) => {
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.hidden = true;
      button.addEventListener('click', act);
      return button;
    };
    this.stopButton = pillButton(t('停止'), () => handlers.onStop?.());
    this.endButton = pillButton(t('结束对话'), () => (handlers.onEnd ?? handlers.onToggle)());
    this.pill.append(el(doc, 'span', 'dot'), this.pillText, this.pillTime, this.stopButton, this.endButton);
    this.anchor = el(doc, 'div', 'anchor');
    this.menu = el(doc, 'div', 'menu');
    this.menu.hidden = true;
    this.menu.setAttribute('role', 'menu');
    const item = (label: string, act: () => void) => {
      const button = doc.createElement('button');
      button.setAttribute('role', 'menuitem');
      button.textContent = label;
      button.addEventListener('click', () => {
        this.closeMenu();
        act();
      });
      this.menu.append(button);
      return button;
    };
    if (handlers.onOpenPanel) item(t('打开侧边栏'), () => handlers.onOpenPanel?.());
    this.endItem = item(t('结束对话'), () => (handlers.onEnd ?? handlers.onToggle)());
    if (handlers.onHideHere) item(t('在本站隐藏'), () => handlers.onHideHere?.());
    if (handlers.onHideAvatar) item(t('隐藏宠物（所有网站）'), () => handlers.onHideAvatar?.());
    if (handlers.onSettings) item(t('设置'), () => handlers.onSettings?.());
    this.avatar = createAvatar(options.avatar, doc);
    this.anchor.append(this.menu, this.avatar.element);
    row.append(this.pill, this.anchor);
    this.root.append(this.bubble, row);
    this.root.dataset.bare = String(this.avatarHidden);
    this.card = el(doc, 'div', 'card');
    this.card.hidden = true;
    this.card.setAttribute('role', 'alertdialog');
    this.hl = el(doc, 'div', 'hl');
    this.hl.hidden = true;
    const tag = el(doc, 'div', 'tag');
    this.hl.append(tag);
    this.shadow.append(style, this.hl, this.root, this.card);
    this.place();
    this.bindAvatar();
    doc.addEventListener('keydown', this.onKey, true);
    doc.addEventListener('pointerdown', this.onOutside, true);
  }

  mount(parent: Element = this.doc.documentElement): void {
    parent.append(this.host);
  }

  setAvatar(kind: AvatarKind | AvatarPack): void {
    const next = createAvatar(kind, this.doc);
    this.avatar.element.replaceWith(next.element);
    this.avatar.destroy();
    this.avatar = next;
    this.bindAvatar();
    if (this.lastView) this.render(this.lastView);
  }

  /** Without the avatar the status bar and the confirmation card still appear during a conversation. */
  setAvatarHidden(hidden: boolean): void {
    if (this.avatarHidden === hidden) return;
    this.avatarHidden = hidden;
    this.closeMenu();
    this.root.dataset.bare = String(hidden);
    if (this.lastView) this.render(this.lastView);
  }

  /** A short message from the host, shown where the status is. */
  notice(text: string): void {
    this.pill.hidden = false;
    this.pill.dataset.tone = 'live';
    this.pillText.textContent = text;
    this.pillTime.textContent = '';
    this.stopButton.hidden = this.endButton.hidden = true;
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      if (this.lastView) this.render(this.lastView);
      else this.pill.hidden = true;
    }, NOTICE_MS);
  }

  render(view: SessionView): void {
    clearTimeout(this.noticeTimer);
    this.lastView = view;
    const issue = view.issue;
    const badge = view.phase === 'error' || (issue && !issue.fatal && issue.slot !== 'understander')
      ? 'error'
      : view.confirm
        ? 'warn'
        : undefined;
    this.avatar.update({phase: view.phase, ...(badge ? {badge} : {})});
    const active = view.phase !== 'off';
    this.avatar.element.setAttribute('aria-label',
      view.phase === 'standby' ? t('AmphionLive：待机中，点击唤醒') : active ? t('AmphionLive：{phase}，点击结束对话', {phase: PHASE_LABEL[view.phase]}) : t('AmphionLive：点击开始对话'));
    this.endItem.hidden = !active;

    let label = PHASE_LABEL[view.phase];
    let tone: 'live' | 'busy' | 'bad' = view.phase === 'listening' ? 'live' : 'busy';
    if (issue && (view.phase === 'error' || badge === 'error')) {
      label = shortIssue(issue.message);
      tone = 'bad';
    }
    if (view.muted && view.phase === 'listening') label = t('已静音');
    const activity = view.activity;
    const last = view.transcript.at(-1);
    // Speaking says so itself; a note (「已补充给…」) is shown for a moment, then what is going on again.
    const noted = last?.role === 'note' && active && Date.now() - last.at < NOTICE_MS ? last : undefined;
    const busy = activity && view.phase !== 'speaking' && badge !== 'error' ? activity : undefined;
    if (view.partial && view.phase !== 'error') {
      label = t('正在听你说');
      tone = 'live';
    } else if (noted && badge !== 'error') {
      label = noted.text;
      this.noticeTimer = setTimeout(() => this.lastView && this.render(this.lastView), Math.max(50, noted.at + NOTICE_MS - Date.now()));
    } else if (busy) label = busy.text;
    const timed = activity && !view.partial && !noted && view.phase !== 'speaking' ? activity : undefined;
    this.stopButton.hidden = !activity || !this.handlers.onStop;
    this.endButton.hidden = !this.avatarHidden || !active;
    this.tick(timed);
    this.pill.hidden = !label;
    this.pill.dataset.tone = tone;
    if (this.pillText.textContent !== label) this.pillText.textContent = label;

    this.renderCaption(view);
    this.renderConfirm(view);
  }

  private tick(activity: Activity | undefined): void {
    clearInterval(this.ticker);
    this.ticker = undefined;
    const show = () => {
      this.pillTime.textContent = activity ? activityTime(activity, Date.now()) : '';
    };
    show();
    if (activity) this.ticker = setInterval(show, 1000);
  }

  /** What the user is saying, or what is being worked on: the proof it was heard. */
  private renderHeard(view: SessionView): boolean {
    if (view.confirm || view.phase === 'off' || view.phase === 'error') return false;
    const streaming = view.transcript.at(-1)?.role === 'assistant';
    const text = view.partial || (view.phase !== 'speaking' && !streaming ? view.activity?.heard : '') || '';
    if (!text) return false;
    clearTimeout(this.lingerTimer);
    this.who.textContent = view.partial ? t('你 · 正在说') : t('你说');
    this.bubble.hidden = false;
    this.bubble.dataset.live = String(Boolean(view.partial));
    this.bubbleText.textContent = text.length > HEARD_CHARS ? `${view.partial ? '…' : ''}${view.partial ? text.slice(-HEARD_CHARS) : `${text.slice(0, HEARD_CHARS)}…`}` : text;
    return true;
  }

  private renderCaption(view: SessionView): void {
    if (this.renderHeard(view)) return;
    this.who.textContent = t('AmphionLive');
    const reply = [...view.transcript].reverse().find(entry => entry.role === 'assistant');
    const now = Date.now();
    // While a confirmation card is up it asks the same question; the bubble would only crowd it.
    if (!reply || view.phase === 'off' || view.confirm) {
      this.bubble.hidden = true;
      return;
    }
    const live = reply.live === true || view.phase === 'speaking';
    if (reply.id !== this.captionId) {
      this.captionId = reply.id;
      this.lingerUntil = 0;
    }
    if (live) this.lingerUntil = Number.POSITIVE_INFINITY;
    else if (this.lingerUntil === Number.POSITIVE_INFINITY) this.lingerUntil = now + CAPTION_LINGER_MS;
    else if (this.lingerUntil === 0) this.lingerUntil = reply.at + CAPTION_LINGER_MS;
    const visible = live || now < this.lingerUntil;
    this.bubble.hidden = !visible;
    this.bubble.dataset.live = String(live);
    const text = reply.text.trim();
    this.bubbleText.textContent = text.length > CAPTION_CHARS ? `…${text.slice(-CAPTION_CHARS)}` : text;
    clearTimeout(this.lingerTimer);
    if (visible && !live) {
      this.lingerTimer = setTimeout(() => {
        this.bubble.hidden = true;
      }, Math.max(0, this.lingerUntil - now));
    }
  }

  private renderConfirm(view: SessionView): void {
    const confirm = view.confirm;
    if (!confirm) {
      if (this.shownConfirm !== undefined && this.hl.dataset.done !== 'true') this.clear();
      this.card.hidden = true;
      this.shownConfirm = undefined;
      return;
    }
    if (this.shownConfirm === confirm.id) {
      this.updateCountdown(confirm.deadline);
      return;
    }
    this.shownConfirm = confirm.id;
    this.card.replaceChildren();
    const title = el(this.doc, 'div', 't');
    title.textContent = confirm.title;
    const detail = el(this.doc, 'p');
    detail.textContent = confirm.detail;
    this.card.append(title, detail);
    if (confirm.target) {
      const target = el(this.doc, 'div', 'target');
      target.textContent = confirm.target;
      this.card.append(target);
    }
    const btns = el(this.doc, 'div', 'btns');
    const no = this.doc.createElement('button');
    no.className = 'no';
    no.textContent = confirm.denyLabel;
    no.addEventListener('click', () => this.handlers.onConfirm(false));
    const yes = this.doc.createElement('button');
    yes.className = 'yes';
    yes.textContent = confirm.approveLabel;
    yes.addEventListener('click', () => this.handlers.onConfirm(true));
    btns.append(no, yes);
    const hint = el(this.doc, 'div', 'hint');
    hint.dataset.deadline = String(confirm.deadline);
    hint.dataset.words = t('也可以直接说「{approve}」或「{deny}」', {approve: confirm.approveLabel, deny: confirm.denyLabel});
    this.card.append(btns, hint);
    this.card.hidden = false;
    this.positionCard();
    this.updateCountdown(confirm.deadline);
    no.focus({preventScroll: true});
  }

  private updateCountdown(deadline: number): void {
    const hint = this.card.querySelector<HTMLElement>('.hint');
    if (!hint) return;
    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    hint.textContent = t('{words} · {seconds} 秒后自动取消', {words: hint.dataset.words ?? '', seconds});
  }

  /** Above the element being confirmed when there is one, else above the avatar. */
  /**
   * Puts the card next to what it asks about without covering it: for a form's submit button, the
   * whole form stays visible so the filled values can be checked. Right of it, below, left, above;
   * otherwise above the target as close as fits.
   */
  private positionCard(): void {
    const view = this.doc.defaultView;
    const width = view?.innerWidth ?? 1280;
    const height = view?.innerHeight ?? 800;
    const cardWidth = this.card.getBoundingClientRect().width || 340;
    const cardHeight = this.card.getBoundingClientRect().height || 220;
    const target = this.target?.isConnected ? this.target : undefined;
    const rect = (target ?? (this.avatarHidden ? this.pill : this.avatar.element)).getBoundingClientRect();
    const form = target?.closest('form')?.getBoundingClientRect();
    const clear = form ? {top: Math.min(form.top, rect.top), bottom: Math.max(form.bottom, rect.bottom), left: Math.min(form.left, rect.left), right: Math.max(form.right, rect.right)} : rect;
    const gap = 14;
    const fitsX = (left: number) => left >= 8 && left + cardWidth <= width - 8;
    const fitsY = (top: number) => top >= 8 && top + cardHeight <= height - 8;
    const clampY = (top: number) => Math.min(Math.max(8, top), height - cardHeight - 8);
    const clampX = (left: number) => Math.min(Math.max(8, left), width - cardWidth - 8);
    const besideTop = clampY(rect.top + rect.height / 2 - cardHeight / 2);
    const candidates: [number, number, boolean][] = [
      [clear.right + gap, besideTop, fitsX(clear.right + gap)],
      [clampX(rect.right - cardWidth), clear.bottom + gap, fitsY(clear.bottom + gap)],
      [clear.left - gap - cardWidth, besideTop, fitsX(clear.left - gap - cardWidth)],
      [clampX(rect.right - cardWidth), clear.top - gap - cardHeight, fitsY(clear.top - gap - cardHeight)],
    ];
    const chosen = candidates.find(c => c[2]);
    let left: number;
    let top: number;
    if (chosen) [left, top] = chosen;
    else {
      top = rect.top - cardHeight - gap;
      if (top < 8) top = Math.min(height - cardHeight - 8, rect.bottom + gap);
      left = clampX(rect.right - cardWidth);
    }
    // Keep clear of AmphionLive itself and its status pill (bottom corner).
    for (const own of [this.avatar.element, this.pill]) {
      const r = own.getBoundingClientRect();
      const overlaps = r.width > 0 && left < r.right && left + cardWidth > r.left && top < r.bottom && top + cardHeight > r.top;
      if (overlaps && r.top - gap - cardHeight >= 8) top = r.top - gap - cardHeight;
    }
    this.card.style.top = `${Math.max(8, top)}px`;
    this.card.style.left = `${left}px`;
  }

  // ---- Highlighter -------------------------------------------------------------------------

  show(element: Element, label: string): void {
    this.target = element;
    this.hl.dataset.done = 'false';
    const tag = this.hl.querySelector('.tag');
    if (tag) tag.textContent = label;
    this.hl.hidden = false;
    this.track();
  }

  done(element: Element): void {
    if (this.target !== element) return;
    this.hl.dataset.done = 'true';
    setTimeout(() => {
      if (this.target === element && this.hl.dataset.done === 'true') this.clear();
    }, 900);
  }

  clear(): void {
    this.target = undefined;
    this.hl.hidden = true;
    cancelAnimationFrame(this.tracking);
  }

  private track(): void {
    cancelAnimationFrame(this.tracking);
    const step = () => {
      const target = this.target;
      if (!target?.isConnected) return this.clear();
      const rect = target.getBoundingClientRect();
      Object.assign(this.hl.style, {
        top: `${rect.top - 4}px`,
        left: `${rect.left - 4}px`,
        width: `${rect.width + 8}px`,
        height: `${rect.height + 8}px`,
      });
      if (!this.card.hidden) this.positionCard();
      this.tracking = requestAnimationFrame(step);
    };
    step();
  }

  // ---- avatar interaction ------------------------------------------------------------------

  private bindAvatar(): void {
    const avatar = this.avatar.element;
    let start: {x: number; y: number; pos: WidgetPosition} | undefined;
    let dragged = false;
    avatar.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      start = {x: event.clientX, y: event.clientY, pos: {...this.position}};
      dragged = false;
      avatar.setPointerCapture?.(event.pointerId);
    });
    avatar.addEventListener('pointermove', event => {
      if (!start) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (!dragged && Math.hypot(dx, dy) < 5) return;
      if (!dragged) this.avatar.carry?.(true);
      dragged = true;
      this.position = {right: Math.max(4, start.pos.right - dx), bottom: Math.max(4, start.pos.bottom - dy)};
      this.place();
    });
    avatar.addEventListener('pointerup', () => {
      if (!start) return;
      start = undefined;
      if (dragged) this.avatar.carry?.(false);
      if (dragged) this.handlers.onMove?.(this.position);
      else this.handlers.onToggle();
    });
    onAssistedClick(avatar, () => this.handlers.onToggle());
    avatar.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.handlers.onToggle();
      } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        this.openMenu();
      }
    });
    avatar.addEventListener('contextmenu', event => {
      event.preventDefault();
      this.openMenu();
    });
  }

  private openMenu(): void {
    // What the avatar can be asked to do, while nobody is talking.
    for (const old of this.menu.querySelectorAll('.act')) old.remove();
    const idle = !this.lastView || this.lastView.phase === 'off' || this.lastView.phase === 'error';
    if (idle && !this.avatarHidden) for (const action of [...(this.avatar.actions ?? [])].reverse()) {
      const button = this.doc.createElement('button');
      button.className = 'act';
      button.setAttribute('role', 'menuitem');
      button.textContent = action.label;
      button.addEventListener('click', () => {
        this.closeMenu();
        this.avatar.play?.(action.id);
      });
      this.menu.prepend(button);
    }
    this.menu.hidden = false;
    this.menu.querySelector<HTMLButtonElement>('button:not([hidden])')?.focus();
  }

  private closeMenu(): void {
    this.menu.hidden = true;
  }

  private readonly onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !this.menu.hidden) this.closeMenu();
  };

  private readonly onOutside = (event: Event) => {
    if (!this.menu.hidden && !event.composedPath().includes(this.host)) this.closeMenu();
  };

  private place(): void {
    this.root.style.right = `${this.position.right}px`;
    this.root.style.bottom = `${this.position.bottom}px`;
  }

  destroy(): void {
    clearTimeout(this.lingerTimer);
    clearTimeout(this.noticeTimer);
    clearInterval(this.ticker);
    cancelAnimationFrame(this.tracking);
    this.doc.removeEventListener('keydown', this.onKey, true);
    this.doc.removeEventListener('pointerdown', this.onOutside, true);
    this.host.remove();
  }
}

function el(doc: Document, tag: string, className?: string): HTMLElement {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  return element;
}

function shortIssue(message: string): string {
  const max = uiLang() === 'en' ? 32 : 16; // English takes about twice the letters
  return message.length > max ? `${message.slice(0, max - 1)}…` : message;
}
