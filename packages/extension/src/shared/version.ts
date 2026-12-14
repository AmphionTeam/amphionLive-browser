import {DISTRIBUTION, t} from '@littlea/kit';
/** a > b, as dotted versions (0.6.10 > 0.6.9). */
export function newerThan(a: string, b: string): boolean {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** What to tell about a newer version on the download site; undefined when there is none. */
export async function newerNote(): Promise<string | undefined> {
  const {newer} = await chrome.storage.local.get('newer');
  if (typeof newer !== 'string' || !newerThan(newer, chrome.runtime.getManifest().version)) return undefined;
  return `${t('有新版本 {version}。', {version: newer})}${t(DISTRIBUTION.updates.how)}`;
}
