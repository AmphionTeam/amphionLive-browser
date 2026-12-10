/** The wait line under the avatar (packages/kit/src/avatar/widget.ts). */
import {describe, expect, it} from 'vitest';
import {activityTime} from '../packages/kit/src/avatar/widget.js';
import {DISTRIBUTION} from '../packages/kit/src/distribution.js';

describe('activityTime', () => {
  const activity = {stage: 'working' as const, text: '', heard: '', since: 0, updatedAt: 0};
  it('counts, then says it is still, then where to look', () => {
    expect(activityTime(activity, 5000)).toBe('5 秒');
    expect(activityTime(activity, 20_000)).toBe('20 秒没有新进展');
    expect(activityTime(activity, 40_000)).toBe('40 秒没动静，看看电脑上有没有要你点的弹窗');
    expect(activityTime({...activity, elsewhere: true}, 40_000)).toBe(`40 秒没有新进展，可以在 ${DISTRIBUTION.dshApp} 里看看`);
  });
});
