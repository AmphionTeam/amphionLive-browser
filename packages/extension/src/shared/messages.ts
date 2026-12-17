/**
 * How the extension's contexts talk.
 *
 *   content script / side panel / popup ──port "livecode"──▶ offscreen (the session)
 *   anything ──runtime message──▶ service worker (creates the offscreen document, opens pages)
 *
 * The offscreen document holds the microphone and every connection, so closing the side panel or
 * the popup never ends a conversation.
 */
import type {SessionView} from '@littlea/kit';
import type {BrowserRequest} from '@littlea/protocol';

export const PORT_NAME = 'livecode';

export type Command =
  /** `unasked`: not started on the page itself, so its site is asked about first. */
  | {cmd: 'start'; tabId?: number; unasked?: boolean}
  | {cmd: 'stop'}
  | {cmd: 'mute'; muted: boolean}
  /** `id`: the question answered, when the sender may be late (the desktop pet). */
  | {cmd: 'confirm'; approve: boolean; id?: string}
  | {cmd: 'cancel-task'}
  /** Show the task's conversation in Amphion Work. */
  | {cmd: 'open-task'}
  | {cmd: 'text'; text: string}
  | {cmd: 'wake'};

/** Offscreen → a UI port. */
export type ViewMessage = {
  type: 'view';
  view: SessionView;
  /** The tab the session works on, and whether it is this port's tab. */
  boundTabId?: number;
  boundOrigin?: string;
  /** Whether that site may be operated in this conversation. */
  boundPermitted?: boolean;
  here: boolean;
};

/** Offscreen → the bound tab's content script, and its answer. */
export type PageCall =
  | {type: 'call'; id: number; method: 'inspect' | 'execute'; request: BrowserRequest; browserConversation?: boolean}
  | {type: 'call'; id: number; method: 'describe'};
export type PageReply = {type: 'reply'; id: number; value?: unknown; error?: string};

/** To the service worker. */
export type WorkerMessage =
  | {type: 'core.start'; tabId?: number}
  | {type: 'core.ensure'}
  | {type: 'open.panel'}
  | {type: 'open.options'; section?: string}
  | {type: 'open.welcome'; step?: 'mic'}
  /** The trial page's button (content.ts there): its link is read from the tab itself (trial.ts). */
  | {type: 'trial.activate'}
  /** The offscreen document has only chrome.runtime: storage and tabs go through the worker. */
  | {type: 'storage.get'; key: string}
  | {type: 'storage.set'; key: string; value: unknown}
  | {type: 'tab.info'; tabId: number}
  /** The tab in front of the user. Answer: {tabId?}. */
  | {type: 'tab.front'}
  /** Settings or the popup opened: a newer AmphionLive on disk is taken up now (when nobody is talking). */
  | {type: 'update.check'}
  /** The account's access token, renewed when it is about to end or was refused. Answer: {token?, error?}. */
  | {type: 'account.token'; refused?: string}
  | {type: 'account.logout'}
  /** The account login again, at once (Chrome's sign-in window). Answer: {ok: true, name} or {ok: false, error}. */
  | {type: 'account.login'}
  /** A login handed over by Amphion Work on this computer, asked by the user (settings' 登录). Answer: {name?}. */
  | {type: 'account.handoff'};

/** Service worker → offscreen. */
export type OffscreenMessage =
  | {target: 'offscreen'; type: 'start'; tabId?: number; toggle?: boolean}
  /** The tab in front of the user is now this one. */
  | {target: 'offscreen'; type: 'tab.active'; tabId: number}
  | {target: 'offscreen'; type: 'tab.updated'; tabId: number}
  | {target: 'offscreen'; type: 'tab.removed'; tabId: number}
  /** The full-duplex switch was flipped: a conversation going on changes over now. */
  | {target: 'offscreen'; type: 'mode.changed'}
  /** The switch for DSH's use of this browser was flipped (or Chrome started): the standing link follows it. */
  | {target: 'offscreen'; type: 'standing'}
  /** What happened lately (diagnostics.ts), for the settings page. Answer: string. */
  | {target: 'offscreen'; type: 'diagnostics'}
  /** Whether a conversation is going on. Answer: boolean. */
  | {target: 'offscreen'; type: 'busy'};

/** Service worker → tabs, when the session host comes up. */
export type TabMessage = {type: 'core.up'};
