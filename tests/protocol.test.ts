import {describe, expect, it} from 'vitest';
import {
  BROWSER_TOOLS,
  MAX_RESULT_BYTES,
  boundedResult,
  parseAgentFrame,
  parseBrowserRequest,
  readToolEvent,
  toolCallRequest,
  validBrowserTool,
} from '@littlea/protocol';

describe('livecode.browser.v1', () => {
  it('accepts a well-formed request and drops unknown arguments', () => {
    const parsed = parseBrowserRequest({type: 'browser.request', call_id: 'b-1', action: 'fill', args: {ref: 's1e2', text: '上海', extra: 1}});
    expect(parsed).toEqual({ok: true, value: {type: 'browser.request', call_id: 'b-1', action: 'fill', args: {ref: 's1e2', text: '上海'}}});
    const several = parseBrowserRequest({type: 'browser.request', call_id: 'b-2', action: 'fill', args: {ref: 's1e1', text: '李小红', ref_b: 's1e2', text_b: '北京', ref_d: 's1e4', text_d: '1200'}});
    expect(several).toMatchObject({ok: true, value: {args: {ref: 's1e1', text: '李小红', more: [{ref: 's1e2', text: '北京'}, {ref: 's1e4', text: '1200'}]}}});
    expect(parseBrowserRequest({type: 'browser.request', call_id: 'b-3', action: 'fill', args: {ref: 's1e1', text: 'a', ref_b: 's1e2'}}).ok).toBe(false);
    expect(BROWSER_TOOLS.every(tool => validBrowserTool(tool))).toBe(true);
  });

  it('rejects malformed ids, actions and arguments with a reason', () => {
    expect(parseBrowserRequest({type: 'browser.request', call_id: 'bad id', action: 'click', args: {ref: 'x'}}).ok).toBe(false);
    expect(parseBrowserRequest({type: 'browser.request', call_id: 'b-1', action: 'eval', args: {}}).ok).toBe(false);
    expect(parseBrowserRequest({type: 'browser.request', call_id: 'b-1', action: 'click', args: {}}).ok).toBe(false);
    expect(parseBrowserRequest({type: 'browser.request', call_id: 'b-1', action: 'scroll', args: {direction: 'left'}}).ok).toBe(false);
  });

  it('caps timeouts', () => {
    const parsed = parseBrowserRequest({type: 'browser.request', call_id: 'b-1', action: 'snapshot', args: {}, timeout_ms: 10 ** 9});
    expect(parsed.ok && parsed.value.timeout_ms).toBe(60_000);
  });

  it('maps every tool to its action', () => {
    for (const tool of BROWSER_TOOLS) {
      const args = tool.parameters.required.includes('text')
        ? {ref: 'r', text: 't'}
        : tool.parameters.required.includes('url')
          ? {url: 'https://a.example/'}
          : tool.parameters.required.includes('ref')
            ? {ref: 'r'}
            : {};
      const parsed = toolCallRequest(tool.name, args, 'call-1');
      expect(parsed.ok && parsed.value.action).toBe(tool.action);
    }
  });

  it('turns an oversized result into a failure', () => {
    const big = boundedResult({type: 'browser.result', call_id: 'b-1', ok: true, data: '汉'.repeat(MAX_RESULT_BYTES)});
    expect(big.ok).toBe(false);
  });

  it('reads executor frames and tool events', () => {
    expect(parseAgentFrame('{"type":"agent.hello","agent_id":"dsh-1","name":"mac","workspace":"repo","version":"1"}')?.type).toBe('agent.hello');
    expect(parseAgentFrame('{"type":"agent.hello","agent_id":"bad id"}')).toBeUndefined();
    expect(parseAgentFrame('not json')).toBeUndefined();
    expect(readToolEvent('result done\n已填好')).toEqual({kind: 'done', text: '已填好'});
    expect(readToolEvent('progress\n正在读取页面')).toEqual({kind: 'progress', text: '正在读取页面'});
    expect(readToolEvent('result stopped')).toEqual({kind: 'stopped'});
  });
});

describe('announced tools', () => {
  it('accepts the protocol tools and rejects unknown actions or oversized schemas', async () => {
    const {validBrowserTool} = await import('@littlea/protocol');
    for (const tool of BROWSER_TOOLS) expect(validBrowserTool(tool), tool.name).toBe(true);
    expect(validBrowserTool({...BROWSER_TOOLS[0], action: 'eval'})).toBe(false);
    expect(validBrowserTool({...BROWSER_TOOLS[0], name: 'run_code'})).toBe(false);
    expect(validBrowserTool({...BROWSER_TOOLS[2], parameters: {type: 'object', properties: {ref: {type: 'number'}}, required: ['ref']}})).toBe(false);
  });
});
