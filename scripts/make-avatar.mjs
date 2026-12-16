#!/usr/bin/env node
// Makes an AmphionLive avatar file (xiaoan-avatar/1) from a folder of pictures:
//   node scripts/make-avatar.mjs <folder> [out.json]
// The folder: off.png (required), listening.webp, speaking.gif … named after the states, and for quiet
// times sleep@60.gif (an action called sleep after 60 seconds). avatar.json there may give id, name,
// author, license, size. Pictures have to be your own or licensed to you.
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {basename, extname, join} from 'node:path';

const [folder, out] = process.argv.slice(2);
if (!folder) { console.error('用法：node scripts/make-avatar.mjs <图片文件夹> [输出.json]'); process.exit(1); }
const STATES = ['off', 'starting', 'listening', 'standby', 'thinking', 'working', 'speaking', 'confirm', 'error'];
const TYPES = {'.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp', '.gif': 'gif', '.svg': 'svg+xml'};
const about = existsSync(join(folder, 'avatar.json')) ? JSON.parse(readFileSync(join(folder, 'avatar.json'), 'utf8')) : {};
const pack = {schema: 'xiaoan-avatar/1', id: about.id ?? basename(folder).toLowerCase().replace(/[^a-z0-9-]+/g, '-'), name: about.name ?? basename(folder), ...about, states: {}, actions: []};
for (const file of readdirSync(folder).sort()) {
  const type = TYPES[extname(file).toLowerCase()];
  if (!type) continue;
  const name = basename(file, extname(file));
  const image = `data:image/${type};base64,${readFileSync(join(folder, file)).toString('base64')}`;
  const action = /^([^@]+)@(\d+)$/.exec(name);
  if (STATES.includes(name)) pack.states[name] = image;
  else if (action) pack.actions.push({name: action[1], image, afterSeconds: Number(action[2])});
  else console.error(`跳过 ${file}：不是状态名，也不是 动作@秒数`);
}
if (!pack.states.off) { console.error('缺少 off 图片'); process.exit(1); }
if (!pack.actions.length) delete pack.actions;
const text = JSON.stringify(pack);
if (text.length > 3 * 1024 * 1024) { console.error(`太大：${(text.length / 1048576).toFixed(1)} MB，最多 3 MB`); process.exit(1); }
const target = out ?? `${pack.id}.avatar.json`;
writeFileSync(target, text);
console.log(`${target}  ${Math.round(text.length / 1024)} KB  状态 ${Object.keys(pack.states).join(' ')}${pack.actions ? `  动作 ${pack.actions.map(a => a.name).join(' ')}` : ''}`);
