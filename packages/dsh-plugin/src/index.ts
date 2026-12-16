/**
 * littlea-dsh — a DSH plugin of its own (independent of liveCode's livecode-dsh).
 *
 * The link to the AmphionLive browser extension (AmphionLive), ws://127.0.0.1:47613/link, opens when DSH
 * starts; `/browser-link on | pair | off | status | forget` in a session sends the browser's tasks
 * to that session, shows a pairing code, or turns the link off. Add the package to
 * a DSH profile's `dsh.profile.bundles`; cordis.patch.yml inserts this file.
 */
import type {CommandRuntime, DshAgent, DshContext} from './dsh.js';
import {BrowserLink, COMMAND, LinkStatusRemote, STATUS_SERVICE, type LinkOptions} from './link.js';

export const name = 'littlea-dsh';
export const inject = ['agents', 'commands'];

/**
 * LIVECODE_BROWSER_SERVER_TOKEN set: this DSH serves visitors through the relay (packages/server),
 * each in a session of their own with the page tools only.
 */
function serverMode(): LinkOptions {
  const env = process.env;
  const token = env.LIVECODE_BROWSER_SERVER_TOKEN?.trim();
  if (!token) return {log: message => console.debug(message)};
  if (token.length < 24) throw new Error('LIVECODE_BROWSER_SERVER_TOKEN must have at least 24 characters');
  const max = Number(env.LIVECODE_BROWSER_MAX_VISITORS);
  return {
    log: message => console.log(message),
    server: {
      token,
      ...(Number.isInteger(max) && max > 0 ? {maxVisitors: max} : {}),
      ...(env.LIVECODE_BROWSER_PROVIDER ? {provider: env.LIVECODE_BROWSER_PROVIDER} : {}),
      ...(env.LIVECODE_BROWSER_MODEL ? {model: env.LIVECODE_BROWSER_MODEL} : {}),
    },
  };
}

export function apply(ctx: DshContext): void {
  const register = () => {
    const link = new BrowserLink(ctx, serverMode());
    // livecodeBrowser/status for other plugins' pages (Amphion Work's sidebar); DSH removes it with the plugin.
    (ctx as {provide?(name: string, value: unknown): unknown}).provide?.(STATUS_SERVICE, new LinkStatusRemote(link));
    const commands = ctx.get('commands') as CommandRuntime;
    const unregister = commands.register({
      name: COMMAND,
      description: '让 AmphionLive Browser 浏览器插件把任务交给这个会话（on | pair | off | status | settings | forget）',
      input: {hint: 'on | pair | off | status | settings | forget'},
      handler: async invocation => {
        const action = invocation.rawInput.trim().toLowerCase();
        try {
          return {kind: 'success', text: await link.command(invocation.agent, action)};
        } catch (error) {
          const busy = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
          return {
            kind: 'error',
            text: busy ? `端口 ${link.port} 已被占用：可能另一个 DSH 已开启浏览器连接。` : `浏览器连接没有开启：${String(error)}`,
          };
        }
      },
    });
    // Open the link right away: the browser connects whenever DSH runs, no command needed.
    link.open().catch(error => {
      const busy = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
      console.debug(`[livecode-browser] link not opened: ${busy ? `port ${link.port} in use` : String(error)}`);
    });
    const offStatus = ctx.on('agent/status', (event: {agent?: DshAgent; status?: string}) => {
      if (event?.agent && event.status === 'running') link.turnStarted(event.agent);
    });
    const offDisposed = ctx.on('agent/disposed', (event: {agent?: DshAgent}) => {
      if (event?.agent) link.forgetAgent(event.agent);
    });
    return async () => {
      offStatus();
      offDisposed();
      unregister();
      await link.stop().catch(() => undefined);
    };
  };
  if (ctx.effect) ctx.effect(register);
  else register();
}

export {BrowserLink} from './link.js';
export {LocalExecutor, describeStep} from './executor.js';
export {AmphionWorkExecutor, amphionWorkTasks, TASKS_SYMBOL} from './aw-executor.js';
export {amphionWorkHandoff, readHandoff, AW_SERVICE, AW_METHOD} from './handoff.js';
