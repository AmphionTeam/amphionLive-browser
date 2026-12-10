// The least a device is: a manifest, a connection, and what it does with the state.
//   node minimal-device.mjs ws://127.0.0.1:8795/device <token>
import {WebSocket} from 'ws';
import {connectDevice, webSocketTransport} from '../src/index.mjs';

const [url, token] = process.argv.slice(2);
const ws = new WebSocket(url, ['xiaoan-device.v1'], {headers: {Authorization: `Bearer ${token}`}});
await new Promise((ok, no) => { ws.once('open', ok); ws.once('error', no); });
const device = await connectDevice({
  manifest: {schema: 'xiaoan-device/1', id: 'my-first-device', name: '我的设备', modules: {state: {captions: true}, tools: {items: [
    {name: 'lamp_set', description: '打开或关闭台灯', risk: 'write', inputSchema: {type: 'object', properties: {on: {type: 'boolean'}}, required: ['on']}}]}, confirm: {}}},
  transport: webSocketTransport(ws),
  onState: state => console.log('状态', state),
  onCaption: c => console.log(c.role, c.text),
  onConfirm: async q => { console.log('要确认：', q.title); return true; },
  tools: {lamp_set: ({on}) => `台灯已${on ? '打开' : '关闭'}`},
});
console.log('接入成功', Object.keys(device.agreed.modules));
await device.wake();
await device.say(process.argv[4] ?? '你好');
