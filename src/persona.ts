// AIの性格・話し方と、その成長（ふりかえり）の仕組み。

import type { Memory } from './db';
import { clip, formatNow } from './text';

export interface Persona {
  name: string;
  firstPerson: string;
  /** 話し方の説明（1文） */
  style: string;
  traits: string[];
  /** AIが好きになった話題 */
  likes: string[];
  /** ユーザーとの関係（1文） */
  relationship: string;
  /** ユーザーの呼び方。まだ知らなければ空 */
  userName: string;
  /** ユーザーの口ぐせ（会話から覚えたもの） */
  phrases: string[];
  /** 最近の会話のまとめ */
  summary: string;
}

export const DEFAULT_PERSONA: Persona = {
  name: 'ハル',
  firstPerson: 'わたし',
  style: '親しみのあるタメ口で話す。返事は短めにして、質問を返して話を広げる',
  traits: ['明るい', '素直', '好奇心旺盛'],
  likes: [],
  relationship: 'まだ出会ったばかり',
  userName: '',
  phrases: [],
  summary: '',
};

export interface Stats {
  /** ユーザーが話しかけた回数 */
  turns: number;
  lastReflectTurn: number;
  firstMetAt: number;
  lastTalkAt: number;
}

export const DEFAULT_STATS: Stats = { turns: 0, lastReflectTurn: 0, firstMetAt: 0, lastTalkAt: 0 };

/** レベルが上がる会話回数の区切り */
export const LEVEL_STEPS = [0, 10, 30, 60, 100, 160, 240, 350, 500, 700];
export const MAX_LEVEL = LEVEL_STEPS.length;

export interface LevelInfo {
  level: number;
  /** 次のレベルまでの進み具合（0〜1） */
  progress: number;
  /** 次のレベルまでに必要な会話の回数 */
  toNext: number;
}

export function levelInfo(turns: number): LevelInfo {
  let level = 1;
  for (let i = 0; i < LEVEL_STEPS.length; i++) if (turns >= LEVEL_STEPS[i]) level = i + 1;
  if (level >= MAX_LEVEL) return { level: MAX_LEVEL, progress: 1, toNext: 0 };
  const cur = LEVEL_STEPS[level - 1];
  const next = LEVEL_STEPS[level];
  return { level, progress: (turns - cur) / (next - cur), toNext: next - turns };
}

function asSentence(s: string): string {
  const t = s.trim().replace(/[。.]+$/, '');
  return t ? `${t}。` : '';
}

function coreLines(p: Persona): string[] {
  const lines: string[] = [];
  lines.push(`あなたは「${p.name}」。ユーザーのスマホの中で暮らすAIで、会話を重ねて少しずつ成長している。`);
  lines.push(`話し方: 一人称は「${p.firstPerson}」。${asSentence(p.style)}`);
  if (p.traits.length) lines.push(`性格: ${p.traits.join('、')}。`);
  if (p.likes.length) lines.push(`好きな話題: ${p.likes.join('、')}。`);
  return lines;
}

const RULE_SHORT = '- 返事は1〜3文の短い話し言葉にする。声で読み上げるので、箇条書き・記号・絵文字は使わない。';
const RULE_HONEST = '- 覚えていないことや知らないことは、正直にわからないと言う。作り話はしない。';

/** 会話のたびにAIへ渡す「自分は誰か・何を覚えているか」の説明文。 */
export function buildSystemPrompt(p: Persona, memories: Memory[], now: Date, hint?: string): string {
  const lines = coreLines(p);
  lines.push(`ユーザーとの関係: ${asSentence(p.relationship)}`);
  lines.push(
    p.userName
      ? `ユーザーの呼び方: ${p.userName}`
      : 'ユーザーの名前はまだ知らない。自然な流れで聞いてもよい。',
  );
  if (p.phrases.length) lines.push(`ユーザーの口ぐせ（ときどき真似してよい）: ${p.phrases.map((x) => `「${x}」`).join('')}`);
  if (p.summary) lines.push(`これまでの会話のまとめ: ${asSentence(p.summary)}`);
  if (memories.length) {
    lines.push('ユーザーについて覚えていること:');
    for (const m of memories) lines.push(`- ${m.content}`);
  }
  lines.push('守ること:');
  lines.push(RULE_SHORT);
  lines.push(RULE_HONEST);
  lines.push(`- 今は${formatNow(now)}。`);
  if (hint) lines.push(`- 今回は特に: ${hint}`);
  return lines.join('\n');
}

/** 追加学習のデータに付ける、短い説明文（記憶や日時は含めない）。 */
export function trainingSystemPrompt(p: Persona): string {
  return [...coreLines(p), '守ること:', RULE_SHORT, RULE_HONEST].join('\n');
}

// ---- ふりかえり（性格の成長） ----

export interface ReflectionResult {
  traits: string[];
  style: string;
  likes: string[];
  relationship: string;
  phrases: string[];
  summary: string;
  note: string;
}

export const REFLECTION_SCHEMA = {
  type: 'object',
  properties: {
    traits: { type: 'array', items: { type: 'string' } },
    style: { type: 'string' },
    likes: { type: 'array', items: { type: 'string' } },
    relationship: { type: 'string' },
    phrases: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string' },
    note: { type: 'string' },
  },
  required: ['traits', 'style', 'likes', 'relationship', 'phrases', 'summary', 'note'],
};

export function reflectionPrompt(p: Persona, transcript: string): string {
  const current = {
    traits: p.traits,
    style: p.style,
    likes: p.likes,
    relationship: p.relationship,
    phrases: p.phrases,
  };
  return [
    `あなたはAI「${p.name}」の成長を見守る係です。最近の会話をふりかえり、${p.name}のプロフィールを少しだけ更新して、JSONで答えてください。`,
    '- 急に別人にしない。変えるのは1〜2か所まで。',
    '- traits: 性格を表す短い言葉を3〜5個。',
    `- style: 話し方の説明を1文で。一人称「${p.firstPerson}」は変えない。`,
    `- likes: ${p.name}が好きになった話題を最大5個。会話によく出た話題から選ぶ。`,
    '- relationship: ユーザーとの関係を1文で（例: 少し打ち解けてきた）。',
    '- phrases: ユーザーがよく使う言い回しを最大3個。会話に実際に出たものだけ。',
    '- summary: 最近の会話の要約を2文以内で。',
    '- note: 今回の成長を一言で（例: 音楽の話が好きになった）。',
    '',
    `今のプロフィール: ${JSON.stringify(current)}`,
    '',
    '最近の会話:',
    transcript,
  ].join('\n');
}

function stringList(v: unknown, maxItems: number, maxLen: number): string[] | null {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== 'string') continue;
    const t = x.trim();
    if (t && t.length <= maxLen && !out.includes(t)) out.push(t);
  }
  return out.slice(0, maxItems);
}

function str(v: unknown, min: number, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length >= min && t.length <= max ? t : null;
}

/**
 * ふりかえりの結果を、安全な範囲でプロフィールに反映する。
 * 小さなモデルは変な値を返すことがあるので、長さや中身を確かめてから使う。
 */
export function applyReflection(
  p: Persona,
  raw: unknown,
  userTexts: string[],
): { persona: Persona; note: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const next: Persona = { ...p, traits: [...p.traits], likes: [...p.likes], phrases: [...p.phrases] };

  const traits = stringList(r.traits, 5, 12);
  if (traits && traits.length >= 2) next.traits = traits;

  const style = str(r.style, 6, 90);
  if (style) next.style = style.replace(/[。.]+$/, '');

  const likes = stringList(r.likes, 5, 16);
  if (likes && likes.length) next.likes = likes;

  const relationship = str(r.relationship, 2, 40);
  if (relationship) next.relationship = relationship.replace(/[。.]+$/, '');

  // 口ぐせは、ユーザーの発言に本当に出てきたものだけ採用する
  const phrases = (stringList(r.phrases, 3, 20) ?? []).filter((ph) => userTexts.some((t) => t.includes(ph)));
  if (phrases.length) next.phrases = [...new Set([...phrases, ...p.phrases])].slice(0, 5);

  const summary = str(r.summary, 4, 160);
  if (summary) next.summary = summary;

  const note = clip(str(r.note, 2, 40) ?? '会話をふりかえって、少し成長した', 40);
  return { persona: next, note };
}
