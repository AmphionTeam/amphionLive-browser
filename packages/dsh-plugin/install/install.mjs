#!/usr/bin/env node
/**
 * Installs the littlea-dsh plugin into the DSH desktop profile, from the folder this
 * script was unpacked with:
 *
 *   node install.mjs              install or update (copies ./littlea-dsh to ~/.dsh/plugins)
 *   node install.mjs --uninstall  take it out of the profile again
 *   --profile <dir>               another profile than ~/.dsh/profiles/desktop
 *   --trust-extension <folder>    let the unpacked extension in that folder connect without pairing
 *                                 (its id comes from the manifest's key, or its folder's path)
 *   --trust-origin <origin>       the same for an extension that need not be on disk yet, e.g.
 *                                 chrome-extension://<id> (from chrome://extensions)
 *   --pnpm <pnpm.cjs>             DSH's own pnpm; otherwise looked for in ~/.dsh/dsh-runtimes, then in
 *                                 the DSH app (Amphion Work.app or DeepSeek Harness.app), then on PATH
 *   --quiet                       no closing instructions (for another installer calling this one)
 *
 * It adds the plugin to the profile's package.json (dependencies and dsh.profile.bundles) after
 * keeping a copy of the file next to it, then installs the profile's packages with DSH's own pnpm
 * (DSH does not do that by itself). DSH loads the plugin the next time it starts.
 */
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const NAME = 'littlea-dsh';
const args = process.argv.slice(2);
const flag = name => args.includes(name);
const option = name => (args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : undefined);
const home = process.env.DSH_HOME ?? join(homedir(), '.dsh');
const profile = option('--profile') ?? join(home, 'profiles', 'desktop');
const target = join(home, 'plugins', NAME);
const source = join(dirname(fileURLToPath(import.meta.url)), NAME);
const manifest = join(profile, 'package.json');

function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

if (!existsSync(manifest)) fail(`没有找到 DSH 桌面版的配置（${manifest}）。请先安装并打开一次 DSH 桌面版，再运行安装。`);
let pkg;
try {
  pkg = JSON.parse(readFileSync(manifest, 'utf8'));
} catch (error) {
  fail(`DSH 的配置文件读不出来：${error.message}`);
}
pkg.dependencies ??= {};
pkg.dsh ??= {};
pkg.dsh.profile ??= {};
pkg.dsh.profile.bundles ??= [];

const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const save = () => {
  writeFileSync(`${manifest}.bak-xiaoan-${stamp}`, readFileSync(manifest));
  const temp = `${manifest}.tmp-${process.pid}`;
  writeFileSync(temp, `${JSON.stringify(pkg, null, 2)}\n`);
  renameSync(temp, manifest);
};

/** Links the profile's packages (node_modules), as DSH expects them: with DSH's pnpm, or one on PATH. */
function installProfile() {
  const runtimes = join(home, 'dsh-runtimes');
  // A fresh DSH has no dsh-runtimes yet: its app carries the same pnpm.
  const inApp = ['/Applications', join(homedir(), 'Applications')].flatMap(dir => ['Amphion Work.app', 'DeepSeek Harness.app']
    .map(app => join(dir, app, 'Contents', 'Resources', 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.cjs')));
  const bundled = [option('--pnpm'), process.env.DSH_PNPM,
    ...(existsSync(runtimes) ? readdirSync(runtimes).map(name => join(runtimes, name, 'dependencies', 'pnpm', 'bin', 'pnpm.cjs')) : []),
    ...inApp].find(path => path && existsSync(path));
  const lock = join(profile, 'pnpm-lock.yaml');
  if (existsSync(lock) && !existsSync(`${lock}.bak-xiaoan-${stamp}`)) writeFileSync(`${lock}.bak-xiaoan-${stamp}`, readFileSync(lock));
  const [command, prefix] = bundled ? [process.execPath, [bundled]] : ['pnpm', []];
  const result = spawnSync(command, [...prefix, 'install', '--prefer-offline', '--no-frozen-lockfile'], {cwd: profile, env: {...process.env, CI: 'true'}, encoding: 'utf8'});
  if (result.status !== 0) {
    console.error(`\n! DSH 的插件目录没有更新成功，请在终端执行：cd "${profile}" && pnpm install\n${(result.stderr || result.error?.message || '').slice(-600)}`);
    return false;
  }
  return true;
}

/** Chrome's id of an extension: 128 bits of SHA-256 of its public key (or, without one, of its path), as letters a–p. */
function extensionId(bytes) {
  const hex = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  return [...hex].map(digit => String.fromCharCode(97 + parseInt(digit, 16))).join('');
}

/** The link's store (tokens, trusted extensions), as the plugin reads it. */
const linkStore = join(process.env.LIVECODE_CONFIG_DIR ?? join(homedir(), '.config', 'littlea'), 'browser-link.json');
function trust(origins) {
  let store = {tokens: []};
  try {
    if (existsSync(linkStore)) store = JSON.parse(readFileSync(linkStore, 'utf8'));
  } catch {
    // Unreadable: start over; pairing still works.
  }
  store.trusted = origins(Array.isArray(store.trusted) ? store.trusted : []);
  mkdirSync(dirname(linkStore), {recursive: true, mode: 0o700});
  writeFileSync(linkStore, JSON.stringify(store), {mode: 0o600});
  chmodSync(linkStore, 0o600);
}

if (flag('--uninstall')) {
  delete pkg.dependencies[NAME];
  pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter(name => name !== NAME);
  save();
  rmSync(target, {recursive: true, force: true});
  if (existsSync(linkStore)) trust(() => []);
  installProfile();
  console.log('\n✓ 已从 DSH 移除 AmphionLive 插件。重启 DSH 桌面版后生效。\n');
  process.exit(0);
}

if (!existsSync(join(source, 'dist', 'index.js'))) fail(`安装包不完整：缺少 ${join(NAME, 'dist', 'index.js')}。请重新下载。`);
rmSync(target, {recursive: true, force: true});
cpSync(source, target, {recursive: true});
const changed = pkg.dependencies[NAME] !== `link:${target}` || !pkg.dsh.profile.bundles.includes(NAME);
pkg.dependencies[NAME] = `link:${target}`;
if (!pkg.dsh.profile.bundles.includes(NAME)) pkg.dsh.profile.bundles.push(NAME);
// An update only replaces the files: the profile already points at them.
if (changed) save();
const linked = join(profile, 'node_modules', NAME);
let current = '';
try {
  current = realpathSync(linked);
} catch {
  // Not installed yet.
}
if (current !== realpathSync(target) && !installProfile()) process.exitCode = 1;
const version = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8')).version;
const extension = option('--trust-extension');
if (extension) {
  if (!existsSync(join(extension, 'manifest.json'))) fail(`${extension} 不是浏览器插件的文件夹`);
  const {key} = JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8'));
  const byPath = `chrome-extension://${extensionId(realpathSync(extension))}`;
  const origin = key ? `chrome-extension://${extensionId(Buffer.from(key, 'base64'))}` : byPath;
  // The id this folder had before the manifest had a key goes; others stay.
  trust(known => [...known.filter(o => o !== byPath && o !== origin), origin]);
}
const trustOrigin = option('--trust-origin');
if (trustOrigin) {
  if (!/^chrome-extension:\/\/[a-p]{32}$/.test(trustOrigin)) fail(`${trustOrigin} 不是浏览器插件的来源（chrome-extension://<32 个字母>）`);
  trust(known => [...known.filter(o => o !== trustOrigin), trustOrigin]);
}
if (flag('--quiet')) process.exit(process.exitCode ?? 0);
console.log(`
✓ AmphionLive 的 DSH 插件 ${version} 已装好。

下一步：
  1. 完全退出 DSH 桌面版（⌘Q），再重新打开。
  2. 在 DSH 里打开一个会话，先随便发一句话，再输入  /browser-link pair
  3. 把显示的 6 位配对码填到浏览器里 AmphionLive 的引导页。
`);
