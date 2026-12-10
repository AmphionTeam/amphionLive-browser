/**
 * What a device must do, checked from the host's side on a live session. Each level includes the
 * ones before. What cannot be seen over the wire is listed for a person to check.
 */
import {ERR} from './protocol.mjs';

const LEVELS = {
  L0: {modules: ['audio'], manual: ['说话时插话，200 毫秒内停播', '没唤醒时不上传声音', '在听时有看得见的提示']},
  L1: {modules: ['state', 'express'], manual: ['每种状态看得出区别', '不认识的表情不报错']},
  L2: {modules: ['express', 'confirm'], manual: ['动作有限速、限位和堵转保护', '断线和停止时立即停下']},
  L3: {modules: ['tools', 'sensors'], manual: ['写操作的工具真的由用户确认']},
};

export async function runConformance(session) {
  const results = [];
  const check = async (level, name, fn) => {
    try { const ok = await fn(); results.push({level, name, ok: ok !== false}); } catch (error) { results.push({level, name, ok: false, why: error.message}); }
  };
  const has = new Set(Object.keys(session.agreedModules));
  const peer = session.peer;
  await check('base', '回应 ping', async () => { await peer.request('ping', {}, 3000); });
  await check('base', '忽略不认识的通知', async () => { peer.notify('x-test.unknown/thing', {a: 1}); await peer.request('ping', {}, 3000); });
  await check('base', '不认识的请求回 -32601', async () => peer.request('x-test.unknown/ask', {}, 3000).then(() => false, e => e.code === ERR.method));
  await check('base', '收到不认识的状态不断开', async () => { peer.notify('state/changed', {state: 'x-new-state'}); await peer.request('ping', {}, 3000); });
  for (const [level, {modules}] of Object.entries(LEVELS)) for (const m of modules) await check(level, `声明并协商 ${m}`, async () => has.has(m));
  if (has.has('audio')) await check('L0', '收声音和停播后仍正常', async () => { peer.sendBinary(Buffer.alloc(3200)); peer.notify('audio/clear'); await peer.request('ping', {}, 3000); });
  if (has.has('express')) await check('L1', '不认识的表情不报错', async () => { peer.notify('express/play', {kind: 'face', name: 'x-unknown', intensity: 1}); await peer.request('ping', {}, 3000); });
  if (has.has('confirm')) await check('L2', '确认请求回 approve 真或假', async () => typeof (await peer.request('confirm/ask', {title: '兼容性测试：请选同意或不同意', detail: ''}, 120_000)).approve === 'boolean');
  if (has.has('tools')) {
    await check('L3', '不存在的工具回 isError', async () => (await peer.request('tools/call', {name: 'x_not_there', arguments: {}}, 5000)).isError === true);
    await check('L3', '参数不对也不断开', async () => { await peer.request('tools/call', {name: session.tools[0].name, arguments: {}}, 10_000).catch(() => undefined); await peer.request('ping', {}, 3000); });
  }
  let level = results.filter(r => r.level === 'base').every(r => r.ok) ? 'base' : undefined;
  for (const l of Object.keys(LEVELS)) if (level && results.filter(r => r.level === l).every(r => r.ok)) level = l; else break;
  return {level, results, manual: Object.entries(LEVELS).flatMap(([l, v]) => v.manual.map(name => ({level: l, name})))};
}
