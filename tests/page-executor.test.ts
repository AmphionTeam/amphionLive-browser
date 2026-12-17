// @vitest-environment jsdom
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {PageExecutor} from '@littlea/kit';
import type {BrowserRequest, PageSnapshot} from '@littlea/protocol';

const req = (action: string, args: Record<string, unknown> = {}, call_id = 'b-1') =>
  ({type: 'browser.request', call_id, action, args}) as BrowserRequest;

beforeEach(() => {
  document.title = '差旅报销申请';
  document.body.innerHTML = `
    <main>
      <h2>差旅报销申请</h2>
      <form aria-label="差旅报销">
        <label for="who">申请人</label><input id="who" name="who">
        <label>出差城市 <input name="city" placeholder="请输入城市"></label>
        <label for="pw">登录密码</label><input id="pw" type="password">
        <select id="kind" aria-label="费用类型"><option value="">请选择</option><option value="t">交通</option><option value="h">住宿</option></select>
        <textarea aria-label="事由"></textarea>
        <input type="hidden" name="token" value="secret">
        <button type="button" hidden>隐藏按钮</button>
        <button type="submit">提交</button>
      </form>
      <a href="/drafts">我的草稿</a>
      <button type="button">删除草稿</button>
      <button type="button">展开更多</button>
    </main>`;
});

describe('PageExecutor', () => {
  it('lists visible interactive elements with names and leaves secrets out', async () => {
    const page = new PageExecutor();
    const result = await page.execute(req('snapshot'));
    expect(result.ok).toBe(true);
    const snap = (result as {data: PageSnapshot}).data;
    const names = snap.elements.map(e => `${e.role}:${e.name}`);
    expect(names).toEqual(expect.arrayContaining(['textbox:申请人', 'textbox:出差城市', 'combobox:费用类型', 'textbox:事由', 'button:提交', 'link:我的草稿']));
    expect(names.some(n => n.includes('隐藏按钮'))).toBe(false);
    expect(JSON.stringify(snap)).not.toContain('secret');
    expect(snap.elements.find(e => e.name.startsWith('登录密码'))?.name).toContain('需用户自己填写');
  });

  it('fills fields the way a user would and refuses passwords', async () => {
    const page = new PageExecutor();
    const snap = ((await page.execute(req('snapshot'))) as {data: PageSnapshot}).data;
    const ref = (name: string) => snap.elements.find(e => e.name.startsWith(name))!.ref;
    const input = vi.fn();
    document.querySelector('#who')!.addEventListener('input', input);
    expect((await page.execute(req('fill', {ref: ref('申请人'), text: '王一鸣'}))).ok).toBe(true);
    expect((document.querySelector('#who') as HTMLInputElement).value).toBe('王一鸣');
    expect(input).toHaveBeenCalled();
    expect((await page.execute(req('fill', {ref: ref('费用类型'), text: '住宿'}))).ok).toBe(true);
    expect((document.querySelector('#kind') as HTMLSelectElement).value).toBe('h');
    expect(await page.execute(req('fill', {ref: ref('登录密码'), text: 'x'}))).toMatchObject({ok: false, error: {code: 'refused'}});
  });

  it('fills several fields in one call, and none when one of them may not be filled', async () => {
    const page = new PageExecutor();
    const snap = ((await page.execute(req('snapshot'))) as {data: PageSnapshot}).data;
    const ref = (name: string) => snap.elements.find(e => e.name.startsWith(name))!.ref;
    const both = await page.execute(req('fill', {ref: ref('申请人'), text: '李小红', more: [{ref: ref('费用类型'), text: '住宿'}]}));
    expect(both).toMatchObject({ok: true, data: {filled: true}});
    expect((both as {data: {target: string}}).data.target).toContain('、');
    expect((document.querySelector('#who') as HTMLInputElement).value).toBe('李小红');
    expect((document.querySelector('#kind') as HTMLSelectElement).value).toBe('h');
    const refused = await page.execute(req('fill', {ref: ref('申请人'), text: '张三', more: [{ref: ref('登录密码'), text: 'x'}]}));
    expect(refused).toMatchObject({ok: false, error: {code: 'refused'}});
    expect((document.querySelector('#who') as HTMLInputElement).value).toBe('李小红');
  });

  it('rejects refs from an older snapshot', async () => {
    const page = new PageExecutor();
    const first = ((await page.execute(req('snapshot'))) as {data: PageSnapshot}).data;
    await page.execute(req('snapshot'));
    expect(await page.execute(req('click', {ref: first.elements[0]!.ref}))).toMatchObject({ok: false, error: {code: 'stale_ref'}});
    expect(await page.execute(req('click', {ref: 'nope'}))).toMatchObject({ok: false, error: {code: 'not_found'}});
  });

  it('marks submitting and deleting as needing confirmation, and highlights the target', async () => {
    const shown: string[] = [];
    const page = new PageExecutor({highlighter: {show: (_el, label) => shown.push(label), done: () => undefined, clear: () => undefined}});
    const snap = ((await page.execute(req('snapshot'))) as {data: PageSnapshot}).data;
    const ref = (name: string) => snap.elements.find(e => e.name === name)!.ref;
    const submit = page.inspect(req('click', {ref: ref('提交')}));
    expect(submit).toMatchObject({title: '要提交「差旅报销」吗？', approveLabel: '确认提交'});
    expect(shown).toEqual(['等你确认']);
    expect(page.inspect(req('click', {ref: ref('删除草稿')}))?.title).toBe('要点击「删除草稿」吗？');
    expect(page.inspect(req('click', {ref: ref('展开更多')}))).toBeUndefined();
  });

  it('names a form without a label after the heading it sits under, not the page title', async () => {
    document.body.innerHTML = `<h1>让机器像人一样听和说</h1><section><h2>预约演示</h2><form><input name="n"><button>提交</button></form></section>`;
    const page = new PageExecutor();
    const snap = ((await page.execute(req('snapshot'))) as {data: PageSnapshot}).data;
    const submit = snap.elements.find(e => e.name === '提交')!.ref;
    expect(page.inspect(req('click', {ref: submit}))?.title).toBe('要提交「预约演示」吗？');
  });

  it('reads the main text and only opens http pages', async () => {
    const navigate = vi.fn();
    const page = new PageExecutor({navigate});
    const read = await page.execute(req('read'));
    expect(read.ok && (read.data as {text: string}).text).toContain('差旅报销申请');
    expect(await page.execute(req('navigate', {url: 'javascript:alert(1)'}))).toMatchObject({ok: false, error: {code: 'refused'}});
    expect((await page.execute(req('navigate', {url: 'https://example.com/a'}))).ok).toBe(true);
    await new Promise(r => setTimeout(r, 0));
    expect(navigate).toHaveBeenCalledWith('https://example.com/a');
    expect(page.inspect(req('navigate', {url: 'https://other.example/'}))?.title).toBe('要打开 other.example 吗？');
  });

  it('recognises a GET search but still asks before sending mail or posting a form', () => {
    document.body.innerHTML = `
      <form role="search"><input type="search"><button>搜索</button></form>
      <form method="post"><input type="search"><button>Find</button></form>
      <form><textarea></textarea><button>Send</button></form>`;
    const page = new PageExecutor();
    const items = page.snapshot().elements;
    const inspect = (name: string, browser = true) => page.inspect(req('click', {ref: items.find(e => e.name === name)!.ref}), browser);
    expect(inspect('搜索', false)?.approveLabel).toBe('确认提交');
    expect(inspect('Send', false)?.approveLabel).toBe('确认提交');
    expect(page.inspect(req('navigate', {url: 'https://mail.example/'}), true)).toBeUndefined();
    expect(page.inspect(req('navigate', {url: 'https://mail.example/?data=x'}), true)).toBeDefined();
    expect(inspect('搜索')).toBeUndefined();
    expect(inspect('Find')?.approveLabel).toBe('确认提交');
    // Send is asked as a submit again (0.1.15 card; the film guide shows it): still asked.
    expect(inspect('Send')).toMatchObject({approveLabel: '确认提交', denyLabel: '不提交'});
  });

  it('opens the same site and search engines without asking, other sites only after asking', () => {
    const page = new PageExecutor();
    const host = document.location.hostname;
    const ask = (url: string) => page.inspect(req('navigate', {url}));
    expect(ask('https://www.google.com/search?q=GPT')).toBeUndefined();
    expect(ask('https://www.baidu.com/s?wd=天气')).toBeUndefined();
    expect(ask('https://cn.bing.com/search?q=x')).toBeUndefined();
    expect(ask('https://zh.wikipedia.org/wiki/GPT')).toBeUndefined();
    expect(ask(`https://${host}/other`)).toBeUndefined();
    expect(ask('https://google.com.evil.example/?q=x')?.title).toBe('要打开 google.com.evil.example 吗？');
    expect(ask('https://example.com.cn/')?.title).toBe('要打开 example.com.cn 吗？');
  });
});
