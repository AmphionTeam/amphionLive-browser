/**
 * The login as it is kept, and its renewal. For the service worker; the pages only save a new login.
 * Kept in the extension's IndexedDB: chrome.storage can be read from the content scripts in web pages.
 */
import {t} from '@littlea/kit';
import {ACCOUNT_HOST, handoffExchange, handoffOffered, ssoLogin, ssoOffered, type Grant} from './account.js';
import {loadSettings, saveSettings} from './settings.js';
import {fetchServiceWhale} from './whale.js';

const STORE = 'account';
/** Renewed this long before it ends. */
const EARLY_MS = 120_000;

interface Stored {
  refresh: string;
  access: string;
  expires: number;
}

const done = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function withStore<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const opening = indexedDB.open('xiaoan', 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
  const db = await done(opening);
  try {
    const transaction = db.transaction(STORE, mode);
    const committed = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(transaction.error);
    });
    const result = await done(use(transaction.objectStore(STORE)));
    await committed;
    return result;
  } finally {
    db.close();
  }
}

const read = () => withStore('readonly', store => store.get('login') as IDBRequest<Stored | undefined>);
const keep = (grant: Grant) => withStore('readwrite', store => store.put(
  {refresh: grant.refresh_token, access: grant.access_token, expires: Date.now() + (Number(grant.expires_in) || 900) * 1000} satisfies Stored, 'login'));

export async function saveAccount(grant: Grant): Promise<string> {
  await keep(grant);
  const name = grant.user?.display_name?.trim() || '已登录';
  await saveSettings({account: name, preset: 'auto', accountExpired: false, accountId: typeof grant.user?.id === 'string' ? grant.user.id : '', accountLoggedOut: false});
  // The hosted service's avatar, for a build without her pictures (in the background: not needed to talk).
  void fetchServiceWhale().catch(() => undefined);
  return name;
}

/**
 * The login ran out: the tokens go, the name stays with `accountExpired`, so that every place that
 * shows AmphionLive can say so at once and offer to log in again (not only when the user next talks).
 */
export async function expireAccount(): Promise<void> {
  await withStore('readwrite', store => store.delete('login'));
  if ((await loadSettings()).account) await saveSettings({accountExpired: true});
}

let loggingIn = false;

/** Logs in again right away: the company sign-in in Chrome's window. Rejects with words for the user. */
export async function loginAgain(): Promise<string> {
  // A silent try under way may bring the login back first: then no window at all.
  if (reviving && (await reviving)) return (await loadSettings()).account;
  // Signed in to Amphion Work on this computer with the company login: that is the login, no window.
  const handed = await handoffLogin({manual: true});
  if (handed) return handed;
  if (!(await ssoOffered())) throw new Error(t('请在 AmphionLive 设置里用账号登录'));
  loggingIn = true;
  try {
    return await saveAccount(await ssoLogin());
  } finally {
    loggingIn = false;
  }
}

/** Not more often than this when nothing new happened (the worker starts often: on every wake after Chrome stopped it). */
const REVIVE_GAP_MS = 4 * 60_000;
let reviving: Promise<boolean> | undefined;
/** When the company sign-in was last tried silently: kept beyond this worker (session storage, gone when Chrome quits). */
const TRIED_KEY = 'accountSilentTry';
const lastTry = async (): Promise<number> => Number((await chrome.storage.session?.get(TRIED_KEY).catch(() => undefined))?.[TRIED_KEY]) || 0;
const tried = () => chrome.storage.session?.set({[TRIED_KEY]: Date.now()}).catch(() => undefined);

/**
 * The login ran out (`accountExpired`): the company sign-in is tried again without a window, and when it
 * still stands in Chrome the login comes back and the mark goes, without the user doing anything. For
 * the worker: at its start, Chrome's start, every half hour and when the network is back. True when it came back.
 * `force`: also within REVIVE_GAP_MS of the last try (something changed: Chrome started, the network came back).
 */
export function reviveAccount({silent = patientSso, force = false}: {silent?: SilentLogin; force?: boolean} = {}): Promise<boolean> {
  if (reviving) return reviving;
  if (loggingIn) return Promise.resolve(false);
  reviving = (async () => {
    const before = await loadSettings();
    if (!before.account || !before.accountExpired || (await read())) return false;
    if (await handoffLogin()) return true;
    if (!force && Date.now() - (await lastTry()) < REVIVE_GAP_MS) return false;
    await tried();
    const grant = await silent();
    if (!grant?.access_token || !grant.refresh_token) return false;
    const now = await loadSettings();
    // Logged out, or in again through the window, meanwhile: that stands, and this login is given back.
    if (!now.account || !now.accountExpired || loggingIn || (await read())) {
      await post('/auth/logout', {refresh_token: grant.refresh_token}).catch(() => undefined);
      return false;
    }
    await saveAccount(grant);
    return true;
  })()
    .catch(() => false)
    .finally(() => {
      reviving = undefined;
    });
  return reviving;
}

/** Logged out here; `tell`: the gateway as well, so that nothing kept elsewhere works on. */
export async function forgetAccount(tell: boolean): Promise<void> {
  const stored = await read();
  await withStore('readwrite', store => store.delete('login'));
  await saveSettings({account: '', accountExpired: false, accountId: '', accountLoggedOut: true});
  if (tell && stored) await post('/auth/logout', {refresh_token: stored.refresh}).catch(() => undefined);
}

const post = (path: string, body: unknown) =>
  fetch(`${ACCOUNT_HOST}${path}`, {method: 'POST', credentials: 'omit', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000)});

let renewing: Promise<string | undefined> | undefined;

/** undefined: nobody is logged in (any more). Throws when that cannot be found out now. */
export async function accessToken(refused?: string, silent?: SilentLogin): Promise<string | undefined> {
  const stored = await read();
  if (!stored) return undefined;
  if (stored.access !== refused && stored.expires - Date.now() > EARLY_MS) return stored.access;
  renewing ??= renew(silent).finally(() => {
    renewing = undefined;
  });
  return renewing;
}

/** Whether an answer is the gateway's own refusal ({"ok": false, "error": "…"}). */
const gatewaySays = async (response: Response): Promise<boolean> => {
  const body = (await response.json().catch(() => undefined)) as {error?: unknown} | undefined;
  return typeof body?.error === 'string' && body.error !== '';
};

/** Renewal by the company sign-in, when it still stands in Chrome: undefined when it does not. */
export type SilentLogin = () => Promise<Grant | undefined>;
const silentSso: SilentLogin = () => ssoLogin(chrome.identity, {interactive: false}).catch(() => undefined);
/** In the background, with time to spare: also waits for the sign-in (ssoLogin `patient`). */
const patientSso: SilentLogin = () => ssoLogin(chrome.identity, {interactive: false, patient: true}).catch(() => undefined);

async function renew(silent: SilentLogin = silentSso): Promise<string | undefined> {
  const stored = await read();
  if (!stored) return undefined;
  const response = await post('/auth/refresh', {refresh_token: stored.refresh}).catch(() => {
    throw new Error('network');
  });
  const now = await read();
  // Logged out or in again meanwhile: that stands.
  if (now?.refresh !== stored.refresh) return now?.access;
  if (response.status === 401 || response.status === 403) {
    // Only the gateway's own word ends the login: {"error": …} with 401 (ended, revoked, reused, account
    // disabled). A 403 (this origin not allowed) or an answer that is not the gateway's (a proxy, a portal
    // in between) changes nothing here: the tokens are kept and tried again.
    if (response.status !== 401 || !(await gatewaySays(response))) throw new Error('network');
    // The refresh token ended: Amphion Work on this computer, or the company sign-in in Chrome, may
    // still stand, and then nobody notices.
    const handed = await handoffGrant({manual: false, current: stored.refresh});
    if (handed) {
      if ((await read())?.refresh !== stored.refresh) {
        await post('/auth/logout', {refresh_token: handed.refresh_token}).catch(() => undefined);
        return (await read())?.access;
      }
      await saveAccount(handed);
      return handed.access_token;
    }
    await tried();
    const again = await silent();
    if ((await read())?.refresh !== stored.refresh) return (await read())?.access;
    if (again?.access_token && again.refresh_token) {
      await saveAccount(again);
      return again.access_token;
    }
    await expireAccount();
    return undefined;
  }
  const grant = response.ok ? ((await response.json().catch(() => ({}))) as Partial<Grant>) : {};
  if (!grant.access_token || !grant.refresh_token) throw new Error('network');
  await keep(grant as Grant);
  // Logged in before 0.6.22: who it is, from now on by the gateway's id (a login handed over is checked against it).
  const id = grant.user?.id;
  if (typeof id === 'string' && id && !(await loadSettings()).accountId) await saveSettings({accountId: id});
  return grant.access_token;
}

// ---- the company login, handed over by Amphion Work on this computer -------------

/** The management link to the DSH plugin (manage-link.ts): whether it is up, and a one-time code from Amphion Work. */
export interface HandoffSource {
  connected(): boolean;
  handoff(): Promise<{code: string; name?: string} | undefined>;
}
let source: HandoffSource | undefined;
/** For the worker, once its management link is made. */
export function useHandoff(value: HandoffSource | undefined): void {
  source = value;
}

/** Asked by itself not more often than this; a login the user asks for is not held back. */
export const HANDOFF_GAP_MS = 10 * 60_000;
const HANDOFF_KEY = 'accountHandoffTry';
const lastHandoff = async (): Promise<number> => Number((await chrome.storage.session?.get(HANDOFF_KEY).catch(() => undefined))?.[HANDOFF_KEY]) || 0;
const handoffTried = () => chrome.storage.session?.set({[HANDOFF_KEY]: Date.now()}).catch(() => undefined);
let handing: Promise<string | undefined> | undefined;

/**
 * Who a login is for, against the one this extension knows (logged in, or marked expired): the
 * gateway's account id when it was kept (0.6.22 on), else the name. Nobody known: anyone.
 */
async function samePerson(grant: Grant): Promise<boolean> {
  const known = await loadSettings();
  if (!known.account) return true;
  if (known.accountId) return grant.user?.id === known.accountId;
  return (grant.user?.display_name?.trim() || '已登录') === known.account;
}

/**
 * A login from Amphion Work, when there is one to be had and it is for the right person; undefined
 * otherwise, whatever the reason (no Amphion Work, an older one, not signed in there, offline, the
 * service does not take it, another person). By itself (`manual` false) only when nobody is logged in
 * here (or the login ran out), the user has not logged out here, no connection link or own choice of
 * parts is in use, and not within HANDOFF_GAP_MS of the last time a code was asked for. `current`: the
 * refresh token a renewal found ended (still stored then). Never logs the code or the tokens.
 */
async function handoffGrant({manual, current}: {manual: boolean; current?: string}): Promise<Grant | undefined> {
  if (!source?.connected()) return undefined;
  const before = await loadSettings();
  const stored = await read();
  if (stored && stored.refresh !== current && !before.accountExpired) return undefined; // logged in: nothing to do
  if (!manual) {
    if (before.accountLoggedOut) return undefined;
    if (!before.account && (before.service || before.preset === 'custom')) return undefined;
    if (Date.now() - (await lastHandoff()) < HANDOFF_GAP_MS) return undefined;
  }
  if (!(await handoffOffered())) return undefined;
  if (!source?.connected()) return undefined;
  await handoffTried();
  const given = await source.handoff().catch(() => undefined);
  if (!given) return undefined;
  // Another person than the one known here: not even redeemed (when Amphion Work names them and there is no id to go by).
  if (before.account && !before.accountId && given.name && given.name !== before.account) return undefined;
  const grant = await handoffExchange(given.code);
  if (!grant) return undefined;
  const now = await loadSettings();
  const fresh = await read();
  const meanwhile = fresh && fresh.refresh !== current && fresh.refresh !== stored?.refresh;
  if (!(await samePerson(grant)) || meanwhile || (!manual && now.accountLoggedOut)) {
    // Someone else, logged in or out meanwhile: what is here stands, and this login is given back.
    await post('/auth/logout', {refresh_token: grant.refresh_token}).catch(() => undefined);
    return undefined;
  }
  return grant;
}

/** handoffGrant, one at a time, and saved: the name logged in, or undefined. One the user asked for does not settle for an automatic one that came to nothing. */
export async function handoffLogin({manual = false}: {manual?: boolean} = {}): Promise<string | undefined> {
  if (handing) {
    const name = await handing;
    if (name || !manual) return name;
  }
  handing ??= (async () => {
    const grant = await handoffGrant({manual});
    return grant ? saveAccount(grant) : undefined;
  })()
    .catch(() => undefined)
    .finally(() => {
      handing = undefined;
    });
  return handing;
}
