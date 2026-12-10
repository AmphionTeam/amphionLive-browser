/** Speaker: nothing is spoken; replies stay on screen as captions. */
import type {ImplFactory, Speaker} from '../../types.js';

export const captionsSpeaker: ImplFactory<Speaker> = {
  meta: {
    id: 'captions',
    slot: 'speaker',
    label: '只显示字幕',
    summary: '不出声，回答只以字幕显示。',
    dataFlow: () => '不使用任何语音服务。',
    fields: [],
  },
  create: () => ({silent: true, speak: async () => undefined, stop: () => undefined}),
};
