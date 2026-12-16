/**
 * Words that are about the page in front of the user, whatever the model makes of them: a question
 * about what is on it, or something to do on it. Narrow on purpose: what it misses is still the
 * model's to decide, what it takes is handed to the executor even when the model answers by itself.
 */

/** 页面 as recognition also writes it (业面, 叶面). */
const PAGE = '(?:[页业叶]面|网页|网站|屏幕|界面|表单|表格|文章)';
const WHAT = '(?:什么|啥|哪些|多少|几个|吗|没有|没)';

const PATTERNS = [
  // 你看到了什么, 你能看见啥, 看得到吗
  new RegExp(`(?:你|您)(?:们)?(?:现在|这边|能|能不能|可以|都|还)*看(?:到|见|得到|得见|不看得到)了?(?:些|的是|这个)?.{0,4}${WHAT}`),
  new RegExp(`^看(?:到|见|得到|得见)了?(?:些)?${WHAT}`),
  // 这个页面讲了什么, 当前网页有哪些按钮, 页面上写了啥
  new RegExp(`(?:这|当前|现在|眼前|本)(?:一)?(?:个|张|篇)?${PAGE}.{0,10}(?:${WHAT}|干嘛|怎么|总结|介绍|意思)`),
  new RegExp(`${PAGE}(?:上|里|上面|里面|中).{0,8}${WHAT}`),
  // 这上面写的什么, 这里有什么
  new RegExp(`(?:这上面|这里面|这里|这儿|上面|这个|这)(?:写|讲|说|显示|介绍|都?有)(?:的|了|着)?(?:是)?(?:些)?(?:什么|啥|哪些)`),
  // 帮我总结一下, 读一下这个页面
  /^(?:请|帮我|给我|你|再)*(?:总结|概括|归纳)(?:一下|下)?(?:吧|呗|(?:这|当前|页|业面|叶面|网页|内容|全文).*)?$/,
  new RegExp(`^(?:请|帮我|给我|你|再)*(?:读|念|看|讲讲|介绍)(?:一下|下|一读)?(?:这|当前)(?:一)?(?:个|张|篇)?(?:${PAGE}|页)`),
  // 点一下提交按钮, 往下滚动一点, 在搜索框里输入上海
  /^(?:请|帮我|给我|你|再|麻烦)*(?:点|点击|按)(?:一下|下|击)?.{1,16}(?:按钮|链接|菜单|选项|标签|图标)/,
  /^(?:请|帮我|给我|你|再|页面|麻烦)*(?:往|向)?(?:上|下)?(?:滚动|滚|滑动|滑|翻)(?:一点|一下|一屏|一页|到)/,
  /^(?:请|帮我|给我|你|再|麻烦)*(?:往|向)(?:上|下)(?:滚|滑|翻|拉)/,
  /^(?:请|帮我|给我|你|麻烦)*在.{1,12}(?:框|栏|里|中)(?:里|中)?(?:填|输入|写)/,
  // 帮我填这张报销单, 把这个表提交了
  /^(?:请|帮我|给我|你|麻烦|把)*(?:填|填写|填一下|填好|提交)(?:一下|好)?(?:这|当前|这个|下面|页面上)/,
];
const NOT = /(?:不要|不用|别|先别|不必)(?:再)?(?:点|按|滚|滑|翻|填|输入|读|念|总结|看)|(?:能|会|可以)(?:帮我)?(?:做|干)(?:些)?(?:什么|啥|哪些)/;

export const bare = (text: string) => text.replace(/[\s。．.,，、！!？?；;：:~～…"'“”‘’「」]/g, '').toLowerCase();

export function isPageRequest(text: string): boolean {
  const words = bare(text);
  return words.length >= 3 && words.length <= 60 && !NOT.test(words) && PATTERNS.some(p => p.test(words));
}

/** The session's own words (stop, yes or no, standby, waking): never more words for a task. */
const CONTROL = /^(?:你|小安|先|就|请)*(?:停|停止|停下|停下来|取消|别做了|不做了|算了|不用了|不用|不要|不行|拒绝|不提交|不同意|退下|下去|休息|休息一下|去休息|待机|没事|走吧|stop|cancel)(?:吧|了)?$|^(?:确认|确认提交|同意)$|^(?:[小晓筱肖][安按鞍岸庵俺]){1,2}/;
const ACK = /^(?:嗯|啊|哦|噢|喔|呃|额|唉|哎|对|是|是的|好|好的|好吧|行|可以|没问题|谢谢|谢谢你|ok|等等|等一下)+$/;

/** Whether words said while a task runs, or after DSH asked something, are more words for it. */
export function isFollowUp(text: string, state: 'open' | 'asked'): boolean {
  const words = bare(text);
  if (!words || CONTROL.test(words)) return false;
  return state === 'asked' || (words.length >= 2 && !ACK.test(words));
}

/** Whether what was delegated before the words were over is only the first of them. */
export function isCutShort(delegated: string, said: string): boolean {
  const [part, whole] = [bare(delegated).length, bare(said).length];
  return whole - part >= 8 && part < whole * 0.6;
}

/** 「我这边看不到页面内容」: what the model says of itself before it delegates after all. */
export function isDenial(text: string): boolean {
  return /(?:看不到|看不见|没法看|无法看|不能看|做不到|没办法|无法操作|没法操作|不能操作|操作不了)|(?:打开的|你的).{0,6}(?:页面|网页)是(?:什么|哪)/.test(text);
}

const DIGIT: Record<string, number> = {零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9};
const UNIT: Record<string, number> = {十: 10, 百: 100, 千: 1000, 万: 10000};
/** 两千三百六十 → 2360, as the model writes what was said. */
export function digits(text: string): string {
  return text.replace(/[零〇一二两三四五六七八九十百千万]{2,}|[十百千万]/g, run => {
    let total = 0, section = 0, digit = 0;
    for (const c of run) {
      if (c in DIGIT) digit = DIGIT[c]!;
      else if (c === '万') { total += (section + digit) * 10000; section = 0; digit = 0; }
      else { section += (digit || 1) * UNIT[c]!; digit = 0; }
    }
    return String(total + section + digit);
  });
}

/** Whether `passed` carries most of `said` (half of its two-character pieces). */
export function covers(passed: string, said: string): boolean {
  const own = digits(bare(passed)), w = digits(bare(said));
  if (w.length < 2) return own.includes(w);
  let hit = 0, all = 0;
  for (let i = 0; i + 2 <= w.length; i++, all++) if (own.includes(w.slice(i, i + 2))) hit++;
  return hit * 2 >= all;
}

/** 「小安小安」 (the old wake words) and their homophones, at the start: not taken as unclear. */
export const WAKE_WORDS = /^(?:[小晓筱肖][安按鞍岸庵俺]){2}/;

/** A word or two that asks for nothing: 「对象」 heard for 「退下」. */
export function isUnclear(text: string): boolean {
  const words = bare(text);
  return words.length > 0 && words.length <= 4 && !WAKE_WORDS.test(words) && !isPageRequest(text) && !/[点按滚翻填输搜找读看开关提交打]/.test(words);
}

const COMMON = new Set(['一下', '帮我', '我在', '这个', '那个', '什么', '页面', '网页', '可以', '你说', '在呢', '现在', '需要', '一个', '还有', '的话']);
/** Whether `text` takes up what one of `said` was about: at least two of their two-character pieces. */
export function mentions(text: string, said: string[]): boolean {
  const own = bare(text);
  if (!own) return false;
  const pieces = new Set<string>();
  for (const s of said) {
    const w = bare(s);
    for (let i = 0; i + 2 <= w.length; i++) if (!COMMON.has(w.slice(i, i + 2))) pieces.add(w.slice(i, i + 2));
  }
  let hits = 0;
  for (const p of pieces) if (own.includes(p) && ++hits >= 2) return true;
  return false;
}

/** 「要我做点什么吗？」: an offer, not a question about the task. */
const OFFER = /(?:要我|需要我|要不要我|还有什么|还需要|还要|有什么).{0,14}[？?]?\s*$/;

/** Whether a result leaves something for the user to answer: a question anywhere in it, or what is still missing (「还差金额和事由。」). */
export function asksUser(text: string): boolean {
  const all = text.trim();
  if (/(?:请|麻烦|需要)(?:你|您)?.{0,8}(?:告诉|说|提供|补充|确认|选)|(?:告诉|发给)我/.test(all)) return true;
  if (/(?:还|就|只)(?:差|缺|剩)|还没有?填|说(?:一下|一句|下)(?:吧|呗|就行|就好)?[。！!]?$|说(?:一下|一句)(?:就行|就好)|还(?:需要|要)(?!我|帮|别的|其他|什么)|(?:以下|这些|这几|几)(?:项|个|样)?(?:信息|内容)|(?:没有|缺少?)(?:填|写)?.{0,10}(?:信息|内容)|(?:是|填)(?:多少|什么|哪)/.test(all)) return true;
  return all.split(/(?<=[。！!？?\n])/).some(sentence => /[？?]\s*$/.test(sentence.trim()) && !OFFER.test(sentence.trim()));
}
