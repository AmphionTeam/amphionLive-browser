/**
 * 鲸鱼娘's pictures, the default avatar: the extension's copy (avatars/whale.json) handed to the kit
 * once per page, before she is first shown. Not bundled into the scripts: the content script runs
 * in every tab, and the pictures are a few hundred KB.
 */
import {useWhalePack, type AvatarPack} from '@littlea/kit';

let loading: Promise<void> | undefined;

export function loadWhale(): Promise<void> {
  loading ??= fetch(chrome.runtime.getURL('avatars/whale.json'))
    .then(response => response.json() as Promise<AvatarPack>)
    .then(pack => useWhalePack(pack))
    // The drawn stand-in then.
    .catch(() => undefined);
  return loading;
}
