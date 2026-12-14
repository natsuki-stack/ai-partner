// 文字の整形まわりの小さな道具。

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

/** モデルが出力した「考え中」のタグを取り除く（Qwen 系の対策）。 */
export function stripThink(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>\s*/g, '').replace(/<think>[\s\S]*$/, '');
}

/** 返事を表示用に整える。名前の前置き（「ハル：」など）も取り除く。 */
export function cleanReply(text: string, aiName: string): string {
  let t = stripThink(text).replace(/<\/?(start_of_turn|end_of_turn|im_start|im_end)>/g, '');
  t = t.replace(/^\s+/, '');
  if (aiName) {
    const prefix = new RegExp(`^${escapeRegExp(aiName)}\\s*[：:]\\s*`);
    t = t.replace(prefix, '');
  }
  return t;
}

/** 読み上げ用に、絵文字や記号を取り除く。 */
export function forSpeech(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[*#`>_|~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 生成中の文章から、読み上げてよい「言い終わった文」を順に取り出す。
 * 文の区切りが来るたびに少しずつ読み上げることで、返事を待つ時間を短くする。
 */
export class SentenceFeeder {
  private consumed = 0;

  feed(fullText: string, final: boolean): string[] {
    const rest = fullText.slice(this.consumed);
    const out: string[] = [];
    const re = /[。！？!?\n]+/g;
    let start = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(rest))) {
      const end = m.index + m[0].length;
      const sentence = rest.slice(start, end).trim();
      if (sentence) out.push(sentence);
      start = end;
    }
    if (final && start < rest.length) {
      const tail = rest.slice(start).trim();
      if (tail) out.push(tail);
      start = rest.length;
    }
    this.consumed += start;
    return out;
  }
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function formatNow(d: Date): string {
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAYS[d.getDay()]}）${hh}:${mm}`;
}

export function formatDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 今年なら「12月14日」、それ以外は「2025年12月14日」 */
export function formatShortDate(ts: number): string {
  const d = new Date(ts);
  const md = `${d.getMonth() + 1}月${d.getDate()}日`;
  return d.getFullYear() === new Date().getFullYear() ? md : `${d.getFullYear()}年${md}`;
}

export function formatDateTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
}

function monthDay(d: Date): string {
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 「明日」「昨日」などを、実際の日付に置き換える（あとで思い出したときに日付がずれないように）。 */
export function resolveRelativeDates(text: string, now: Date): string {
  const shift = (days: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    return monthDay(d);
  };
  return text
    .replace(/明後日|あさって/g, shift(2))
    .replace(/一昨日|おととい/g, shift(-2))
    .replace(/明日|あした/g, shift(1))
    .replace(/昨日/g, shift(-1))
    .replace(/今日/g, shift(0));
}

/** JSON として読めない出力でも、中の { ... } を探して読む。 */
export function safeParseJSON(text: string): unknown | null {
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 長すぎる文字列を切り詰める */
export function clip(s: string, max: number): string {
  const t = s.trim();
  return t.length > max ? t.slice(0, max) : t;
}
