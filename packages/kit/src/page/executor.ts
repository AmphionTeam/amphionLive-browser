/**
 * Carries out livecode.browser.v1 requests on the document it runs in (the extension's content
 * script, or the site SDK on its own page). It only reads and changes the DOM; whether the session
 * may act on this site, and asking the user, are decided before a request reaches it.
 */
import {
  MAX_READ_CHARS,
  MAX_SNAPSHOT_ELEMENTS,
  browserError,
  type BrowserRequest,
  type BrowserResult,
  type PageSnapshot,
  type SnapshotElement,
} from '@littlea/protocol';
import {t} from '../i18n.js';
import type {Sensitive} from '../types.js';

/** Shows the user which element is being acted on; the extension draws it in its shadow root. */
export interface Highlighter {
  show(element: Element, label: string): void;
  done(element: Element): void;
  clear(): void;
}

export interface PageExecutorOptions {
  document?: Document;
  highlighter?: Highlighter;
  /** Navigation happens after the result is sent; tests replace it. */
  navigate?(url: string): void;
}

const INTERACTIVE = [
  'a[href]',
  'button',
  'input:not([type="hidden"])',
  'textarea',
  'select',
  'summary',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="combobox"]',
  '[role="textbox"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const SENSITIVE_WORDS =
  /提交|支付|付款|购买|下单|结算|发送|发布|删除|移除|注销|确认订单|立即购买|转账|pay|buy|purchase|checkout|order|send|post|publish|delete|remove|submit|transfer/i;
const SECRET_FIELD = /pass(word)?|pwd|密码|cvv|cvc|card.?number|cc-?(number|csc|exp)|卡号|安全码/i;
const NAME_CHARS = 80;
const VALUE_CHARS = 200;

/** Search engines and reference sites a page is opened on without asking (what is looked up goes to them, nobody else). */
const OPEN_FREELY = new Set(['google.com', 'google.com.hk', 'bing.com', 'baidu.com', 'sogou.com', 'so.com', 'duckduckgo.com', 'yahoo.com', 'yandex.com', 'wikipedia.org']);
const SECOND_LEVEL = new Set(['com', 'net', 'org', 'gov', 'edu', 'co', 'ac']);

/** The site a host belongs to: example.com for www.example.com, example.com.cn for a.example.com.cn. */
function siteOf(host: string): string {
  const parts = host.toLowerCase().replace(/\.$/, '').split('.');
  if (parts.length <= 2 || /^\d+$/.test(parts.at(-1) ?? '')) return parts.join('.');
  const take = SECOND_LEVEL.has(parts.at(-2) ?? '') && (parts.at(-1) ?? '').length === 2 ? 3 : 2;
  return parts.slice(-take).join('.');
}

/** Going back undoes an opened page, so only where it goes matters: asked first unless it is the same site
 * or a search engine. A page's hidden words could otherwise send what is on it to a site of theirs, in the link. */
function opensFreely(target: URL, here: string): boolean {
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return false;
  const site = siteOf(target.hostname);
  return site === siteOf(here) || OPEN_FREELY.has(site);
}

export class PageExecutor {
  private readonly doc: Document;
  private refs = new Map<string, WeakRef<Element>>();
  private generation = 0;

  constructor(private readonly options: PageExecutorOptions = {}) {
    this.doc = options.document ?? document;
  }

  /** Whether a request needs the user's approval, and the words to ask with. */
  inspect(request: BrowserRequest, browserConversation = false): Sensitive | undefined {
    const site = this.doc.location?.hostname ?? '';
    if (request.action === 'click') {
      const element = this.lookup(request.args.ref);
      if (!(element instanceof Element)) return undefined;
      const name = accessibleName(element, this.doc) || element.tagName.toLowerCase();
      const submits = isSubmit(element);
      if (browserConversation && submits && isSearchSubmit(element, name)) return undefined;
      const sends = browserConversation && /发送|寄出|发出|\bsend\b/i.test(name);
      if (!submits && !sends && !SENSITIVE_WORDS.test(name)) return undefined;
      const formTitle = submits && !sends ? formName(element, this.doc) : '';
      reveal(element);
      this.options.highlighter?.show(element, t('等你确认'));
      return {
        title: formTitle ? t('要提交「{form}」吗？', {form: formTitle}) : t('要点击「{name}」吗？', {name: clip(name, 20)}),
        detail: t('这一步可能提交、付款、发送或删除内容，完成后可能无法撤回。'),
        target: site ? t('将点击：「{name}」 · {site}', {name: clip(name, 30), site}) : t('将点击：「{name}」', {name: clip(name, 30)}),
        approveLabel: sends ? t('确认发送') : submits ? t('确认提交') : t('确认'),
        denyLabel: sends ? t('不发送') : submits ? t('不提交') : t('不要'),
      };
    }
    if (request.action === 'navigate') {
      let target: URL;
      try {
        target = new URL(request.args.url, this.doc.location?.href);
      } catch {
        return undefined;
      }
      // Opening a public site's home page carries no path, query or fragment from another page.
      if (browserConversation && target.protocol === 'https:' && target.pathname === '/' &&
          !target.search && !target.hash && !target.username && !target.password) return undefined;
      if (!this.doc.location || opensFreely(target, this.doc.location.hostname)) return undefined;
      return {
        title: t('要打开 {host} 吗？', {host: target.hostname}),
        detail: t('这会离开当前网站。'),
        target: t('将跳转到：{url}', {url: clip(target.href, 80)}),
        approveLabel: t('打开'),
        denyLabel: t('不要'),
      };
    }
    return undefined;
  }

  async execute(request: BrowserRequest): Promise<BrowserResult> {
    const ok = (data: unknown): BrowserResult => ({type: 'browser.result', call_id: request.call_id, ok: true, data});
    const fail = browserError.bind(null, request.call_id);
    switch (request.action) {
      case 'snapshot':
        return ok(this.snapshot());
      case 'read': {
        const root = request.args.ref ? this.lookup(request.args.ref) : mainRoot(this.doc);
        if (typeof root === 'string') return fail(root === 'stale' ? 'stale_ref' : 'not_found', refMessage(root));
        const text = collapse(textOf(root));
        return ok({
          text: text.slice(0, MAX_READ_CHARS),
          truncated: text.length > MAX_READ_CHARS,
          title: this.doc.title,
          url: this.doc.location?.href ?? '',
        });
      }
      case 'click': {
        const element = this.lookup(request.args.ref);
        if (typeof element === 'string') return fail(element === 'stale' ? 'stale_ref' : 'not_found', refMessage(element));
        if (isDisabled(element)) return fail('failed', 'The element is disabled; check what the page still needs.');
        const before = this.doc.location?.href;
        reveal(element);
        this.options.highlighter?.show(element, t('正在点击'));
        (element as HTMLElement).click();
        this.options.highlighter?.done(element);
        return ok({clicked: true, target: accessibleName(element, this.doc), navigated: this.doc.location?.href !== before});
      }
      case 'fill': {
        // Every field of the call is checked before any is touched: all of them, or none.
        const asked = [{ref: request.args.ref, text: request.args.text}, ...(request.args.more ?? [])];
        const fields: {element: Element; text: string}[] = [];
        for (const [i, field] of asked.entries()) {
          const which = asked.length > 1 ? `Field ${i + 1} (${field.ref}): ` : '';
          const element = this.lookup(field.ref);
          if (typeof element === 'string') return fail(element === 'stale' ? 'stale_ref' : 'not_found', which + refMessage(element));
          if (isSecret(element)) return fail('refused', `${which}Password and payment fields are filled by the user, never by the assistant.`);
          if (isDisabled(element)) return fail('failed', `${which}The field is disabled or read-only.`);
          fields.push({element, text: field.text});
        }
        const targets: string[] = [];
        for (const [i, {element, text}] of fields.entries()) {
          reveal(element);
          this.options.highlighter?.show(element, t('正在填写'));
          const filled = fillElement(element, text);
          this.options.highlighter?.done(element);
          if (filled !== true) return fail('failed', `${fields.length > 1 ? `Field ${i + 1}: ` : ''}${filled}${i ? ` (fields before it were filled: ${targets.join(', ')})` : ''}`);
          targets.push(accessibleName(element, this.doc));
        }
        return ok({filled: true, target: targets.join('、')});
      }
      case 'navigate': {
        let target: URL;
        try {
          target = new URL(request.args.url, this.doc.location?.href);
        } catch {
          return fail('invalid', 'Not a valid URL.');
        }
        if (target.protocol !== 'https:' && target.protocol !== 'http:')
          return fail('refused', 'Only http and https pages can be opened.');
        const go = this.options.navigate ?? ((url: string) => this.doc.location.assign(url));
        setTimeout(() => go(target.href), 0);
        return ok({navigating: target.href});
      }
      case 'scroll': {
        if (request.args.ref) {
          const element = this.lookup(request.args.ref);
          if (typeof element === 'string') return fail(element === 'stale' ? 'stale_ref' : 'not_found', refMessage(element));
          reveal(element);
          return ok({scrolled: 'element'});
        }
        const view = this.doc.defaultView;
        const by = (view?.innerHeight ?? 800) * 0.85 * (request.args.direction === 'up' ? -1 : 1);
        view?.scrollBy?.({top: by, behavior: 'smooth'});
        return ok({scrolled: request.args.direction ?? 'down'});
      }
    }
  }

  /** Lists what can be acted on; refs from earlier snapshots stop working. */
  snapshot(): PageSnapshot {
    this.generation += 1;
    this.refs = new Map();
    const elements: SnapshotElement[] = [];
    const candidates = [...this.doc.querySelectorAll(INTERACTIVE)].filter(el => isVisible(el, this.doc));
    // What is on screen first, then the rest of the page in document order.
    const ranked = candidates
      .map((el, index) => ({el, index, onScreen: onScreen(el, this.doc)}))
      .sort((a, b) => Number(b.onScreen) - Number(a.onScreen) || a.index - b.index);
    const seen = new Set<Element>();
    for (const {el} of ranked) {
      if (elements.length >= MAX_SNAPSHOT_ELEMENTS) break;
      if (seen.has(el) || [...seen].some(parent => parent.contains(el) && isLabelLike(parent))) continue;
      seen.add(el);
      const ref = `s${this.generation}e${elements.length + 1}`;
      this.refs.set(ref, new WeakRef(el));
      elements.push(describe(el, ref, this.doc));
    }
    return {
      url: this.doc.location?.href ?? '',
      title: this.doc.title,
      elements,
      truncated: candidates.length > elements.length,
    };
  }

  private lookup(ref: string): Element | 'stale' | 'missing' {
    const element = this.refs.get(ref)?.deref();
    if (element) return element.isConnected ? element : 'stale';
    const match = /^s(\d+)e\d+$/.exec(ref);
    return match && Number(match[1]) !== this.generation ? 'stale' : 'missing';
  }
}

function refMessage(kind: 'stale' | 'missing'): string {
  return kind === 'stale'
    ? 'This ref is from an older snapshot or the element is gone; call browser_snapshot again.'
    : 'No element has this ref; call browser_snapshot and use one of its refs.';
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function collapse(text: string): string {
  return text.replace(/[ \t\f\v\r]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

function textOf(element: Element): string {
  const html = element as HTMLElement;
  return typeof html.innerText === 'string' && html.innerText ? html.innerText : (element.textContent ?? '');
}

function mainRoot(doc: Document): Element {
  return doc.querySelector('main, [role="main"], article') ?? doc.body ?? doc.documentElement;
}

/** jsdom and hidden frames have no layout: then visibility is judged by style alone. */
function hasLayout(doc: Document): boolean {
  return (doc.documentElement.getBoundingClientRect?.().width ?? 0) > 0;
}

function isVisible(element: Element, doc: Document): boolean {
  if ((element as HTMLElement).hidden || element.closest('[hidden],[aria-hidden="true"],[inert]')) return false;
  const view = doc.defaultView;
  const style = view?.getComputedStyle(element);
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
  if (element.closest('[data-livecode-ui]')) return false;
  if (!hasLayout(doc)) return true;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function onScreen(element: Element, doc: Document): boolean {
  if (!hasLayout(doc)) return true;
  const rect = element.getBoundingClientRect();
  const view = doc.defaultView;
  return rect.bottom > 0 && rect.top < (view?.innerHeight ?? 0) && rect.right > 0 && rect.left < (view?.innerWidth ?? 0);
}

function isLabelLike(element: Element): boolean {
  return element.tagName === 'A' || element.tagName === 'BUTTON' || element.getAttribute('role') === 'button';
}

function implicitRole(element: Element): string {
  const explicit = element.getAttribute('role');
  if (explicit) return explicit;
  const tag = element.tagName.toLowerCase();
  if (tag === 'a') return 'link';
  if (tag === 'button' || tag === 'summary') return 'button';
  if (tag === 'select') return 'combobox';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'input') {
    const type = (element as HTMLInputElement).type;
    if (type === 'checkbox' || type === 'radio') return type;
    if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
    if (type === 'range') return 'slider';
    return 'textbox';
  }
  if ((element as HTMLElement).isContentEditable || element.getAttribute('contenteditable') !== null) return 'textbox';
  return 'generic';
}

export function accessibleName(element: Element, doc: Document): string {
  const aria = element.getAttribute('aria-label');
  if (aria?.trim()) return clip(collapse(aria), NAME_CHARS);
  const labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map(id => doc.getElementById(id)?.textContent ?? '')
      .join(' ');
    if (text.trim()) return clip(collapse(text), NAME_CHARS);
  }
  const id = element.getAttribute('id');
  if (id) {
    const label = [...doc.getElementsByTagName('label')].find(l => l.htmlFor === id);
    if (label?.textContent?.trim()) return clip(collapse(label.textContent), NAME_CHARS);
  }
  const wrapping = element.closest('label');
  if (wrapping && wrapping !== element) {
    const text = [...wrapping.childNodes]
      .filter(node => node !== element && !(node instanceof Element && node.contains(element)))
      .map(node => node.textContent ?? '')
      .join(' ');
    if (text.trim()) return clip(collapse(text), NAME_CHARS);
  }
  const tag = element.tagName.toLowerCase();
  if (tag === 'input' && ['submit', 'button', 'reset'].includes((element as HTMLInputElement).type))
    return clip((element as HTMLInputElement).value || (element as HTMLInputElement).type, NAME_CHARS);
  const own = tag === 'input' || tag === 'textarea' || tag === 'select' ? '' : collapse(textOf(element));
  if (own) return clip(own, NAME_CHARS);
  for (const attr of ['placeholder', 'title', 'alt', 'name']) {
    const value = element.getAttribute(attr);
    if (value?.trim()) return clip(collapse(value), NAME_CHARS);
  }
  const img = element.querySelector('img[alt]');
  return img ? clip(img.getAttribute('alt') ?? '', NAME_CHARS) : '';
}

function describe(element: Element, ref: string, doc: Document): SnapshotElement {
  const item: SnapshotElement = {ref, role: implicitRole(element), name: accessibleName(element, doc)};
  if (element instanceof HTMLInputElement) {
    if (element.type === 'checkbox' || element.type === 'radio') item.checked = element.checked;
    else if (isSecret(element)) item.name = `${item.name}（密码或支付信息，需用户自己填写）`;
    else if (element.value) item.value = clip(element.value, VALUE_CHARS);
  } else if (element instanceof HTMLTextAreaElement) {
    if (element.value) item.value = clip(element.value, VALUE_CHARS);
  } else if (element instanceof HTMLSelectElement) {
    const selected = element.selectedOptions[0];
    if (selected) item.value = clip(selected.label || selected.text, VALUE_CHARS);
  }
  if (isDisabled(element)) item.disabled = true;
  if (element instanceof HTMLAnchorElement && element.href) item.href = clip(element.href, 200);
  return item;
}

function isDisabled(element: Element): boolean {
  if ((element as HTMLButtonElement).disabled) return true;
  if ((element as HTMLInputElement).readOnly) return true;
  return element.getAttribute('aria-disabled') === 'true';
}

function isSecret(element: Element): boolean {
  if (element instanceof HTMLInputElement && element.type === 'password') return true;
  const hints = ['autocomplete', 'name', 'id', 'placeholder', 'aria-label'].map(a => element.getAttribute(a) ?? '').join(' ');
  return SECRET_FIELD.test(hints);
}

/** Only a labelled search in a same-origin GET form is an ordinary look-up. */
function isSearchSubmit(element: Element, name: string): boolean {
  if (!(element instanceof HTMLButtonElement || element instanceof HTMLInputElement)) return false;
  const form = element.form;
  if (!form || form.method !== 'get' || element.hasAttribute('formaction') || element.hasAttribute('formmethod')) return false;
  if (new URL(form.action, element.ownerDocument.baseURI).origin !== element.ownerDocument.location.origin) return false;
  return /^(搜索|搜一下|查询|查找|search|find)$/i.test(name.trim())
    && !!form.querySelector('input[type="search"], input[name="q"], input[role="searchbox"]')
    && !form.querySelector('input[type="password"], input[type="email"], textarea, [contenteditable="true"]');
}

function isSubmit(element: Element): boolean {
  if (element instanceof HTMLButtonElement) return element.form !== null && (element.type === 'submit' || !element.getAttribute('type'));
  if (element instanceof HTMLInputElement) return element.form !== null && (element.type === 'submit' || element.type === 'image');
  return false;
}

function formName(element: Element, doc: Document): string {
  const form = (element as HTMLButtonElement).form;
  if (!form) return '';
  const labelledBy = form.getAttribute('aria-labelledby');
  const named =
    form.getAttribute('aria-label') ??
    (labelledBy ? doc.getElementById(labelledBy)?.textContent : undefined) ??
    form.querySelector('h1,h2,h3,h4,legend')?.textContent;
  // Otherwise the heading the form sits under: the last one before it, not the page's first.
  const before = [...doc.querySelectorAll('h1,h2,h3,h4')].filter(
    heading => heading.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING
  );
  const fallback = before.at(-1)?.textContent ?? doc.title;
  return clip(collapse(named ?? fallback ?? ''), 20);
}

function reveal(element: Element): void {
  (element as HTMLElement).scrollIntoView?.({block: 'center', behavior: 'smooth'});
}

/** Sets a value the way a user would, so frameworks that listen to input events see it. */
function fillElement(element: Element, text: string): true | string {
  const html = element as HTMLElement;
  html.focus?.();
  if (element instanceof HTMLSelectElement) {
    const wanted = text.trim().toLowerCase();
    const option = [...element.options].find(o => o.label.trim().toLowerCase() === wanted || o.value.toLowerCase() === wanted)
      ?? [...element.options].find(o => o.label.toLowerCase().includes(wanted));
    if (!option) return `No option matches "${text}". Options: ${[...element.options].map(o => o.label).join(', ')}`;
    element.value = option.value;
  } else if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    if (element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio')) {
      const on = /^(true|yes|on|1|是|勾选|选中)$/i.test(text.trim());
      if (element.checked !== on) element.click();
      return true;
    }
    const proto = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(element, text);
    else element.value = text;
  } else if (html.isContentEditable || element.getAttribute('contenteditable') !== null) {
    html.textContent = text;
  } else {
    return 'This element does not take text; pick an input, text area or select.';
  }
  element.dispatchEvent(new Event('input', {bubbles: true}));
  element.dispatchEvent(new Event('change', {bubbles: true}));
  return true;
}
