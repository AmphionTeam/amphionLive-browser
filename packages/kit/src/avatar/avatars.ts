/**
 * The two built-in avatars: the orb and AmphionLive (AmphionLive, short for 安菲翁 / Amphion), AmphionLive's pet.
 * Both are AvatarRenderers: they draw the session's phase and nothing else, so the floating widget,
 * captions, menus and confirmations stay the same whichever one is chosen (a site can bring its own).
 *
 * AmphionLive is drawn here in SVG, not from bitmap assets. Its motifs come from the name: Amphion, the
 * musician of the myth whose lyre made the stones of Thebes build themselves — a voice that makes
 * things happen. It wears a small lyre on its head whose strings light while it listens and
 * tremble while it speaks, and AmphionLive's five sound-wave bars on its chest. The colours are CSS
 * variables (--xa-*) so the company's own palette can replace them without touching the drawing.
 * Each phase has its own face; motion is gentle and stops entirely under prefers-reduced-motion.
 */
import type {Phase} from '../types.js';
import {t} from '../i18n.js';
import {packImage, type AvatarPack} from './pack.js';
import {WHALE_ACTIONS, WHALE_CSS, WHALE_SVG} from './whale.js';

export {WHALE_ACTIONS};

export type AvatarKind = 'orb' | 'pet' | 'night' | 'robot' | 'whale';

/** The avatars that come with AmphionLive, in the order they are offered. */
export const BUILTIN_AVATARS: readonly {kind: AvatarKind; name: string; about: string}[] = ([
  // Getters: the words are looked up when shown, in the language shown then (i18n.ts).
  {kind: 'pet', get name() { return t('AmphionLive'); }, get about() { return t('安菲翁的小伙伴，头顶的小竖琴会随你的声音亮起'); }},
  {kind: 'night', get name() { return t('夜空 AmphionLive'); }, get about() { return t('AmphionLive 的深蓝配色，适合深色网页'); }},
  {kind: 'robot', get name() { return t('方方'); }, get about() { return t('屏幕脸小机器人，表情写在屏幕上'); }},
  {kind: 'whale', get name() { return t('鲸鱼娘'); }, get about() { return t('女仆鲸鱼娘；右键可以让她睡觉、吃饭、钓鱼'); }},
  {kind: 'orb', get name() { return t('悬浮球'); }, get about() { return t('更小、更安静的圆形按钮'); }},
] as {kind: AvatarKind; name: string; about: string}[]);
/** Those offered now: 鲸鱼娘 where she is drawn here, or her pictures were handed over (a build without her gets them from the hosted service). */
export const offeredAvatars = () => BUILTIN_AVATARS.filter(a => a.kind !== 'whale' || WHALE_SVG !== '' || whalePack !== undefined);
export const isBuiltinAvatar = (value: string): value is AvatarKind => BUILTIN_AVATARS.some(a => a.kind === value);

export interface AvatarView {
  phase: Phase;
  badge?: 'warn' | 'error';
}

/** Something an avatar can be asked to do while nobody is talking: shown in its menu. */
export interface AvatarAction {
  id: string;
  label: string;
}

export interface AvatarRenderer {
  readonly element: HTMLElement;
  /** Width and height in CSS pixels, for the widget's layout. */
  readonly size: number;
  /** What it can be asked to do; none when absent. */
  readonly actions?: readonly AvatarAction[];
  update(view: AvatarView): void;
  /** Does it, until something else happens (a conversation, another action); undefined stops it. */
  play?(action: string | undefined): void;
  /** Being carried (dragged) or put down. */
  carry?(carried: boolean): void;
  destroy(): void;
}

/** An action that is not sleep ends by itself after this long. */
const ACTION_MS = 9000;
/** Left alone this long she does something by herself, and after longer she falls asleep. */
const IDLE_PLAY_MS = 45_000;
const IDLE_SLEEP_MS = 4 * 60_000;

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Lucide v1.8 geometry (ISC) for the orb's glyphs. */
const GLYPHS: Record<string, string[]> = {
  wave: ['M2 10v3', 'M6 6v11', 'M10 3v18', 'M14 8v7', 'M18 5v13', 'M22 10v3'],
  mic: ['M12 19v3', 'M19 10v2a7 7 0 0 1-14 0v-2', 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0z'],
  pointer: [
    'M14 4.1 12 6',
    'm5.1 8-2.9-.8',
    'm6 12-1.9 2',
    'M7.2 2.2 8 5.1',
    'M9.037 9.69a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z',
  ],
};

function glyph(doc: Document, name: keyof typeof GLYPHS, size: number): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'glyph');
  for (const d of GLYPHS[name]!) {
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

export const AVATAR_CSS = `
.avatar { position: relative; display: block; cursor: pointer; user-select: none; -webkit-user-select: none; }
.avatar:focus-visible { outline: 2px solid #2563EB; outline-offset: 4px; border-radius: 50%; }
.avatar .badge { position: absolute; right: -2px; top: -2px; width: 20px; height: 20px; border-radius: 50%;
  display: none; align-items: center; justify-content: center; font: 800 13px/1 system-ui, sans-serif; border: 2px solid #fff; }
.avatar[data-badge="warn"] .badge { display: flex; background: #F4B860; color: #1A1307; }
.avatar[data-badge="error"] .badge { display: flex; background: #E5675E; color: #fff; }

/* ---- orb ---- */
.orb { width: 56px; height: 56px; border-radius: 50%; background: #FFFFFF; color: #3D4450; border: 1px solid #CBD1D9;
  display: flex; align-items: center; justify-content: center; box-shadow: 0 6px 18px rgba(15,17,21,.28); }
.orb .glyph { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.orb .glyph { display: none; }
.orb[data-glyph="wave"] .g-wave, .orb[data-glyph="mic"] .g-mic, .orb[data-glyph="pointer"] .g-pointer { display: block; }
.orb[data-phase="off"], .orb[data-phase="error"], .orb[data-phase="standby"] { color: #7D8592; }
.orb[data-phase="listening"] { color: #2563EB; box-shadow: 0 0 0 4px rgba(37,99,235,.22), 0 6px 18px rgba(15,17,21,.28); }
.orb[data-phase="thinking"], .orb[data-phase="working"], .orb[data-phase="confirm"], .orb[data-phase="starting"] { color: #2563EB; }
.orb[data-phase="speaking"] { background: #2563EB; color: #FFFFFF; border-color: #2563EB; }
.orb .ring { position: absolute; inset: -4px; border-radius: 50%; border: 2px solid transparent; display: none; }
.orb[data-phase="thinking"] .ring, .orb[data-phase="starting"] .ring { display: block; border-top-color: #2563EB; border-right-color: #2563EB;
  animation: lc-spin 1.1s linear infinite; }
.orb[data-phase="working"] .ring, .orb[data-phase="confirm"] .ring { display: block; border: 2px dashed #2563EB; opacity: .8;
  animation: lc-spin 6s linear infinite; }
.orb[data-phase="listening"]::after { content: ''; position: absolute; inset: -4px; border-radius: 50%;
  box-shadow: 0 0 0 0 rgba(37,99,235,.35); animation: lc-pulse 1.8s ease-out infinite; }

/* ---- AmphionLive ---- */
.xiaoan { --xa-fur-top: #F8C977; --xa-fur-bottom: #EDA548; --xa-belly: #FCE6BE; --xa-line: #B9822F; --xa-mark: #E3A048;
  --xa-glow: #FFE1A8; width: 84px; height: 84px; filter: drop-shadow(0 6px 10px rgba(15,17,21,.22)); }
.xiaoan svg { width: 100%; height: 100%; overflow: visible; }
.xiaoan .ear { transform-box: fill-box; transition: transform .35s ease; }
.xiaoan .ear-l { transform-origin: 80% 100%; }
.xiaoan .ear-r { transform-origin: 20% 100%; }
.xiaoan .body-group { transform-box: fill-box; transform-origin: 50% 100%; animation: lc-breathe 3.6s ease-in-out infinite; }
.xiaoan .eyes { transform-box: fill-box; transform-origin: 50% 50%; animation: lc-blink 5s infinite; }
.xiaoan .face > g { display: none; }
.xiaoan .face .f-open, .xiaoan .face .m-smile { display: inline; }
.xiaoan .lyre-glow { opacity: 0; transform-box: fill-box; transform-origin: 50% 60%; }
.xiaoan .strings line { stroke: var(--xa-belly); transition: stroke .2s; }
.xiaoan .bars rect { fill: var(--xa-mark); transform-box: fill-box; transform-origin: 50% 100%; }
.xiaoan .props > g { display: none; }

.xiaoan[data-phase="off"] .face .f-open, .xiaoan[data-phase="off"] .face .m-smile,
.xiaoan[data-phase="standby"] .face .f-open, .xiaoan[data-phase="standby"] .face .m-smile { display: none; }
.xiaoan[data-phase="off"] .face .f-sleep, .xiaoan[data-phase="off"] .face .m-rest, .xiaoan[data-phase="off"] .props .p-zzz,
.xiaoan[data-phase="standby"] .face .f-sleep, .xiaoan[data-phase="standby"] .face .m-rest, .xiaoan[data-phase="standby"] .props .p-zzz { display: inline; }
.xiaoan[data-phase="off"] .body-group, .xiaoan[data-phase="standby"] .body-group { animation-duration: 5s; }
.xiaoan[data-phase="off"] .strings line, .xiaoan[data-phase="standby"] .strings line { stroke: #E8C690; }
/* Standby: asleep, but one ear stays up for its name. */
.xiaoan[data-phase="standby"] .ear-r { transform: rotate(8deg); }

.xiaoan[data-phase="listening"] .ear-l { transform: rotate(-8deg); }
.xiaoan[data-phase="listening"] .ear-r { transform: rotate(8deg); }
.xiaoan[data-phase="listening"] .strings line, .xiaoan[data-phase="speaking"] .strings line { stroke: #FFF4DC; }
.xiaoan[data-phase="listening"] .lyre-glow { opacity: .55; animation: lc-glow 1.6s ease-in-out infinite; }
.xiaoan[data-phase="speaking"] .strings line { animation: lc-pluck .18s linear infinite alternate; }
.xiaoan[data-phase="speaking"] .strings line:nth-child(2) { animation-delay: .06s; }
.xiaoan[data-phase="speaking"] .strings line:nth-child(3) { animation-delay: .12s; }
.xiaoan[data-phase="speaking"] .bars rect { animation: lc-bar .5s ease-in-out infinite alternate; }
.xiaoan[data-phase="speaking"] .bars rect:nth-child(2n) { animation-delay: .15s; }
.xiaoan[data-phase="speaking"] .bars rect:nth-child(3) { animation-delay: .3s; }

.xiaoan[data-phase="thinking"] .face .f-open, .xiaoan[data-phase="starting"] .face .f-open { display: none; }
.xiaoan[data-phase="thinking"] .face .f-up, .xiaoan[data-phase="starting"] .face .f-up { display: inline; }
.xiaoan[data-phase="thinking"] .props .p-dots, .xiaoan[data-phase="starting"] .props .p-dots { display: inline; }

.xiaoan[data-phase="working"] .props .p-cursor { display: inline; }
.xiaoan[data-phase="working"] .body-group { animation: lc-lean 2.4s ease-in-out infinite; }
.xiaoan[data-phase="working"] .face .f-open { display: none; }
.xiaoan[data-phase="working"] .face .f-focus { display: inline; }

.xiaoan[data-phase="speaking"] .face .m-smile { display: none; }
.xiaoan[data-phase="speaking"] .face .m-talk { display: inline; }
.xiaoan .m-talk ellipse { transform-box: fill-box; transform-origin: 50% 30%; animation: lc-talk .32s ease-in-out infinite alternate; }

.xiaoan[data-phase="confirm"] .props .p-ask { display: inline; }
.xiaoan[data-badge="warn"] .badge { display: none; }
.xiaoan[data-phase="confirm"] .face .f-open { display: none; }
.xiaoan[data-phase="confirm"] .face .f-wide { display: inline; }

.xiaoan[data-phase="error"] .ear-l { transform: rotate(-28deg); }
.xiaoan[data-phase="error"] .ear-r { transform: rotate(28deg); }
.xiaoan[data-phase="error"] .face .f-open, .xiaoan[data-phase="error"] .face .m-smile { display: none; }
.xiaoan[data-phase="error"] .face .f-sad, .xiaoan[data-phase="error"] .face .m-sad { display: inline; }
.xiaoan[data-phase="error"] .strings line { stroke: #E8C690; }
.xiaoan .p-dots circle { animation: lc-dot 1.2s ease-in-out infinite; }
.xiaoan .p-dots circle:nth-child(2) { animation-delay: .2s; }
.xiaoan .p-dots circle:nth-child(3) { animation-delay: .4s; }
.xiaoan .p-zzz text { animation: lc-float 3s ease-in-out infinite; }

.xiaoan.night { --xa-fur-top: #8FA6F2; --xa-fur-bottom: #5468C4; --xa-belly: #DCE4FF; --xa-line: #33418C; --xa-mark: #5C73D6; --xa-glow: #C9D6FF; }

/* ---- 方方 ---- */
.fangfang { width: 84px; height: 84px; filter: drop-shadow(0 6px 10px rgba(15,17,21,.22)); }
.fangfang svg { width: 100%; height: 100%; overflow: visible; }
.fangfang .bot { transform-box: fill-box; transform-origin: 50% 100%; animation: lc-breathe 4s ease-in-out infinite; }
.fangfang .face > g { display: none; }
.fangfang .face .e-open { display: inline; }
.fangfang .lamp { fill: #7C8798; transition: fill .2s; }
.fangfang .e-open { transform-box: fill-box; transform-origin: 50% 50%; animation: lc-blink 5.5s infinite; }
.fangfang[data-phase="off"] .face > g, .fangfang[data-phase="standby"] .face > g { display: none; }
.fangfang[data-phase="off"] .e-sleep, .fangfang[data-phase="standby"] .e-sleep { display: inline !important; }
.fangfang[data-phase="listening"] .lamp { fill: #4CD9A0; animation: lc-glow 1.6s ease-in-out infinite; }
.fangfang[data-phase="speaking"] .lamp { fill: #5AB0FF; }
.fangfang[data-phase="speaking"] .e-talk { display: inline !important; }
.fangfang[data-phase="speaking"] .e-talk rect { transform-box: fill-box; transform-origin: 50% 50%; animation: lc-bar .5s ease-in-out infinite alternate; }
.fangfang[data-phase="speaking"] .e-talk rect:nth-child(2n) { animation-delay: .15s; }
.fangfang[data-phase="thinking"] .face > g, .fangfang[data-phase="starting"] .face > g, .fangfang[data-phase="working"] .face > g,
.fangfang[data-phase="confirm"] .face > g, .fangfang[data-phase="error"] .face > g { display: none; }
.fangfang[data-phase="thinking"] .e-dots, .fangfang[data-phase="starting"] .e-dots { display: inline !important; }
.fangfang .e-dots circle { animation: lc-dot 1.2s ease-in-out infinite; }
.fangfang .e-dots circle:nth-child(2) { animation-delay: .2s; }
.fangfang .e-dots circle:nth-child(3) { animation-delay: .4s; }
.fangfang[data-phase="working"] .e-work { display: inline !important; }
.fangfang[data-phase="working"] .bot { animation: lc-lean 2.4s ease-in-out infinite; }
.fangfang[data-phase="working"] .lamp, .fangfang[data-phase="thinking"] .lamp { fill: #F4B860; }
.fangfang[data-phase="confirm"] .e-ask { display: inline !important; }
.fangfang[data-phase="confirm"] .lamp { fill: #F4B860; animation: lc-glow 1s ease-in-out infinite; }
.fangfang[data-phase="error"] .e-sad { display: inline !important; }
.fangfang[data-phase="error"] .lamp { fill: #E5484D; }

${WHALE_CSS}
/* ---- a pack's pictures ---- */
.pack img { width: 100%; height: 100%; object-fit: contain; display: block; pointer-events: none; user-select: none; }
.pack { filter: drop-shadow(0 6px 10px rgba(15,17,21,.22)); }
/* Pictures breathe a little, and lean in while she listens (as dsh-whale-musume's do). */
.pack img { transform-origin: 50% 100%; animation: lc-breathe 3.6s ease-in-out infinite; transition: transform .3s ease; }
.pack[data-phase="listening"] img { animation: none; transform: translateY(-2px) scale(1.03); }

@keyframes lc-spin { to { transform: rotate(360deg); } }
@keyframes lc-pulse { 0% { box-shadow: 0 0 0 0 rgba(37,99,235,.35); } 100% { box-shadow: 0 0 0 12px rgba(37,99,235,0); } }
@keyframes lc-breathe { 0%, 100% { transform: scale(1, 1); } 50% { transform: scale(1.015, .985); } }
@keyframes lc-blink { 0%, 92%, 100% { transform: scaleY(1); } 95% { transform: scaleY(.1); } }
@keyframes lc-glow { 0%, 100% { opacity: .35; transform: scale(.9); } 50% { opacity: .75; transform: scale(1.15); } }
@keyframes lc-lean { 0%, 100% { transform: rotate(0); } 50% { transform: rotate(-4deg); } }
@keyframes lc-pluck { from { transform: translateX(-.6px); } to { transform: translateX(.6px); } }
@keyframes lc-bar { from { transform: scaleY(.55); } to { transform: scaleY(1.1); } }
@keyframes lc-talk { from { transform: scaleY(.45); } to { transform: scaleY(1); } }
@keyframes lc-dot { 0%, 100% { opacity: .25; } 50% { opacity: 1; } }
@keyframes lc-float { 0%, 100% { transform: translateY(0); opacity: .9; } 50% { transform: translateY(-3px); opacity: .5; } }

@media (prefers-reduced-motion: reduce) {
  .avatar *, .avatar::after, .avatar { animation: none !important; transition: none !important; }
}
`;

const XIAOAN_SVG = `
<svg viewBox="0 0 120 120" role="img" aria-label="AmphionLive">
  <defs>
    <linearGradient id="xa-fur" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" style="stop-color: var(--xa-fur-top)"/>
      <stop offset="1" style="stop-color: var(--xa-fur-bottom)"/>
    </linearGradient>
  </defs>
  <ellipse cx="60" cy="113" rx="30" ry="4.5" fill="#0F1115" opacity=".14"/>
  <g class="body-group">
    <g class="ear ear-l">
      <path d="M33 46 C 24 30 25 15 35 15 C 43 15 48 27 49 37 Z" fill="url(#xa-fur)"/>
      <path d="M36 40 C 31 30 31 21 36 21 C 40 21 43 29 44 35 Z" fill="#F6A98F" opacity=".75"/>
    </g>
    <g class="ear ear-r">
      <path d="M87 46 C 96 30 95 15 85 15 C 77 15 72 27 71 37 Z" fill="url(#xa-fur)"/>
      <path d="M84 40 C 89 30 89 21 84 21 C 80 21 77 29 76 35 Z" fill="#F6A98F" opacity=".75"/>
    </g>
    <g class="lyre">
      <ellipse class="lyre-glow" cx="60" cy="17" rx="15" ry="13" style="fill: var(--xa-glow)"/>
      <g class="strings" stroke-width="1.4" stroke-linecap="round">
        <line x1="55" y1="10" x2="55" y2="27"/>
        <line x1="60" y1="10" x2="60" y2="27"/>
        <line x1="65" y1="10" x2="65" y2="27"/>
      </g>
      <path d="M52 29 C 45 23 45 13 51 7 M 68 29 C 75 23 75 13 69 7 M 49 10 L 71 10" style="stroke: var(--xa-line)"
        stroke-width="2.8" fill="none" stroke-linecap="round"/>
      <circle cx="51" cy="7" r="2.2" style="fill: var(--xa-line)"/>
      <circle cx="69" cy="7" r="2.2" style="fill: var(--xa-line)"/>
    </g>
    <path d="M60 27 C 93 27 106 50 106 74 C 106 99 88 111 60 111 C 32 111 14 99 14 74 C 14 50 27 27 60 27 Z" fill="url(#xa-fur)"/>
    <ellipse cx="60" cy="90" rx="27" ry="17" style="fill: var(--xa-belly)"/>
    <g class="bars">
      <rect x="50" y="93" width="3" height="5" rx="1.5"/>
      <rect x="54.5" y="89" width="3" height="9" rx="1.5"/>
      <rect x="59" y="86" width="3" height="12" rx="1.5"/>
      <rect x="63.5" y="90" width="3" height="8" rx="1.5"/>
      <rect x="68" y="94" width="3" height="4" rx="1.5"/>
    </g>
    <ellipse cx="21" cy="90" rx="6" ry="8" style="fill: var(--xa-fur-bottom)" transform="rotate(-18 21 90)"/>
    <ellipse cx="99" cy="90" rx="6" ry="8" style="fill: var(--xa-fur-bottom)" transform="rotate(18 99 90)"/>
    <ellipse cx="37" cy="78" rx="6.5" ry="3.6" fill="#F08F72" opacity=".5"/>
    <ellipse cx="83" cy="78" rx="6.5" ry="3.6" fill="#F08F72" opacity=".5"/>
    <g class="face">
      <g class="eyes f-open">
        <ellipse cx="46" cy="66" rx="6.2" ry="7.6" fill="#1A1307"/>
        <ellipse cx="74" cy="66" rx="6.2" ry="7.6" fill="#1A1307"/>
        <circle cx="48.4" cy="63" r="2.2" fill="#fff"/>
        <circle cx="76.4" cy="63" r="2.2" fill="#fff"/>
      </g>
      <g class="f-up">
        <ellipse cx="46" cy="66" rx="6.2" ry="7.6" fill="#1A1307"/>
        <ellipse cx="74" cy="66" rx="6.2" ry="7.6" fill="#1A1307"/>
        <circle cx="49" cy="61" r="2.4" fill="#fff"/>
        <circle cx="77" cy="61" r="2.4" fill="#fff"/>
      </g>
      <g class="f-focus">
        <ellipse cx="46" cy="67" rx="6.2" ry="5.8" fill="#1A1307"/>
        <ellipse cx="74" cy="67" rx="6.2" ry="5.8" fill="#1A1307"/>
        <circle cx="44" cy="65.5" r="1.9" fill="#fff"/>
        <circle cx="72" cy="65.5" r="1.9" fill="#fff"/>
        <path d="M40 57.5 Q 46 56 52 57.5 M 80 57.5 Q 74 56 68 57.5" fill="none" style="stroke: var(--xa-line)" stroke-width="2" stroke-linecap="round"/>
      </g>
      <g class="f-wide">
        <circle cx="46" cy="66" r="8" fill="#1A1307"/>
        <circle cx="74" cy="66" r="8" fill="#1A1307"/>
        <circle cx="48.5" cy="63" r="2.6" fill="#fff"/>
        <circle cx="76.5" cy="63" r="2.6" fill="#fff"/>
      </g>
      <g class="f-sleep">
        <path d="M40 67 Q 46 72 52 67 M 68 67 Q 74 72 80 67" stroke="#1A1307" stroke-width="2.6" fill="none" stroke-linecap="round"/>
      </g>
      <g class="f-sad">
        <path d="M39 61 L 51 57 M 81 61 L 69 57" stroke="#1A1307" stroke-width="2.4" fill="none" stroke-linecap="round"/>
        <ellipse cx="46" cy="69" rx="4.4" ry="5" fill="#1A1307"/>
        <ellipse cx="74" cy="69" rx="4.4" ry="5" fill="#1A1307"/>
        <circle cx="47.5" cy="67" r="1.5" fill="#fff"/>
        <circle cx="75.5" cy="67" r="1.5" fill="#fff"/>
      </g>
      <g class="m-smile"><path d="M54 79 Q 60 85 66 79" stroke="#1A1307" stroke-width="2.4" fill="none" stroke-linecap="round"/></g>
      <g class="m-rest"><path d="M56 80 Q 60 82 64 80" stroke="#1A1307" stroke-width="2.2" fill="none" stroke-linecap="round"/></g>
      <g class="m-talk"><ellipse cx="60" cy="81.5" rx="5" ry="4.6" fill="#5A2A1C"/></g>
      <g class="m-sad"><path d="M54 83 Q 60 78 66 83" stroke="#1A1307" stroke-width="2.4" fill="none" stroke-linecap="round"/></g>
    </g>
  </g>
  <g class="props">
    <g class="p-dots">
      <circle cx="94" cy="22" r="3.2" fill="#F4B860"/>
      <circle cx="104" cy="16" r="3.2" fill="#F4B860"/>
      <circle cx="114" cy="10" r="3.2" fill="#F4B860"/>
    </g>
    <g class="p-cursor" transform="translate(92 70) rotate(-12)">
      <circle cx="11" cy="11" r="13" fill="#171A21"/>
      <path d="M6.5 5 L 17 9.5 L 12.4 11.2 L 10.6 16 Z" fill="#F4B860" stroke="#F4B860" stroke-width="1.4" stroke-linejoin="round"/>
    </g>
    <g class="p-ask" transform="translate(88 6)">
      <rect x="0" y="0" width="26" height="24" rx="8" fill="#171A21"/>
      <path d="M8 24 L 6 30 L 13 24 Z" fill="#171A21"/>
      <text x="13" y="17.5" text-anchor="middle" font-family="system-ui, sans-serif" font-size="15" font-weight="800" fill="#F4B860">?</text>
    </g>
    <g class="p-zzz">
      <text x="88" y="24" font-family="system-ui, sans-serif" font-size="13" font-weight="700" fill="#9BA3B1">z</text>
      <text x="98" y="14" font-family="system-ui, sans-serif" font-size="10" font-weight="700" fill="#9BA3B1">z</text>
    </g>
  </g>
</svg>`;

const FANGFANG_SVG = `
<svg viewBox="0 0 120 120" role="img" aria-label="方方">
  <ellipse cx="60" cy="113" rx="32" ry="4.5" fill="#0F1115" opacity=".14"/>
  <g class="bot">
    <path d="M60 27 V 16" stroke="#5B6576" stroke-width="4" stroke-linecap="round"/>
    <circle class="lamp" cx="60" cy="12" r="6"/>
    <rect x="8" y="50" width="10" height="26" rx="5" fill="#9AA5B8"/>
    <rect x="102" y="50" width="10" height="26" rx="5" fill="#9AA5B8"/>
    <rect x="16" y="26" width="88" height="72" rx="22" fill="#DDE3EE"/>
    <rect x="16" y="74" width="88" height="24" rx="12" fill="#C5CEDD"/>
    <rect x="25" y="36" width="70" height="50" rx="15" fill="#1B2230"/>
    <rect x="40" y="98" width="14" height="12" rx="5" fill="#7C8798"/>
    <rect x="66" y="98" width="14" height="12" rx="5" fill="#7C8798"/>
    <g class="face" fill="#7CF0D2">
      <g class="e-open"><rect x="41" y="50" width="9" height="16" rx="4.5"/><rect x="70" y="50" width="9" height="16" rx="4.5"/></g>
      <g class="e-sleep"><rect x="38" y="58" width="15" height="4" rx="2"/><rect x="67" y="58" width="15" height="4" rx="2"/></g>
      <g class="e-talk"><rect x="47" y="72" width="4" height="7" rx="2"/><rect x="54" y="70" width="4" height="10" rx="2"/><rect x="61" y="70" width="4" height="10" rx="2"/><rect x="68" y="72" width="4" height="7" rx="2"/></g>
      <g class="e-dots"><circle cx="46" cy="60" r="5"/><circle cx="60" cy="60" r="5"/><circle cx="74" cy="60" r="5"/></g>
      <g class="e-work"><path d="M38 53 L 50 58 L 38 63 Z"/><path d="M82 53 L 70 58 L 82 63 Z"/><rect x="50" y="72" width="20" height="4" rx="2"/></g>
      <g class="e-ask"><text x="60" y="72" text-anchor="middle" font-family="system-ui, sans-serif" font-size="32" font-weight="800">?</text></g>
      <g class="e-sad" fill="#FF8A8A"><path d="M40 53 l10 10 m0 -10 l-10 10 M70 53 l10 10 m0 -10 l-10 10" stroke="#FF8A8A" stroke-width="4" stroke-linecap="round"/><rect x="51" y="73" width="18" height="4" rx="2"/></g>
    </g>
  </g>
</svg>`;

let drawn = 0;

class Avatar implements AvatarRenderer {
  readonly element: HTMLElement;
  readonly actions?: readonly AvatarAction[];
  private phase: Phase = 'off';
  private acting: ReturnType<typeof setTimeout> | undefined;
  private idle: ReturnType<typeof setTimeout>[] = [];

  constructor(
    doc: Document,
    readonly kind: AvatarKind,
    readonly size: number
  ) {
    this.element = doc.createElement('div');
    this.element.className = `avatar ${kind === 'orb' ? 'orb' : kind === 'robot' ? 'fangfang' : kind === 'whale' ? 'whale' : kind === 'night' ? 'xiaoan night' : 'xiaoan'}`;
    if (kind === 'whale') this.actions = WHALE_ACTIONS;
    this.element.tabIndex = 0;
    this.element.setAttribute('role', 'button');
    if (kind === 'orb') {
      for (const name of ['wave', 'mic', 'pointer'] as const) {
        const svg = glyph(doc, name, 22);
        svg.classList.add(`g-${name}`);
        this.element.append(svg);
      }
      const ring = doc.createElement('span');
      ring.className = 'ring';
      this.element.append(ring);
    } else {
      // Static markup authored in this file, never page or user content.
      const template = doc.createElement('template');
      // Ids are per document: two avatars on one page must not share a gradient.
      template.innerHTML = kind === 'robot' ? FANGFANG_SVG.trim() : kind === 'whale' ? WHALE_SVG.trim() : XIAOAN_SVG.trim().replaceAll('xa-fur"', `xa-fur-${++drawn}"`).replaceAll('url(#xa-fur)', `url(#xa-fur-${drawn})`);
      // Its name in the language shown (the markup has the Chinese).
      const svg = template.content.querySelector('svg[aria-label]');
      svg?.setAttribute('aria-label', t(svg.getAttribute('aria-label')!));
      this.element.append(template.content);
    }
    const badge = doc.createElement('span');
    badge.className = 'badge';
    badge.textContent = '!';
    this.element.append(badge);
    this.update({phase: 'off'});
    if (this.actions) this.restIdle();
  }

  update(view: AvatarView): void {
    const changed = view.phase !== this.phase;
    this.phase = view.phase;
    this.element.dataset.phase = view.phase;
    if (view.badge) this.element.dataset.badge = view.badge;
    else delete this.element.dataset.badge;
    // A conversation takes her away from whatever she was doing.
    if (changed && this.actions) {
      if (view.phase !== 'off') this.play(undefined);
      this.restIdle();
    }
    if (this.kind === 'orb') {
      this.element.dataset.glyph =
        view.phase === 'listening' ? 'mic' : view.phase === 'working' || view.phase === 'confirm' ? 'pointer' : 'wave';
    }
  }

  /** Only while nobody talks; sleep lasts until something else happens, the rest end by themselves. */
  play(action: string | undefined): void {
    clearTimeout(this.acting);
    if (!action || !this.actions?.some(a => a.id === action) || this.phase !== 'off') {
      delete this.element.dataset.act;
      return;
    }
    this.element.dataset.act = action;
    if (action !== 'sleep') this.acting = setTimeout(() => this.play(undefined), ACTION_MS);
  }

  /** Left alone, she finds something to do, and later dozes off. Not with reduced motion. */
  private restIdle(): void {
    for (const timer of this.idle.splice(0)) clearTimeout(timer);
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (still || this.phase !== 'off') return;
    const pick = ['eat', 'fish', 'stretch'];
    this.idle.push(
      setTimeout(() => this.element.dataset.act || this.play(pick[Math.floor(Math.random() * pick.length)]), IDLE_PLAY_MS),
      setTimeout(() => this.element.dataset.act === 'sleep' || this.play('sleep'), IDLE_SLEEP_MS)
    );
  }

  destroy(): void {
    clearTimeout(this.acting);
    for (const timer of this.idle.splice(0)) clearTimeout(timer);
    this.element.remove();
  }
}

/** A pack's pictures, with the actions it has for quiet times (and, built in, its menu and dress). */
class PackAvatar implements AvatarRenderer {
  readonly element: HTMLElement;
  readonly size: number;
  readonly actions?: readonly AvatarAction[];
  private readonly image: HTMLImageElement;
  private phase: Phase = 'off';
  private act: string | undefined;
  private carried = false;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private acting: ReturnType<typeof setTimeout> | undefined;

  constructor(
    doc: Document,
    private readonly pack: AvatarPack
  ) {
    this.size = pack.size ?? 84;
    if (pack.menu?.length) this.actions = pack.menu.map(m => ({id: m.id, label: m.label}));
    this.element = doc.createElement('div');
    this.element.className = 'avatar pack';
    this.element.style.width = this.element.style.height = `${this.size}px`;
    this.element.tabIndex = 0;
    this.element.setAttribute('role', 'button');
    this.image = doc.createElement('img');
    this.image.alt = pack.name;
    this.image.draggable = false;
    const badge = doc.createElement('span');
    badge.className = 'badge';
    badge.textContent = '!';
    this.element.append(this.image, badge);
    this.show('off');
  }

  /** The picture for now: carried, then an action, then the phase (dressed for the day when off). */
  private draw(): void {
    const menu = this.act ? this.pack.menu?.find(m => m.id === this.act) : undefined;
    const today = this.phase === 'off' ? dressFor(this.pack, new Date()) : undefined;
    const src = (this.carried && this.pack.carried) || menu?.image || today || packImage(this.pack, this.phase);
    if (this.image.getAttribute('src') !== src) this.image.src = src;
  }

  private show(phase: Phase): void {
    this.phase = phase;
    this.act = undefined;
    clearTimeout(this.acting);
    this.draw();
    for (const timer of this.timers.splice(0)) clearTimeout(timer);
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (still || (phase !== 'off' && phase !== 'standby')) return;
    for (const action of this.pack.actions ?? [])
      this.timers.push(setTimeout(() => this.act || this.carried || (this.image.src = action.image), action.afterSeconds * 1000));
  }

  update(view: AvatarView): void {
    this.element.dataset.phase = view.phase;
    if (view.badge) this.element.dataset.badge = view.badge;
    else delete this.element.dataset.badge;
    if (view.phase !== this.phase) this.show(view.phase);
  }

  /** Only while nobody talks; sleep lasts until something else happens, the rest end by themselves. */
  play(action: string | undefined): void {
    clearTimeout(this.acting);
    this.act = action && this.phase === 'off' && this.pack.menu?.some(m => m.id === action) ? action : undefined;
    if (this.act) this.element.dataset.act = this.act;
    else delete this.element.dataset.act;
    if (this.act && this.act !== 'sleep') this.acting = setTimeout(() => this.play(undefined), ACTION_MS);
    this.draw();
  }

  carry(carried: boolean): void {
    this.carried = carried;
    this.draw();
  }

  destroy(): void {
    clearTimeout(this.acting);
    for (const timer of this.timers.splice(0)) clearTimeout(timer);
    this.element.remove();
  }
}

/** A built-in pack's dress for this day, if it has one. */
export function dressFor(pack: AvatarPack, now: Date): string | undefined {
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = `${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const full = `${now.getFullYear()}-${day}`;
  return pack.days?.find(d => d.on.includes(day) || d.on.includes(full))?.image;
}

/**
 * 鲸鱼娘's pictures (assets/whale.json, made by scripts/make-whale-pack.mjs). They are large, so
 * each place that shows her hands them over once (the extension reads its copy, the desktop pet
 * and the site bundle theirs); until then 'whale' is the drawn stand-in below.
 */
let whalePack: AvatarPack | undefined;
export function useWhalePack(pack: AvatarPack | null | undefined): void {
  // A build without her pictures (open source ships `null`): the drawn stand-in stays.
  if (pack && typeof pack === 'object' && pack.states) whalePack = pack;
}

/**
 * A click that came from no pointer: a screen reader, voice control or switch pressing the element
 * sends only `click`. Real clicks are handled by their pointer events, which know a drag from a click.
 */
export function onAssistedClick(element: HTMLElement, run: () => void): void {
  let pointer = false;
  element.addEventListener('pointerdown', () => (pointer = true));
  for (const type of ['pointerup', 'pointercancel'])
    // The click of a real press follows at once.
    element.addEventListener(type, () => setTimeout(() => (pointer = false), 50));
  element.addEventListener('click', () => {
    if (!pointer) run();
  });
}

export function createAvatar(kind: AvatarKind | AvatarPack, doc: Document = document): AvatarRenderer {
  if (kind === 'whale' && whalePack) return new PackAvatar(doc, whalePack);
  // A build without her draws AmphionLive for a setting that still names her.
  if (kind === 'whale' && !WHALE_SVG) kind = 'pet';
  return typeof kind === 'object' ? new PackAvatar(doc, kind) : new Avatar(doc, kind, kind === 'orb' ? 56 : kind === 'whale' ? 88 : 84);
}

/** What the status pill says for each phase; empty means no pill. */
export const PHASE_LABEL: Record<Phase, string> = {
  off: '',
  get starting() { return t('正在连接'); },
  get listening() { return t('正在听'); },
  get standby() { return t('待机'); },
  get thinking() { return t('正在想'); },
  get working() { return t('正在办'); },
  get speaking() { return t('正在说'); },
  get confirm() { return t('等你确认'); },
  get error() { return t('出错了'); },
};
