/**
 * The desktop pet, seen from the extension: a native program Chrome starts (native messaging) that
 * joins as a device (xiaoan-device/1). The conversation itself stays in the offscreen document; the
 * brain here only translates between it and the device. Closing the pet never ends a conversation.
 */
import {DeviceHost, type DeviceModule, type DevicePeer, type DeviceSession, type DeviceTransport} from '@littlea/device/host';
import {confirmModule, sensorsModule, stateModule} from '@littlea/device/modules';
import type {SessionView} from '@littlea/kit';
import {resolveAvatar} from './shared/avatar-packs.js';
import {PORT_NAME, type Command, type ViewMessage} from './shared/messages.js';
import {loadSettings, onSettingsChanged, saveSettings, type Settings} from './shared/settings.js';
import {PetBrain, statusOf} from './pet-brain.js';
import {petState, setPetState, type PetState} from './shared/pet-state.js';
import {SHOW_PET_WAIT_MS} from '@littlea/protocol';
import {setPetVersion} from './shared/managed.js';
import {DISTRIBUTION, t} from '@littlea/kit';

/** On the pet while the account login has run out; a tap logs in again (and then begins). */
export const LOGIN_NEEDED = t('{login}过期了，点我重新登录', {login: DISTRIBUTION.login});

const HOST = 'com.amphionlive.littlea.pet';
const RETRY_MS = [1000, 3000, 10_000];
/** While another browser or Chrome user has the pet: tried again this often. */
const ELSEWHERE_MS = [15_000, 30_000, 60_000, 120_000];
/** Up this long, it counts as having worked: the retries start over. */
const STEADY_MS = 60_000;

export interface PetHost {
  ensureCore(): Promise<void>;
  activeTabId(): Promise<number | undefined>;
  openOptions(): void;
  /** The account login again, in Chrome's window; rejects with words for the user. */
  login(): Promise<string>;
}

class PetLink {
  private native: chrome.runtime.Port | undefined;
  private core: chrome.runtime.Port | undefined;
  private brain: PetBrain | undefined;
  private peer: DevicePeer | undefined;
  private view: SessionView | undefined;
  private tries = 0;
  private elsewhere = 0;
  private since = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private status = '';
  private look = '';

  constructor(private readonly host: PetHost) {}

  get open(): boolean {
    return this.native !== undefined;
  }

  /** Another try is coming. */
  get retrying(): boolean {
    return this.retry !== undefined;
  }

  connect(): void {
    if (this.native) return;
    clearTimeout(this.retry);
    this.retry = undefined;
    const native = chrome.runtime.connectNative(HOST);
    this.native = native;
    this.since = Date.now();
    let elsewhere = false;
    const transport: DeviceTransport = {
      send: message => {
        try {
          native.postMessage(message);
        } catch {
          // It has just gone; onDisconnect follows.
        }
      },
      close: () => native.disconnect(),
    };
    native.onMessage.addListener((message: {method?: string}) => {
      if (message?.method === 'x-xiaoan.pet/elsewhere') elsewhere = true;
      else transport.onMessage?.(message);
    });
    native.onDisconnect.addListener(() => {
      const why = chrome.runtime.lastError?.message ?? '';
      if (this.native !== native) return;
      this.native = undefined;
      if (this.brain) this.brain.detached = true;
      transport.onClose?.(why);
      this.drop();
      void this.ended(elsewhere ? 'elsewhere' : /not found|forbidden/i.test(why) ? 'missing' : 'gone');
    });
    // The pet says its version in its module's configuration (0.6.20 on; older pets say nothing).
    const pet: DeviceModule = {
      id: 'x-xiaoan.pet',
      offer: config => {
        const version = (config as {version?: unknown} | undefined)?.version;
        if (typeof version === 'string' && /^\d+(\.\d+){1,3}$/.test(version)) void setPetVersion(version);
        return {};
      },
      attach: session => this.attach(session),
    };
    const host = new DeviceHost({
      createBrain: () => {
        const brain = new PetBrain(command => this.core?.postMessage(command), () => this.begin());
        this.brain = brain;
        return brain;
      },
      modules: [stateModule, sensorsModule, confirmModule, pet],
      info: {name: 'AmphionLive', version: chrome.runtime.getManifest().version},
      // Its own question runs out first.
      confirmMs: 130_000,
      // A Mac that starts it slowly (WebKit the first time) is not given up on.
      helloMs: 30_000,
    });
    host.onSession = () => {
      this.elsewhere = 0;
      void setPetState('on');
      void this.join();
      this.status = '';
      setTimeout(() => this.tell(), 0);
    };
    this.peer = host.accept(transport);
  }

  /** Started now, not after the pause before the next try (a pet that ended, asked for from Amphion Work). */
  now(): void {
    if (this.native) return;
    clearTimeout(this.retry);
    this.tries = 0;
    this.elsewhere = 0;
    void setPetState('starting');
    this.connect();
  }

  /** Back in the bottom right corner of the main screen, saying so. */
  home(say: string): void {
    this.peer?.notify('x-xiaoan.pet/home', {say});
  }

  close(): void {
    clearTimeout(this.retry);
    const native = this.native;
    this.native = undefined;
    if (this.brain) this.brain.detached = true;
    this.drop();
    native?.disconnect();
  }

  private drop(): void {
    clearInterval(this.ticker);
    this.core?.disconnect();
    this.core = this.brain = this.peer = undefined;
    this.status = this.look = '';
  }

  private async ended(state: 'missing' | 'elsewhere' | 'gone'): Promise<void> {
    if (!(await loadSettings()).desktopPet) return;
    if (Date.now() - this.since > STEADY_MS) this.tries = 0;
    if (state === 'elsewhere') {
      // Another browser or Chrome user has it: taken over once they close it.
      await setPetState(state);
      this.retry = setTimeout(() => this.connect(), ELSEWHERE_MS[Math.min(this.elsewhere++, ELSEWHERE_MS.length - 1)]);
      return;
    }
    this.elsewhere = 0;
    const wait = state === 'gone' ? RETRY_MS[this.tries++] : undefined;
    if (wait === undefined) {
      this.tries = 0;
      await setPetState(state);
      return;
    }
    await setPetState('starting');
    this.retry = setTimeout(() => this.connect(), wait);
  }

  /** The login ran out: said on the pet until it is renewed. */
  private expired = false;

  setExpired(expired: boolean): void {
    if (expired === this.expired) return;
    this.expired = expired;
    this.status = '';
    this.tell();
  }

  private async begin(): Promise<void> {
    // A tap while the login has run out logs in first, there and then; the conversation follows.
    if (this.expired) await this.host.login();
    await this.host.ensureCore();
    await this.join();
    const tabId = await this.host.activeTabId();
    // A click on the desktop points at no page: its site is asked about before it is used.
    this.core?.postMessage({cmd: 'start', unasked: true, ...(tabId !== undefined ? {tabId} : {})} satisfies Command);
  }

  /** Follows the conversation. */
  private async join(): Promise<void> {
    if (this.core || !this.native) return;
    await this.host.ensureCore();
    if (this.core || !this.native) return;
    const core = chrome.runtime.connect({name: PORT_NAME});
    this.core = core;
    core.onMessage.addListener((message: ViewMessage) => {
      if (message.type !== 'view') return;
      this.view = message.view;
      this.brain?.show(message.view);
      this.tell();
      clearInterval(this.ticker);
      if (message.view.activity) this.ticker = setInterval(() => this.tell(), 1000);
    });
    core.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (this.core !== core) return;
      this.core = undefined;
      setTimeout(() => void this.join(), 1000);
    });
  }

  private tell(): void {
    if (!this.peer) return;
    const status = this.view ? statusOf(this.view) : {label: '', issue: '', muted: false, busy: false, openable: false};
    // Not only when the user next talks: the pet says so as soon as it is known, and keeps saying it.
    if (this.expired && (!this.view || this.view.phase === 'off' || this.view.phase === 'error')) Object.assign(status, {issue: LOGIN_NEEDED, need: 'login'});
    const mark = JSON.stringify(status);
    if (mark !== this.status) this.peer.notify('x-xiaoan.pet/status', {...status});
    this.status = mark;
  }

  async dress(settings: Settings, again = false): Promise<void> {
    if (!this.peer || (settings.avatar === this.look && !again)) return;
    this.look = settings.avatar;
    const avatar = await resolveAvatar(settings.avatar);
    if (this.look === settings.avatar) this.peer?.notify('x-xiaoan.pet/look', {avatar});
  }

  private attach(session: DeviceSession): void {
    const toCore = (command: Command) => this.core?.postMessage(command);
    const acts: Record<string, () => void> = {
      // Ending has its own words, so that a click on standby does not end anything.
      end: () => toCore({cmd: 'stop'}),
      mute: () => toCore({cmd: 'mute', muted: !this.view?.muted}),
      'stop-task': () => toCore({cmd: 'cancel-task'}),
      'open-task': () => toCore({cmd: 'open-task'}),
      settings: () => this.host.openOptions(),
      hide: () => void saveSettings({desktopPet: false}),
    };
    session.peer.on('x-xiaoan.pet/action', ({name}) => {
      if (typeof name === 'string' && Object.hasOwn(acts, name)) acts[name]!();
    });
    // After the answer to initialize. The pet starts listening for its look only once its own side of the
    // handshake has finished, so a look sent at once can be lost and the pet stays as it started:
    // told again a moment later (a look it already wears changes nothing).
    setTimeout(() => void loadSettings().then(settings => this.dress(settings)), 0);
    setTimeout(() => void loadSettings().then(settings => this.dress(settings, true)), 1500);
  }
}

/** States that will not change by waiting a little longer. */
const SETTLED: readonly PetState[] = ['on', 'missing', 'elsewhere'];
export const HERE = t('我在这儿');

/** Opens the pet when the user wants it, and follows the setting from then on. */
export function keepPet(host: PetHost): {show(): Promise<PetState>} {
  const link = new PetLink(host);
  const apply = async (settings: Settings) => {
    link.setExpired(Boolean(settings.account && settings.accountExpired));
    if (settings.desktopPet && !link.open) {
      await setPetState('starting');
      link.connect();
    } else if (!settings.desktopPet && link.open) {
      link.close();
      await setPetState('off');
    } else if (!settings.desktopPet) await setPetState('off');
    await link.dress(settings);
  };
  let wanted: boolean | undefined;
  const changed = (settings: Settings) => {
    // Only a change of the switch opens it again: other settings are saved all the time.
    if (settings.desktopPet !== wanted) {
      wanted = settings.desktopPet;
      void apply(settings);
    } else {
      link.setExpired(Boolean(settings.account && settings.accountExpired));
      void link.dress(settings);
    }
  };
  void loadSettings().then(changed);
  onSettingsChanged(changed);
  return {
    /** The switch on and the pet on the desktop now, in the corner (protocol's showPet): how it ends up, within 30 s. */
    async show() {
      const was = await petState();
      if (!(await loadSettings()).desktopPet) await saveSettings({desktopPet: true});
      else if (!link.open) link.now();
      const end = Date.now() + SHOW_PET_WAIT_MS;
      let state = await petState();
      while (!SETTLED.includes(state) && Date.now() < end) {
        await new Promise(resolve => setTimeout(resolve, 250));
        state = await petState();
        // Ended and not tried again: nothing more comes.
        if (state === 'gone' && !link.open && !link.retrying) break;
      }
      if (state === 'on') {
        // A pet that has just started listens only once its side of the handshake is over (as for its look).
        if (was !== 'on') await new Promise(resolve => setTimeout(resolve, 1500));
        link.home(HERE);
      }
      return state;
    },
  };
}
