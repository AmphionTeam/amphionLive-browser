/** The top of the extension's pages, as AmphionLive's own (live.amphiondev.com/app/): its wordmark, then this product. */
import {DISTRIBUTION, t} from '@littlea/kit';
import {h} from './dom.js';

export function brandHeader(section = ''): HTMLElement {
  return h('header', {class: 'app-header'},
    h('div', {class: 'app-brand'},
      h('span', {class: 'wordmark', 'aria-label': `AmphionLive ${DISTRIBUTION.productName}`}, h('b', {}, 'Amphion'), h('span', {}, 'Live')),
      h('span', {class: 'brand-product'}, t(DISTRIBUTION.productName)),
      section ? h('span', {class: 'brand-divider', 'aria-hidden': 'true'}, '/') : null,
      section ? h('span', {class: 'brand-section'}, section) : null));
}
