/**
 * The service worker: creates the offscreen document that holds the session, opens the side panel
 * and the extension's pages, and greets a first install with the welcome page. It keeps no state;
 * Chrome may stop it at any time.
 */
import {accessToken, forgetAccount, handoffLogin, loginAgain, reviveAccount, useHandoff} from './shared/account-store.js';
import type {OffscreenMessage, TabMessage, WorkerMessage} from './shared/messages.js';
import {adoptInstalledService, loadSettings, onSettingsChanged, saveSettings} from './shared/settings.js';
import {keepPet} from './pet.js';
import {ManageLink} from './shared/manage-link.js';
import {managedState, onManagedChange} from './shared/managed.js';
import {PET_STATE_TEXT} from './shared/pet-state.js';
import {TOKEN_KEY} from '@littlea/kit/impl/exec-local-dsh';
import {TRIAL_PAGE, inviteCode, trialService} from './shared/trial.js';
import {DISTRIBUTION, t} from '@littlea/kit';
import {newerThan} from './shared/version.js';
import {fetchDefaultWhale} from './shared/whale.js';
import {followUiLang} from './shared/ui-lang.js';

followUiLang('live');

const OFFSCREEN_URL = 'offscreen.html';
let creating: Promise<void> | undefined;
/** Keys and the login are for this extension's own pages, not for what runs inside web pages. */
const ownPage = (sender: chrome.runtime.MessageSender) => sender.url?.startsWith(chrome.runtime.getURL('')) === true;

async function ensureOffscreen(): Promise<void> {
  const existing = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  if (existing.length > 0) return;
  creating ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: [chrome.offscreen.Reason.USER_MEDIA],
      justification: 'Hold the microphone and the conversation while the user talks to the assistant.',
    })
    .finally(() => {
      creating = undefined;
    });
  await creating;
  // Pages already open connect to the new session host.
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) if (tab.id !== undefined) chrome.tabs.sendMessage(tab.id, {type: 'core.up'} satisfies TabMessage).catch(() => undefined);
}

async function start(tabId: number | undefined): Promise<void> {
  await ensureOffscreen();
  await chrome.runtime.sendMessage({target: 'offscreen', type: 'start', ...(tabId !== undefined ? {tabId} : {})} satisfies OffscreenMessage);
}

async function activeTabId(): Promise<number | undefined> {
  // Not a popup or a DevTools window: the tab the user has in front of them.
  const window = await chrome.windows.getLastFocused({populate: true, windowTypes: ['normal']}).catch(() => undefined);
  return window?.tabs?.find(tab => tab.active)?.id;
}

chrome.runtime.onMessage.addListener((message: WorkerMessage | OffscreenMessage, sender, reply) => {
  if ('target' in message) return false;
  if ((message.type.startsWith('storage.') || message.type.startsWith('account.')) && !ownPage(sender)) return false;
  switch (message.type) {
    case 'core.ensure':
      ensureOffscreen().then(() => reply({ok: true}), error => reply({ok: false, error: String(error)}));
      return true;
    case 'core.start':
      start(message.tabId ?? sender.tab?.id).then(() => reply({ok: true}), error => reply({ok: false, error: String(error)}));
      return true;
    case 'open.panel': {
      const windowId = sender.tab?.windowId;
      // Must run within the user's click: no await before it.
      if (windowId !== undefined) chrome.sidePanel.open({windowId}).catch(() => undefined);
      return false;
    }
    case 'open.options':
      void chrome.tabs.create({url: chrome.runtime.getURL(`options.html${message.section ? `#${message.section}` : ''}`)});
      return false;
    case 'trial.activate':
      // The link is taken from the tab's own address, never from what the page says.
      if (sender.tab?.id !== undefined) void takeTrial(sender.tab.url, sender.tab.id);
      return false;
    case 'open.welcome':
      void chrome.tabs.create({url: chrome.runtime.getURL(`welcome.html${message.step ? `#${message.step}` : ''}`)});
      return false;
    case 'storage.get':
      chrome.storage.local.get(message.key).then(items => reply({value: items[message.key]}));
      return true;
    case 'storage.set': {
      const done = message.value === undefined
        ? chrome.storage.local.remove(message.key)
        : chrome.storage.local.set({[message.key]: message.value});
      done.then(() => reply({ok: true}));
      return true;
    }
    case 'account.token':
      accessToken(message.refused).then(token => reply({token}), error => reply({error: String((error as Error).message)}));
      return true;
    case 'account.logout':
      forgetAccount(true).then(() => reply({ok: true}), () => reply({ok: false}));
      return true;
    case 'account.login':
      login().then(name => reply({ok: true, name}), error => reply({ok: false, error: String((error as Error).message)}));
      return true;
    case 'account.handoff':
      handoffLogin({manual: true}).then(name => reply(name ? {name} : {}), () => reply({}));
      return true;
    case 'update.check':
      void takeUpdate(ownPage(sender) && sender.url?.includes('options.html') ? 'options' : undefined);
      void lookForNewer();
      return false;
    case 'tab.front':
      activeTabId().then(tabId => reply(tabId === undefined ? {} : {tabId}), () => reply({}));
      return true;
    case 'tab.info':
      chrome.tabs.get(message.tabId).then(
        tab => reply({url: tab.url, title: tab.title, ...(tab.pendingUrl ? {pendingUrl: tab.pendingUrl} : {})}),
        () => reply({})
      );
      return true;
  }
});

const toOffscreen = (message: OffscreenMessage) => chrome.runtime.sendMessage(message).catch(() => undefined);
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'complete') void toOffscreen({target: 'offscreen', type: 'tab.updated', tabId});
});
const tellActive = async () => {
  const tabId = await activeTabId();
  if (tabId !== undefined) void toOffscreen({target: 'offscreen', type: 'tab.active', tabId});
};
chrome.tabs.onActivated.addListener(() => void tellActive());
chrome.windows.onFocusChanged.addListener(windowId => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) void tellActive();
});
chrome.tabs.onRemoved.addListener(tabId => void toOffscreen({target: 'offscreen', type: 'tab.removed', tabId}));

chrome.commands.onCommand.addListener(async command => {
  if (command !== 'toggle-talk') return;
  await ensureOffscreen();
  const tabId = await activeTabId();
  await chrome.runtime.sendMessage({target: 'offscreen', type: 'start', ...(tabId !== undefined ? {tabId} : {}), toggle: true} satisfies OffscreenMessage);
});

// ---- updating itself: the installer replaces the files; Chrome would run the old code until the card's refresh ----

/** A newer AmphionLive on disk is taken up at once, unless a conversation is going on (then on a later check). */
async function takeUpdate(reopen?: 'options'): Promise<void> {
  const disk = await fetch(chrome.runtime.getURL('manifest.json'), {cache: 'no-store'}).then(r => r.json() as Promise<{version?: string}>, () => undefined);
  if (!disk?.version || disk.version === chrome.runtime.getManifest().version) return;
  const busy = await chrome.runtime.sendMessage({target: 'offscreen', type: 'busy'} satisfies OffscreenMessage).catch(() => false);
  if (busy === true) return;
  // Reloading closes the extension's own pages: the settings the user had open come back.
  if (reopen) await chrome.storage.local.set({reopenAfterUpdate: reopen});
  chrome.runtime.reload();
}
void takeUpdate();
setInterval(() => void takeUpdate(), 60_000);

/** The download site's version, kept as `newer` when it is ahead of this one: settings and the popup say so.
 * Installed with the install command, a background check fetches it by itself; from the zip, only the user can. */
const SITE_VERSION = DISTRIBUTION.updates.check;
let lookedAt = 0;
async function lookForNewer(): Promise<void> {
  if (!SITE_VERSION || Date.now() - lookedAt < 3_600_000) return;
  lookedAt = Date.now();
  const site = await fetch(`${SITE_VERSION}?t=${Date.now()}`, {cache: 'no-store', credentials: 'omit'}).then(r => (r.ok ? r.json() : undefined)).catch(() => undefined) as {version?: unknown} | undefined;
  const version = typeof site?.version === 'string' && /^\d+(\.\d+){1,3}$/.test(site.version) ? site.version : undefined;
  if (!version) return;
  const ahead = newerThan(version, chrome.runtime.getManifest().version);
  await (ahead ? chrome.storage.local.set({newer: version}) : chrome.storage.local.remove('newer'));
}
void lookForNewer();

/** After an update, the pages already open get the new AmphionLive too, with no refresh. */
async function reachOpenPages(): Promise<void> {
  const tabs = await chrome.tabs.query({url: ['http://*/*', 'https://*/*']});
  for (const tab of tabs) if (tab.id !== undefined && !tab.discarded) await chrome.scripting.executeScript({target: {tabId: tab.id}, files: ['content.js']}).catch(() => undefined);
}

// DSH may use this browser with no conversation going on: the offscreen document keeps that link.
const standing = async () => {
  await ensureOffscreen();
  await chrome.runtime.sendMessage({target: 'offscreen', type: 'standing'} satisfies OffscreenMessage).catch(() => undefined);
};
let wantStanding: boolean | undefined;
const followStanding = (on: boolean) => {
  if (on === wantStanding) return;
  wantStanding = on;
  if (on) void standing();
  else void chrome.runtime.sendMessage({target: 'offscreen', type: 'standing'} satisfies OffscreenMessage).catch(() => undefined);
};
void loadSettings().then(settings => followStanding(settings.remoteBrowser));
onSettingsChanged(settings => followStanding(settings.remoteBrowser));

// The desktop pet keeps this worker running while it is open; a listener for the start of Chrome, so there is one to run.
chrome.runtime.onStartup.addListener(() => undefined);
const pet = keepPet({
  ensureCore: ensureOffscreen,
  activeTabId,
  openOptions: () => void chrome.tabs.create({url: chrome.runtime.getURL('options.html')}),
  login: () => login(),
});

// ---- the account login, again: one window at a time, from wherever it was asked for ----

let loggingIn: Promise<string> | undefined;
/** Chrome's sign-in window for the company login; where the service offers none, the settings page. */
function login(): Promise<string> {
  loggingIn ??= loginAgain()
    .catch(error => {
      if (/设置|Settings/.test(String((error as Error).message))) void chrome.tabs.create({url: chrome.runtime.getURL('options.html')});
      throw error;
    })
    .finally(() => {
      loggingIn = undefined;
    });
  return loggingIn;
}

/** The toolbar icon says so when the login ran out: 「!」 on it, and the popup offers to log in again. */
const markLogin = (expired: boolean) => {
  void chrome.action.setBadgeText({text: expired ? '!' : ''}).catch(() => undefined);
  if (expired) void chrome.action.setBadgeBackgroundColor({color: '#D93026'}).catch(() => undefined);
  void chrome.action.setTitle({title: expired ? t('AmphionLive：{login}过期了，点开重新登录', {login: DISTRIBUTION.login}) : t('AmphionLive')}).catch(() => undefined);
};
void loadSettings().then(settings => markLogin(Boolean(settings.account && settings.accountExpired)));
onSettingsChanged(settings => markLogin(Boolean(settings.account && settings.accountExpired)));

// A login that ran out comes back by itself while the company sign-in still stands in Chrome: tried without a
// window when the worker starts, when Chrome starts, every half hour and when the network is back; the marks go then.
const REVIVE_ALARM = 'xiaoan.revive';
const revive = (force = false) => void reviveAccount({force});
revive();
chrome.runtime.onStartup.addListener(() => revive(true));
self.addEventListener('online', () => revive(true));
// Created once: creating it again on every start of the worker would put it off each time.
void chrome.alarms?.get(REVIVE_ALARM).then(alarm => alarm ?? chrome.alarms.create(REVIVE_ALARM, {periodInMinutes: 30})).catch(() => undefined);
chrome.alarms?.onAlarm.addListener(alarm => {
  if (alarm.name !== REVIVE_ALARM) return;
  revive();
  void handoffLogin();
});

// ---- managed from Amphion Work: the DSH plugin on this computer sees how AmphionLive stands and can show the pet or log in ----

const manage = new ManageLink({
  WebSocket: globalThis.WebSocket,
  // Kept by the pairing as an implementation's value (catalog.ts implStorage).
  token: async () => {
    const value = (await chrome.storage.local.get(`impl:${TOKEN_KEY}`))[`impl:${TOKEN_KEY}`];
    return typeof value === 'string' && value ? value : undefined;
  },
  state: managedState,
  act: async request => {
    if (request.op === 'pet') {
      await saveSettings({desktopPet: request.show});
      return {ok: true};
    }
    if (request.op === 'showPet') {
      const petLive = await pet.show();
      return petLive === 'on' ? {ok: true, petLive} : {ok: false, petLive, message: PET_STATE_TEXT[petLive] || t('桌面宠物没能打开')};
    }
    // The window opens now; how the login ends is told with the state.
    void login().catch(() => undefined);
    return {ok: true};
  },
  openSettings: () => void chrome.tabs.create({url: chrome.runtime.getURL('options.html')}),
  // Signed in to Amphion Work with the company login: AmphionLive logs in by itself (not more than every 10 minutes).
  connected: () => void handoffLogin(),
  log: message => console.debug(`[livecode] ${message}`),
});
useHandoff({connected: () => manage.canHandOff, handoff: () => manage.handoff()});
manage.nudge();
onManagedChange(() => void manage.report());
// The worker wakes for tabs and windows: a DSH started meanwhile is found then.
chrome.tabs.onActivated.addListener(() => manage.nudge());

chrome.runtime.onInstalled.addListener(async details => {
  if (details.reason !== 'update') return;
  void reachOpenPages();
  const {reopenAfterUpdate} = await chrome.storage.local.get('reopenAfterUpdate');
  if (reopenAfterUpdate === 'options') {
    await chrome.storage.local.remove('reopenAfterUpdate');
    void chrome.tabs.create({url: chrome.runtime.getURL('options.html')});
  }
});
chrome.runtime.onInstalled.addListener(async details => {
  await chrome.sidePanel.setPanelBehavior({openPanelOnActionClick: false}).catch(() => undefined);
  await adoptInstalledService().catch(() => undefined);
  // 鲸鱼娘, the default avatar, for a build without her pictures (whale.ts).
  void fetchDefaultWhale().catch(() => undefined);
  if (details.reason !== 'install') return;
  // Pages open before the install get AmphionLive now, the trial page above all (no refresh needed).
  void reachOpenPages();
  // Installed from the trial page: its code is taken along, nothing to paste.
  const [trial] = TRIAL_PAGE ? await chrome.tabs.query({url: `${TRIAL_PAGE}*`}).catch(() => []) : [];
  if (trial?.id !== undefined && (await takeTrial(trial.url, trial.id))) return;
  if (!(await loadSettings()).onboarded) void chrome.tabs.create({url: chrome.runtime.getURL('welcome.html')});
});

/** A trial link (a service, or an invite) from the trial page's tab: kept for the welcome page, which says what
 * it does, asks for a name for an invite, and for the microphone. */
async function takeTrial(url: string | undefined, tabId: number): Promise<boolean> {
  const link = trialService(url);
  const invite = link ? undefined : inviteCode(url);
  if (!link && !invite) return false;
  await chrome.storage.local.set({trial: {...(link ? {link} : {invite}), tabId}});
  void chrome.tabs.create({url: chrome.runtime.getURL('welcome.html#trial')});
  return true;
}
