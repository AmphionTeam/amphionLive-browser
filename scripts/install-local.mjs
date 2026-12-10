#!/usr/bin/env node
/**
 * After `pnpm build:all` and loading packages/extension/dist in chrome://extensions:
 *
 *   pnpm install-local              the DSH plugin into DSH (trusting this extension), and the desktop pet
 *   pnpm install-local --uninstall  both out again
 *
 * The extension's id is the one Chrome gives it (from the manifest's key, or the folder's path), so it is trusted by
 * DSH without pairing and allowed to start the pet. Without DSH only the pet is set up.
 *
 * DSH_HOME (default ~/.dsh), LIVECODE_CONFIG_DIR (default ~/.config/littlea) and
 * NATIVE_HOSTS_DIR (instead of each Chromium browser's NativeMessagingHosts folder) are for trying it
 * somewhere else first.
 */
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const uninstall = process.argv.includes('--uninstall');
const extension = join(root, 'packages/extension/dist');
if (!uninstall && !existsSync(join(extension, 'manifest.json'))) {
  console.error('先运行 pnpm build:all，并在 chrome://extensions 加载 packages/extension/dist。');
  process.exit(1);
}

// ---- the DSH plugin, through its own installer ----
const plugin = JSON.parse(readFileSync(join(root, 'packages/dsh-plugin/package.json'), 'utf8'));
const dsh = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'profiles/desktop/package.json');
if (!existsSync(dsh)) console.log(`- 没有找到 DSH 桌面版（${dsh}），跳过 DSH 插件。`);
else {
  const stage = mkdtempSync(join(tmpdir(), 'littlea-'));
  try {
    const folder = join(stage, plugin.name);
    mkdirSync(join(folder, 'dist'), {recursive: true});
    if (!uninstall) {
      cpSync(join(root, 'packages/dsh-plugin/dist/index.js'), join(folder, 'dist/index.js'));
      cpSync(join(root, 'packages/dsh-plugin/cordis.patch.yml'), join(folder, 'cordis.patch.yml'));
      cpSync(join(root, 'packages/dsh-plugin/locale'), join(folder, 'locale'), {recursive: true});
      const {scripts: _s, devDependencies: _d, dependencies: _deps, ...shipped} = plugin;
      writeFileSync(join(folder, 'package.json'), `${JSON.stringify(shipped, null, 2)}\n`);
    }
    cpSync(join(root, 'packages/dsh-plugin/install/install.mjs'), join(stage, 'install.mjs'));
    execFileSync(process.execPath, [join(stage, 'install.mjs'), ...(uninstall ? ['--uninstall'] : ['--trust-extension', extension, '--quiet'])], {stdio: 'inherit'});
    console.log(uninstall ? '✓ DSH 插件已移除' : '✓ DSH 插件已装好，并信任这个扩展。重启 DSH 后生效。');
  } finally {
    rmSync(stage, {recursive: true, force: true});
  }
}

// ---- the desktop pet (macOS): Chrome starts it for this extension only ----
if (process.platform !== 'darwin') process.exit(0);
const HOST = 'com.amphionlive.littlea.pet';
const hosts = process.env.NATIVE_HOSTS_DIR ? [join(process.env.NATIVE_HOSTS_DIR, `${HOST}.json`)] : ['Google/Chrome', 'Google/Chrome Beta', 'Google/Chrome Dev', 'Google/Chrome Canary', 'Chromium', 'Microsoft Edge', 'BraveSoftware/Brave-Browser']
  .map(browser => join(homedir(), 'Library/Application Support', browser))
  .filter(dir => existsSync(dir))
  .map(dir => join(dir, 'NativeMessagingHosts', `${HOST}.json`));
if (uninstall) {
  for (const file of hosts) rmSync(file, {force: true});
  console.log('✓ 桌面宠物已移除');
  process.exit(0);
}
const program = join(root, 'packages/pet/dist/xiaoan-pet');
if (!existsSync(program)) {
  console.log('- 没有桌面宠物程序（packages/pet/dist/xiaoan-pet，需要 Xcode 命令行工具），跳过。');
  process.exit(0);
}
// Chrome's id of an extension: SHA-256 of the manifest's key (the release's has one), or without one of
// its folder's path; first 32 hex digits as letters a–p.
const {key} = JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8'));
const hex = createHash('sha256').update(key ? Buffer.from(key, 'base64') : realpathSync(extension)).digest('hex').slice(0, 32);
const id = [...hex].map(digit => String.fromCharCode(97 + parseInt(digit, 16))).join('');
for (const file of hosts) {
  mkdirSync(join(file, '..'), {recursive: true});
  writeFileSync(file, `${JSON.stringify({name: HOST, description: '桌面宠物', path: program, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`]})}\n`);
}
console.log(`✓ 桌面宠物已登记（扩展 ${id}）。在扩展的工具栏弹窗里打开「桌面宠物」。`);
