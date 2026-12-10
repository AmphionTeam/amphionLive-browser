// The server DSH's model with a fallback (packages/server/model-relay.mjs): the company's model first,
// DeepSeek through 星逻 when that refuses; a refusing route is passed over for a while.
import {afterEach, describe, expect, it} from 'vitest';
// @ts-expect-error a plain .mjs module
import {startModelRelay} from '../packages/server/model-relay.mjs';

const routes = [
  {name: 'company', base: 'https://company.example/v1', key: 'k1', model: 'gpt-6-sol'},
  {name: 'xingluo', base: 'https://xingluo.example/v1', key: 'k2', model: 'deepseek-v4'},
];
type Answer = {status: number; body: unknown} | 'down';
let relay: {url: string; close(): void; state(): {lastUsed: string; paused: Record<string, number>}} | undefined;
afterEach(() => relay?.close());

async function setUp(answers: Record<string, Answer[]>, clock = {t: 0}) {
  const seen: {host: string; model: string; auth: string}[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    const host = new URL(url).host.split('.')[0]!;
    seen.push({host, model: JSON.parse(String(init.body)).model, auth: String((init.headers as Record<string, string>).authorization)});
    const answer = answers[host]!.shift() ?? answers[host]!.at(-1) ?? 'down';
    if (answer === 'down') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(answer.body), {status: answer.status, headers: {'content-type': 'application/json'}});
  };
  const logs: string[] = [];
  relay = await startModelRelay(routes, {fetchImpl, log: (l: string) => logs.push(l), now: () => clock.t});
  const ask = async () => {
    const r = await fetch(`${relay!.url}/chat/completions`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({model: 'x', messages: [{role: 'user', content: 'hi'}]})});
    return {status: r.status, body: await r.json()};
  };
  return {ask, seen, logs, clock};
}
const ok = (text: string) => ({status: 200, body: {choices: [{message: {content: text}}]}});

describe('model relay', () => {
  it('uses the company model while it answers, with its own key and model name', async () => {
    const {ask, seen} = await setUp({company: [ok('a')], xingluo: [ok('b')]});
    expect((await ask()).body.choices[0].message.content).toBe('a');
    expect(seen).toEqual([{host: 'company', model: 'gpt-6-sol', auth: 'Bearer k1'}]);
  });

  it('goes to 星逻 on a rate limit, a refused key, no credit or a server error, and passes over the company for a while', async () => {
    for (const status of [429, 401, 402, 403, 503]) {
      const {ask, seen, clock} = await setUp({company: [{status, body: {error: {message: 'no'}}}, ok('a')], xingluo: [ok('b')]});
      expect((await ask()).body.choices[0].message.content).toBe('b');
      expect(seen.map(s => `${s.host}:${s.model}:${s.auth}`)).toEqual(['company:gpt-6-sol:Bearer k1', 'xingluo:deepseek-v4:Bearer k2']);
      // Next request: straight to 星逻.
      await ask();
      expect(seen.at(-1)!.host).toBe('xingluo');
      // After the pause, the company is tried again.
      clock.t += 11 * 60_000;
      expect((await ask()).body.choices[0].message.content).toBe('a');
      relay!.close();
    }
  });

  it('goes to 星逻 when the company does not offer the model or cannot be reached', async () => {
    let {ask} = await setUp({company: [{status: 400, body: {error: {code: 'model_not_found', message: "The 'gpt-5.4' model is not supported"}}}], xingluo: [ok('b')]});
    expect((await ask()).body.choices[0].message.content).toBe('b');
    relay!.close();
    ({ask} = await setUp({company: ['down'], xingluo: [ok('b')]}));
    expect((await ask()).body.choices[0].message.content).toBe('b');
  });

  it('does not switch on a request the model itself rejects', async () => {
    const {ask, seen} = await setUp({company: [{status: 400, body: {error: {message: 'messages: too long'}}}], xingluo: [ok('b')]});
    const answer = await ask();
    expect(answer.status).toBe(400);
    expect(seen.map(s => s.host)).toEqual(['company']);
  });

  it('says what the last one said when both refuse, and tries both again then', async () => {
    const {ask, seen} = await setUp({company: [{status: 429, body: {error: {message: 'busy'}}}], xingluo: [{status: 403, body: {error: {message: 'insufficient credit'}}}]});
    const answer = await ask();
    expect(answer.status).toBe(403);
    await ask();
    expect(seen.map(s => s.host)).toEqual(['company', 'xingluo', 'company', 'xingluo']);
  });

  it('never writes a key or a request into its log', async () => {
    const {ask, logs} = await setUp({company: [{status: 429, body: {}}], xingluo: [ok('b')]});
    await ask();
    expect(logs.join('\n')).not.toMatch(/k1|k2|hi/);
    expect(logs.join('\n')).toMatch(/company refused \(429\)/);
  });
});
