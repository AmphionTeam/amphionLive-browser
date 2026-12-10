/**
 * The Amphion TTS reads Arabic digits one by one (「2360」→「二三六零」). Before synthesis, numbers
 * in Chinese text are spelled the way they are said: amounts and counts as values, years, phone
 * and code-like numbers digit by digit.
 */

const DIGITS = '零一二三四五六七八九';
const SMALL_UNITS = ['', '十', '百', '千'];
const BIG_UNITS = ['', '万', '亿', '万亿'];

/** Digit by digit: 2026 → 二零二六. */
export function digitsOf(text: string): string {
  return text.replace(/\d/g, d => DIGITS[Number(d)]!);
}

/** An integer as a value: 2360 → 两千三百六十, 10 → 十, 100005 → 十万零五. */
export function integerOf(digits: string): string {
  const trimmed = digits.replace(/^0+(?=\d)/, '');
  if (trimmed === '0') return '零';
  if (trimmed.length > 16) return digitsOf(trimmed);
  const groups: string[] = [];
  for (let end = trimmed.length; end > 0; end -= 4) groups.unshift(trimmed.slice(Math.max(0, end - 4), end));
  let out = '';
  let zero = false;
  groups.forEach((group, index) => {
    const unit = BIG_UNITS[groups.length - 1 - index]!;
    if (/^0+$/.test(group)) {
      zero = out !== '';
      return;
    }
    const padded = group.padStart(4, '0');
    let part = '';
    for (let i = 0; i < 4; i++) {
      const d = Number(padded[i]);
      if (d === 0) {
        if (part || out) zero = true;
        continue;
      }
      if (zero && (part || out)) part += '零';
      zero = false;
      part += DIGITS[d]! + SMALL_UNITS[3 - i]!;
    }
    out += part + unit;
    // Zeros at the end of a group are not said; the next group's leading zeros are.
    zero = false;
  });
  // 一十 at the very start is said 十; 二 before 千/百/万/亿 at the start of a group is said 两.
  out = out.replace(/^一十/, '十').replace(/(^|零|[万亿])二(?=[千百万亿])/g, '$1两');
  return out;
}

function numberOf(value: string): string {
  const [whole, fraction] = value.replace(/,/g, '').split('.');
  const spoken = integerOf(whole!);
  return fraction ? `${spoken}点${digitsOf(fraction)}` : spoken;
}

/** Rewrites the numbers in `text` for speaking. Text without digits is returned as it is. */
export function speakNumbers(text: string): string {
  if (!/\d/.test(text)) return text;
  return (
    text
      // Times and dates: 14:30 → 十四点三十分; 2026-11-25 is read as a date below.
      .replace(/(\d{1,2}):(\d{2})(?!\d)/g, (_, h: string, m: string) => `${integerOf(h)}点${m === '00' ? '整' : `${m.startsWith('0') ? '零' : ''}${integerOf(m)}分`}`)
      .replace(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/g, (_, y: string, mo: string, d: string) => `${digitsOf(y)}年${integerOf(mo)}月${integerOf(d)}日`)
      // Years: 2026年 → 二零二六年.
      .replace(/(\d{4})(?=\s*年)/g, y => digitsOf(y))
      // Percentages: 12.5% → 百分之十二点五.
      .replace(/(\d+(?:\.\d+)?)\s*%/g, (_, n: string) => `百分之${numberOf(n)}`)
      // Long digit runs (phone numbers, codes, IDs) and numbers with a leading zero: digit by digit.
      .replace(/\d{7,}|\b0\d+/g, run => digitsOf(run))
      // Everything else is a value: 2,360.50 → 两千三百六十点五零.
      .replace(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g, n => numberOf(n))
  );
}
