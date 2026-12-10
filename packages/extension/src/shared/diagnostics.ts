/**
 * What happened lately, for the user to copy to whoever looks into a problem (settings → 高级):
 * the session host's log and the words of the last conversations. It stays in this Chrome and leaves
 * it only when the user copies it; keys, tokens and links with a secret in them are blanked first.
 */

export const DIAGNOSTICS_KEY = 'diagnostics';
/** About the last few conversations: lines beyond this go first. */
const MAX_LINES = 1500;
const MAX_LINE = 600;

const SECRETS: [RegExp, string][] = [
  [/\blck_[\w-]{6,}/g, 'lck_…'],
  [/\blcv1\.[\w.-]+/g, 'lcv1.…'],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/g, '<jwt>'],
  [/\b(Bearer)\s+\S+/gi, '$1 …'],
  [/([?&#](?:token|ticket|key|code|access_token|refresh_token)=)[^&\s#]+/gi, '$1…'],
  [/(#)[A-Za-z0-9_-]{16,}/g, '$1…'],
];

/** Keys, tokens and secrets in links blanked. */
export function redact(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SECRETS) out = out.replace(pattern, replacement);
  return out;
}

const stamp = (at: number) => {
  const d = new Date(at);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
};

export class Diagnostics {
  private lines: string[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** `save` keeps the lines over a reload of the extension; called at most every few seconds. */
  constructor(private readonly save?: (lines: string[]) => Promise<void> | void, private readonly now = () => Date.now()) {}

  /** Lines kept from before (a reload): they come first. */
  restore(lines: unknown): void {
    if (!Array.isArray(lines)) return;
    this.lines = [...lines.filter((line): line is string => typeof line === 'string'), ...this.lines].slice(-MAX_LINES);
  }

  add(text: string): void {
    const one = redact(text).replace(/\s*\n\s*/g, ' ⏎ ');
    this.lines.push(`${stamp(this.now())} ${one.length > MAX_LINE ? `${one.slice(0, MAX_LINE)}…` : one}`);
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES);
    if (this.save && !this.timer)
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void Promise.resolve(this.save?.(this.lines.slice())).catch(() => undefined);
      }, 3000);
  }

  text(): string {
    return this.lines.join('\n');
  }

  get size(): number {
    return this.lines.length;
  }
}
