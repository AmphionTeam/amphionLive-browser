// What people read never names the engine underneath: no DSH in user-visible Chinese text.
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';
import {DISTRIBUTION} from '../packages/kit/src/distribution.js';

const ROOTS = ['packages/kit/src', 'packages/extension/src', 'packages/pet/src', 'packages/dsh-plugin/src'];
const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : /\.(ts|mts)$/.test(name) ? [path] : [];
});
// String literals with Chinese in them; comments are not shown to anyone.
const LITERAL = /'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
// Said to the model, not to the person (executor.ts asks the model not to use DSH's own dialogs).
const FOR_THE_MODEL = ['packages/dsh-plugin/src/executor.ts'];
// What the DSH app is called is the distribution's to say (the open-source build calls it DSH).
const NAMED_BY_DISTRIBUTION = ['packages/kit/src/distribution.ts', 'packages/kit/src/distribution.open.ts', 'packages/kit/src/i18n/en-kit.ts'];

// A build whose people run DSH itself (open source) calls it by that name.
describe.skipIf(DISTRIBUTION.dshApp === 'DSH')('wording', () => {
  it('no user-visible Chinese text says DSH', () => {
    const found = ROOTS.flatMap(files).filter(f => !FOR_THE_MODEL.includes(f) && !NAMED_BY_DISTRIBUTION.includes(f)).flatMap(file =>
      readFileSync(file, 'utf8').split('\n').flatMap((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return [];
        return (line.match(LITERAL) ?? []).filter(t => /[\u4e00-\u9fff]/.test(t) && /DSH/.test(t)).map(t => `${file}:${i + 1} ${t}`);
      }));
    expect(found).toEqual([]);
  });
});
