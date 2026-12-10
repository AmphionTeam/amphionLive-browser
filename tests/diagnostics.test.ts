// 复制诊断信息: what is kept for the user to copy, with secrets blanked, and how much.
import {describe, expect, it, vi} from 'vitest';
import {Diagnostics, redact} from '../packages/extension/src/shared/diagnostics.js';

describe('diagnostics', () => {
  it('blanks keys, tokens and secrets in links', () => {
    const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJvdV8xMjM0NTY3OCJ9.c2lnbmF0dXJlLXZhbHVl';
    const text = redact(
      `key lck_abcDEF123456 token lcv1.aaa.bbb jwt ${jwt} Authorization: Bearer secret123 wss://h/x?ticket=t-1&lang=zh https://h/xiaoan#AbCdEfGhIjKlMnOpQr`
    );
    for (const secret of ['abcDEF123456', 'aaa.bbb', jwt, 'secret123', 't-1', 'AbCdEfGhIjKlMnOpQr']) expect(text).not.toContain(secret);
    expect(text).toContain('lang=zh');
    expect(redact('填好了，金额 2360 元，#3 号会议室')).toBe('填好了，金额 2360 元，#3 号会议室');
  });

  it('keeps the latest lines on one line each and saves them a little later', async () => {
    vi.useFakeTimers();
    const saved: string[][] = [];
    const diag = new Diagnostics(lines => void saved.push(lines), () => new Date(2026, 11, 2, 9, 5, 7, 42).getTime());
    diag.restore(['old line', 3]);
    for (let i = 0; i < 1600; i++) diag.add(`line ${i}\nsecond part`);
    expect(diag.size).toBe(1500);
    const lines = diag.text().split('\n');
    expect(lines[0]).toBe('12-02 09:05:07.042 line 100 ⏎ second part');
    expect(lines.at(-1)).toContain('line 1599');
    expect(saved).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3000);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toHaveLength(1500);
    diag.add('x'.repeat(2000));
    expect(diag.text().split('\n').at(-1)!.length).toBeLessThan(700);
    vi.useRealTimers();
  });
});
