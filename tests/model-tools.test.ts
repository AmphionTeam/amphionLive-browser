// The voice model's own page tools (page/model-tools.ts): labels and button text, not refs; every
// request goes through `act`, the session's checked path (site allowed, submit confirmed).
import {describe, expect, it} from 'vitest';
import type {BrowserRequest, BrowserResult, PageSnapshot} from '@littlea/protocol';
import {findField, numberOf, runModelTool} from '../packages/kit/src/page/model-tools.ts';

const PAGE: PageSnapshot = {
  url: 'https://example.test/expense',
  title: '差旅报销单',
  truncated: false,
  elements: [
    {ref: 's1e1', role: 'textbox', name: '申请人'},
    {ref: 's1e2', role: 'spinbutton', name: '住宿费（元）'},
    {ref: 's1e3', role: 'combobox', name: '出差城市', value: '北京'},
    {ref: 's1e4', role: 'button', name: '保存草稿'},
    {ref: 's1e5', role: 'button', name: '提交报销单'},
  ],
};

function page(declined: string[] = []) {
  const requests: BrowserRequest[] = [];
  const act = async (request: BrowserRequest): Promise<BrowserResult> => {
    requests.push(request);
    const ok = (data: unknown): BrowserResult => ({type: 'browser.result', call_id: request.call_id, ok: true, data});
    if (request.action === 'snapshot') return ok(PAGE);
    if (request.action === 'read') return ok({text: '差旅报销单 请填写'});
    if (request.action === 'click' && declined.includes(request.args.ref))
      return {type: 'browser.result', call_id: request.call_id, ok: false, error: {code: 'denied', message: 'The user declined.'}};
    const target = PAGE.elements.find(e => 'ref' in request.args && e.ref === request.args.ref)?.name;
    return ok({done: true, target});
  };
  return {act, requests};
}

describe('the model\'s page tools', () => {
  it('reads the page as fields and buttons', async () => {
    const {act} = page();
    const read = JSON.parse(await runModelTool('read_page', {}, act));
    expect(read).toMatchObject({title: '差旅报销单', text: '差旅报销单 请填写', buttons: ['保存草稿', '提交报销单']});
    expect(read.fields).toEqual([{label: '申请人'}, {label: '住宿费（元）'}, {label: '出差城市', value: '北京'}]);
  });

  it('fills by label, tolerating units, arguments as a JSON string, and labels without their unit', async () => {
    const {act, requests} = page();
    const out = JSON.parse(await runModelTool('fill_fields', JSON.stringify({fields: JSON.stringify([{label: '住宿费', value: '2360元'}, {label: '申请人：', value: '李明'}])}), act));
    expect(out.fields).toEqual([{label: '住宿费（元）', value: '2360', filled: true}, {label: '申请人', value: '李明', filled: true}]);
    expect(requests.filter(r => r.action === 'fill').map(r => r.args)).toEqual([{ref: 's1e2', text: '2360'}, {ref: 's1e1', text: '李明'}]);
  });

  it('says which fields there are when a label is not one, and refuses a word for a number', async () => {
    const {act} = page();
    const out = JSON.parse(await runModelTool('fill_fields', {fields: [{label: '邮箱', value: 'a@b'}, {label: '住宿费', value: '很多'}]}, act));
    expect(out.fields[0]).toMatchObject({filled: false, error: expect.stringContaining('申请人, 住宿费（元）')});
    expect(out.fields[1]).toMatchObject({filled: false, error: expect.stringContaining('not a number')});
  });

  it('clicks by visible text, and a declined submit comes back as not done', async () => {
    const {act, requests} = page(['s1e5']);
    expect(JSON.parse(await runModelTool('click', {text: '保存草稿'}, act))).toMatchObject({target: '保存草稿'});
    expect(JSON.parse(await runModelTool('click', {text: '提交'}, act))).toEqual({clicked: false, error: 'The user declined.'});
    expect(requests.filter(r => r.action === 'click').map(r => r.args)).toEqual([{ref: 's1e4'}, {ref: 's1e5'}]);
    expect(JSON.parse(await runModelTool('click', {text: '付款'}, act)).error).toContain('Nothing to click');
    // What the model looks for when the user said 「不提交」: nothing clicked, and nothing offered.
    expect(JSON.parse(await runModelTool('click', {text: '取消提交'}, act))).toMatchObject({clicked: false, note: expect.stringContaining('declined')});
    expect(JSON.parse(await runModelTool('click', {text: '不再提示'}, act)).error).toContain('Nothing to click');
    expect(JSON.parse(await runModelTool('click', {text: 'Notifications'}, act)).error).toContain('Nothing to click');
    expect(requests.filter(r => r.action === 'click')).toHaveLength(2);
  });

  it('opens web results through the checked navigation path and rejects non-web URLs', async () => {
    const {act, requests} = page();
    const url = 'https://www.bing.com/search?q=AmphionLive';
    await runModelTool('navigate', {url}, act);
    expect(requests[0]).toMatchObject({action: 'navigate', args: {url}});
    for (const bad of ['javascript:alert(1)', 'chrome://settings', 'https://user@example.com/', '/relative'])
      expect(JSON.parse(await runModelTool('navigate', {url: bad}, act))).toHaveProperty('error');
    expect(requests).toHaveLength(1);
  });

  it('matches closest first', () => {
    expect(findField(PAGE.elements, '住宿费（元）')?.ref).toBe('s1e2');
    expect(findField(PAGE.elements, '城市')?.ref).toBe('s1e3');
    const form = [
      {ref: 'a', role: 'textbox', name: '出差地点'}, {ref: 'b', role: 'textbox', name: '出差天数'}, {ref: 'c', role: 'textbox', name: '住宿费（元）'},
    ] as typeof PAGE.elements;
    expect(findField(form, '出差城市')?.ref).toBe('a');
    expect(findField(form, '住宿金额')?.ref).toBe('c');
    expect(findField(form, '出差人数')).toBeUndefined();
    expect(numberOf('1,200.5 元')).toBe('1200.5');
  });
});
