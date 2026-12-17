/**
 * The open-source build's distribution.ts (open-source/export.mjs puts it in that file's place): no
 * company service. Fill in your own to offer them; see the comments in the interface for what each is.
 */
export interface Distribution {
  /** Speech synthesis (POST {ttsBase}/tts-api/v1/audio/speech) used when nothing else is filled in; '' none: the system voice. */
  ttsBase: string;
  /** An AmphionLive realtime-voice gateway (full duplex, accounts); '' none. */
  gateway: string;
  /** A single sign-in in front of the gateway's accounts; '' none. */
  ssoHost: string;
  /** Where releases are published (…/dsh-plugin.json); '' none: no update check. */
  site: string;
  /** The DSH app people have on their computer, as named to them. */
  /** The product after the AmphionLive wordmark at the top of its pages: 「AmphionLive Browser」, 「AmphionLive Browser」. */
  productName: string;
  /** A newer version: where its number is read ({"version": …}), the page that has it, and how to take it up, as told to people; check '' : not looked for. */
  updates: {check: string; page: string; how: string};
  /** The address a trial user writes to for more time ('' : the hosted service's admins are reached otherwise). */
  moreTimeEmail: string;
  /** The community to ask for more time in as well ('' : none). */
  moreTimeUrl: string;
  /** An ordinary page to try AmphionLive on, opened when setting up is done ('' : none). */
  tryPage: string;
  dshApp: string;
  /** Check for the optional local DSH server before opening a WebSocket. */
  probeDshHttp: boolean;
  /** How that app is told to let the assistant in, as told to people. */
  dshAdd: string;
  /** An account login, as named to people; '' none. */
  login: string;
  /** Where else the desktop pet is switched on, before 「工具栏的 AmphionLive」 ('' nowhere else). */
  petSwitch: string;
  /** How the desktop pet gets onto this computer, as told to people. */
  petInstall: string;
  /** The avatar people get until they pick one: 'whale', 'pet' (AmphionLive), 'night', 'robot' or 'orb'. */
  avatar: 'orb' | 'pet' | 'night' | 'robot' | 'whale';
  /** Until people choose: every site may be read and operated (true), or each is asked about at its first use. */
  allSites: boolean;
  /** The voice model operates the page itself for small steps (page/model-tools.ts), delegating the rest; false: everything about the page goes to the executor. */
  modelPageTools: boolean;
  /** Only full duplex (AmphionLive): no three-stage conversation and no other recognition, model or voice; true for the open edition. */
  duplexOnly: boolean;
  /** English shown where the browser's language is not Chinese (i18n.ts); false: always Chinese. */
  english: boolean;
  /** The language before one is picked: English, or the browser's ('en' | 'browser'). */
  defaultLang: 'en' | 'browser';
  /** AmphionLive's hosted DSH for a 4Hz account (its pass comes with the call through 4Hz's APIHub); '' none. */
  fourhzDsh: string;
}

export const DISTRIBUTION: Distribution = {
  ttsBase: '',
  gateway: 'https://live.amphiondev.com', // AmphionLive's hosted accounts: 企业登录 or an invite, on its own page
  ssoHost: 'https://live.amphiondev.com/xiaoan/sso', // 企业登录 in Chrome's sign-in window: the service sends on to the sign-in page
  site: '',
  productName: 'Browser',
  updates: {check: 'https://browser.amphiondev.com/version.json', page: 'https://browser.amphiondev.com/', how: '用安装命令装的：再运行一次安装命令，会自己换上。拖入安装包装的：在下载页下载新的安装包，拖到 Chrome 扩展程序页上。'},
  moreTimeEmail: 'dev-team@anfeiweng.com',
  moreTimeUrl: 'https://discord.com/invite/drhW7ajqAG',
  tryPage: 'https://browser.amphiondev.com/',
  dshApp: 'DSH',
  probeDshHttp: true,
  dshAdd: '在 DSH 会话里执行 /browser-link pair，把配对码填到设置里（用 pnpm install-local 装的不用配对）',
  login: '账号登录',
  petSwitch: '',
  avatar: 'whale', // 鲸鱼娘, from the hosted service (extension whale.ts); the hamster is drawn until she arrives
  allSites: true, // active conversations can follow the user across sites; explicit blocks win
  modelPageTools: true,
  fourhzDsh: '', // a 4Hz account's trial stays the service's own business: not offered here
  duplexOnly: true, // AmphionLive only: no three-stage conversation, no other voice service
  english: true, // English until 「中文」 is picked in the header (i18n.ts)
  defaultLang: 'en',
  petInstall: '运行 pnpm install-local',
};
