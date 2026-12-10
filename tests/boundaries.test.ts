// The dependency directions the design document fixes (§5.5): the kit core never names an
// implementation, implementations never import each other, nothing in the browser packages
// imports Node or liveCode, and the protocol depends on nothing.
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join, relative, resolve} from 'node:path';
import {describe, expect, it} from 'vitest';

const root = resolve(__dirname, '..');
function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.ts$/.test(name) ? [path] : [];
  });
}
const imports = (path: string) =>
  [...readFileSync(path, 'utf8').matchAll(/(?:import|export)[^'"]*from\s+['"]([^'"]+)['"]|import\(['"]([^'"]+)['"]\)/g)].map(m => m[1] ?? m[2]!);

describe('dependency boundaries', () => {
  const kit = join(root, 'packages/kit/src');
  it('keeps the kit core free of implementations', () => {
    for (const file of files(kit).filter(f => !f.includes('/impl/')))
      for (const spec of imports(file)) expect(spec, relative(root, file)).not.toMatch(/impl\//);
  });

  it('keeps implementations apart from each other', () => {
    for (const file of files(join(kit, 'impl'))) {
      const own = relative(join(kit, 'impl'), file).split('/')[0];
      for (const spec of imports(file)) {
        if (!spec.startsWith('.')) continue;
        const target = relative(join(kit, 'impl'), resolve(file, '..', spec));
        expect(target.startsWith(`${own}/`) || target.startsWith('..'), `${relative(root, file)} imports ${spec}`).toBe(true);
      }
    }
  });

  it('imports neither Node nor liveCode packages in browser code', () => {
    for (const dir of ['packages/protocol/src', 'packages/kit/src', 'packages/extension/src', 'packages/pet/src'])
      for (const file of files(join(root, dir)))
        for (const spec of imports(file)) expect(spec, relative(root, file)).not.toMatch(/^(node:|fs$|path$|pi-livecode|livecode-dsh)/);
  });

  it('keeps the DSH plugin standalone: Node, ws and its own files only', () => {
    for (const file of files(join(root, 'packages/dsh-plugin/src')))
      for (const spec of imports(file)) expect(spec, relative(root, file)).toMatch(/^(node:|ws$|\.\/)/);
  });

  it('gives the protocol no imports at all', () => {
    for (const file of files(join(root, 'packages/protocol/src'))) expect(imports(file)).toEqual([]);
  });
});
