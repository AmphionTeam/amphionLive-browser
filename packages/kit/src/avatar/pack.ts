/**
 * xiaoan-avatar/1: an avatar anyone can make. One JSON file with a picture for each state, as data
 * URLs, so nothing is fetched. Pictures are shown with <img>: scripts in an SVG never run.
 *
 *   {"schema": "xiaoan-avatar/1", "id": "my-cat", "name": "我的小猫", "author": "…", "license": "…", "size": 96,
 *    "states": {"off": "data:image/webp;base64,…", "listening": "…"},
 *    "actions": [{"name": "sleep", "image": "data:image/gif;base64,…", "afterSeconds": 60}]}
 *
 * `off` is required; a state without a picture takes the nearest one. `actions` play when nobody is
 * talking: after so many quiet seconds, the last one that applies stays until something happens.
 */
import {t} from '../i18n.js';
import type {Phase} from '../types.js';

export const AVATAR_SCHEMA = 'xiaoan-avatar/1';
export const MAX_PACK_BYTES = 3 * 1024 * 1024;
export const PACK_STATES: readonly Phase[] = ['off', 'starting', 'listening', 'standby', 'thinking', 'working', 'speaking', 'confirm', 'error'];

export interface AvatarAction {
  name: string;
  image: string;
  afterSeconds: number;
}
export interface AvatarPack {
  schema: typeof AVATAR_SCHEMA;
  id: string;
  name: string;
  author?: string;
  license?: string;
  size?: number;
  states: Partial<Record<Phase, string>> & {off: string};
  actions?: AvatarAction[];
  /** Built-in packs only (a pack file's are dropped): what she does when asked from her menu. */
  menu?: {id: string; label: string; image: string}[];
  /** Built-in packs only: the picture while she is carried (dragged). */
  carried?: string;
  /** Built-in packs only: dressed for a day when nothing goes on; `on` holds MM-DD or YYYY-MM-DD. */
  days?: {on: string[]; image: string}[];
}

const IMAGE = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
const NEAREST: Record<Phase, Phase[]> = {
  off: [],
  standby: ['off'],
  starting: ['thinking', 'listening'],
  listening: ['off'],
  thinking: ['listening'],
  working: ['thinking', 'listening'],
  speaking: ['listening'],
  confirm: ['listening'],
  error: ['off'],
};

const text = (value: unknown, max: number) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

/** Reads a pack file: the pack, with nothing in it that is not declared here, or what is wrong. */
export function readAvatarPack(source: string): {pack: AvatarPack} | {problems: string[]} {
  if (source.length > MAX_PACK_BYTES) return {problems: [t('文件太大，最多 3 MB')]};
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(source) as Record<string, unknown>;
  } catch {
    return {problems: [t('不是有效的 JSON 文件')]};
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {problems: [t('文件内容应该是一个对象')]};
  const problems: string[] = [];
  if (raw.schema !== AVATAR_SCHEMA) problems.push(t('schema 必须是 "{schema}"', {schema: AVATAR_SCHEMA}));
  if (typeof raw.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,39}$/.test(raw.id)) problems.push(t('id 用小写字母、数字和连字符，2 到 40 位'));
  if (!text(raw.name, 20)) problems.push(t('name 必填，最多 20 字'));
  for (const key of ['author', 'license'] as const) if (raw[key] !== undefined && !text(raw[key], 80)) problems.push(t('{key} 最多 80 字', {key}));
  if (raw.size !== undefined && !(typeof raw.size === 'number' && raw.size >= 40 && raw.size <= 160)) problems.push(t('size 在 40 到 160 之间'));
  const states: Partial<Record<Phase, string>> = {};
  const given = (raw.states ?? {}) as Record<string, unknown>;
  for (const [phase, image] of Object.entries(given)) {
    if (!PACK_STATES.includes(phase as Phase)) continue; // a newer file's state
    if (typeof image !== 'string' || !IMAGE.test(image)) problems.push(t('状态 {phase} 的图片要用 base64 的 png、jpeg、webp、gif 或 svg', {phase}));
    else states[phase as Phase] = image;
  }
  if (!given.off) problems.push(t('states.off 必填'));
  const actions: AvatarAction[] = [];
  if (raw.actions !== undefined && !Array.isArray(raw.actions)) problems.push(t('actions 是数组'));
  for (const a of Array.isArray(raw.actions) ? (raw.actions.slice(0, 12) as Record<string, unknown>[]) : []) {
    if (!text(a?.name, 20) || typeof a.image !== 'string' || !IMAGE.test(a.image) || !(typeof a.afterSeconds === 'number' && a.afterSeconds >= 5)) problems.push(t('每个动作要有 name、image 和 afterSeconds（至少 5 秒）'));
    else actions.push({name: a.name as string, image: a.image, afterSeconds: a.afterSeconds});
  }
  if (problems.length) return {problems};
  return {
    pack: {
      schema: AVATAR_SCHEMA,
      id: raw.id as string,
      name: (raw.name as string).trim(),
      ...(raw.author ? {author: raw.author as string} : {}),
      ...(raw.license ? {license: raw.license as string} : {}),
      ...(raw.size ? {size: raw.size as number} : {}),
      states: states as AvatarPack['states'],
      ...(actions.length ? {actions: actions.sort((a, b) => a.afterSeconds - b.afterSeconds)} : {}),
    },
  };
}

/** The picture for a state, or the nearest one's. */
export function packImage(pack: AvatarPack, phase: Phase): string {
  for (const candidate of [phase, ...NEAREST[phase], 'off' as Phase]) {
    const image = pack.states[candidate];
    if (image) return image;
  }
  return pack.states.off;
}
