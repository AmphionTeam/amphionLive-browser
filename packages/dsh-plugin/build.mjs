// One self-contained ESM file for DSH: the host resolves bare imports against its own install,
// so everything this plugin uses is bundled (ws's optional native add-ons stay out).
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const here = p => fileURLToPath(new URL(p, import.meta.url));
await build({
  entryPoints: [here('./src/index.ts')],
  outfile: here('./dist/index.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  external: ['bufferutil', 'utf-8-validate'],
  banner: {js: "import {createRequire as __lcCreateRequire} from 'node:module'; const require = __lcCreateRequire(import.meta.url);"},
  sourcemap: true,
  logLevel: 'warning',
});
console.log('built dist/index.js');
