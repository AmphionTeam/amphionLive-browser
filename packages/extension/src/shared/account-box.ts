/** account login as the pages show it: logged out, waiting for the user in the other tab, logged in. */
import {DISTRIBUTION, t} from '@littlea/kit';
import {accountCode} from './account-code.js';
import {ACCOUNT_HOST, ssoLogin, ssoOffered, startLogin, type LoginStep} from './account.js';
import {saveAccount} from './account-store.js';
import {h} from './dom.js';
import type {WorkerMessage} from './messages.js';

/** A mail asking for more trial time, with the account number already in it. */
function moreTimeMail(code: string): string {
  const subject = t('AmphionLive 试用加时长');
  const body = `${t('你好，我想给 AmphionLive 试用账号加时长。')}\n${t('账号编号：{id}', {id: code})}`;
  return `mailto:${DISTRIBUTION.moreTimeEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export class AccountBox {
  private step: LoginStep | undefined;
  private abort: AbortController | undefined;
  private busy = false;
  /** Signing in through the company SSO, in Chrome's own window. */
  private sso = false;
  private error = '';

  /** `changed`: the account changed (its name, '' when logged out); `render`: only this box did. */
  constructor(private readonly changed: (name: string) => void, private readonly render: () => void) {}

  /**
   * `quiet`: another way in is the main one on the page; this button is drawn as a second choice.
   * `accountId`: the account's number is shown (full duplex only builds): what people give when they ask for more time.
   */
  element(name: string, lead: string, expired = false, quiet = false, accountId = ''): HTMLElement {
    if (name && expired && !this.sso && !this.step) {
      return h('div', {class: 'box account', id: 'account-box'},
        h('div', {class: 'row'}, h('span', {class: 'dot bad'}), h('b', {}, t('账号登录过期了：{name}', {name}))),
        h('p', {class: 'small'}, t('重新登录一次就好，不用再授权。')),
        h('div', {class: 'row'}, h('button', {class: 'btn btn-primary', id: 'login', disabled: this.busy, onclick: () => void this.login()}, this.busy ? t('正在打开…') : t('重新登录'))),
        this.error ? h('div', {class: 'error-text', role: 'alert'}, this.error) : null);
    }
    if (name) {
      const tried = name === '试用';
      return h('div', {class: 'box account', id: 'account-box'},
        h('div', {class: 'row'}, h('span', {class: 'dot ok'}), h('b', {}, tried ? t('正在用试用账号') : t('已登录：{name}', {name}))),
        h('p', {class: 'small'}, ...(tried
          ? (DISTRIBUTION.moreTimeEmail
            ? [t('试用每天有时长限制。想用更久：发邮件到 '), this.mailLink(accountId), ...(DISTRIBUTION.moreTimeUrl ? [t('，或者发到 '), h('a', {href: DISTRIBUTION.moreTimeUrl, target: '_blank', rel: 'noopener'}, t('Amphion 的 Discord 社区')), t('（要先注册 Discord 账号）')] : []), t('，写上下面的账号编号（点邮箱地址会打开写好的邮件）。加好时长后自动生效，不用做别的。')]
            : [t('试用每天有时长限制。想用更久：把下面的账号编号发给 AmphionLive 团队，加好时长后自动生效。')])
          : [DISTRIBUTION.duplexOnly ? t('对话用你自己的账号。') : t('全双工和办事都用你自己的账号，不用连接码。')])),
        DISTRIBUTION.duplexOnly && accountId ? this.number(accountId) : null,
        h('div', {class: 'row'}, h('button', {class: 'btn btn-quiet', disabled: this.busy, onclick: () => void this.logout()}, this.busy ? t('正在退出…') : t('退出登录'))));
    }
    if (this.sso) {
      return h('div', {class: 'box account', id: 'account-box'},
        h('b', {}, t('在弹出的窗口里用账号登录')),
        h('p', {class: 'small', role: 'status'}, t('登录完成后会自动回到这里。不想登录了，关掉那个窗口即可。')));
    }
    if (this.step) {
      return h('div', {class: 'box account', id: 'account-box'},
        h('b', {}, t('在刚打开的页面里登录，再点「授权」')),
        h('p', {class: 'small'}, t('页面上的代码应该是 '), h('b', {class: 'usercode'}, this.step.userCode), t('，一样再授权。完成后会自动回到这里。')),
        h('div', {class: 'row'},
          h('button', {class: 'btn btn-quiet', onclick: () => void this.open()}, t('重新打开页面')),
          h('button', {class: 'btn btn-quiet', onclick: () => this.cancel()}, t('取消'))),
        h('p', {class: 'small', role: 'status'}, t('正在等你授权…')));
    }
    return h('div', {class: 'box account', id: 'account-box'},
      h('b', {}, DISTRIBUTION.duplexOnly ? t('已有 AmphionLive 账号') : t('有企业账号：用企业登录')),
      h('p', {class: 'small'}, lead),
      h('div', {class: 'row'}, h('button', {class: quiet ? 'btn btn-quiet' : 'btn btn-primary', id: 'login', disabled: this.busy, onclick: () => void this.login()}, this.busy ? t('正在打开…') : t('账号登录'))),
      this.error ? h('div', {class: 'error-text', role: 'alert'}, this.error) : null);
  }

  /** 账号编号 with a copy button; worked out after drawing (a hash takes a moment). */
  /** The address to write to; the mail gets the account number shown below once it is worked out. */
  private mailLink(accountId: string): HTMLElement {
    const link = h('a', {href: moreTimeMail(''), class: 'more-time'}, DISTRIBUTION.moreTimeEmail) as HTMLAnchorElement;
    if (accountId) void accountCode(accountId).then(code => { link.href = moreTimeMail(code); }, () => undefined);
    return link;
  }

  private number(accountId: string): HTMLElement {
    const value = h('b', {class: 'usercode', id: 'account-code'}, '····-····');
    const copy = h('button', {class: 'btn btn-quiet btn-sm', type: 'button', disabled: true}, t('复制'));
    void accountCode(accountId).then(code => {
      value.textContent = code;
      copy.disabled = false;
      copy.onclick = () => void navigator.clipboard.writeText(code).then(() => { copy.textContent = t('已复制'); setTimeout(() => (copy.textContent = t('复制')), 1500); }, () => undefined);
    });
    return h('div', {class: 'row account-number'}, h('span', {class: 'small'}, t('账号编号')), value, copy);
  }

  private tab: number | undefined;
  /** The company login sends everyone back to the app's front page, not to what they came for. */
  private left = false;
  private readonly follow = (tabId: number, info: { url?: string | undefined }) => {
    if (tabId !== this.tab || !info.url || !this.step) return;
    const url = new URL(info.url);
    if (url.origin !== ACCOUNT_HOST) this.left = url.protocol === 'https:' || url.protocol === 'http:';
    else if (this.left && url.pathname === '/app/' && !url.search) {
      this.left = false;
      void chrome.tabs.update(tabId, {url: this.step.url});
    }
  };

  private async open(): Promise<void> {
    if (this.tab !== undefined && (await chrome.tabs.update(this.tab, {url: this.step!.url, active: true}).catch(() => undefined))) return;
    this.tab = (await chrome.tabs.create({url: this.step!.url})).id;
  }

  private async login(): Promise<void> {
    this.busy = true;
    this.error = '';
    this.render();
    const abort = (this.abort = new AbortController());
    try {
      // Signed in to Amphion Work on this computer with the company login: that is the login, no window.
      const handed = (await chrome.runtime.sendMessage({type: 'account.handoff'} satisfies WorkerMessage).catch(() => undefined)) as {name?: string} | undefined;
      if (typeof handed?.name === 'string' && handed.name) {
        this.reset();
        this.changed(handed.name);
        return;
      }
      // 统一登录 where the service offers it; the device authorization otherwise.
      if (await ssoOffered()) {
        this.sso = true;
        this.render();
        const name = await saveAccount(await ssoLogin());
        this.reset();
        this.changed(name);
        return;
      }
      this.step = await startLogin();
      this.busy = false;
      chrome.tabs.onUpdated.addListener(this.follow);
      await this.open();
      this.render();
      const name = await saveAccount(await this.step.granted(abort.signal));
      const [own, opened] = [await chrome.tabs.getCurrent(), this.tab];
      this.reset();
      if (own?.id !== undefined) await chrome.tabs.update(own.id, {active: true}).catch(() => undefined);
      if (opened !== undefined) await chrome.tabs.remove(opened).catch(() => undefined);
      this.changed(name);
    } catch (error) {
      this.reset();
      if (!abort.signal.aborted) this.error = (error as Error).message;
      this.render();
    }
  }

  private reset(): void {
    chrome.tabs.onUpdated.removeListener(this.follow);
    this.step = this.tab = undefined;
    this.busy = this.left = this.sso = false;
  }

  private cancel(): void {
    this.abort?.abort();
  }

  private async logout(): Promise<void> {
    this.busy = true;
    this.render();
    await chrome.runtime.sendMessage({type: 'account.logout'} satisfies WorkerMessage).catch(() => undefined);
    this.busy = false;
    this.changed('');
  }
}
