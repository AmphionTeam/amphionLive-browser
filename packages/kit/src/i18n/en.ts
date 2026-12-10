/** All of the English (../i18n.ts), by where it is shown. */
import {EN_KIT} from './en-kit.js';
import {EN_OPTIONS} from './en-options.js';
import {EN_PAGES} from './en-pages.js';
import {EN_SESSION} from './en-session.js';

export const EN: Record<string, string> = {...EN_KIT, ...EN_SESSION, ...EN_PAGES, ...EN_OPTIONS};
