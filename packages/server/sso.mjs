// The open-source build's sso.mjs (open-source/export.mjs puts it in that file's place): no unified
// sign-in and no login handed over by another app. Access codes, and accounts of a AmphionLive service
// (XIAOAN_ACCOUNT_SOURCES), still work; setting XIAOAN_SSO_TENANT_KEY stops the server with a reason.
import {createHash, timingSafeEqual} from 'node:crypto';

export class SsoError extends Error {}

export class SsoVerifier {
  constructor() {
    throw new SsoError('this build has no unified sign-in: leave XIAOAN_SSO_TENANT_KEY unset');
  }
}

const none = async () => {
  throw new SsoError('this build has no unified sign-in');
};
export const exchangeAtGateway = none;
export const redeemAtAmphionWork = none;
export const exchangeForService = none;

/** Whether two secrets are the same, in constant time. */
export function sameSecret(a, b) {
  const x = createHash('sha256').update(String(a)).digest();
  const y = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(x, y);
}
