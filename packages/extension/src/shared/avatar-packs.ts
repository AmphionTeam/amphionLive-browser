/** Avatars the user added, apart from the settings: pictures are large, settings are read often. */
import {DISTRIBUTION, isBuiltinAvatar, t, readAvatarPack, type AvatarKind, type AvatarPack} from '@littlea/kit';
import type {AvatarChoice} from './settings.js';

const KEY = 'avatarPacks';
const MAX_PACKS = 5;

export async function loadPacks(): Promise<AvatarPack[]> {
  const stored = (await chrome.storage.local.get(KEY))[KEY];
  return Array.isArray(stored) ? (stored as AvatarPack[]) : [];
}

/** Adds a pack file, replacing one with the same id; what is wrong when it cannot be. */
export async function addPack(source: string): Promise<{pack: AvatarPack} | {problems: string[]}> {
  const read = readAvatarPack(source);
  if ('problems' in read) return read;
  const others = (await loadPacks()).filter(p => p.id !== read.pack.id);
  if (others.length >= MAX_PACKS) return {problems: [t('最多添加 {max} 个形象，先删掉一个', {max: MAX_PACKS})]};
  try {
    await chrome.storage.local.set({[KEY]: [...others, read.pack]});
  } catch {
    return {problems: [t('存不下了：换小一点的图片，或先删掉一个形象')]};
  }
  return read;
}

export async function removePack(id: string): Promise<void> {
  await chrome.storage.local.set({[KEY]: (await loadPacks()).filter(p => p.id !== id)});
}

/** What to draw for the choice; AmphionLive when a pack has gone. */
export async function resolveAvatar(choice: AvatarChoice): Promise<AvatarKind | AvatarPack> {
  if (isBuiltinAvatar(choice)) return choice;
  return (await loadPacks()).find(p => `pack:${p.id}` === choice) ?? DISTRIBUTION.avatar;
}
