// The model for the server's DSH, with a fallback: DSH talks to this relay on 127.0.0.1 (OpenAI chat
// completions), which sends each request to the first route that takes it — the company's model first,
// then another (DeepSeek through 星逻). A route that refused (rate limit, model not offered, key refused or
// out of credit, unreachable, a server error) is skipped for a while, so the next requests do not wait on
// it. DSH holds no key: the routes' keys stay in this process. Nothing of a request is logged.
import http from 'node:http';

/** Statuses after which the next route is tried; a 400 only when it says the model is not there. */
const NEXT = new Set([401, 402, 403, 404, 408, 409, 425, 429, 500, 502, 503, 504, 520, 522, 524]);
/** How long a refusing route is passed over: a rate limit soon ends, a refused key or no credit does not. */
const PAUSE = status => (status === 429 || status === 408 || status >= 500 || status === 0 ? 60_000 : 600_000);

/**
 * @param {{name: string, base: string, key: string, model: string}[]} routes  in order of preference
 * @returns {Promise<{url: string, close(): void, state(): object}>}  url ends in /v1
 */
export async function startModelRelay(routes, {log = console.error, fetchImpl = fetch, now = Date.now} = {}) {
  if (!routes.length) throw new Error('no model route');
  const pausedUntil = new Map();
  let lastUsed = '';
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      res.writeHead(400, {'content-type': 'application/json'}).end(JSON.stringify({error: {message: 'bad json'}}));
      return;
    }
    // /v1/chat/completions → <route base>/chat/completions (the bases end in /v1).
    const path = (req.url ?? '/').replace(/^\/v1/, '');
    const ready = routes.filter(r => (pausedUntil.get(r.name) ?? 0) <= now());
    // All refusing lately: try them all again anyway, in order.
    const order = ready.length ? ready : routes;
    let last = {status: 502, text: JSON.stringify({error: {message: 'no model route answered'}}), type: 'application/json'};
    for (const route of order) {
      let response;
      try {
        response = await fetchImpl(`${route.base.replace(/\/+$/, '')}${path}`, {
          method: req.method,
          headers: {'content-type': 'application/json', authorization: `Bearer ${route.key}`, accept: req.headers.accept ?? '*/*'},
          body: req.method === 'GET' ? undefined : JSON.stringify({...body, model: route.model}),
          signal: AbortSignal.timeout(120_000),
        });
      } catch (error) {
        pausedUntil.set(route.name, now() + PAUSE(0));
        log(`model relay: ${route.name} unreachable (${error.name}), trying the next`);
        last = {status: 502, text: JSON.stringify({error: {message: `${route.name} unreachable`}}), type: 'application/json'};
        continue;
      }
      if (response.ok) {
        if (lastUsed !== route.name) log(`model relay: using ${route.name} (${route.model})`);
        lastUsed = route.name;
        const headers = {'content-type': response.headers.get('content-type') ?? 'application/json'};
        res.writeHead(response.status, headers);
        // Streamed as it comes (DSH may ask for a stream).
        for await (const chunk of response.body ?? []) res.write(chunk);
        res.end();
        return;
      }
      const text = await response.text().catch(() => '');
      const modelMissing = response.status === 400 && /model_not_found|not supported|does not exist|no such model|invalid model/i.test(text);
      last = {status: response.status, text, type: response.headers.get('content-type') ?? 'application/json'};
      if (!NEXT.has(response.status) && !modelMissing) break;
      pausedUntil.set(route.name, now() + PAUSE(response.status));
      log(`model relay: ${route.name} refused (${response.status}${modelMissing ? ', model not offered' : ''}), trying the next`);
    }
    res.writeHead(last.status, {'content-type': last.type}).end(last.text);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    close: () => server.close(),
    state: () => ({lastUsed, paused: Object.fromEntries([...pausedUntil].filter(([, until]) => until > now()))}),
  };
}
