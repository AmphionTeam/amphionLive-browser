#!/usr/bin/env node
// AmphionLive on a server: a DSH in server mode (the littlea-dsh plugin, one session per visitor,
// page tools only) and the proxy in front of it, started together.
//
//   XIAOAN_ACCESS_CODES=<code,…>  FOURHZ_API_KEY=…  MODEL_BASE_URL=https://…/v1  MODEL=…  MODEL_API_KEY=…
//     [MODEL_FALLBACK_BASE_URL=https://…/v1  MODEL_FALLBACK=…  MODEL_FALLBACK_API_KEY=…]
//     node start.mjs [--port 8790]
//
// The model: DSH talks to a relay in this process (model-relay.mjs) that sends each request to MODEL_* and,
// when that refuses (rate limit, model not offered, key refused, no credit, unreachable), to MODEL_FALLBACK_*.
//
//   node start.mjs --new-code https://host/xiaoan   prints a fresh access code and its connection link
//
// The DSH process gets the model's key and nothing else; the proxy gets the rest. Neither listens
// beyond this machine except the proxy's port, which belongs behind a TLS reverse proxy.
// XIAOAN_RUNTIME: a directory with DSH installed (runtime-package.json). XIAOAN_DSH_PATCH: a JSON
// file of extra profile entries (another provider). XIAOAN_MAX_VISITORS: at the same time (4).
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {startModelRelay} from './model-relay.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
if (args.includes('--new-code')) {
  const base = option('--new-code', '').replace(/\/+$/, '');
  const code = randomBytes(24).toString('base64url');
  console.log(`访问码（加进 XIAOAN_ACCESS_CODES）：${code}`);
  if (base) console.log(`连接码（发给用户）：${base}#${code}`);
  process.exit(0);
}

const here = path => fileURLToPath(new URL(path, import.meta.url));
const first = (...paths) => paths.find(path => existsSync(path));
const env = process.env;
const fail = message => {
  console.error(message);
  process.exit(1);
};
const runtime = env.XIAOAN_RUNTIME ?? here('./runtime');
const dshBin = join(runtime, 'node_modules/@deepseek-ai/dsh/lib/bin.js');
if (!existsSync(dshBin)) fail(`DSH is not installed in ${runtime}: copy runtime-package.json there as package.json and run npm install --legacy-peer-deps`);
const plugin = first(here('./plugin/index.js'), here('../dsh-plugin/dist/index.js')) ?? fail('build the DSH plugin first: pnpm --filter littlea-dsh build');
const proxy = here('./proxy.mjs');
const maxVisitors = String(Math.max(1, Number(env.XIAOAN_MAX_VISITORS ?? 4) || 4));
const token = randomBytes(32).toString('base64url');

const freePort = () => new Promise(resolve => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => {
    const {port} = probe.address();
    probe.close(() => resolve(port));
  });
});

// ---- the DSH profile: the base bundle without anything that reaches this machine ----
const home = mkdtempSync(join(tmpdir(), 'xiaoan-dsh-'));
const work = join(home, 'empty');
const profile = join(home, 'profiles', 'xiaoan');
mkdirSync(work, {recursive: true, mode: 0o700});
mkdirSync(profile, {recursive: true, mode: 0o700});
symlinkSync(realpathSync(join(runtime, 'node_modules')), join(profile, 'node_modules'));
writeFileSync(join(profile, 'package.json'), JSON.stringify({name: 'xiaoan-server-profile', private: true, dsh: {profile: {bundles: ['@deepseek-ai/dsh-base']}}}));
/** Off: commands, files, subagents, the web, plugins, telemetry. The plugin's guard refuses them as well. */
const OFF = ['hmr', 'plugin-manager', 'tool-plugin-manager', 'authorization', 'deepseek-account', 'session-title-llm', 'session-log-deepseek', 'tool-bash', 'tool-pwsh', 'tool-jobs',
  'tool-fs', 'tool-fs-search', 'tool-skill', 'skill-filesystem', 'tool-subagent', 'tool-subagent-fork', 'tool-subagent-control', 'tool-subagent-list-agents', 'tool-workflow',
  'tool-web', 'tool-todo', 'tool-goal', 'tool-working-directory', 'plan-mode', 'agent-instructions', 'otel', 'session-telemetry-otel'];
const model = env.MODEL;
const extra = env.XIAOAN_DSH_PATCH ? JSON.parse(readFileSync(env.XIAOAN_DSH_PATCH, 'utf8')) : [];
/** With MODEL_* the provider is the one defined below; a patch names its own. */
const provider = env.XIAOAN_PROVIDER ?? (extra.length ? undefined : 'xiaoan');
if (!extra.length && !(env.MODEL_BASE_URL && model && env.MODEL_API_KEY)) fail('set MODEL_BASE_URL, MODEL and MODEL_API_KEY');
const fallback = env.MODEL_FALLBACK_BASE_URL && env.MODEL_FALLBACK && env.MODEL_FALLBACK_API_KEY;
if (!fallback && (env.MODEL_FALLBACK_BASE_URL || env.MODEL_FALLBACK || env.MODEL_FALLBACK_API_KEY)) fail('set all of MODEL_FALLBACK_BASE_URL, MODEL_FALLBACK and MODEL_FALLBACK_API_KEY, or none');
const hostOf = url => new URL(url).host;
/** DSH's model, through the relay: the keys stay here, DSH gets a placeholder. */
const relay = extra.length ? undefined : await startModelRelay([
  {name: hostOf(env.MODEL_BASE_URL), base: env.MODEL_BASE_URL, key: env.MODEL_API_KEY, model},
  ...(fallback ? [{name: hostOf(env.MODEL_FALLBACK_BASE_URL), base: env.MODEL_FALLBACK_BASE_URL, key: env.MODEL_FALLBACK_API_KEY, model: env.MODEL_FALLBACK}] : []),
]);
if (relay) console.error(`model: ${model} at ${hostOf(env.MODEL_BASE_URL)}${fallback ? `, else ${env.MODEL_FALLBACK} at ${hostOf(env.MODEL_FALLBACK_BASE_URL)}` : ''}`);
writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([
  ...OFF.map(id => ({id, disabled: true})),
  ...(extra.length ? extra : [
    {id: 'credentials', disabled: true},
    {id: 'llm-pi-ai', config: {providers: {xiaoan: {api: 'openai-completions', baseURL: relay?.url ?? env.MODEL_BASE_URL, apiKeyEnv: 'MODEL_API_KEY', models: [{id: model, input: ['text'], reasoning: false, contextWindow: 65536, maxTokens: 8192}]}}}},
    {id: 'agent-default-model', config: {provider: 'xiaoan', model}},
  ]),
  {id: 'sandbox-policy', config: {mode: 'workspace-write', workspaceRoot: work}},
  {id: 'approval', config: {policy: 'never'}},
  {id: 'permission', config: {presets: {'workspace-write': {sandbox: 'workspace-write', approval: 'never'}}, defaultPreset: 'workspace-write'}},
  {insert: [{id: 'littlea-dsh', name: plugin}]},
]), {mode: 0o600});

const children = [];
const stop = code => {
  for (const child of children) child.kill();
  relay?.close();
  rmSync(home, {recursive: true, force: true});
  process.exit(code);
};
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop(0));
const base = Object.fromEntries(['PATH', 'LANG', 'TZ', 'HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS'].filter(name => env[name]).map(name => [name, env[name]]));
const run = (name, file, argv, childEnv, cwd) => {
  const child = spawn(process.execPath, [file, ...argv], {cwd, stdio: ['ignore', 'inherit', 'inherit'], env: childEnv});
  children.push(child);
  child.once('exit', code => {
    console.error(`${name} stopped (${code})`);
    stop(code ?? 1);
  });
};

// A visitor's session ends with the visit; what DSH wrote of it goes within the hour.
setInterval(() => {
  const sessions = join(home, 'sessions');
  if (!existsSync(sessions)) return;
  for (const entry of readdirSync(sessions, {recursive: true, withFileTypes: true})) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && Date.now() - statSync(path).mtimeMs > 3_600_000) rmSync(path, {force: true});
  }
}, 600_000).unref();

const linkPort = await freePort();
run('DSH', dshBin, ['--profile', 'xiaoan'], {
  ...base, HOME: home, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', ...(relay ? {MODEL_API_KEY: 'relay'} : env.MODEL_API_KEY ? {MODEL_API_KEY: env.MODEL_API_KEY} : {}),
  LIVECODE_BROWSER_SERVER_TOKEN: token, LIVECODE_BROWSER_PORT: String(linkPort), LIVECODE_BROWSER_MAX_VISITORS: maxVisitors,
  ...(provider ? {LIVECODE_BROWSER_PROVIDER: provider} : {}), ...(model ? {LIVECODE_BROWSER_MODEL: model} : {}),
}, work);
const {MODEL_API_KEY: _key, MODEL_FALLBACK_API_KEY: _fallbackKey, ...proxyEnv} = env;
run('proxy', proxy, ['--dsh', '--port', String(option('--port', env.PORT ?? 8790))],
  {...proxyEnv, DSH_LINK_URL: `ws://127.0.0.1:${linkPort}/link`, DSH_LINK_TOKEN: token, DSH_MAX_VISITORS: maxVisitors});
