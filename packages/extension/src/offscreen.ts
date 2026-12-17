/**
 * The session host. It lives in the offscreen document so the microphone, the recognizer, the
 * speaker and the executor connection survive closing the side panel or switching tabs. It builds
 * one SessionCore per conversation from the user's settings, binds it to a tab (the one it was
 * started on, then the one in front of the user whenever nothing is being worked on), and relays
 * that tab's page operations through the tab's content script.
 */
import {SessionCore, type Executor, type ExecutorEvent, type SlotChoice, type PageBridge, type Recognizer, type SessionView, type Sensitive, type Speaker, type Understander} from '@littlea/kit';
import {browserError, type BrowserRequest, type BrowserResult} from '@littlea/protocol';
import {isLinked, probeLocalDsh} from '@littlea/kit/impl/exec-local-dsh';
import {catalog, extensionEnv, type StorageAccess} from './shared/catalog.js';
import {PORT_NAME, type Command, type OffscreenMessage, type PageCall, type PageReply, type ViewMessage, type WorkerMessage} from './shared/messages.js';
import {effectiveSlots, settingsProblems, loadSettings as loadStored, originOf, siteAllowed} from './shared/settings.js';
import {DIAGNOSTICS_KEY, Diagnostics} from './shared/diagnostics.js';
import {DISTRIBUTION, t} from '@littlea/kit';
// The language: this document has no chrome.storage; it reads the extension pages' copy (kit i18n.ts) each time.

/** This document has only chrome.runtime: storage and tabs are read through the service worker. */
const ask = <T>(message: WorkerMessage) => chrome.runtime.sendMessage(message) as Promise<T>;
const relay: StorageAccess = {
  get: async key => (await ask<{value?: unknown}>({type: 'storage.get', key}))?.value,
  set: async (key, value) => {
    await ask({type: 'storage.set', key, value});
  },
};
const loadSettings = () => loadStored(relay.get);

/** What happened lately, for settings → 高级 → 复制诊断信息; kept over a reload of the extension. */
const diag = new Diagnostics(lines => relay.set(DIAGNOSTICS_KEY, lines));
void relay.get(DIAGNOSTICS_KEY).then(lines => diag.restore(lines), () => undefined);
const record = (message: string) => {
  console.debug(`[livecode] ${message}`);
  diag.add(message);
};
/** This document has no chrome.runtime.getManifest: the version is read from the file. */
let version = '';
void fetch(chrome.runtime.getURL('manifest.json'))
  .then(r => r.json() as Promise<{version?: string}>)
  .then(m => void (version = m.version ?? ''), () => undefined);
/** The implementations' environment, their log kept for the diagnostics. */
const envHere = () => ({...extensionEnv(relay), log: record});
type TabInfo = {url?: string; title?: string; pendingUrl?: string};
const tabInfo = (tabId: number) => ask<TabInfo>({type: 'tab.info', tabId}).catch(() => ({}) as TabInfo);

const PAGE_TIMEOUT_MS = 15_000;
/** A page that is navigating reconnects within this long. */
const RECONNECT_WAIT_MS = 6000;
/** A full-duplex conversation holds a seat of the model: one nobody uses is ended. */
const DUPLEX_QUIET_MS = 5 * 60_000;

const ports = new Set<chrome.runtime.Port>();
let session: SessionCore | undefined;
let unsubscribe: (() => void) | undefined;
let boundTabId: number | undefined;
let boundOrigin: string | undefined;
let boundPermitted = false;
/** Only toolbar, page, shortcut and side panel starts enter this mode. */
let browserConversation = false;
/** The tab in front of the user; the conversation follows it when it can. */
let activeTab: number | undefined;
/** Sites allowed in this conversation, and those refused during the current task. */
let granted = new Set<string>();
let refused = new Set<string>();
/** The executor has looked at the bound tab: refs it has are of this page and not of another tab's. */
let looked = false;
let lastView: SessionView | undefined;
let callSeq = 0;
const pendingCalls = new Map<number, {resolve(value: unknown): void; reject(error: Error): void}>();

const idleView = (issue?: SessionView['issue']): SessionView => ({
  phase: issue?.fatal ? 'error' : 'off',
  muted: false,
  transcript: [],
  partial: '',
  chain: {preset: '', recognizer: '', understander: '', speaker: ''},
  ...(issue ? {issue} : {}),
});

function post(port: chrome.runtime.Port, view: SessionView): void {
  const message: ViewMessage = {
    type: 'view',
    view,
    ...(boundTabId !== undefined ? {boundTabId} : {}),
    ...(boundOrigin ? {boundOrigin, boundPermitted} : {}),
    here: port.sender?.tab?.id !== undefined && port.sender.tab.id === boundTabId,
  };
  try {
    port.postMessage(message);
  } catch {
    ports.delete(port);
  }
}

/**
 * The microphone belongs to the extension, and this hidden page cannot ask for it: when it is not
 * granted yet, open the page that asks (at most once a minute, so a retry loop opens no tab storm).
 */
let micAskedAt = 0;
function askForMicrophone(view: SessionView): void {
  if (view.issue?.code !== 'mic-denied' || Date.now() - micAskedAt < 60_000) return;
  micAskedAt = Date.now();
  void chrome.runtime.sendMessage({type: 'open.welcome', step: 'mic'} satisfies WorkerMessage).catch(() => undefined);
}

function broadcast(view: SessionView): void {
  askForMicrophone(view);
  lastView = view;
  for (const port of ports) post(port, view);
}

function tabPort(): chrome.runtime.Port | undefined {
  for (const port of ports) if (port.sender?.tab?.id === boundTabId && port.sender?.frameId === 0) return port;
  return undefined;
}

async function waitForTabPort(): Promise<chrome.runtime.Port | undefined> {
  const deadline = Date.now() + RECONNECT_WAIT_MS;
  while (Date.now() < deadline) {
    const port = tabPort();
    if (port) return port;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  return undefined;
}

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

async function callPage<T>(call: WithoutId<PageCall>): Promise<T> {
  const port = await waitForTabPort();
  if (!port) throw new Error('page unavailable');
  const id = ++callSeq;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCalls.delete(id);
      reject(new Error('page timeout'));
    }, PAGE_TIMEOUT_MS);
    pendingCalls.set(id, {
      resolve: value => {
        clearTimeout(timer);
        resolve(value as T);
      },
      reject: error => {
        clearTimeout(timer);
        reject(error);
      },
    });
    port.postMessage({...call, id} as PageCall);
  });
}

async function siteAccess(origin: string, standingOnly = false): Promise<'allowed' | 'denied' | 'ask'> {
  const settings = await loadSettings();
  if (!DISTRIBUTION.modelPageTools) {
    return granted.has(origin) || standingGranted.has(origin) || siteAllowed(settings, origin)
      ? 'allowed' : refused.has(origin) ? 'denied' : 'ask';
  }
  if (settings.blockedSites.includes(origin)) return 'denied';
  // Neither the desktop pet nor an independent DSH inherits the new browser default.
  if (settings.legacyAllSites && settings.allSites) return 'allowed';
  if (standingOnly) return standingGranted.has(origin) || settings.allowedSites.includes(origin) ? 'allowed' : 'ask';
  if (granted.has(origin) || settings.allowedSites.includes(origin) || (browserConversation && settings.allSites)) return 'allowed';
  return refused.has(origin) ? 'denied' : 'ask';
}

/** The bound tab, as the session core sees it. */
const page: PageBridge = {
  async describe() {
    if (boundTabId === undefined) return undefined;
    const tab = await tabInfo(boundTabId);
    const origin = originOf(tab.url);
    if (!origin) return undefined;
    // Of a site the user has not allowed only the name is passed on: following tabs must not tell what is read where.
    return (await siteAccess(origin, !session?.active)) === 'allowed' ? {origin, title: tab.title ?? '', url: tab.url ?? '', permitted: true} : {origin, title: '', url: origin, permitted: false};
  },
  async catchUp() {
    if (activeTab === undefined || activeTab === boundTabId || !session?.active) return;
    const ahead = await tabInfo(activeTab);
    // AmphionLive's own pages (settings) are not what the user wants looked at.
    if ((ahead.pendingUrl ?? ahead.url)?.startsWith(chrome.runtime.getURL(''))) return;
    if (!(await loadSettings()).followTab || activeTab === boundTabId) return;
    await bind(activeTab);
    if (session?.active) broadcast(session.view());
  },
  async access() {
    const origin = boundTabId === undefined ? undefined : originOf((await tabInfo(boundTabId)).url);
    if (!origin) return undefined;
    return {origin, state: await siteAccess(origin)};
  },
  allow(origin, allowed) {
    (allowed ? granted : refused).add(origin);
    if (allowed && origin === boundOrigin) boundPermitted = true;
    if (allowed) void session?.describePage();
  },
  async inspect(request: BrowserRequest) {
    if (!browserConversation || !session?.active)
      return callPage<Sensitive | undefined>({type: 'call', method: 'inspect', request}).catch(() => undefined);
    if (request.action !== 'navigate' && request.action !== 'click') return undefined;
    return callPage<Sensitive | undefined>({type: 'call', method: 'inspect', request, browserConversation: true});
  },
  async execute(request: BrowserRequest): Promise<BrowserResult> {
    const described = await page.describe();
    if (!described) return browserError(request.call_id, 'not_permitted', 'The tab in front of the user is not a web page. Ask them to switch to one.');
    if (!described.permitted)
      return browserError(request.call_id, 'not_permitted', `The user has not allowed the assistant on ${described.origin}. Ask them to allow it in the side panel.`);
    const ref = (request.args as {ref?: string}).ref;
    if (ref !== undefined && !looked) return browserError(request.call_id, 'stale_ref', 'The user switched to another page; call browser_snapshot again.');
    if (request.action === 'snapshot') looked = true;
    try {
      return await callPage<BrowserResult>({type: 'call', method: 'execute', request});
    } catch {
      return browserError(request.call_id, 'timeout', 'The page did not answer; it may be loading. Try browser_snapshot again.');
    }
  },
};

/** The model is busy, unreachable or not set up: this conversation goes on without it. Not the microphone, which it needs as well. */
const FALL_BACK = new Set(['unavailable', 'network', 'auth', 'other']);
let quietTimer: ReturnType<typeof setTimeout> | undefined;
let quietMark = '';

function watchQuiet(view: SessionView): void {
  const mark = JSON.stringify([view.transcript.length, view.transcript.at(-1)?.text, view.partial, view.activity?.updatedAt]);
  if (mark === quietMark && quietTimer) return;
  quietMark = mark;
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => {
    quietTimer = undefined;
    if (!session?.active) return;
    if (session.busy) return watchQuiet(view);
    void session.stop(t('五分钟没有说话，对话已结束。点一下形象可以再开始'));
  }, DUPLEX_QUIET_MS);
}

/** Binds the conversation to a tab. */
async function bind(tabId: number | undefined): Promise<void> {
  boundTabId = tabId;
  looked = false;
  const origin = originOf(tabId !== undefined ? (await tabInfo(tabId)).url : undefined);
  const allowed = !!origin && (await siteAccess(origin)) === 'allowed';
  if (boundTabId !== tabId) return; // moved on meanwhile
  boundOrigin = origin;
  boundPermitted = allowed;
}

/** Moves to the tab in front of the user, unless something is being worked on: that stays where it began. */
async function follow(): Promise<void> {
  if (!session?.active || session.busy || activeTab === undefined || activeTab === boundTabId) return;
  const current = session;
  // AmphionLive's own pages (settings) are not what the user wants looked at.
  const ahead = await tabInfo(activeTab);
  if ((ahead.pendingUrl ?? ahead.url)?.startsWith(chrome.runtime.getURL(''))) return;
  if (!(await loadSettings()).followTab || session !== current || !current.active || current.busy || activeTab === boundTabId) return;
  await bind(activeTab);
  broadcast(current.view());
  void current.describePage();
}

/** DSH on this computer lets this extension in (installed by the installer, or paired); answered within two seconds. */
const localDshRunning = (env: ReturnType<typeof envHere>, port?: number) =>
  Promise.race([probeLocalDsh(env, port && port > 1023 ? port : undefined).then(state => state === 'linked'), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 2000))]);

// ---- the standing link: DSH (and a phone following its session) uses this browser while nobody talks to AmphionLive ----

let standing: Executor | undefined;
/** Sites DSH's own approval allowed for the standing link. */
const standingGranted = new Set<string>();

const frontTab = () => ask<{tabId?: number}>({type: 'tab.front'}).then(answer => answer?.tabId, () => undefined);

/** Works on the tab in front of the user; the same tab keeps what was looked at. */
async function standOnFront(): Promise<boolean> {
  const tabId = await frontTab();
  if (tabId === undefined) return false;
  if (tabId !== boundTabId) await bind(tabId);
  return true;
}

async function describeForStanding(): Promise<void> {
  if (!standing || session?.active) return;
  if (await standOnFront()) standing.describePage(await page.describe());
}

/** DSH's `/browser-link settings` (Amphion Work's sidebar): AmphionLive's settings in a tab. */
const openWhenAsked = (event: ExecutorEvent) => {
  if (event.type === 'open') void ask({type: 'open.options'}).catch(() => undefined);
};

/** Follows the switch: connected while it is on, with retries while DSH is not running. */
async function keepStanding(): Promise<void> {
  const settings = await loadSettings();
  // Only a DSH this browser already knows (installed and trusted, or paired): nothing reaches out by itself.
  if (!settings.remoteBrowser || !(await isLinked(extensionEnv(relay).storage))) {
    const link = standing;
    standing = undefined;
    await link?.close();
    return;
  }
  if (standing) return;
  const link = catalog().create<Executor>('executor', {id: 'local-dsh', config: {...settings.presetConfig['local-dsh'], standing: '1'}}, envHere());
  standing = link;
  link.on(event => void onStanding(link, event));
  link.on(openWhenAsked);
  await link.connect();
}

async function onStanding(link: Executor, event: ExecutorEvent): Promise<void> {
  if (standing !== link) return;
  switch (event.type) {
    case 'state':
      if (event.state.state === 'online') void describeForStanding();
      return;
    case 'allow':
      standingGranted.add(event.origin);
      return;
    case 'inspect': {
      // During a conversation the user is there to be asked on the page; DSH does not ask as well.
      if (session?.active || !(await standOnFront())) return link.sendInspected?.(event.callId, undefined);
      link.sendInspected?.(event.callId, await page.inspect(event.request).catch(() => undefined));
      return;
    }
    case 'browser': {
      const request = event.request;
      if (session?.active) return link.sendBrowserResult(browserError(request.call_id, 'failed', 'The user is talking with AmphionLive in the browser right now; try again when that conversation has ended.'));
      record(`待命连接：${DISTRIBUTION.dshApp} 调用 browser_${request.action}`);
      if (!(await standOnFront())) return link.sendBrowserResult(browserError(request.call_id, 'not_permitted', 'No browser window is in front of the user.'));
      if (request.action === 'snapshot') looked = true;
      const result = await page.execute(request).catch(() => browserError(request.call_id, 'timeout', 'The page did not answer; it may be loading. Try browser_snapshot again.'));
      link.sendBrowserResult(result);
      if (request.action === 'navigate') setTimeout(() => void describeForStanding(), 1500);
      return;
    }
  }
}

/** Whether the conversation going on is full duplex, and a change of the switch waiting for a task to end. */
let sessionDuplex = false;
let switchWaiting = false;

/** The switch was flipped during a conversation: it starts again the other way, after the task at hand. */
async function switchMode(): Promise<void> {
  const current = session;
  if (!current?.active) return;
  const want = effectiveSlots(await loadSettings()).duplex;
  if (want === sessionDuplex || session !== current) return void (switchWaiting = false);
  if (current.busy) return void (switchWaiting = true);
  switchWaiting = false;
  const tabId = boundTabId;
  const kept = granted;
  await current.stop(want ? t('正在切换到全双工对话') : t('正在切换到三段式对话'));
  await startSession(tabId, true, undefined, kept);
}

async function startSession(tabId: number | undefined, unasked = false, without?: string, kept?: Set<string>): Promise<void> {
  if (session?.active) return;
  let stored = await loadSettings();
  // The account login ran out: it is renewed there and then (Chrome's sign-in window), not sent to the settings.
  if (stored.account && stored.accountExpired) {
    broadcast(idleView({slot: 'session', code: 'auth', message: t('请在弹出的窗口里用{login}，登好就接着开始', {login: DISTRIBUTION.login}), fatal: false}));
    const answer = (await chrome.runtime.sendMessage({type: 'account.login'} satisfies WorkerMessage).catch(() => undefined)) as {ok?: boolean; error?: string} | undefined;
    if (!answer?.ok) {
      broadcast(idleView({slot: 'session', code: 'auth', message: answer?.error || t('{login}没有完成，点一下形象再试一次', {login: DISTRIBUTION.login}), fatal: true}));
      return;
    }
    stored = await loadSettings();
  }
  const settings = without ? {...stored, duplex: false} : stored;
  const {label, slots, duplex, missing} = effectiveSlots(settings);
  const cat = catalog();
  // A build of full duplex only has nothing else to start with: what is needed is said instead.
  const problems = DISTRIBUTION.duplexOnly && missing ? [missing] : settingsProblems(cat, settings);
  if (problems.length) {
    broadcast(idleView({slot: 'session', code: 'not-configured', message: problems[0]!, fatal: true}));
    return;
  }
  const startedOn = originOf(tabId !== undefined ? (await tabInfo(tabId)).url : undefined);
  // Starting it on a page allows that site for this conversation.
  browserConversation = DISTRIBUTION.modelPageTools && !unasked;
  granted = kept ? new Set(kept) : new Set(startedOn && !unasked ? [startedOn] : []);
  refused = new Set();
  activeTab = tabId;
  await bind(tabId);
  const env = {
    ...envHere(),
    browserConversation: browserConversation ? (settings.account === '试用' ? 'trial' as const : 'standard' as const) : undefined,
  };
  // DSH on this computer, when it runs, does the work the service's would, and the computer's too.
  const localConfig = settings.presetConfig['local-dsh'] ?? {};
  const local = settings.preset === 'auto' && settings.preferLocalDsh && slots.executor?.id === 'site-dsh' && (await localDshRunning(env, Number(localConfig.port) || undefined));
  if (local) slots.executor = {id: 'local-dsh', config: {...localConfig}};
  // In auto mode a self-hosted model gets a local executor slot even on a fresh install.
  // Advertise delegate only when a DSH can actually take the task.
  if (browserConversation && settings.preset === 'auto' && slots.executor?.id === 'local-dsh'
      && !local && !(await localDshRunning(env, Number(localConfig.port) || undefined))) {
    delete slots.executor;
  }
  if (duplex && (local || (browserConversation && slots.executor?.id === 'local-dsh'))) {
    for (const slot of ['recognizer', 'understander', 'speaker'] as const) {
      slots[slot] = {...slots[slot], config: {...slots[slot].config, computer: '1'}};
    }
  }
  let recognizer: Recognizer, understander: Understander, speaker: Speaker, executor: Executor | undefined;
  try {
    recognizer = cat.create<Recognizer>('recognizer', slots.recognizer, env);
    understander = cat.create<Understander>('understander', slots.understander, env);
    speaker = cat.create<Speaker>('speaker', slots.speaker, env);
    executor = slots.executor ? cat.create<Executor>('executor', slots.executor, env) : undefined;
    executor?.on(openWhenAsked);
  } catch (error) {
    broadcast(idleView({slot: 'session', code: 'not-configured', message: String((error as Error).message ?? error), fatal: true}));
    return;
  }
  const label_ = (slot: 'recognizer' | 'understander' | 'speaker' | 'executor', id: string) => cat.get(slot, id)?.meta.label ?? id;
  session = new SessionCore({
    browserConversation,
    recognizer,
    understander,
    speaker,
    ...(executor ? {executor} : {}),
    page,
    chain: {
      preset: label,
      recognizer: label_('recognizer', slots.recognizer.id),
      understander: label_('understander', slots.understander.id),
      speaker: label_('speaker', slots.speaker.id),
      ...(slots.executor ? {executor: label_('executor', slots.executor.id)} : {}),
    },
    log: record,
  });
  record(
    `== 对话开始 ${version} ${label}${duplex ? ' 全双工' : ' 三段式'}：${slots.recognizer.id} / ${slots.understander.id} / ${slots.speaker.id} / ${slots.executor?.id ?? '无执行端'}${local ? `（${DISTRIBUTION.dshApp} 优先）` : ''}，网页 ${startedOn ?? '无'}${without ? `，改三段式：${without}` : ''}`
  );
  unsubscribe?.();
  clearTimeout(quietTimer);
  quietTimer = undefined;
  sessionDuplex = duplex;
  switchWaiting = false;
  // Busy or unreachable: three-stage instead, where the build has it; a build of full duplex only says so and ends.
  const fallsBack = duplex && settings.preset === 'auto' && !DISTRIBUTION.duplexOnly;
  const journal = journalOf(session);
  unsubscribe = session.subscribe(view => {
    journal(view);
    // About to go on without the model: not shown as an end.
    if (fallsBack && view.phase === 'error' && session && !session.started && FALL_BACK.has(view.issue?.code ?? '')) return;
    if (!session?.busy) {
      refused.clear();
      void follow();
      if (switchWaiting) void switchMode();
    }
    broadcast(view);
    if (duplex && view.phase !== 'off' && view.phase !== 'error') watchQuiet(view);
  });
  if (without) session.remark(t('{reason}，这次改用三段式', {reason: without}));
  else if (kept) session.remark(duplex ? t('已切换到全双工对话') : t('已切换到三段式对话'));
  const current = session;
  await current.start();
  const issue = current.currentIssue;
  if (fallsBack && !current.started && issue && FALL_BACK.has(issue.code)) await startSession(tabId, unasked, issue.message.replace('，请稍后再试', ''), kept);
}

/** The conversation as it went, for the diagnostics: what was said and shown, its problems and its end. */
function journalOf(current: SessionCore): (view: SessionView) => void {
  let written = 0;
  let issue = '';
  let began = false;
  let ended = false;
  return view => {
    began ||= current.active;
    // A reply still coming in is written once it is whole.
    for (const entry of view.transcript) {
      if (entry.id <= written) continue;
      if (entry.live) break;
      record(`[${entry.role === 'user' ? '用户' : entry.role === 'assistant' ? 'AmphionLive' : '提示'}] ${entry.text}`);
      written = entry.id;
    }
    const now = view.issue ? `${view.issue.slot} ${view.issue.code} ${view.issue.message}` : '';
    if (now && now !== issue) record(`问题：${now}`);
    issue = now;
    if (began && !ended && !current.active && (view.phase === 'off' || view.phase === 'error')) {
      ended = true;
      record(`== 对话结束（${view.phase}）`);
    }
  };
}

async function stopSession(): Promise<void> {
  const current = session;
  if (!current) return;
  await current.stop();
}

function handle(command: Command, port?: chrome.runtime.Port): void {
  switch (command.cmd) {
    case 'start':
      void startSession(command.tabId ?? port?.sender?.tab?.id, command.unasked);
      return;
    case 'stop':
      void stopSession();
      return;
    case 'mute':
      session?.setMuted(command.muted);
      return;
    case 'confirm':
      session?.answerConfirm(command.approve, command.id);
      return;
    case 'cancel-task':
      session?.cancelTask();
      return;
    case 'open-task':
      session?.openTask();
      return;
    case 'text':
      session?.submitText(command.text);
      return;
    case 'wake':
      session?.wake();
      return;
  }
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== PORT_NAME) return;
  ports.add(port);
  port.onDisconnect.addListener(() => {
    // Read it, or Chrome lists the reason as an unchecked error (a page going into the back/forward cache closes its port).
    void chrome.runtime.lastError;
    ports.delete(port);
  });
  port.onMessage.addListener((message: Command | PageReply) => {
    if ('cmd' in message) return handle(message, port);
    if (message.type === 'reply') {
      const pending = pendingCalls.get(message.id);
      if (!pending) return;
      pendingCalls.delete(message.id);
      if (message.error) pending.reject(new Error(message.error));
      else pending.resolve(message.value);
    }
  });
  post(port, lastView ?? idleView());
  // A page of the bound tab that reloaded: the executor hears about the new page.
  if (port.sender?.tab?.id === boundTabId && session?.active) void session.describePage();
});

chrome.runtime.onMessage.addListener((message: OffscreenMessage, sender, reply) => {
  if (message?.target !== 'offscreen') return false;
  switch (message.type) {
    case 'diagnostics':
      // The words of conversations: for the extension's own pages only.
      reply(sender.url?.startsWith(chrome.runtime.getURL('')) ? diag.text() : '');
      return false;
    case 'busy':
      reply(Boolean(session?.active));
      return false;
    case 'start':
      if (message.toggle && session?.onStandby) session.wake();
      else if (message.toggle && session?.active) void stopSession();
      else void startSession(message.tabId);
      break;
    case 'tab.updated':
      if (!session?.active) void describeForStanding();
      // The bound tab navigated: keep the binding, describe the new page.
      if (message.tabId === boundTabId && session?.active) void bind(boundTabId).then(() => {
        if (!session?.active) return;
        broadcast(session.view());
        void session.describePage();
      });
      break;
    case 'tab.active':
      activeTab = message.tabId;
      void follow();
      void describeForStanding();
      break;
    case 'standing':
      void keepStanding();
      break;
    case 'mode.changed':
      void switchMode();
      break;
    case 'tab.removed':
      if (message.tabId === boundTabId) boundTabId = undefined;
      break;
  }
  return false;
});

// Opened when Chrome starts with the switch on, or for a conversation: the standing link follows the switch.
void keepStanding();
