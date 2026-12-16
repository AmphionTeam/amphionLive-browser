// The page goes into one HTML file; the program is built for both kinds of Mac and signed ad hoc
// (Apple silicon runs nothing unsigned). Needs the Swift toolchain (Xcode or its command line tools).
import {build} from 'esbuild';
import {execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const here = path => fileURLToPath(new URL(path, import.meta.url));
rmSync(here('./dist'), {recursive: true, force: true});
mkdirSync(here('./dist'), {recursive: true});

const {version} = JSON.parse(readFileSync(here('./package.json'), 'utf8'));
const js = await build({entryPoints: [here('./src/main.ts')], bundle: true, minify: true, format: 'iife', target: 'safari15', write: false, legalComments: 'none', define: {__PET_VERSION__: JSON.stringify(version)}});
// Nothing is fetched: pictures of a pack come as data URLs.
writeFileSync(here('./dist/pet.html'), `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><title>AmphionLive</title></head><body><script>${js.outputFiles[0].text.replaceAll('</script', '<\\/script')}</script></body></html>`);

if (process.platform !== 'darwin') console.log('built pet.html (the program needs macOS)');
else {
  for (const arch of ['arm64', 'x86_64'])
    execFileSync('xcrun', ['swiftc', '-O', '-target', `${arch}-apple-macos12.0`, '-o', here(`./dist/pet-${arch}`), here('./native/main.swift')], {stdio: 'inherit'});
  execFileSync('lipo', ['-create', '-output', here('./dist/xiaoan-pet'), here('./dist/pet-arm64'), here('./dist/pet-x86_64')]);
  for (const arch of ['arm64', 'x86_64']) rmSync(here(`./dist/pet-${arch}`));
  execFileSync('strip', ['-x', here('./dist/xiaoan-pet')]);
  execFileSync('codesign', ['--force', '--sign', '-', '--identifier', 'com.amphionlive.littlea.pet', here('./dist/xiaoan-pet')], {stdio: 'pipe'});
  console.log('built dist/xiaoan-pet');
}
