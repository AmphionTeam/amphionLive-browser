import {DISTRIBUTION, t} from '@littlea/kit';

/** How the desktop pet is doing, for the pages that show or make room for it. */
export type PetState =
  | 'off'
  | 'starting'
  | 'on'
  /** Not installed on this computer. */
  | 'missing'
  /** Another Chrome has it. */
  | 'elsewhere'
  /** It ended and did not come back. */
  | 'gone';

const KEY = 'petState';

export async function petState(): Promise<PetState> {
  return ((await chrome.storage.local.get(KEY))[KEY] as PetState | undefined) ?? 'off';
}
export const setPetState = (state: PetState) => chrome.storage.local.set({[KEY]: state});

export function onPetState(listener: (state: PetState) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[KEY]) listener((changes[KEY].newValue as PetState | undefined) ?? 'off');
  });
}

export const PET_STATE_TEXT: Record<PetState, string> = {
  off: '',
  starting: t('正在打开…'),
  on: t('已在桌面上，可以拖到任意位置'),
  missing: t('这台电脑还没装桌面宠物：{how}就有了（Mac）', {how: DISTRIBUTION.petInstall}),
  elsewhere: t('另一个浏览器或 Chrome 用户正在用桌面宠物，它关掉后这里自动接上'),
  gone: t('桌面宠物退出了，关掉再打开试试'),
};
