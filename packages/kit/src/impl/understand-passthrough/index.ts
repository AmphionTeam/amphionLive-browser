/**
 * Understander: hands every utterance to the executor, which answers small talk itself. Only valid
 * with an executor; the settings page says so and the core refuses to start without one.
 */
import type {ImplFactory, Understander} from '../../types.js';

export const passthroughUnderstander: ImplFactory<Understander> = {
  meta: {
    id: 'passthrough',
    slot: 'understander',
    label: '全部交给执行端',
    summary: '每句话都交给执行端处理，闲聊也由它回答。',
    dataFlow: () => '你说的每句话（文字）都交给所选的执行端；响应会比单独的对话模型慢一些。',
    fields: [],
    needsExecutor: true,
  },
  create: () => ({
    async decide(turn) {
      return {kind: 'delegate', text: turn.text};
    },
  }),
};
