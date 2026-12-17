// The cloud recognizer (4Hz) and the cloud voice (Amphion TTS), against fake services.
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {ImplEnv, RecognizerEvent} from '@littlea/kit';

const mic = vi.hoisted(() => ({onFrame: undefined as ((frame: ArrayBuffer) => void) | undefined, closed: 0, deny: false}));
const played = vi.hoisted(() => ({chunks: [] as number[], stops: 0}));

vi.mock('../packages/kit/src/audio/pcm.ts', async original => {
  const real = await original<typeof import('../packages/kit/src/audio/pcm.ts')>();
  return {
    ...real,
    openMicrophone: async (options: {onFrame(frame: ArrayBuffer): void}) => {
      if (mic.deny) throw new real.MicrophoneError('mic-denied', '麦克风没有授权');
      mic.onFrame = options.onFrame;
      return {close: () => mic.closed++};
    },
    PcmPlayer: class {
      enqueue(pcm: Uint8Array) { played.chunks.push(pcm.byteLength); }
      drained() { return Promise.resolve(); }
      stop() { played.stops++; }
    },
  };
});

const {downsampler, ndjsonLines} = await import('../packages/kit/src/audio/pcm.ts');
const {fourHzRecognizer} = await import('../packages/kit/src/impl/asr-fourhz/index.ts');
const {amphionSpeaker} = await import('../packages/kit/src/impl/speak-amphion/index.ts');
const {speakNumbers, integerOf} = await import('../packages/kit/src/impl/speak-amphion/numbers.ts');

class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket | undefined;
  readyState = 1;
  binaryType = '';
  sent: (string | ArrayBuffer)[] = [];
  onmessage: ((m: {data: unknown}) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) { FakeSocket.last = this; }
  send(data: string | ArrayBuffer) { this.sent.push(data); }
  close() { this.readyState = 3; this.onclose?.(); }
  serve(event: object) { this.onmessage?.({data: JSON.stringify(event)}); }
  addEventListener(type: string, listener: (m: {data: unknown}) => void) {
    if (type === 'message') this.onmessage = listener;
  }
}
vi.stubGlobal('WebSocket', FakeSocket);

function env(fetch: ImplEnv['fetch']): ImplEnv {
  const store = new Map<string, string>();
  return {
    fetch,
    WebSocket: FakeSocket as unknown as typeof WebSocket,
    storage: {get: async k => store.get(k), set: async (k, v) => { if (v === undefined) store.delete(k); else store.set(k, v); }},
    log: () => undefined,
  };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

afterEach(() => {
  mic.onFrame = undefined;
  mic.deny = false;
  played.chunks = [];
  played.stops = 0;
});

describe('audio helpers', () => {
  it('turns 48 kHz float audio into 16 kHz PCM16 without losing samples across calls', () => {
    const down = downsampler(48000, 16000);
    const a = down(new Float32Array(1000).fill(0.5));
    const b = down(new Float32Array(1000).fill(-1));
    expect(a.length + b.length).toBe(666); // 2000 / 3, the remainder kept for the next call
    expect(a[0]).toBe(Math.round(0.5 * 0x7fff));
    expect(b[b.length - 1]).toBe(-0x8000);
  });

  it('parses NDJSON whatever the network chunking', async () => {
    const parts = ['{"a":1}\n{"b"', ':2}\n\n{"c":', '3}'];
    const body = new ReadableStream<Uint8Array>({start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close(); }});
    const lines: unknown[] = [];
    for await (const line of ndjsonLines(body)) lines.push(line);
    expect(lines).toEqual([{a: 1}, {b: 2}, {c: 3}]);
  });
});

describe('4Hz recognizer', () => {
  function tokenFetch(status = 200) {
    return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(status === 200 ? {code: 'success', token: 'tok-1'} : {error_code: 'unauthorized'}), {status}));
  }

  it('trades the key for a one-time token, then streams the microphone after Begin', async () => {
    const fetch = tokenFetch();
    const recognizer = fourHzRecognizer.create({apiKey: 'sk-test', keyterms: '小安'}, env(fetch as unknown as typeof globalThis.fetch));
    const starting = recognizer.start();
    await flush();
    const socket = FakeSocket.last!;
    expect(fetch.mock.calls[0]![0]).toBe('https://api.fourhz.cn/v1/token?expires_in_seconds=60');
    expect((fetch.mock.calls[0]![1]!.headers as Record<string, string>).Authorization).toBe('sk-test');
    const url = new URL(socket.url);
    expect(url.protocol).toBe('wss:');
    expect(url.searchParams.get('token')).toBe('tok-1');
    expect(url.searchParams.get('language_code')).toBe('zh');
    expect(url.searchParams.get('keyterms_prompt')).toBe('小安');
    expect(url.searchParams.has('apiKey')).toBe(false);

    mic.onFrame!(new ArrayBuffer(3200)); // heard before Begin: sent at once, the service buffers it
    expect(socket.sent[0]).toBeInstanceOf(ArrayBuffer);
    socket.serve({type: 'Begin', id: 's1'});
    await starting;
    expect(JSON.parse(socket.sent[1] as string)).toEqual({type: 'UpdateConfiguration', reject_background_speech: true});
    mic.onFrame!(new ArrayBuffer(3200));
    expect(socket.sent).toHaveLength(3);
    recognizer.stop();
    expect(mic.closed).toBeGreaterThan(0);
  });

  it('reports each utterance once as started, its snapshots as partial, and the end as final', async () => {
    const recognizer = fourHzRecognizer.create({apiKey: 'sk-test'}, env(tokenFetch() as unknown as typeof globalThis.fetch));
    const events: RecognizerEvent[] = [];
    recognizer.on(e => events.push(e));
    const starting = recognizer.start();
    await flush();
    const socket = FakeSocket.last!;
    socket.serve({type: 'Begin'});
    await starting;
    socket.serve({type: 'Turn', turn_order: 0, transcript: '你', end_of_turn: false});
    socket.serve({type: 'Turn', turn_order: 0, transcript: '你好', end_of_turn: false});
    socket.serve({type: 'Turn', turn_order: 0, transcript: '你好。', end_of_turn: true});
    recognizer.setMuted(true);
    socket.serve({type: 'Turn', turn_order: 1, transcript: '不该听到', end_of_turn: true});
    expect(events).toEqual([
      {type: 'speech.start'},
      {type: 'partial', text: '你'},
      {type: 'partial', text: '你好'},
      {type: 'final', text: '你好。'},
    ]);
    recognizer.stop();
  });

  it('fails at once on a wrong key, before opening the microphone', async () => {
    const recognizer = fourHzRecognizer.create({apiKey: 'sk-bad'}, env(tokenFetch(401) as unknown as typeof globalThis.fetch));
    const events: RecognizerEvent[] = [];
    recognizer.on(e => events.push(e));
    await expect(recognizer.start()).rejects.toThrow('API Key');
    expect(events[0]).toMatchObject({type: 'error', code: 'auth', fatal: true});
    expect(mic.onFrame).toBeUndefined();
  });

  it('reports a denied microphone as such', async () => {
    mic.deny = true;
    const recognizer = fourHzRecognizer.create({apiKey: 'sk-test'}, env(tokenFetch() as unknown as typeof globalThis.fetch));
    await expect(recognizer.start()).rejects.toThrow('麦克风');
  });

  it('refuses to start without a key or a token endpoint', () => {
    expect(() => fourHzRecognizer.create({}, env(tokenFetch() as unknown as typeof globalThis.fetch))).toThrow('API Key');
  });

  it('asks a website\'s token endpoint instead of sending a key', async () => {
    const fetch = tokenFetch();
    const recognizer = fourHzRecognizer.create({tokenUrl: '/voice/asr-token'}, env(fetch as unknown as typeof globalThis.fetch));
    const starting = recognizer.start();
    await flush();
    expect(fetch.mock.calls[0]![0]).toBe('/voice/asr-token');
    FakeSocket.last!.serve({type: 'Begin'});
    await starting;
    recognizer.stop();
  });
});

describe('Amphion speaker', () => {
  const pcm = (bytes: number) => Buffer.from(new Uint8Array(bytes)).toString('base64');
  function ttsFetch(lines: object[]) {
    return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(lines.map(l => JSON.stringify(l)).join('\n') + '\n', {status: 200, headers: {'Content-Type': 'application/x-ndjson'}}));
  }

  it('asks for streamed PCM and plays each chunk as it arrives', async () => {
    const fetch = ttsFetch([
      {type: 'metadata', sample_rate: 24000},
      {type: 'audio', sequence: 0, pcm: pcm(480)},
      {type: 'audio', sequence: 1, pcm: pcm(960)},
      {type: 'done', samples: 720},
    ]);
    const speaker = amphionSpeaker.create({voice: 'preset_ts-010-cn-neutral-000001', baseUrl: 'https://tts.example/'}, env(fetch as unknown as typeof globalThis.fetch));
    await speaker.speak('你好，我是 AmphionLive。', new AbortController().signal);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://tts.example/tts-api/v1/audio/speech');
    expect(JSON.parse(init!.body as string)).toMatchObject({input: '你好，我是 AmphionLive。', voice: 'preset_ts-010-cn-neutral-000001', stream: true, response_format: 'pcm', language: 'Chinese'});
    expect(played.chunks).toEqual([480, 960]);
  });

  it('reports a failure in the middle of a sentence', async () => {
    const fetch = ttsFetch([{type: 'metadata'}, {type: 'error', detail: 'Streaming synthesis failed'}]);
    const speaker = amphionSpeaker.create({}, env(fetch as unknown as typeof globalThis.fetch));
    await expect(speaker.speak('你好', new AbortController().signal)).rejects.toThrow('语音合成中断');
  });

  it('stops quietly when aborted', async () => {
    const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    const speaker = amphionSpeaker.create({}, env(fetch as unknown as typeof globalThis.fetch));
    const controller = new AbortController();
    const speaking = speaker.speak('很长的一句话', controller.signal);
    controller.abort();
    await expect(speaking).resolves.toBeUndefined();
    expect(played.stops).toBe(1);
  });
});

describe('numbers for the Amphion voice', () => {
  it('says integers as values', () => {
    const cases: [string, string][] = [
      ['0', '零'], ['7', '七'], ['10', '十'], ['15', '十五'], ['20', '二十'], ['105', '一百零五'], ['200', '两百'],
      ['1010', '一千零一十'], ['2360', '两千三百六十'], ['10000', '一万'], ['20001', '两万零一'], ['100005', '十万零五'],
      ['120000', '十二万'], ['1002003', '一百万两千零三'], ['300000000', '三亿'],
    ];
    for (const [n, said] of cases) expect(integerOf(n), n).toBe(said);
  });

  it('rewrites numbers in a sentence by what they are', () => {
    expect(speakNumbers('金额2360元，已提交。')).toBe('金额两千三百六十元，已提交。');
    expect(speakNumbers('共 3 项，合计 2,360.50 元')).toBe('共 三 项，合计 两千三百六十点五零 元');
    expect(speakNumbers('2026年11月25日 14:30 开会')).toBe('二零二六年十一月二十五日 十四点三十分 开会');
    expect(speakNumbers('完成率 12.5%')).toBe('完成率 百分之十二点五');
    expect(speakNumbers('电话 13800138000')).toBe('电话 一三八零零一三八零零零');
    expect(speakNumbers('没有数字')).toBe('没有数字');
  });
});

describe('4Hz hotword corrections', () => {
  const tokenFetch = () => vi.fn(async () => new Response(JSON.stringify({token: 'tok'}), {status: 200}));
  async function started(keyterms?: string) {
    const recognizer = fourHzRecognizer.create({apiKey: 'sk-test', ...(keyterms ? {keyterms} : {})}, env(tokenFetch() as unknown as typeof globalThis.fetch));
    const events: RecognizerEvent[] = [];
    recognizer.on(e => events.push(e));
    const starting = recognizer.start();
    await flush();
    const socket = FakeSocket.last!;
    socket.serve({type: 'Begin'});
    await starting;
    return {recognizer, events, socket};
  }
  const correction = (segment_index: number, text: string) => ({type: 'FourHzPostprocessing', event: 'postprocess.delta', phase: 'segment', segment_index, text, guardrail_status: 'accepted'});

  it('uses the corrected text whether it comes before or after the utterance ends', async () => {
    const {recognizer, events, socket} = await started('安菲翁');
    socket.serve(correction(0, '安菲翁是做什么的？'));
    socket.serve({type: 'Turn', turn_order: 0, transcript: '安非翁是做什么的？', end_of_turn: true});
    socket.serve({type: 'Turn', turn_order: 1, transcript: '小按你好', end_of_turn: true});
    expect(events.filter(e => e.type === 'final')).toEqual([{type: 'final', text: '安菲翁是做什么的？'}]);
    socket.serve(correction(1, 'AmphionLive 你好'));
    expect(events.filter(e => e.type === 'final')).toEqual([{type: 'final', text: '安菲翁是做什么的？'}, {type: 'final', text: 'AmphionLive 你好'}]);
    recognizer.stop();
  });

  it('falls back to the raw text when no correction comes', async () => {
    const {recognizer, events, socket} = await started('安菲翁');
    vi.useFakeTimers();
    try {
      socket.serve({type: 'Turn', turn_order: 0, transcript: '你好', end_of_turn: true});
      expect(events.some(e => e.type === 'final')).toBe(false);
      vi.advanceTimersByTime(700);
      expect(events.filter(e => e.type === 'final')).toEqual([{type: 'final', text: '你好'}]);
      recognizer.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not wait without hotwords', async () => {
    const {recognizer, events, socket} = await started();
    socket.serve({type: 'Turn', turn_order: 0, transcript: '你好', end_of_turn: true});
    expect(events.filter(e => e.type === 'final')).toEqual([{type: 'final', text: '你好'}]);
    recognizer.stop();
  });
});

describe('AmphionLive realtime voice', async () => {
  const {COMPUTER_NOTE, PAGE_NOTES, realtimeRecognizer, realtimeUnderstander, realtimeSpeaker} = await import('../packages/kit/src/impl/realtime-livecode/index.ts');
  const {createCatalog, choiceProblems} = await import('@littlea/kit');
  const turn = (text: string) => ({text, history: [], taskRunning: false, executorAvailable: false});

  async function connected(ticketStatus = 200) {
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(ticketStatus === 200 ? {ticket: 'tk-1'} : {}), {status: ticketStatus}));
    const e = env(fetch as unknown as typeof globalThis.fetch);
    const config = {apiKey: 'lck_test', voice: 'vivian', gateway: 'https://gateway.example'};
    const recognizer = realtimeRecognizer.create(config, e);
    const understander = realtimeUnderstander.create(config, e);
    const speaker = realtimeSpeaker.create(config, e);
    const events: RecognizerEvent[] = [];
    recognizer.on(ev => events.push(ev));
    const starting = recognizer.start();
    await flush();
    const socket = FakeSocket.last!;
    (socket as unknown as {onopen(): void}).onopen();
    socket.serve({type: 'session.ready', input_sample_rate: 16000, output_sample_rate: 48000, frame_ms: 80});
    await starting;
    return {fetch, recognizer, understander, speaker, events, socket};
  }

  it('trades the key for a ticket and starts a qa session with the chosen voice', async () => {
    const {fetch, socket, recognizer} = await connected();
    expect(fetch.mock.calls[0]![0]).toBe('https://gateway.example/auth/ws-ticket');
    expect((fetch.mock.calls[0]![1]!.headers as Record<string, string>).Authorization).toBe('Bearer lck_test');
    expect(socket.url).toBe('wss://gateway.example/v1/realtime?ticket=tk-1');
    expect(JSON.parse(socket.sent[0] as string)).toEqual({type: 'session.start', mode: 'qa', voice: 'vivian'});
    recognizer.stop();
  });

  it('takes the ticket of the service with the access code, and says when it has no full duplex', async () => {
    const open = (status: number, body: object) => {
      const fetch = vi.fn(async () => new Response(JSON.stringify(body), {status}));
      const recognizer = realtimeRecognizer.create({ticketUrl: `https://x.example/xiaoan/voice-ticket?${status}`, accessCode: 'code'}, env(fetch as unknown as typeof globalThis.fetch));
      return {fetch, recognizer, starting: recognizer.start()};
    };
    const ok = open(200, {ticket: 'lct 1', gateway: 'https://gw.example/'});
    await flush();
    expect((ok.fetch.mock.calls[0] as unknown as [string, RequestInit])[1]!.headers).toEqual({Authorization: 'Bearer code'});
    expect(FakeSocket.last!.url).toBe('wss://gw.example/v1/realtime?ticket=lct%201');
    ok.recognizer.stop();
    ok.starting.catch(() => undefined);
    // A service passing the call on itself names a path of its own.
    const relayed = open(200, {ticket: 'lct 2', gateway: '/xiaoan/voice'});
    await flush();
    expect(FakeSocket.last!.url).toBe('wss://x.example/xiaoan/voice/v1/realtime?ticket=lct%202');
    relayed.recognizer.stop();
    relayed.starting.catch(() => undefined);
    await expect(open(503, {}).starting).rejects.toMatchObject({code: 'unavailable'});
    // Not set up there at all: said so, and who can change it.
    await expect(open(503, {error: 'full-duplex voice is not configured'}).starting).rejects.toMatchObject({code: 'other', message: expect.stringContaining('管理员')});
    await expect(open(503, {error: 'every full-duplex seat is taken'}).starting).rejects.toMatchObject({code: 'unavailable', message: expect.stringContaining('已满')});
    await expect(open(401, {}).starting).rejects.toMatchObject({code: 'auth', message: '连接码无效，请向管理员要新的'});
  });

  it('reaches a model service of its own as it is (modelUrl): no key, no ticket, the same session.start', async () => {
    const fetch = vi.fn();
    const config = {modelUrl: 'ws://10.0.0.5:8765/', voice: 'ryan'};
    const {fieldMissing} = await import('../packages/kit/src/types.ts');
    expect(realtimeRecognizer.meta.fields.filter(f => fieldMissing(f, config))).toEqual([]);
    expect(realtimeRecognizer.meta.fields.filter(f => fieldMissing(f, {})).map(f => f.key)).toContain('apiKey');
    const recognizer = realtimeRecognizer.create(config, env(fetch as unknown as typeof globalThis.fetch));
    const starting = recognizer.start();
    await flush();
    const socket = FakeSocket.last!;
    expect(socket.url).toBe('ws://10.0.0.5:8765');
    expect(fetch).not.toHaveBeenCalled();
    (socket as unknown as {onopen(): void}).onopen();
    expect(JSON.parse(socket.sent[0] as string)).toEqual({type: 'session.start', mode: 'qa', voice: 'ryan'});
    socket.serve({type: 'session.ready', input_sample_rate: 16000, output_sample_rate: 48000, frame_ms: 80});
    await starting;
    expect(realtimeRecognizer.meta.dataFlow(config)).toContain('自建的模型服务（10.0.0.5:8765）');
    recognizer.stop();
    expect(() => realtimeRecognizer.create({modelUrl: 'http://10.0.0.5:8765'}, env(fetch as unknown as typeof globalThis.fetch))).toThrow('ws://');
  });

  it('falls back to the key on the socket when the gateway has no tickets', async () => {
    const {socket, recognizer} = await connected(404);
    expect(socket.url).toBe('wss://gateway.example/v1/realtime?access_token=lck_test');
    recognizer.stop();
  });

  it('keeps the microphone flowing, with silence while muted', async () => {
    const {socket, recognizer} = await connected();
    const frame = new Int16Array([1000, -1000]).buffer;
    mic.onFrame!(frame);
    recognizer.setMuted(true);
    mic.onFrame!(frame);
    const [heard, silent] = socket.sent.slice(1) as ArrayBuffer[];
    expect(new Int16Array(heard!)[0]).toBe(1000);
    expect(new Int16Array(silent!)).toEqual(new Int16Array(2));
    recognizer.stop();
  });

  it('turns captions into what was heard and the model\'s reply into the answer', async () => {
    const {socket, recognizer, understander, events} = await connected();
    socket.serve({type: 'user.text', delta: '安菲翁', final: false});
    socket.serve({type: 'user.text', delta: '是做什么的？', final: true});
    expect(events).toEqual([{type: 'speech.start'}, {type: 'partial', text: '安菲翁'}, {type: 'final', text: '安菲翁是做什么的？'}]);
    const deciding = understander.decide(turn('安菲翁是做什么的？'), new AbortController().signal);
    socket.serve({type: 'reply.started', frame: 1});
    socket.serve({type: 'reply.text', frame: 1, delta: '做实时语音'});
    socket.serve({type: 'reply.text', frame: 1, delta: '和语音合成。'});
    socket.serve({type: 'reply.done', frame: 1, reason: 'eos'});
    const decision = await deciding;
    expect(decision.kind).toBe('reply');
    let text = '';
    for await (const chunk of (decision as {chunks: AsyncIterable<string>}).chunks) text += chunk;
    expect(text).toBe('做实时语音和语音合成。');
    // Heard words are not sent again as text.
    expect(socket.sent.filter(s => typeof s === 'string' && s.includes('input.text'))).toHaveLength(0);
    recognizer.stop();
  });

  it('gives typed words to the model, and drops its audio on a barge-in', async () => {
    const {socket, recognizer, understander} = await connected();
    void understander.decide(turn('你好'), new AbortController().signal);
    expect(JSON.parse(socket.sent.at(-1) as string)).toEqual({type: 'input.text', role: 'user', text: '你好'});
    socket.serve({type: 'reply.started', frame: 2});
    socket.onmessage?.({data: new Int16Array(4).buffer});
    expect(played.chunks).toEqual([8]);
    socket.serve({type: 'yield', frame: 3});
    socket.onmessage?.({data: new Int16Array(4).buffer});
    expect(played.chunks).toEqual([8]);
    expect(played.stops).toBeGreaterThan(0);
    recognizer.stop();
  });

  it('tells the model that DSH on this computer can do the computer\'s work too, when that is the executor', async () => {
    const e = env(vi.fn(async () => new Response(JSON.stringify({ticket: 'tk'}))) as unknown as typeof globalThis.fetch);
    const config = {apiKey: 'lck_computer', computer: '1'};
    const recognizer = realtimeRecognizer.create(config, e);
    const understander = realtimeUnderstander.create(config, e);
    understander.delegation!.enable();
    const starting = recognizer.start();
    await flush();
    const socket = FakeSocket.last!;
    (socket as unknown as {onopen(): void}).onopen();
    expect(JSON.parse(socket.sent[0] as string)).toEqual({type: 'session.start', mode: 'delegation', voice: 'serena', memories: [...PAGE_NOTES, COMPUTER_NOTE]});
    socket.serve({type: 'session.ready'});
    await starting;
    recognizer.stop();
  });

  it('hands the model\'s delegate calls over once, reports back as the tool role, and stays quiet while hushed', async () => {
    const e = env(vi.fn(async () => new Response(JSON.stringify({ticket: 'tk'}))) as unknown as typeof globalThis.fetch);
    const config = {apiKey: 'lck_delegate'};
    const recognizer = realtimeRecognizer.create(config, e);
    const understander = realtimeUnderstander.create(config, e);
    const speaker = realtimeSpeaker.create(config, e);
    const calls: string[] = [];
    understander.delegation!.enable();
    understander.delegation!.on((kind, text) => calls.push(`${kind}:${text}`));
    const starting = recognizer.start();
    await flush();
    const socket = FakeSocket.last!;
    (socket as unknown as {onopen(): void}).onopen();
    expect(JSON.parse(socket.sent[0] as string)).toEqual({type: 'session.start', mode: 'delegation', voice: 'serena', memories: PAGE_NOTES});
    socket.serve({type: 'session.ready'});
    await starting;
    const call = {type: 'tool_call', frame: 1, name: 'delegate', arguments: {kind: 'task', text: '填好这张表'}};
    socket.serve(call);
    socket.serve(call);
    socket.serve({type: 'tool_call', frame: 2, name: 'memory', arguments: {text: 'x'}});
    expect(calls).toEqual(['task:填好这张表']);
    // What the real model sends (steer contract): a text and no kind; a kind it adds does not count.
    const steer = (args: object) => socket.serve({type: 'tool_call', frame: 3, name: 'delegate', delegate_mode: 'steer', arguments: args});
    steer({text: '金额改成两千四'});
    steer({kind: 'cancel', text: '谢谢，再见'});
    expect(calls.splice(1)).toEqual(['task:金额改成两千四', 'task:谢谢，再见']);
    understander.delegation!.report({kind: 'done', text: '填好了'});
    understander.delegation!.report({kind: 'failed'});
    expect(socket.sent.slice(-2).map(f => JSON.parse(f as string))).toEqual([
      {type: 'input.text', role: 'tool', text: 'result done\n填好了'},
      {type: 'input.text', role: 'tool', text: 'result failed'},
    ]);
    const before = played.chunks.length;
    speaker.hush!(true);
    socket.serve({type: 'reply.started', frame: 3});
    socket.onmessage?.({data: new Int16Array(4).buffer});
    speaker.hush!(false);
    socket.onmessage?.({data: new Int16Array(4).buffer});
    expect(played.chunks.length).toBe(before); // not even the end of it
    socket.serve({type: 'reply.started', frame: 4});
    socket.onmessage?.({data: new Int16Array(4).buffer});
    expect(played.chunks.length).toBe(before + 1);
    recognizer.stop();
  });

  describe('requests about the page', () => {
    async function talking() {
      vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      const e = env(vi.fn(async () => new Response(JSON.stringify({ticket: 'tk'}))) as unknown as typeof globalThis.fetch);
      const config = {apiKey: 'lck_page'};
      const recognizer = realtimeRecognizer.create(config, e);
      const understander = realtimeUnderstander.create(config, e);
      const calls: string[] = [];
      understander.delegation!.enable();
      understander.delegation!.on((kind, text) => calls.push(`${kind}:${text}`));
      const starting = recognizer.start();
      for (let i = 0; i < 20; i++) await Promise.resolve();
      const socket = FakeSocket.last!;
      (socket as unknown as {onopen(): void}).onopen();
      socket.serve({type: 'session.ready'});
      await starting;
      const audio = () => socket.onmessage?.({data: new Int16Array(4).buffer});
      const say = (text: string, reply = '我这边看不到页面') => {
        socket.serve({type: 'user.text', delta: text, final: false});
        socket.serve({type: 'reply.started'});
        audio();
        socket.serve({type: 'reply.text', delta: reply});
        socket.serve({type: 'user.text', delta: '', final: true});
        audio();
      };
      const heard = async (text: string) => {
        const decision = await understander.decide(turn(text), new AbortController().signal);
        let all = '';
        if (decision.kind === 'reply') for await (const chunk of decision.chunks) all += chunk;
        return all;
      };
      const end = () => { recognizer.stop(); vi.useRealTimers(); };
      return {socket, calls, understander, audio, say, heard, end};
    }

    it('hands one over the model answers by itself, and drops that answer', async () => {
      const t = await talking();
      const before = played.chunks.length;
      t.say('你看到了什么');
      const heard = t.heard('你看到了什么');
      expect(played.chunks.length).toBe(before);
      expect(t.calls).toEqual([]);
      vi.advanceTimersByTime(2000);
      expect(t.calls).toEqual(['task:你看到了什么']);
      expect(await heard).toBe('');
      t.audio();
      expect(played.chunks.length).toBe(before); // the rest of the dropped answer
      t.socket.serve({type: 'tool_call', name: 'delegate', delegate_mode: 'steer', arguments: {text: '看看页面'}});
      expect(t.calls.length).toBe(1); // late: already handed over
      t.understander.delegation!.report({kind: 'done', text: '图书馆公告'});
      t.socket.serve({type: 'reply.started'});
      t.audio();
      expect(played.chunks.length).toBe(before + 1); // the result is heard
      t.end();
    });

    it('leaves one the model delegates to it, and plays what it said meanwhile', async () => {
      const t = await talking();
      const before = played.chunks.length;
      t.say('这个页面讲了什么', '我看看');
      t.socket.serve({type: 'tool_call', name: 'delegate', delegate_mode: 'steer', arguments: {text: '这个页面讲了什么？'}});
      expect(played.chunks.length).toBe(before + 2);
      t.socket.serve({type: 'reply.done'});
      expect(await t.heard('这个页面讲了什么')).toBe('我看看');
      vi.advanceTimersByTime(5000);
      expect(t.calls).toEqual(['task:这个页面讲了什么？']);
      t.end();
    });

    it('drops "I cannot see it" though the model delegates after all', async () => {
      const t = await talking();
      const before = played.chunks.length;
      t.say('你看到了什么', '我这边看不到页面内容，得让后台去读。');
      t.socket.serve({type: 'tool_call', name: 'delegate', delegate_mode: 'steer', arguments: {text: '看看页面'}});
      t.socket.serve({type: 'reply.text', delta: '你打开的页面是什么？'});
      t.audio();
      t.socket.serve({type: 'reply.done'});
      expect(await t.heard('你看到了什么')).toBe('');
      expect(played.chunks.length).toBe(before);
      expect(t.calls).toEqual(['task:看看页面']);
      t.understander.delegation!.report({kind: 'done', text: '图书馆公告'});
      t.socket.serve({type: 'reply.started'});
      t.audio();
      expect(played.chunks.length).toBe(before + 1);
      t.end();
    });

    it('gives DSH all of what was said for a task, when the model passes on a piece', async () => {
      const t = await talking();
      t.socket.serve({type: 'tool_call', name: 'delegate', delegate_mode: 'steer', arguments: {text: '帮我填这张报销单，申请人王一鸣'}});
      t.say('费用类型住宿，事由是客户现场交流，填好后提交', '好');
      t.socket.serve({type: 'tool_call', name: 'delegate', delegate_mode: 'steer', arguments: {text: '填好后提交'}});
      t.say('金额改成两千四', '好');
      t.socket.serve({type: 'tool_call', name: 'delegate', delegate_mode: 'steer', arguments: {text: '金额改成2400'}});
      vi.advanceTimersByTime(3000);
      expect(t.calls).toEqual(['task:帮我填这张报销单，申请人王一鸣', 'task:费用类型住宿，事由是客户现场交流，填好后提交', 'task:金额改成2400']);
      t.end();
    });

    it('after waking, does not play or do what was said on standby', async () => {
      const t = await talking();
      t.understander.delegation!.report({kind: 'done', text: '好了。'}); // the link is shared: no task left from before
      const before = played.chunks.length;
      const speaker = realtimeSpeaker.create({apiKey: 'lck_page'}, env(vi.fn() as unknown as typeof globalThis.fetch));
      speaker.hush!(true);
      t.socket.serve({type: 'user.text', delta: '在搜索框里输入上海', final: false});
      t.socket.serve({type: 'user.text', delta: '', final: true});
      t.socket.serve({type: 'user.text', delta: '小安小安', final: false});
      t.socket.serve({type: 'user.text', delta: '', final: true});
      speaker.hush!(false);
      t.socket.serve({type: 'reply.started'});
      t.socket.serve({type: 'reply.text', delta: '正在搜索“上海”。'});
      t.audio();
      t.socket.serve({type: 'tool_call', name: 'delegate', delegate_mode: 'steer', arguments: {text: '在搜索框里输入上海'}});
      t.socket.serve({type: 'reply.done'});
      expect(played.chunks.length).toBe(before);
      expect(t.calls).toEqual([]);
      // A plain answer after waking is heard, and what is asked then is done.
      speaker.hush!(true);
      t.socket.serve({type: 'user.text', delta: '小安小安', final: false});
      t.socket.serve({type: 'user.text', delta: '', final: true});
      speaker.hush!(false);
      t.socket.serve({type: 'reply.started'});
      t.socket.serve({type: 'reply.text', delta: '我在呢。'});
      t.audio();
      t.socket.serve({type: 'reply.done'});
      expect(played.chunks.length).toBe(before + 1);
      t.socket.serve({type: 'tool_call', name: 'delegate', delegate_mode: 'steer', arguments: {text: '在搜索框里输入北京'}});
      expect(t.calls, JSON.stringify(t.calls)).toEqual(['task:在搜索框里输入北京']);
      t.end();
    });

    it('tells DSH that a word or two may be misheard', async () => {
      const t = await talking();
      t.understander.delegation!.report({kind: 'done', text: '好了。'}); // the link is shared: no task left from before
      t.say('对象', '好，我看看');
      t.socket.serve({type: 'tool_call', name: 'delegate', delegate_mode: 'steer', arguments: {text: '对象'}});
      expect(t.calls[0]).toMatch(/^task:对象\n（用户原话只有「对象」，可能是语音识别听错了/);
      const {isUnclear, mentions} = await import('../packages/kit/src/impl/realtime-livecode/page-request.ts');
      expect(['对象', '嗯嗯', '苹果'].every(isUnclear)).toBe(true);
      expect(['提交', '往下滚', '点一下订阅按钮', '你看到了什么', '帮我填这张报销单'].some(isUnclear)).toBe(false);
      expect(mentions('我在呢！刚才那个图书馆公告的页面还开着', ['在搜索框里输入上海'])).toBe(false);
      t.end();
    });

    it('still gives DSH what is said while the model passes on earlier words again', async () => {
      const t = await talking();
      t.understander.delegation!.report({kind: 'done', text: '好了。'});
      t.socket.serve({type: 'tool_call', name: 'delegate', delegate_mode: 'steer', arguments: {text: '帮我填这张报销单，申请人王一鸣'}});
      t.socket.serve({type: 'user.text', delta: '费用类型住宿，事由客户现场交流，填好后提交', final: false});
      t.socket.serve({type: 'tool_call', name: 'delegate', delegate_mode: 'steer', arguments: {text: '帮我填这张报销单，申请人王一鸣，出差城市上海，金额2360元'}});
      t.socket.serve({type: 'user.text', delta: '', final: true});
      vi.advanceTimersByTime(2000);
      expect(t.calls.at(-1)).toBe('task:费用类型住宿，事由客户现场交流，填好后提交');
      t.understander.delegation!.report({kind: 'done', text: '好了。'});
      const {digits} = await import('../packages/kit/src/impl/realtime-livecode/page-request.ts');
      expect(['两千三百六十', '二十', '十五', '一万两千', '三百零五'].map(digits)).toEqual(['2360', '20', '15', '12000', '305']);
      t.end();
    });

    it('gives DSH the answer to what it asked, and more words for a running task', async () => {
      const t = await talking();
      t.socket.serve({type: 'tool_call', name: 'delegate', delegate_mode: 'steer', arguments: {text: '帮我填这张报销单'}});
      t.say('金额两千三', '表单还是空的');
      vi.advanceTimersByTime(2000);
      t.understander.delegation!.report({kind: 'done', text: '表单是空白的。请告诉我申请人姓名。'});
      t.say('申请人王一鸣', '表单还是空的');
      t.say('事由客户交流', '好的'); // spoken on at once: the first is not lost
      vi.advanceTimersByTime(2000);
      expect(t.calls).toEqual(['task:帮我填这张报销单', 'task:金额两千三', 'task:申请人王一鸣', 'task:事由客户交流']);
      for (const word of ['嗯', '停', '确认提交', '退下吧', '小安小安']) {
        t.say(word, '好');
        vi.advanceTimersByTime(2000);
      }
      expect(t.calls.length).toBe(4);
      t.understander.delegation!.report({kind: 'done', text: '填好了。'});
      t.say('给我讲个笑话', '从前');
      vi.advanceTimersByTime(2000);
      expect(t.calls.length).toBe(4);
      t.end();
    });

    it('gives DSH the whole sentence when the model delegated only its beginning', async () => {
      const t = await talking();
      const delegate = (text: string) => t.socket.serve({type: 'tool_call', name: 'delegate', delegate_mode: 'steer', arguments: {text}});
      const cut = (text: string, part: string) => {
        t.socket.serve({type: 'user.text', delta: text, final: false});
        delegate(part);
      };
      const whole = '帮我填这张报销单，申请人王一鸣，出差城市上海，填好后提交';
      cut(whole, '帮我填这张报销单');
      t.understander.delegation!.report({kind: 'done', text: '表里没有内容，麻烦你告诉我：申请人姓名，还有事由。'}); // before the words end
      t.socket.serve({type: 'user.text', delta: '', final: true});
      expect(t.calls).toEqual(['task:帮我填这张报销单']);
      vi.advanceTimersByTime(2000);
      expect(t.calls).toEqual(['task:帮我填这张报销单', `task:${whole}`]);
      // The model gave the rest itself: not twice.
      cut(whole, '帮我填这张');
      t.socket.serve({type: 'user.text', delta: '', final: true});
      delegate('申请人王一鸣，出差城市上海，填好后提交');
      vi.advanceTimersByTime(5000);
      expect(t.calls.length).toBe(4);
      // All of it, in its own words.
      cut('把金额改成两千三百六十元整吧', '金额改成2360元整');
      t.socket.serve({type: 'user.text', delta: '', final: true});
      vi.advanceTimersByTime(5000);
      expect(t.calls.length).toBe(5);
      t.end();
    });

    it('touches nothing else', async () => {
      const t = await talking();
      const before = played.chunks.length;
      t.say('给我讲个笑话', '从前');
      expect(played.chunks.length).toBe(before + 2);
      vi.advanceTimersByTime(5000);
      expect(t.calls).toEqual([]);
      t.end();
    });

    it('knows them from other words', async () => {
      const {isPageRequest} = await import('../packages/kit/src/impl/realtime-livecode/page-request.ts');
      const yes = ['帮我填这张报销单', '帮我填这张报单，申请人王一鸣', '你看到了什么', '你们看到了什么', '你现在能看到什么呀', '你看到什么？', '你能看到什么', '你现在看到了哪些内容', '看到了什么', '你看得到吗', '这个页面讲了什么', '这个业面讲了什么', '当前网页有哪些按钮', '页面上写了什么', '这上面写的什么', '这里有什么', '这里写了什么', '帮我总结一下', '总结一下这个页面', '读一下这个网页', '帮我点一下提交按钮', '往下滚动一点', '往下翻', '帮我在搜索框里输入上海', '在搜索框里输入上海'];
      const no = ['你能做什么', '给我讲个笑话', '今天天气怎么样', '我看到一条新闻', '不要点提交按钮', '别往下滚动', '你好', '确认', '退下', '你是谁', '你叫什么名字', '帮我总结一下今天的会议', '我在公司里写代码', '你喜欢看什么电影'];
      expect(yes.filter(text => !isPageRequest(text))).toEqual([]);
      expect(no.filter(isPageRequest)).toEqual([]);
      const {asksUser} = await import('../packages/kit/src/impl/realtime-livecode/page-request.ts');
      expect(['表单是空白的。请告诉我申请人姓名。说完我就填。', '费用类型是交通还是住宿？', '要提交吗？', '上海填好了。还差金额、费用类型（交通或住宿）和事由。', '申请人和城市都填好了。金额和费用类型（交通还是住宿）呢？还有事由。', '费用类型选好住宿了。还差金额和事由。', '好的，王一名。还需要这些信息：出差城市，也就是去了哪里；金额多少；以及事由。', '这张报销单上有申请人、出差城市、金额，我手头没有这些信息。', '费用类型我选了住宿。就差事由了，简单说一句就行。', '申请人和上海都填好了。还差金额、费用类型和事由，请说一下。', '这张差旅报销单还是空的，我不敢乱填。麻烦说一下：申请人是谁、出差城市、金额多少。'].every(asksUser)).toBe(true);
      expect(['填好了。', '看完了。要我做点什么吗？', '要搜索的话跟我说一声。', '还有什么要帮忙的吗？', '已经提交好了，页面显示“已提交”。需要我再核对一下内容吗？', '搜索框里已经填好“上海”了，还没点搜索，要不要我现在搜？', '页面是青禾镇图书馆的公告，说三月八日有读书夜。', '提交好了。还需要我帮你做什么吗？', '订阅好了。还要别的吗？', '搜索框里已经填好「上海」了，要搜的话说一声。'].some(asksUser)).toBe(false);
    });
  });

  it('must fill recognizer, understander and speaker together', () => {
    vi.stubGlobal('AudioContext', class {});
    const catalog = createCatalog([realtimeRecognizer, realtimeUnderstander, realtimeSpeaker, amphionSpeaker] as never[]);
    const rt = {id: 'livecode-realtime', config: {apiKey: 'lck_x', gateway: 'https://gateway.example'}};
    expect(choiceProblems(catalog, {recognizer: rt, understander: rt, speaker: rt})).toEqual([]);
    expect(choiceProblems(catalog, {recognizer: rt, understander: rt, speaker: {id: 'amphion-tts', config: {baseUrl: 'https://tts.example'}}})).toContain('实时语音要同时用于识别、理解和播报');
  });
});

describe('Amphion Live with a 4Hz account, and the model\'s own page tools', async () => {
  const {realtimeRecognizer, realtimeUnderstander} = await import('../packages/kit/src/impl/realtime-livecode/index.ts');
  const {MODEL_PAGE_NOTES, MODEL_PAGE_TOOLS} = await import('../packages/kit/src/page/model-tools.ts');
  const {dshPass} = await import('../packages/kit/src/dsh-pass.ts');
  const {siteDshExecutor} = await import('../packages/kit/src/impl/exec-local-dsh/index.ts');
  const {fieldMissing} = await import('../packages/kit/src/types.ts');
  const tokenFetch = (status = 200, body: object = {access_token: 'eph-1'}) =>
    vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(body), {status}));

  it('trades the 4Hz key for a one-time token, authenticates first, and names itself to the gateway', async () => {
    const fetch = tokenFetch();
    const config = {fourhzKey: 'sk-own', fourhzRegion: 'cn'};
    expect(realtimeRecognizer.meta.fields.filter(f => fieldMissing(f, config))).toEqual([]);
    const recognizer = realtimeRecognizer.create(config, env(fetch as unknown as typeof globalThis.fetch));
    const starting = recognizer.start();
    await flush();
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://api.fourhz.cn/auth/v1/ephemeral-tokens');
    expect((init!.headers as Record<string, string>).Authorization).toBe('sk-own'); // 4Hz: no Bearer
    expect(JSON.parse(init!.body as string)).toMatchObject({resource: 'speech.realtime'});
    const socket = FakeSocket.last!;
    expect(socket.url).toBe('wss://api.fourhz.cn/v1/speech/realtime');
    (socket as unknown as {onopen(): void}).onopen();
    expect(JSON.parse(socket.sent[0] as string)).toEqual({type: 'session.authenticate', access_token: 'eph-1'});
    expect(JSON.parse(socket.sent[1] as string)).toMatchObject({type: 'session.start', client_profile: 'littlea'});
    socket.serve({type: 'session.littlea', dsh_pass: 'lcdsh1.a.b', expires_in: 240, call_seconds: 120, daily_seconds_left: 600});
    expect(dshPass.get()).toBe('lcdsh1.a.b');
    socket.serve({type: 'session.ready'});
    await starting;
    expect(realtimeRecognizer.meta.dataFlow(config)).toContain('api.fourhz.cn');
    recognizer.stop();
  });

  it('says what to do about a wrong key or no credit, and when the trial ends', async () => {
    const open = (status: number, body: object, region = 'ai') =>
      realtimeRecognizer.create({fourhzKey: `sk-${status}-${region}`, fourhzRegion: region}, env(tokenFetch(status, body) as unknown as typeof globalThis.fetch)).start();
    await expect(open(401, {})).rejects.toMatchObject({code: 'auth', message: expect.stringContaining('fourhz.ai 控制台')});
    await expect(open(400, {error: 'Insufficient balance.'}, 'cn')).rejects.toMatchObject({code: 'auth', message: expect.stringContaining('余额不足')});
    const recognizer = realtimeRecognizer.create({fourhzKey: 'sk-limit'}, env(tokenFetch() as unknown as typeof globalThis.fetch));
    const events: RecognizerEvent[] = [];
    recognizer.on(e => events.push(e));
    const starting = recognizer.start();
    await flush();
    const socket = FakeSocket.last!;
    expect(socket.url).toBe('wss://api.fourhz.ai/v1/speech/realtime');
    (socket as unknown as {onopen(): void}).onopen();
    socket.serve({type: 'session.ready'});
    await starting;
    socket.serve({type: 'Termination', reason: 'duration_limit_reached'});
    socket.close();
    expect(events.at(-1)).toMatchObject({type: 'error', message: expect.stringContaining('单次最长时长')});
  });

  it('gives the model the page tools, runs its calls, and answers as the tool role; nothing is handed over for it', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ticket: 'tk'})));
    const config = {apiKey: 'lck_tools'};
    const e = env(fetch as unknown as typeof globalThis.fetch);
    const recognizer = realtimeRecognizer.create(config, e);
    const understander = realtimeUnderstander.create(config, e);
    const ran: string[] = [];
    const handed: string[] = [];
    understander.delegation!.enable();
    understander.delegation!.pageTools!(async (name, args) => (ran.push(`${name}:${JSON.stringify(args)}`), '{"title":"报销单"}'));
    understander.delegation!.on((kind, text) => handed.push(`${kind}:${text}`));
    const starting = recognizer.start();
    await flush();
    const socket = FakeSocket.last!;
    (socket as unknown as {onopen(): void}).onopen();
    expect(JSON.parse(socket.sent[0] as string)).toEqual({type: 'session.start', mode: 'delegation', voice: 'serena', memories: [...MODEL_PAGE_NOTES], session_tools: MODEL_PAGE_TOOLS});
    socket.serve({type: 'session.ready'});
    await starting;
    socket.serve({type: 'user.text', delta: '帮我把这张报销单填好提交', final: true});
    socket.serve({type: 'tool_call', name: 'read_page', arguments: {}});
    await flush();
    await flush();
    expect(ran).toEqual(['read_page:{}']);
    expect(JSON.parse(socket.sent.at(-1) as string)).toEqual({type: 'input.text', role: 'tool', text: '{"title":"报销单"}'});
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(handed).toEqual([]); // the extension does not decide for the model
    socket.serve({type: 'tool_call', name: 'delegate', arguments: {kind: 'task', text: '把整张报销单填好'}});
    expect(handed).toEqual(['task:把整张报销单填好']);
    recognizer.stop();
  });

  it('scopes the browser prompt, navigation and executor hints to the extension call', async () => {
    const {BROWSER_TOOLS} = await import('@littlea/protocol');
    for (const browserConversation of ['trial', undefined, 'standard'] as const) {
      const fetch = vi.fn(async () => new Response(JSON.stringify({ticket: 'test', gateway: 'https://voice.example'})));
      const e = {...env(fetch as unknown as typeof globalThis.fetch), browserConversation};
      const config = {ticketUrl: 'https://voice.example/voice-ticket', accessCode: 'account'};
      const recognizer = realtimeRecognizer.create(config, e);
      const understander = realtimeUnderstander.create(config, e);
      understander.delegation!.enable();
      understander.delegation!.pageTools!(async () => '{}');
      const starting = recognizer.start();
      await flush();
      const socket = FakeSocket.last!;
      (socket as unknown as {onopen(): void}).onopen();
      const start = JSON.parse(socket.sent[0] as string);
      // instructions would replace the service's own prompt (its AmphionLive identity): never sent.
      expect(start.instructions).toBeUndefined();
      // Every entry gets the tried 0.1.15 notes and four tools (2026-12-17).
      expect(start.memories.join(' ')).toContain('read_page, fill_fields, click, scroll');
      expect(start.session_tools.some((tool: {name: string}) => tool.name === 'navigate')).toBe(false);
      socket.serve({type: 'session.ready'});
      await starting;
      recognizer.stop();

      const executor = siteDshExecutor.create({url: 'https://voice.example/dsh'}, e);
      await executor.connect();
      const link = FakeSocket.last!;
      link.serve({type: 'agent.hello', agent_id: 'test', workspace: 'web', name: 'DSH', version: '1'});
      const caps = link.sent.map(frame => JSON.parse(String(frame))).find(frame => frame.type === 'browser.capabilities');
      if (browserConversation) expect(JSON.stringify(caps.tools)).toContain('webmail');
      else expect(caps.tools).toEqual(BROWSER_TOOLS);
      await executor.close();
    }
  });

  it('lets the DSH of the service in with the pass, once the call has given one', async () => {
    dshPass.clear();
    const fetch = vi.fn(async () => new Response(JSON.stringify({ticket: 'dsh-1'})));
    const executor = siteDshExecutor.create({url: 'https://live.example/xiaoan/dsh', pass: '1'}, env(fetch as unknown as typeof globalThis.fetch));
    const states: string[] = [];
    executor.on(event => event.type === 'state' && states.push(event.state.state));
    await executor.connect();
    expect(fetch).not.toHaveBeenCalled();
    expect(states).toEqual(['connecting', 'offline']);
    dshPass.set('lcdsh1.x.y', 240);
    await flush();
    expect(fetch).toHaveBeenCalledWith('https://live.example/xiaoan/ticket', {method: 'POST', headers: {Authorization: 'Bearer lcdsh1.x.y'}});
    await flush();
    expect(FakeSocket.last!.url).toBe('wss://live.example/xiaoan/dsh?ticket=dsh-1');
    await executor.close();
  });
});
