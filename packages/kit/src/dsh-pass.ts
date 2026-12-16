/**
 * A 4Hz account's pass for DSH. The gateway gives it in a call the realtime voice makes through 4Hz's
 * APIHub (session.littlea); the executor of AmphionLive's server (exec-local-dsh, relay) shows it instead of an
 * access code, and is told when one comes, so it connects as soon as the call has started.
 */
type Listener = () => void;

let current: {pass: string; until: number} | undefined;
const listeners = new Set<Listener>();

export const dshPass = {
  /** The pass, while it holds. */
  get(now = Date.now()): string | undefined {
    return current && current.until > now ? current.pass : undefined;
  },
  set(pass: string, seconds: number, now = Date.now()): void {
    current = {pass, until: now + Math.max(0, seconds - 5) * 1000};
    for (const listener of [...listeners]) listener();
  },
  clear(): void {
    current = undefined;
  },
  on(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
