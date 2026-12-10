// Bundles each extension context into dist/ and copies the static files. Load dist/ as an unpacked
// extension (chrome://extensions → Developer mode → Load unpacked).
import {build, context} from 'esbuild';
import {execFileSync} from 'node:child_process';
import {cpSync, mkdirSync, rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const here = path => fileURLToPath(new URL(path, import.meta.url));
const watch = process.argv.includes('--watch');
const pages = ['background', 'offscreen', 'sidepanel', 'popup', 'options', 'welcome'];

// The kit and the protocol are consumed through their published entry points (dist/).
execFileSync('npx', ['tsc', '-b', here('../kit')], {stdio: 'inherit'});

rmSync(here('./dist'), {recursive: true, force: true});
mkdirSync(here('./dist'), {recursive: true});
cpSync(here('./static'), here('./dist'), {recursive: true});
// 鲸鱼娘's pictures (scripts/make-whale-pack.mjs), read by every page that shows her (shared/whale.ts).
cpSync(here('../kit/assets/whale.json'), here('./dist/avatars/whale.json'));

const common = {bundle: true, target: 'chrome120', sourcemap: true, legalComments: 'none', logLevel: 'warning', outdir: here('./dist'),
  // Where account login and its service are; another host only for tests.
  // The company SSO (统一登录) the service checks sign-ins against.
  define: {
    // Empty: the build's own (packages/kit/src/distribution.ts).
    __ACCOUNT_HOST__: JSON.stringify(process.env.XIAOAN_ACCOUNT_HOST ?? ''),
    __SSO_HOST__: JSON.stringify(process.env.XIAOAN_SSO_HOST ?? ''),
  }};
const builds = [
  {...common, format: 'esm', entryPoints: Object.fromEntries(pages.map(name => [name, here(`./src/${name}.ts`)]))},
  // Content scripts are classic scripts.
  {...common, format: 'iife', entryPoints: {content: here('./src/content.ts')}},
  // The microphone's AudioWorklet module (openMicrophone loads it by chrome.runtime.getURL).
  {...common, format: 'esm', sourcemap: false, entryPoints: {'mic-worklet': here('../kit/src/audio/mic-worklet.ts')}},
];

if (watch) {
  for (const options of builds) await (await context(options)).watch();
  console.log('watching');
} else {
  for (const options of builds) await build(options);
  console.log('built dist/');
}
