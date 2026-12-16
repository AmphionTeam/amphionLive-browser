/**
 * The user's own AmphionLive account, logged in with an account: in place of a connection link. Two ways in,
 * the same account either way (the gateway binds it on the open_id of the company SSO):
 *
 * - 统一登录 (ssoLogin), when the service offers it: the company SSO (Amphion SSO, as Amphion Work,
 *   Flow and AmphionLive use) in a window of Chrome's own; its token goes to the service once, which hands
 *   back the AmphionLive login. No code to compare, no 「授权」.
 * - the gateway's device authorization (RFC 8628, startLogin) otherwise: the page it opens logs in with
 *   the account, opens an account the first time, and asks the user to allow this extension.
 *
 * The service then takes the account's 15-minute access token, and full duplex runs on the account, so
 * what the model is asked to remember stays this user's.
 *
 * The worker alone renews the login (account-store.ts): a refresh token used twice ends it.
 */
import {ACCOUNT_CODE, DISTRIBUTION, t} from '@littlea/kit';
import type {WorkerMessage} from './messages.js';

declare const __ACCOUNT_HOST__: string;
declare const __SSO_HOST__: string;
// Another host only for tests (build.mjs); otherwise this build's own (distribution.ts), '' when it has none.
export const ACCOUNT_HOST = typeof __ACCOUNT_HOST__ === 'string' && __ACCOUNT_HOST__ ? __ACCOUNT_HOST__ : DISTRIBUTION.gateway;
export const ACCOUNT_SERVICE = `${ACCOUNT_HOST}/xiaoan`;
export const SSO_HOST = typeof __SSO_HOST__ === 'string' && __SSO_HOST__ ? __SSO_HOST__ : DISTRIBUTION.ssoHost;
/** This build has the account login (the open-source one has no service for it). */
export const HAS_ACCOUNT = ACCOUNT_HOST !== '';

/** A login as the gateway gives it (device token, refresh). */
export interface Grant {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user?: {id?: string; display_name?: string};
}

const token = async (refused?: string): Promise<string | undefined> => {
  const answer = (await chrome.runtime.sendMessage({type: 'account.token', ...(refused ? {refused} : {})} satisfies WorkerMessage)) as {token?: string; error?: string} | undefined;
  if (answer?.error) throw new TypeError(answer.error);
  return answer?.token;
};

/** fetch, with the account's current token wherever an implementation was given ACCOUNT_CODE for an access code. */
export const accountFetch: typeof fetch = async (input, init) => {
  const headers = new Headers(init?.headers);
  if (headers.get('authorization') !== `Bearer ${ACCOUNT_CODE}`) return fetch(input, init);
  // The token goes to the account's own host only.
  if (!String(input).startsWith(`${ACCOUNT_SERVICE}/`)) throw new TypeError('not the account service');
  const ask = async (access: string | undefined): Promise<Response> => {
    if (!access) return new Response(null, {status: 401});
    headers.set('authorization', `Bearer ${access}`);
    return fetch(input, {...init, headers});
  };
  const access = await token();
  const response = await ask(access);
  // Revoked, or this computer's clock is off: renewed once, which also finds out whether the login still stands.
  return response.status === 401 && access ? ask(await token(access)) : response;
};

export interface LoginStep {
  userCode: string;
  url: string;
  /** Polls until the user has decided; rejects with words for the user. */
  granted(signal: AbortSignal): Promise<Grant>;
}

const post = async (path: string, body: unknown, signal?: AbortSignal): Promise<{status: number; body: Record<string, unknown>}> => {
  const response = await fetch(`${ACCOUNT_HOST}${path}`, {method: 'POST', credentials: 'omit', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), ...(signal ? {signal} : {})});
  return {status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, unknown>};
};

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), {once: true});
});

export async function startLogin(): Promise<LoginStep> {
  const {status, body} = await post('/auth/device/code', {client_name: 'AmphionLive 浏览器插件'}).catch(() => {
    throw new Error(t('连不上登录服务，请检查网络后再试'));
  });
  if (status === 429) throw new Error(t('请求太频繁，请一分钟后再试'));
  const {device_code: deviceCode, user_code: userCode, verification_uri_complete: url} = body;
  // The page is opened for the user: the account's own host and nothing else.
  if (status !== 200 || typeof deviceCode !== 'string' || typeof userCode !== 'string' || typeof url !== 'string' || new URL(url).origin !== ACCOUNT_HOST) throw new Error(t('登录服务暂时不可用，请稍后再试'));
  let every = Math.max(1, Number(body.interval) || 5) * 1000;
  return {
    userCode,
    url,
    async granted(signal) {
      for (;;) {
        await pause(every + 300, signal);
        const answer = await post('/auth/device/token', {device_code: deviceCode}, signal).catch(error => {
          if (signal.aborted) throw error;
          return {status: 0, body: {} as Record<string, unknown>}; // the network may come back
        });
        if (answer.status === 200 && typeof answer.body.access_token === 'string' && typeof answer.body.refresh_token === 'string') return answer.body as unknown as Grant;
        const error = typeof answer.body.error === 'string' ? answer.body.error : (answer.body.error as {code?: string} | undefined)?.code;
        if (error === 'slow_down') every += 5000;
        else if (error === 'access_denied') throw new Error(t('没有授权：被拒绝，或账号还没有开通'));
        else if (error === 'expired_token' || error === 'invalid_grant') throw new Error(t('登录超时，请重新登录'));
      }
    },
  };
}

type Methods = {sso?: unknown; login?: unknown; aw?: unknown; trial?: {minutes?: unknown}};
let asking: Promise<Methods> | undefined;
/** What the service offers this extension; asked once for those who ask at the same time (a page asks in several places). */
const loginMethods = (): Promise<Methods> =>
  // Which extension asks: Chrome sends no Origin to a host the extension may reach, so it says so itself.
  (asking ??= fetch(`${ACCOUNT_SERVICE}/login-methods?ext=${encodeURIComponent(globalThis.chrome?.runtime?.id ?? '')}`, {credentials: 'omit', signal: AbortSignal.timeout(8000)})
    .then(async response => (response.ok ? ((await response.json().catch(() => ({}))) as Methods) : {}))
    .catch(() => ({}) as Methods)
    .finally(() => { asking = undefined; }));

/** Whether the first page offers an account login: the service says (an older one, or none reachable: yes). */
export async function loginOffered(): Promise<boolean> {
  return HAS_ACCOUNT && (await loginMethods()).login !== false;
}

/** The trial the service offers without signing up: its minutes a day (0: not said); undefined: none. */
export async function trialOffered(): Promise<number | undefined> {
  if (!HAS_ACCOUNT) return undefined;
  const trial = (await loginMethods()).trial;
  return trial && typeof trial === 'object' ? Math.max(0, Number(trial.minutes) || 0) : undefined;
}

/** A trial account of this browser's own, from the service; rejects with words for the user. */
export async function startTrial(): Promise<Grant> {
  const response = await fetch(`${ACCOUNT_SERVICE}/trial`, {method: 'POST', credentials: 'omit', headers: {'Content-Type': 'application/json'}, body: '{}', signal: AbortSignal.timeout(30_000)}).catch(() => undefined);
  if (!response) throw new Error(t('连不上服务，请检查网络后再试。'));
  const body = (await response.json().catch(() => ({}))) as Partial<Grant>;
  if (response.ok && typeof body.access_token === 'string' && typeof body.refresh_token === 'string') return body as Grant;
  if (response.status === 429) throw new Error(t('试得太频繁了，请过一会儿再试。'));
  if (response.status === 410 || response.status === 404) throw new Error(t('试用名额暂时用完了，请用账号登录。'));
  throw new Error(t('试用暂时开不了，请稍后再试，或用账号登录。'));
}

/** Whether the service takes the company sign-in; an older service, or none reachable: no. */
export async function ssoOffered(): Promise<boolean> {
  return SSO_HOST !== '' && (await loginMethods()).sso === true;
}

/** Whether the service takes a login handed over by Amphion Work (from 0.6.22); otherwise no code is asked for. */
export async function handoffOffered(): Promise<boolean> {
  return (await loginMethods()).aw === true;
}

/**
 * A one-time code from Amphion Work (handed over by the DSH plugin) → the AmphionLive login of the same
 * person, at AmphionLive's server, which redeems the code with Amphion Work. undefined when that did not work,
 * for whatever reason: the caller logs in another way. The code is used once and kept nowhere.
 */
export async function handoffExchange(code: string): Promise<Grant | undefined> {
  const response = await fetch(`${ACCOUNT_SERVICE}/aw/exchange`, {method: 'POST', credentials: 'omit', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({code}), signal: AbortSignal.timeout(30_000)}).catch(() => undefined);
  const body = response?.ok ? ((await response.json().catch(() => ({}))) as Partial<Grant>) : {};
  return typeof body.access_token === 'string' && typeof body.refresh_token === 'string' ? (body as Grant) : undefined;
}

const SSO_ERRORS: Record<number, string> = {
  401: t('这个账号不能登录：还没开通，或登录已失效，请重试'),
  403: t('账号还没有开通，请联系管理员'),
  429: t('请求太频繁，请一分钟后再试'),
};

type Identity = Pick<typeof chrome.identity, 'getRedirectURL' | 'launchWebAuthFlow'>;

/**
 * 统一登录: the company SSO in Chrome's sign-in window, then the service trades its token for the
 * AmphionLive login. The token is used once and kept nowhere. Rejects with words for the user.
 * `interactive: false`: silently, when the company sign-in still stands (renewal); rejects otherwise.
 * `patient` (not interactive): also waits up to 10 s past the first page for the sign-in to send it back by itself.
 */
export async function ssoLogin(identity: Identity = chrome.identity, {interactive = true, patient = false}: {interactive?: boolean; patient?: boolean} = {}): Promise<Grant> {
  const state = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
  const back = new URL(identity.getRedirectURL('sso'));
  back.searchParams.set('state', state);
  // The SSO's own host, or a path on the service that sends there (the open-source build names only the service).
  const url = new URL(`${SSO_HOST.replace(/\/+$/, '')}/auth/authorize`);
  url.searchParams.set('redirect_uri', back.toString());
  let answer: string | undefined;
  try {
    // Not interactive: only when the company sign-in still stands in Chrome's sign-in window (no page is shown).
    // The SSO answers at once from its own login (7 days); past that it goes on to the company login, whose own login in that
    // window might send it back by itself (not seen yet): `patient` waits up to 10 s for that instead of ending at its page.
    answer = await identity.launchWebAuthFlow({url: url.toString(), interactive, ...(interactive ? {} : {timeoutMsForNonInteractive: 10_000, ...(patient ? {abortOnLoadForNonInteractive: false} : {})})});
  } catch {
    throw new Error(t('登录没有完成：窗口被关掉了，或登录页打不开'));
  }
  const came = new URL(answer ?? '', back);
  if (came.origin !== back.origin || came.pathname !== back.pathname || came.searchParams.get('state') !== state) throw new Error(t('登录没有完成，请重试'));
  const token = came.searchParams.get('token');
  if (!token) throw new Error(t('登录没有完成，请重试'));
  const response = await fetch(`${ACCOUNT_SERVICE}/sso/exchange`, {method: 'POST', credentials: 'omit', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({token}), signal: AbortSignal.timeout(30_000)}).catch(() => undefined);
  if (!response) throw new Error(t('连不上登录服务，请检查网络后再试'));
  const body = (await response.json().catch(() => ({}))) as Partial<Grant>;
  if (response.ok && typeof body.access_token === 'string' && typeof body.refresh_token === 'string') return body as Grant;
  throw new Error(SSO_ERRORS[response.status] ?? t('登录服务暂时不可用，请稍后再试'));
}

/** Words for what the gateway says about an invite. */
const INVITE_ERRORS: Record<string, string> = {
  invalid_invite: t('这个邀请链接无效、已过期或已经用完了，请向发给你的人要一个新的。'),
  invite_disabled: t('这个服务现在不开放邀请注册，请联系发给你链接的人。'),
  display_name_required: t('请填一下你的名字（最多 64 个字）。'),
  origin_not_allowed: t('这个版本的 AmphionLive 还不能用邀请登录，请更新 AmphionLive。'),
};

/** An invite turned into an account of this person's own (AmphionLive's /auth/invite/redeem); rejects with words for the user. */
export async function redeemInvite(code: string, name: string): Promise<Grant> {
  const answer = await post('/auth/invite/redeem', {code, display_name: name.trim(), client: 'app', device_name: 'AmphionLive 浏览器插件'})
    .catch(() => ({status: 0, body: {}} as {status: number; body: Record<string, unknown>}));
  if (answer.status === 200 && typeof answer.body.access_token === 'string' && typeof answer.body.refresh_token === 'string') return answer.body as unknown as Grant;
  if (answer.status === 0) throw new Error(t('连不上服务，请检查网络后再试。'));
  if (answer.status === 429) throw new Error(t('试得太频繁了，请过一分钟再试。'));
  throw new Error(INVITE_ERRORS[String(answer.body.error)] ?? t('没能用邀请登录（{status}），请稍后再试。', {status: answer.status}));
}
