#!/usr/bin/env node
// A desktop robot without the robot: it shows faces and gestures as text, and has a lamp.
//   node bin/simulator.mjs http://127.0.0.1:8795 --code XXXX-XXXX-XXXX   (or --token xd_…)
//   then type: words to say, /wake /sleep /stop /tap /quit
import readline from 'node:readline';
import {WebSocket} from 'ws';
import {connectDevice, webSocketTransport} from '../src/index.mjs';
const base = process.argv[2];
const arg = n => { const i = process.argv.indexOf(n); return i < 0 ? undefined : process.argv[i + 1]; };
export const manifest = {
  schema: 'xiaoan-device/1', id: arg('--id') ?? 'robot-simulator', name: '模拟机器人', description: '电脑上的模拟机器人，没有硬件',
  modules: {
    audio: {up: {codecs: ['pcm16']}, down: {codecs: ['pcm16'], rate: 16000}, aec: false, wake: 'device'},
    state: {captions: true}, express: {faces: ['happy', 'sleepy', 'curious'], gestures: ['nod', 'shake', 'look_user']},
    sensors: {events: ['tap']}, confirm: {},
    tools: {items: [{name: 'lamp_set', description: '打开或关闭台灯', risk: 'write', inputSchema: {type: 'object', properties: {on: {type: 'boolean', description: 'true 打开，false 关闭'}}, required: ['on']}}]},
  },
};
let token = arg('--token');
if (!token) {
  const r = await fetch(`${base}/pair`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({code: arg('--code'), manifest})});
  const body = await r.json();
  if (!r.ok) { console.error('配对失败：', body.message ?? body.problems ?? body.error); process.exit(1); }
  token = body.token;
  console.log('已配对');
}
const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/device`, ['xiaoan-device.v1'], {headers: {Authorization: `Bearer ${token}`}});
await new Promise((ok, no) => { ws.once('open', ok); ws.once('error', no); });
const rl = readline.createInterface({input: process.stdin, output: process.stdout});
let sound = 0, answer;
const d = await connectDevice({
  manifest, transport: webSocketTransport(ws),
  onState: s => console.log(`（${s}）`), onCaption: c => console.log(`${c.role === 'user' ? '你' : 'AmphionLive'}：${c.text}`),
  onAudio: b => { sound += b.length; }, onClear: () => console.log('［停播］'), onExpress: e => console.log(`［${e.kind} ${e.name} ${e.intensity}］`),
  onConfirm: q => new Promise(r => { console.log(`要确认：${q.title} ${q.detail ?? ''}（y/n）`); answer = v => { answer = undefined; r(v === 'y'); }; }),
  tools: {lamp_set: ({on}) => { console.log(`［台灯${on ? '亮' : '灭'}］`); return `台灯已${on ? '打开' : '关闭'}`; }},
});
console.log('接入成功，模块：', Object.keys(d.agreed.modules).join(' '));
rl.on('line', async line => {
  try {
    if (answer) return answer(line.trim());
    if (line === '/wake') await d.wake(); else if (line === '/sleep') await d.sleep(); else if (line === '/stop') await d.stop();
    else if (line === '/tap') d.sensor('tap', 1); else if (line === '/quit') { console.log(`收到声音 ${Math.round(sound / 32000 * 10) / 10} 秒`); d.close(); process.exit(0); }
    else if (line.trim()) await d.say(line);
  } catch (e) { console.log('！', e.message); }
});
