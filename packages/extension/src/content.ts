/**
 * The content script: draws AmphionLive (or the orb) on the page, and carries out the page operations of
 * a session bound to this tab. It runs in the top frame only and decides nothing on its own:
 * whether the assistant may act here is checked by the session host before a request arrives.
 */
import {DISTRIBUTION, FloatingWidget, t, PageExecutor, type AvatarKind, type SessionView} from '@littlea/kit';
import {PORT_NAME, type Command, type PageCall, type PageReply, type TabMessage, type ViewMessage, type WorkerMessage} from './shared/messages.js';
import {loadSettings, onSettingsChanged, originOf, saveSettings, type Settings, type AvatarChoice} from './shared/settings.js';
import {resolveAvatar} from './shared/avatar-packs.js';
import {loadWhale} from './shared/whale.js';
import {isTrialPage} from './shared/trial.js';
import {onPetState, petState} from './shared/pet-state.js';
import {followUiLang} from './shared/ui-lang.js';

followUiLang('live');

const origin = originOf(location.href);
let settings: Settings | undefined;
let widget: FloatingWidget | undefined;
let port: chrome.runtime.Port | undefined;
let view: SessionView | undefined;
let here = false;
/** AmphionLive is on the desktop: pages show only the status bar and the confirmations. */
let onDesktop = false;
const avatarHidden = () => settings!.avatarHidden || (settings!.desktopPet && onDesktop);
const executor = new PageExecutor({highlighter: {show: (el, label) => widget?.show(el, label), done: el => widget?.done(el), clear: () => widget?.clear()}});

const toWorker = (message: WorkerMessage) => chrome.runtime.sendMessage(message).catch(() => undefined);

function send(command: Command): void {
  if (port) port.postMessage(command);
}

function toggle(): void {
  const active = view && view.phase !== 'off' && view.phase !== 'error';
  // On standby a click wakes it; ending the conversation stays in the menu.
  if (view?.phase === 'standby' && port) {
    send({cmd: 'wake'});
    return;
  }
  if (active && port) {
    send({cmd: 'stop'});
    return;
  }
  // The worker creates the session host if needed and starts it on this tab.
  void toWorker({type: 'core.start'}).then(() => connect());
}

function mountWidget(): void {
  if (widget || !settings || !origin || settings.hiddenSites.includes(origin)) return;
  widget = new FloatingWidget(
    document,
    {
      onToggle: toggle,
      onEnd: () => send({cmd: 'stop'}),
      onOpenPanel: () => void toWorker({type: 'open.panel'}),
      onHideHere: () => {
        if (!settings || !origin) return;
        void saveSettings({hiddenSites: [...new Set([...settings.hiddenSites, origin])]});
      },
      onHideAvatar: () => {
        widget?.notice(t('宠物已隐藏，点工具栏的 AmphionLive 图标可以恢复'));
        void saveSettings({avatarHidden: true});
      },
      onStop: () => send({cmd: 'cancel-task'}),
      onSettings: () => void toWorker({type: 'open.options'}),
      onConfirm: approve => send({cmd: 'confirm', approve}),
      onMove: position => void saveSettings({position}),
    },
    {avatar: settings.avatar.startsWith('pack:') ? DISTRIBUTION.avatar : (settings.avatar as AvatarKind), avatarHidden: avatarHidden(), ...(settings.position ? {position: settings.position} : {})}
  );
  // Which AmphionLive this is: an update puts the new one in place of the old (background.ts).
  widget.host.dataset.version = chrome.runtime.getManifest().version;
  widget.mount();
  if (settings.avatar.startsWith('pack:')) void showAvatar(settings.avatar);
  if (view) render();
}

async function showAvatar(choice: AvatarChoice): Promise<void> {
  const avatar = await resolveAvatar(choice);
  // Not if another was chosen meanwhile.
  if (settings?.avatar === choice) widget?.setAvatar(avatar);
}

function unmountWidget(): void {
  widget?.destroy();
  widget = undefined;
}

function render(): void {
  if (!widget || !view) return;
  // Other tabs show the state, but the caption and the confirmation belong to the bound tab.
  widget.render(here ? view : {...view, transcript: [], ...(view.confirm ? {confirm: undefined} : {})});
}

function connect(): void {
  if (port) return;
  let next: chrome.runtime.Port;
  try {
    next = chrome.runtime.connect({name: PORT_NAME});
  } catch {
    return; // The extension was reloaded; this page keeps its old script until it reloads.
  }
  port = next;
  next.onMessage.addListener((message: ViewMessage | PageCall) => {
    if (message.type === 'view') {
      view = message.view;
      here = message.here;
      render();
      return;
    }
    if (message.type === 'call') void answer(message);
  });
  next.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port === next) port = undefined;
    view = undefined;
    widget?.render({phase: 'off', muted: false, transcript: [], partial: '', chain: {preset: '', recognizer: '', understander: '', speaker: ''}});
  });
}

async function answer(call: PageCall): Promise<void> {
  const reply = (value: unknown): PageReply => ({type: 'reply', id: call.id, value});
  try {
    switch (call.method) {
      case 'inspect':
        port?.postMessage(reply(executor.inspect(call.request, call.browserConversation)));
        return;
      case 'execute':
        port?.postMessage(reply(await executor.execute(call.request)));
        return;
      case 'describe':
        port?.postMessage(reply({title: document.title, url: location.href}));
        return;
    }
  } catch (error) {
    port?.postMessage({type: 'reply', id: call.id, error: String(error)} satisfies PageReply);
  }
}

chrome.runtime.onMessage.addListener((message: TabMessage) => {
  if (message?.type === 'core.up') connect();
  return false;
});

void (async () => {
  if (window.top !== window || !origin) return;
  // Put here again after AmphionLive updated itself: the earlier copy can no longer reach the extension.
  for (const earlier of document.querySelectorAll('livecode-widget')) earlier.remove();
  // The trial page shows whether AmphionLive is here, and its button hands the page's code over (trial.ts).
  if (isTrialPage(location.href)) {
    document.documentElement.dataset.xiaoan = chrome.runtime.getManifest().version;
    window.addEventListener('message', event => {
      if (event.source === window && event.origin === location.origin && event.data?.type === 'xiaoan.trial') void toWorker({type: 'trial.activate'});
    });
  }
  [settings, onDesktop] = await Promise.all([loadSettings(), petState().then(state => state === 'on'), loadWhale()]);
  mountWidget();
  onPetState(state => {
    onDesktop = state === 'on';
    widget?.setAvatarHidden(avatarHidden());
  });
  // A session may already be running: join it. Without a session host this fails quietly.
  connect();
  onSettingsChanged(next => {
    const avatarChanged = settings?.avatar !== next.avatar;
    settings = next;
    if (origin && next.hiddenSites.includes(origin)) return unmountWidget();
    if (!widget) return mountWidget();
    widget.setAvatarHidden(avatarHidden());
    if (avatarChanged) void showAvatar(next.avatar);
  });
})();
