// What a release offers for download: the Chrome extension as a zip (unzip it and load it in
// chrome://extensions; the fixed id in manifest.json stays), and the SHA-256 of each file.
// The desktop pet and DSH on this computer are set up from a checkout (pnpm install-local).
//
//   pnpm build:all && node scripts/package-release.mjs      → release/
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'packages/extension/dist');
if (!existsSync(join(dist, 'manifest.json'))) {
  console.error('build first: pnpm build:all');
  process.exit(1);
}
const {version} = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
const out = join(root, 'release');
rmSync(out, {recursive: true, force: true});
mkdirSync(out);

const folder = `amphionlive-browser-${version}-chrome`;
const zip = `${folder}.zip`;
// One folder inside the zip, so that unzipping gives a folder to load.
const staging = join(out, folder);
execFileSync('cp', ['-R', dist, staging]);
execFileSync('zip', ['-qrX', zip, folder], {cwd: out});
rmSync(staging, {recursive: true});

const sums = [zip].map(name => `${createHash('sha256').update(readFileSync(join(out, name))).digest('hex')}  ${name}`);
writeFileSync(join(out, 'SHA256SUMS'), `${sums.join('\n')}\n`);
console.log(`release/${zip}\nrelease/SHA256SUMS`);
