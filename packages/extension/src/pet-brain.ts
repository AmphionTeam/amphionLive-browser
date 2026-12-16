/** The conversation as the device protocol's brain: what the desktop pet is told, and what it asks for. */
import {Brain} from '@littlea/device/brain';
import {activityTime, t, type SessionView} from '@littlea/kit';
import type {Command} from './shared/messages.js';

const START_MS = 30_000;
/** Still this long, the activity's time is a hint to look for a dialog on the computer (activityTime's ASK_MS). */
const DIALOG_MS = 30_000;

/** What the pet shows next to AmphionLive beyond the state: what is being done, and what is wrong. */
export interface PetStatus {
  label: string;
  issue: string;
  muted: boolean;
  busy: boolean;
  /** The task is a conversation in Amphion Work that can be shown there. */
  openable: boolean;
}

export function statusOf(view: SessionView, now = Date.now()): PetStatus {
  const on = view.phase !== 'off' && view.phase !== 'error';
  const issue = view.issue && (view.phase === 'error' || view.issue.slot !== 'understander') ? view.issue.message : '';
  const time = view.activity ? activityTime(view.activity, now) : '';
  // A long wait for a dialog on the computer: say that alone (the pet's bubble is short).
  const dialog = view.activity !== undefined && !view.activity.elsewhere && now - view.activity.updatedAt >= DIALOG_MS;
  const label = view.partial ? t('正在听你说') : view.activity && view.phase !== 'speaking' ? (dialog ? time : [view.activity.text, time].filter(Boolean).join(' · ')) : '';
  return {label, issue, muted: on && view.muted, busy: on && view.activity !== undefined, openable: on && view.task?.openable === true};
}

/** The line to show: what the user is saying, else the latest reply. */
export function captionOf(view: SessionView): {role: 'user' | 'assistant'; text: string; live: boolean; id: number} | undefined {
  if (view.phase === 'off' || view.phase === 'error') return undefined;
  if (view.partial) return {role: 'user', text: view.partial.slice(-60), live: true, id: 0};
  const last = [...view.transcript].reverse().find(entry => entry.role !== 'note');
  if (!last || last.role === 'note') return undefined;
  return {role: last.role, text: last.text.slice(0, 240), live: last.live === true, id: last.id};
}

export class PetBrain extends Brain {
  /** The pet is gone: what the host does about that must not reach the conversation. */
  detached = false;
  private view: SessionView | undefined;
  private asked: string | undefined;
  private shown = '';
  private waiting: {resolve(): void; reject(error: Error): void} | undefined;
  private awake = false;

  constructor(
    private readonly send: (command: Command) => void,
    private readonly begin: () => Promise<void>
  ) {
    super();
  }

  show(view: SessionView): void {
    this.view = view;
    const on = view.phase !== 'off' && view.phase !== 'error';
    if (on) {
      if (!this.awake) {
        this.awake = true;
        this.emit('awake');
      }
      if (view.phase !== 'starting') this.waiting?.resolve();
      this.emit('state', view.phase);
    } else {
      if (this.awake) {
        this.awake = false;
        this.emit('end', {state: view.phase});
      }
      if (view.phase === 'error') this.waiting?.reject(new Error(view.issue?.message ?? t('没能开始')));
    }
    const caption = captionOf(view);
    const mark = JSON.stringify(caption ?? '');
    if (caption && mark !== this.shown) this.emit('caption', caption);
    this.shown = mark;
    this.question(view.confirm);
  }

  private question(confirm: SessionView['confirm']): void {
    if (confirm?.id === this.asked) return;
    if (this.asked) this.emit('confirm-cancel', {id: this.asked});
    this.asked = confirm?.id;
    if (!confirm) return;
    const {id, title, detail, target, approveLabel, denyLabel} = confirm;
    this.emit('confirm', {
      id, title, detail: [detail, target].filter(Boolean).join('\n'), approveLabel, denyLabel,
      done: (approve: boolean | undefined) => {
        // Answered on the page, or the pet went away: nothing was said here.
        if (approve !== undefined && !this.detached && this.asked === id) this.send({cmd: 'confirm', approve, id});
      },
    });
  }

  override async start(): Promise<void> {
    if (this.awake) return;
    const begun = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(t('没有及时开始'))), START_MS);
      const end = <T>(act: (value: T) => void) => (value: T) => {
        clearTimeout(timer);
        this.waiting = undefined;
        act(value);
      };
      this.waiting = {resolve: end(resolve) as () => void, reject: end(reject)};
    });
    // A failure to begin must not wait for the timer.
    this.begin().catch(error => this.waiting?.reject(error as Error));
    await begun;
  }

  override stop(): void {
    const on = this.awake || this.waiting !== undefined;
    this.awake = false;
    if (on && !this.detached && this.view?.phase !== 'off' && this.view?.phase !== 'error') this.send({cmd: 'stop'});
  }
  override cancel(): void {
    if (!this.detached) this.send({cmd: 'cancel-task'});
  }
  override text(words: string): void {
    this.send({cmd: 'text', text: words});
  }
  resume(): void {
    this.send({cmd: 'wake'});
  }
}
