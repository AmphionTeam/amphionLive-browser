/** The open-source build's trial.ts: no trial page; a connection link is pasted as it is, and an invite of
 * AmphionLive's hosted service (its admin page makes "https://live.amphiondev.com/#invite=…") opens an account. */
import {DISTRIBUTION, parseService, t} from '@littlea/kit';

export const TRIAL_PAGE = '';
export const LINK_NAME = t('连接链接或邀请链接');
export const LINK_NAMES = t('连接链接或邀请链接');

export const isTrialPage = (_href: string | undefined): boolean => false;
export const trialService = (_text: string | undefined): string | undefined => undefined;
const SERVICE_HOSTS = DISTRIBUTION.gateway ? [new URL(DISTRIBUTION.gateway).host] : [];

/** An invite code, from the hosted service's invite link; undefined for anything else. */
export function inviteCode(text: string | undefined): string | undefined {
  if (!text) return undefined;
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return undefined;
  }
  const code = SERVICE_HOSTS.includes(url.hostname) && url.protocol === 'https:' ? new URLSearchParams(url.hash.slice(1)).get('invite') : null;
  return code && /^[A-Za-z0-9-]{6,64}$/.test(code) ? code : undefined;
}

/** A connection link (https://host/xiaoan#code), trimmed; undefined for anything else. */
export function pastedService(text: string): string | undefined {
  const trimmed = text.trim();
  return parseService(trimmed) ? trimmed : undefined;
}
