/** No model, no network: answers what it is told, so devices and the conformance checks can be tried anywhere. */
import {Brain} from './base.mjs';

const wait = ms => new Promise(r => setTimeout(r, ms));
const tone = ms => { const n = 48 * ms, b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(6000 * Math.sin((i * 440 * 2 * Math.PI) / 48000)), i * 2); return b; };

export class ScriptBrain extends Brain {
  heard = 0;
  async start(session) { this.session = session; this.run = {}; this.emit('state', 'listening'); }
  stop() { this.run = undefined; }
  cancel() { this.run = undefined; }
  audioIn(data) { this.heard += data.length; }
  async text(words) {
    const run = (this.run = {});
    this.emit('caption', {role: 'user', text: words});
    this.emit('state', 'thinking');
    const tool = /^call (\w+)(?: (.*))?$/.exec(words);
    if (tool) {
      this.emit('state', 'working');
      const result = await new Promise(done => this.emit('tool', {name: tool[1], args: tool[2] ? JSON.parse(tool[2]) : {}, done}));
      words = result.content?.[0]?.text ?? '';
    }
    if (this.run !== run) return;
    this.emit('express', {kind: 'face', name: 'happy'});
    this.emit('express', {kind: 'gesture', name: 'nod'});
    this.emit('state', 'speaking');
    this.emit('caption', {role: 'assistant', text: `收到：${words}`});
    for (let i = 0; i < 5 && this.run === run; i++) { this.emit('audio', tone(80)); await wait(40); }
    if (this.run !== run) return;
    this.emit('state', 'listening');
  }
}
