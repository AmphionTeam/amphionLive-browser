import {describe, expect, it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {DISTRIBUTION, setUiLang, t} from '@littlea/kit';
import {EN} from '../packages/kit/src/i18n/en.js';

const root = join(__dirname, '..');
const sources = execFileSync('git', ['ls-files', 'packages/*/src/**.ts', 'packages/*/src/*.ts'], {cwd: root, encoding: 'utf8'}).split('\n').filter(Boolean);
/** Every t('…') with a plain literal: what has to have its English. */
const keys = new Map<string, string>();
for (const path of sources) {
  const text = readFileSync(join(root, path), 'utf8');
  for (const m of text.matchAll(/\bt\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1\s*[,)]/g)) {
    if (m[1] === '`' && m[2]!.includes('${')) continue;
    keys.set(m[2]!.replace(/\\(['"`\\])/g, '$1'), path);
  }
}
const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',');

describe('English (i18n.ts)', () => {
  it('has the English of every text shown', () => {
    expect([...keys].filter(([key]) => !(key in EN)).map(([key, path]) => `${path}: ${key}`)).toEqual([]);
  });
  it("has the English of the build's own words (distribution.ts), each build here", () => {
    const own = ['packages/kit/src/distribution.ts', 'packages/kit/src/distribution.open.ts'].filter(path => existsSync(join(root, path))).flatMap(path =>
      [...readFileSync(join(root, path), 'utf8').matchAll(/^\s+\w+: (?:\{[^}]*how: )?'([^']*[一-鿿][^']*)'/gm)].map(m => m[1]!));
    expect(own.length).toBeGreaterThan(2);
    expect(own.filter(zh => !(zh in EN))).toEqual([]);
  });
  it('is English, with the same {holes}', () => {
    const wrong = Object.entries(EN).filter(([zh, en]) => /[一-鿿]/.test(en.replace(/「[^」]*」|AmphionLive/g, '')) || holes(zh) !== holes(en));
    expect(wrong).toEqual([]);
  });
  it('fills in, and stays Chinese unless the build has English', () => {
    expect(t('你好，{name}', {name: '李明'})).toBe('你好，李明');
  });
  it("leaves a page's own words as they are, in English too", () => {
    setUiLang('en');
    try {
      // 「确认」 is a key, but here it is a button's name on the page.
      expect(t('也可以直接说「{approve}」或「{deny}」', {approve: '确认', deny: '不要'})).toContain('确认');
    } finally {
      setUiLang('zh');
    }
  });
  it.skipIf(!DISTRIBUTION.english)('shows English in an English build, the values filled in too', () => {
    setUiLang('en');
    try {
      expect(t('开始对话')).not.toMatch(/[\u4e00-\u9fff]/);
      expect(t('用{login}后就是全双工，现在用三段式', {login: DISTRIBUTION.login})).not.toMatch(/[\u4e00-\u9fff]/);
    } finally {
      setUiLang('zh');
    }
  });
});
