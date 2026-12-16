/**
 * The AmphionLive realtime voice, as it is: a ticket, one WebSocket, nothing changed in the gateway.
 * The device's own tools go along as the call's `session_tools`, so the model calls them itself.
 * Work on a computer or a web page is not here yet: `delegate` is answered by `executor`, when given.
 */
import {WebSocket} from 'ws';
import {Brain} from './base.mjs';

export class AmphionLiveBrain extends Brain {
  #ws;
  #silence;
  #lastAudio = 0;
  #user = '';
  #draining;
  #playUntil = 0;
  /** ticket() → {gateway, ticket}; executor(words) → text, optional. */
  constructor({ticket, executor, notes = [], voice = 'serena'}) {
    super();
    Object.assign(this, {ticket, executor, notes, voice});
  }
  async start(session) {
    const {gateway, ticket} = await this.ticket();
    const ws = new WebSocket(`${gateway.replace(/^http/, 'ws')}/v1/realtime?ticket=${encodeURIComponent(ticket)}`, ['livecode.pcm.v1']);
    this.#ws = ws;
    const tools = session.tools.map(t => ({name: t.name, description: t.description, parameters: t.inputSchema}));
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('实时语音没有响应')), 30_000);
      ws.on('open', () => ws.send(JSON.stringify({type: 'session.start', mode: 'delegation', voice: this.voice, ...(this.notes.length ? {memories: this.notes} : {}), ...(tools.length ? {session_tools: tools} : {})})));
      ws.on('message', (data, binary) => {
        if (binary) return this.#audio(Buffer.from(data));
        const event = JSON.parse(data.toString());
        if (event.type === 'session.ready') { clearTimeout(timer); resolve(); }
        else if (event.type === 'error') { clearTimeout(timer); reject(new Error(event.code === 'busy' ? '实时语音现在太忙' : '实时语音暂时不可用')); this.emit('end'); }
        else void this.#event(event);
      });
      ws.on('error', () => { clearTimeout(timer); reject(new Error('连不上实时语音')); });
      ws.on('close', () => { clearInterval(this.#silence); if (this.#ws === ws) { this.#ws = undefined; this.emit('end'); } });
    });
    // The sound is the model's clock: silence when the device sends none.
    this.#silence = setInterval(() => { if (Date.now() - this.#lastAudio > 160) this.#up(Buffer.alloc(2560)); }, 80);
    this.emit('state', 'listening');
  }
  #up(data) { if (this.#ws?.readyState === 1) this.#ws.send(data); }
  audioIn(data) { this.#lastAudio = Date.now(); this.#up(data); }
  text(words) { if (this.#ws?.readyState === 1) this.#ws.send(JSON.stringify({type: 'input.text', role: 'user', text: words})); }
  #audio(data) {
    this.#playUntil = Math.max(this.#playUntil, Date.now()) + data.length / 96;
    this.emit('audio', data);
  }
  async #event(e) {
    switch (e.type) {
      case 'user.text':
        this.#user += e.delta ?? '';
        if (e.final) { this.emit('caption', {role: 'user', text: e.text ?? this.#user}); this.#user = ''; }
        return;
      case 'reply.started': clearTimeout(this.#draining); this.emit('state', 'speaking'); return;
      case 'reply.done':
        this.emit('caption', {role: 'assistant', text: e.text ?? ''});
        this.#draining = setTimeout(() => this.emit('state', 'listening'), Math.max(0, this.#playUntil - Date.now()));
        return;
      case 'yield': this.#playUntil = 0; this.emit('interrupt'); this.emit('state', 'listening'); return;
      case 'tool_call': {
        if (e.name === 'memory') return; // the gateway's
        if (e.name === 'delegate') {
          const words = String(e.arguments?.text ?? '');
          if (!this.executor) return this.#report('result failed');
          this.emit('state', 'working');
          return this.#report(await this.executor(words).then(t => `result done\n${t}`, () => 'result failed'));
        }
        this.emit('state', 'working');
        const result = await new Promise(done => this.emit('tool', {name: e.name, args: e.arguments ?? {}, done}));
        this.emit('toolDone', {name: e.name, args: e.arguments, result});
        return this.#report(result.isError ? `result failed\n${result.content?.[0]?.text ?? ''}` : `result done\n${result.content?.map(c => c.text).join('\n') || '好了'}`);
      }
    }
  }
  #report(text) { if (this.#ws?.readyState === 1) this.#ws.send(JSON.stringify({type: 'input.text', role: 'tool', text})); }
  stop() {
    clearInterval(this.#silence);
    clearTimeout(this.#draining);
    const ws = this.#ws;
    this.#ws = undefined;
    if (ws?.readyState === 1) ws.send(JSON.stringify({type: 'session.end'}));
    ws?.close();
  }
}

/** A ticket source from an AmphionLive connection link (https://host/xiaoan#code). */
export const ticketFromLink = link => async () => {
  const [base, code] = link.split('#');
  const response = await fetch(`${base}/voice-ticket`, {method: 'POST', headers: {Authorization: `Bearer ${code}`}});
  if (!response.ok) throw new Error(response.status === 503 ? '语音席位已满' : '拿不到语音凭证');
  return response.json();
};
