/** Speaker: nothing is spoken; replies stay on screen as captions. */
import type {ImplFactory, Speaker} from '../../types.js';
import {t} from '../../i18n.js';

export const captionsSpeaker: ImplFactory<Speaker> = {
  meta: {
    id: 'captions',
    slot: 'speaker',
    get label() { return t('只显示字幕'); },
    get summary() { return t('不出声，回答只以字幕显示。'); },
    dataFlow: () => t('不使用任何语音服务。'),
    fields: [],
  },
  create: () => ({silent: true, speak: async () => undefined, stop: () => undefined}),
};
