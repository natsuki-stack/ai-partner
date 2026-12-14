// 記憶の仕組み：覚える・思い出す・忘れる。
// 日本語は単語の区切りがないので、「2文字ずつのかたまり」がどれだけ重なるかで似ている度合いを測ります。
// 追加のダウンロードが要らず、スマホでも軽く動く方法です。

import { RECALL_LIMIT } from './config';
import { db, type Memory, type MemoryKind } from './db';
import { resolveRelativeDates } from './text';

export const KIND_LABEL: Record<MemoryKind, string> = {
  profile: 'あなたのこと',
  like: '好きなもの・苦手なもの',
  event: '予定・できごと',
  knowledge: '教わったこと',
  other: 'そのほか',
};

export const KIND_ORDER: MemoryKind[] = ['profile', 'like', 'event', 'knowledge', 'other'];

// ---- 似ている度合い ----

const PUNCT = /[\s、。，．,.!！?？「」『』（）()［］[\]【】・:：;；"'“”‘’〜~…]/g;

function normalize(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/ユーザー/g, '').replace(PUNCT, '');
}

const gramCache = new Map<string, Map<string, number>>();

function grams(s: string): Map<string, number> {
  const cached = gramCache.get(s);
  if (cached) return cached;
  const t = normalize(s);
  const m = new Map<string, number>();
  if (t.length === 1) m.set(t, 1);
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  if (gramCache.size > 4000) gramCache.clear();
  gramCache.set(s, m);
  return m;
}

function cosine(a: Map<string, number>, b: Map<string, number>): number {
  if (!a.size || !b.size) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const v of a.values()) na += v * v;
  for (const v of b.values()) nb += v * v;
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  for (const [k, v] of small) dot += v * (large.get(k) ?? 0);
  return dot / Math.sqrt(na * nb);
}

/** 2つの文がどれだけ似ているか（0〜1） */
export function similarity(a: string, b: string): number {
  return cosine(grams(a), grams(b));
}

// ---- 言い方の調整 ----

/** 「私の〜」を「ユーザーの〜」に直す（AIが自分のことと勘違いしないように）。 */
export function toThirdPerson(s: string): string {
  return s
    .replace(/(私|わたし|あたし|僕|ぼく|俺|おれ|オレ|自分)(の|は|が|も|って|に|を|と)/gu, 'ユーザー$2')
    .replace(/うち(の|は)/gu, 'ユーザー$1');
}

function tidy(s: string): string {
  let t = s.trim().replace(/^(ねえ|ねぇ|あのさ|あのね|えっと|じゃあ|それと)[、,\s]*/u, '');
  t = t.replace(/[。．.!！、,\s]+$/u, '');
  // 「〜。それ覚えて」の「それ」など、指す言葉だけが最後に残った場合は取り除く
  t = t.replace(/[。．.!！、,\s]+(それ|これ|あれ)(を|は)?$/u, '');
  t = t.replace(/(っていうこと|ということ|っていうの|というの|ってやつ|ってこと|のこと|こと)$/u, '');
  t = t.replace(/(だから|なので|から|ので)$/u, '');
  t = t.replace(/(なんだよね|なんだよ|なんだ|だよね|だよ|だね|です|だ|よ|ね)$/u, '');
  t = t.replace(/[。．.!！、,\s]+$/u, '');
  return t.trim();
}

// ---- 「覚えて」「忘れて」の聞き取り ----

// 「覚えて」「覚えておいて」「覚えといて」「記憶して」「メモして」など
const TEACH_VERB = '(?:(?:覚え|おぼえ|憶え)(?:ておいて|といて|とって|とけ|てて|て)|記憶して|メモして|メモっといて)';
const TEACH_SUFFIX = '(?:ほしい|欲しい|ください|くれる|くれない|もらえる|ね)?';
// 「こと」の「と」を助詞と取り違えないよう、「〜こと」系を先に並べる
const TEACH_TAIL = new RegExp(
  `^(.*?)(?:っていうことを|ということを|っていうこと|ということ|ってことを|ってこと|のことを|のこと|なことを|なこと|ことを|こと|って|と|を|は|も)?[、,\\s]*(?:ちゃんと|しっかり|ずっと)?${TEACH_VERB}${TEACH_SUFFIX}[?？]?[ねよな]?[。．.!！〜ー\\s]*$`,
  'u',
);
const TEACH_HEAD = new RegExp(
  `^(?:これ|これを|次のこと|次のことを|今から言うこと|今から言うことを)?[、,\\s]*${TEACH_VERB}${TEACH_SUFFIX}(?:んだけど|んだけれど|けど)?[:：、,。\\s]+(.+)$`,
  'u',
);
/** 「それ」「今の」など、直前の話を指す言い方 */
const POINTER = /^(それ|これ|あれ|今の|いまの|さっきの|今言ったこと|いま言ったこと)$/u;

export type TeachRequest = { kind: 'content'; content: string } | { kind: 'previous' };

/**
 * 「〜を覚えて」と頼まれたら、その内容を返す。
 * 「それ覚えて」のように直前の話を指しているときは { kind: 'previous' }。頼まれていなければ null。
 */
export function parseTeach(text: string, now = new Date()): TeachRequest | null {
  const t = text.trim();
  const m = TEACH_HEAD.exec(t) ?? TEACH_TAIL.exec(t);
  if (!m) return null;
  const raw = (m[1] ?? '').trim().replace(/[。．.!！、,\s]+$/u, '');
  if (POINTER.test(raw)) return { kind: 'previous' };
  const content = tidy(raw);
  if (content.length < 2) return null;
  return { kind: 'content', content: resolveRelativeDates(toThirdPerson(content), now) };
}

/** 覚える文を整える（「私の」→「ユーザーの」、「明日」→日付）。 */
export function normalizeFact(text: string, now = new Date()): string {
  return resolveRelativeDates(toThirdPerson(tidy(text)), now);
}

/** 記憶は AI から見た書き方（「ユーザーは〜」）で保存し、画面では「あなたは〜」と表示する */
export function forDisplay(text: string): string {
  return text.replace(/ユーザー/g, 'あなた');
}

/** 画面で入力・修正された文を、保存する形（「ユーザーは〜」）に戻す */
export function fromDisplay(text: string, now = new Date()): string {
  return resolveRelativeDates(toThirdPerson(text.trim()).replace(/あなた/g, 'ユーザー'), now);
}

const FORGET =
  /^(.*?)(?:のこと|こと)?(?:は|を|も)?[、,\s]*(?:もう)?(?:忘れて|わすれて)(?:いいよ|いいから|いい|ください|ほしい|欲しい|くれる|もらえる)?[?？]?[ねよ]?[。．.!！〜ー\s]*$/u;

/** 最後に覚えたものを指す言い方 */
const LAST_REF = /^(さっきの|さっき覚えたの|さっきのやつ|今の|いまの|それ|今覚えたの)$/u;

/**
 * 「〜を忘れて」と頼まれたら、忘れる対象の言葉を返す。
 * 対象が言われていなければ空文字、頼まれていなければ null。
 */
export function parseForget(text: string): string | null {
  const m = FORGET.exec(text.trim());
  if (!m) return null;
  return tidy(m[1] ?? '');
}

// ---- 保存・思い出し・削除 ----

/** 記憶を追加する。ほぼ同じ内容がすでにあれば、新しい内容で上書きする。 */
export async function addOrMerge(
  kind: MemoryKind,
  content: string,
  source: Memory['source'],
): Promise<{ memory: Memory; merged: boolean }> {
  const all = await db.memories.toArray();
  let best: Memory | null = null;
  let bestScore = 0;
  for (const m of all) {
    const s = similarity(m.content, content);
    if (s > bestScore) {
      bestScore = s;
      best = m;
    }
  }
  const now = Date.now();
  if (best && bestScore >= 0.72) {
    const updated: Memory = { ...best, content, updatedAt: now, kind: source === 'auto' ? kind : best.kind };
    await db.memories.put(updated);
    return { memory: updated, merged: true };
  }
  const memory: Memory = { kind, content, source, createdAt: now, updatedAt: now, hits: 0, lastUsedAt: 0 };
  memory.id = await db.memories.add(memory);
  return { memory, merged: false };
}

function monthDay(d: Date): string {
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 今の話題に関係がありそうな記憶を思い出す。 */
export async function recall(query: string, limit = RECALL_LIMIT, now = new Date()): Promise<Memory[]> {
  const all = await db.memories.toArray();
  if (!all.length) return [];
  const picked = new Map<number, Memory>();

  // 1. 呼び名など、本人についての基本的な記憶を少しだけ
  const core = all
    .filter((m) => m.kind === 'profile')
    .sort((a, b) => b.hits - a.hits || b.updatedAt - a.updatedAt)
    .slice(0, 2);
  for (const m of core) picked.set(m.id!, m);

  // 2. 今日・明日の予定
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const days = [monthDay(now), monthDay(tomorrow)];
  for (const m of all) {
    if (picked.size >= limit) break;
    if (days.some((d) => m.content.includes(d))) picked.set(m.id!, m);
  }

  // 3. 今の話題に近いもの
  const q = grams(query);
  const scored = all.map((m) => ({ m, s: cosine(q, grams(m.content)) })).sort((a, b) => b.s - a.s);
  for (const { m, s } of scored) {
    if (picked.size >= limit || s < 0.12) break;
    picked.set(m.id!, m);
  }

  const result = [...picked.values()];
  const ts = now.getTime();
  await db.memories.bulkPut(result.map((m) => ({ ...m, hits: m.hits + 1, lastUsedAt: ts })));
  return result;
}

/** 言われた内容にいちばん近い記憶を削除し、削除した記憶を返す（元に戻せるように）。 */
export async function forgetBest(query: string): Promise<Memory | null> {
  const all = await db.memories.toArray();
  if (!all.length) return null;
  let target: Memory | null = null;
  if (LAST_REF.test(query)) {
    target = all.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
  } else {
    let bestScore = 0;
    for (const m of all) {
      const s = similarity(m.content, query);
      if (s > bestScore) {
        bestScore = s;
        target = m;
      }
    }
    if (bestScore < 0.25) target = null;
  }
  if (target?.id !== undefined) await db.memories.delete(target.id);
  return target;
}

// ---- 会話から自動で覚える ----

export const EXTRACT_SCHEMA = {
  type: 'object',
  properties: {
    memories: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['profile', 'like', 'event', 'other'] },
          content: { type: 'string' },
        },
        required: ['kind', 'content'],
      },
    },
    user_name: { type: 'string' },
  },
  required: ['memories', 'user_name'],
};

export function extractionPrompt(userText: string, aiText: string, aiName: string): string {
  return [
    '次の会話から、ユーザー本人について長く覚えておく価値がある事実だけを取り出して、JSONで答えてください。',
    '- 対象: 名前や呼ばれたい名前、好きなもの・苦手なもの、仕事や学校、家族やペット、予定、大事なできごと。',
    '- 対象外: あいさつ、その場かぎりの雑談、AIについての話、推測や想像。',
    '- content は「ユーザーは〜」の形の短い1文にする。',
    '- kind は profile（本人のこと）、like（好き・苦手）、event（予定・できごと）、other のどれか。',
    '- 何もなければ memories は空の配列 [] にする。',
    '- user_name は、ユーザーが自分の呼び名を言ったときだけ入れる。なければ空文字 "" にする。',
    '',
    '会話:',
    `ユーザー: ${userText}`,
    `${aiName}: ${aiText}`,
  ].join('\n');
}

const SMALL_TALK = /^(おはよう|こんにちは|こんばんは|おやすみ|ありがとう|はい|うん|そう|へえ|へー|なるほど|了解|おっけー|オッケー)/u;

/** 自動で覚える処理を走らせる価値がある発言か（短いあいさつなどは除く） */
export function worthExtracting(userText: string): boolean {
  const t = userText.trim();
  if (t.length < 6) return false;
  if (SMALL_TALK.test(t) && t.length < 14) return false;
  return true;
}

export interface ExtractionOutcome {
  added: string[];
  userName: string | null;
}

/** モデルが取り出した事実を確かめてから保存する。 */
export async function applyExtraction(raw: unknown, userText: string, now = new Date()): Promise<ExtractionOutcome> {
  const outcome: ExtractionOutcome = { added: [], userName: null };
  if (!raw || typeof raw !== 'object') return outcome;
  const r = raw as { memories?: unknown; user_name?: unknown };
  const kinds: MemoryKind[] = ['profile', 'like', 'event', 'other'];

  if (Array.isArray(r.memories)) {
    for (const item of r.memories.slice(0, 3)) {
      if (!item || typeof item !== 'object') continue;
      const { kind, content } = item as { kind?: unknown; content?: unknown };
      if (typeof content !== 'string' || !kinds.includes(kind as MemoryKind)) continue;
      const text = resolveRelativeDates(toThirdPerson(content.trim().replace(/[。.]+$/, '')), now);
      if (text.length < 4 || text.length > 80) continue;
      // 作り話を防ぐため、ユーザーの発言と言葉が重なっているものだけ覚える
      if (similarity(text, userText) < 0.12) continue;
      const { merged } = await addOrMerge(kind as MemoryKind, text, 'auto');
      outcome.added.push(merged ? `${text}（更新）` : text);
    }
  }

  if (typeof r.user_name === 'string') {
    const name = r.user_name.trim().replace(/(さん|ちゃん|くん|君|様)$/u, '');
    if (name && name.length <= 12 && userText.includes(name)) outcome.userName = name;
  }
  return outcome;
}
