/**
 * The company login, handed over by Amphion Work: when the extension needs a login it
 * asks on the management link (`browser.handoff`), and this asks Amphion Work on this computer for a
 * one-time code for its owner. Amphion Work serves it as the Remote method `amphionWork/xiaoanHandoff`
 * of its root service `amphionWorkOwner` (no arguments) → {ok:true, code, expiresIn, name?} or
 * {ok:false, reason}. It is called in-process through that service. Only AmphionLive's server can redeem the
 * code (it holds the secret Amphion Work checks), within 60 s and once.
 *
 * Whatever goes wrong (DSH without Amphion Work, an Amphion Work from before 0.6.70 without the
 * method, a refusal, a throw, no answer in 5 s) comes to the same: no code, and the extension logs in
 * as before. The code is never logged.
 */
import type {DshContext} from './dsh.js';

export const AW_SERVICE = 'amphionWorkOwner';
export const AW_METHOD = 'xiaoanHandoff';
export const HANDOFF_TIMEOUT_MS = 5000;
/** As the protocol's HANDOFF_CODE: opaque, printable, at most 128 characters. */
const CODE = /^[\x21-\x7e]{16,128}$/;

export type Handoff = {code: string; name?: string} | undefined;
export type AskHandoff = () => Promise<Handoff>;

/** Amphion Work's answer, when it is a code; anything else is none. */
export function readHandoff(answer: unknown): Handoff {
  const a = answer as {ok?: unknown; code?: unknown; name?: unknown} | null | undefined;
  if (a?.ok !== true || typeof a.code !== 'string' || !CODE.test(a.code)) return undefined;
  const name = typeof a.name === 'string' && a.name.trim() && a.name.length <= 64 ? a.name.trim() : undefined;
  return {code: a.code, ...(name ? {name} : {})};
}

/** Asks Amphion Work in this DSH, if there is one that can. */
export function amphionWorkHandoff(ctx: DshContext & {root?: {get?(name: string): unknown}}, timeoutMs = HANDOFF_TIMEOUT_MS): AskHandoff {
  return async () => {
    let service: Record<string, unknown> | undefined;
    try {
      service = (ctx.get(AW_SERVICE) ?? ctx.root?.get?.(AW_SERVICE)) as Record<string, unknown> | undefined;
    } catch {
      return undefined;
    }
    const method = service?.[AW_METHOD];
    if (typeof method !== 'function') return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>(resolve => (timer = setTimeout(() => resolve(undefined), timeoutMs)));
    try {
      return readHandoff(await Promise.race([Promise.resolve().then(() => method.call(service)), late]));
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  };
}
