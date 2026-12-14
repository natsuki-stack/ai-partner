// バックアップ（保存と復元）と、追加学習用データの書き出し。

import { SESSION_GAP_MS } from './config';
import { db, type GrowthEntry, type Memory, type Message } from './db';
import { trainingSystemPrompt, type Persona } from './persona';

interface BackupFile {
  app: 'ai-partner';
  kind: 'backup';
  version: 1;
  exportedAt: string;
  kv: { key: string; value: unknown }[];
  messages: Message[];
  memories: Memory[];
  growth: GrowthEntry[];
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/** ファイルを保存する。スマホでは共有メニュー（「ファイルに保存」など）を出す。 */
export async function saveFile(blob: Blob, filename: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([blob], filename, { type: blob.type });
  const touch = window.matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return 'shared';
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return 'cancelled';
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return 'downloaded';
}

export async function exportBackup(): Promise<{ blob: Blob; filename: string }> {
  const data: BackupFile = {
    app: 'ai-partner',
    kind: 'backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    kv: await db.kv.toArray(),
    messages: await db.messages.toArray(),
    memories: await db.memories.toArray(),
    growth: await db.growth.toArray(),
  };
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
  return { blob, filename: `ai-partner-backup-${stamp()}.json` };
}

/** バックアップから戻す。いまのデータはすべて置き換わる。 */
export async function importBackup(file: File): Promise<{ messages: number; memories: number }> {
  let data: BackupFile;
  try {
    data = JSON.parse(await file.text()) as BackupFile;
  } catch {
    throw new Error('ファイルを読み込めませんでした。このアプリで保存したバックアップを選んでください。');
  }
  if (data?.app !== 'ai-partner' || data.kind !== 'backup' || !Array.isArray(data.messages)) {
    throw new Error('このアプリのバックアップではないようです。「バックアップを保存」で作ったファイルを選んでください。');
  }
  await db.transaction('rw', [db.kv, db.messages, db.memories, db.growth], async () => {
    await Promise.all([db.kv.clear(), db.messages.clear(), db.memories.clear(), db.growth.clear()]);
    await db.kv.bulkPut(data.kv ?? []);
    await db.messages.bulkPut(data.messages ?? []);
    await db.memories.bulkPut(data.memories ?? []);
    await db.growth.bulkPut(data.growth ?? []);
  });
  return { messages: data.messages.length, memories: (data.memories ?? []).length };
}

export interface TrainingItem {
  context: { role: 'user' | 'assistant'; content: string }[];
  user: string;
  assistant: string;
  /** 直す前の返事（直した場合のみ） */
  original?: string;
  /** 1 = いいね、-1 = イマイチ、0 = 評価なし */
  rating: number;
  corrected: boolean;
  at: string;
}

/**
 * 追加学習（ファインチューニング）用に、会話を書き出す。
 * 直した返事があれば、そちらを「正解」として使う。
 */
export async function exportTraining(persona: Persona): Promise<{ blob: Blob; filename: string; count: number }> {
  const msgs = await db.messages.orderBy('createdAt').toArray();
  const items: TrainingItem[] = [];
  const text = (m: Message) => (m.role === 'assistant' ? (m.corrected ?? m.content) : m.content);
  for (let i = 1; i < msgs.length; i++) {
    const m = msgs[i];
    const prev = msgs[i - 1];
    if (m.role !== 'assistant' || prev.role !== 'user') continue;
    if (m.createdAt - prev.createdAt > SESSION_GAP_MS) continue;
    const context: TrainingItem['context'] = [];
    for (let j = i - 2; j >= 0 && context.length < 4; j--) {
      if (msgs[j + 1].createdAt - msgs[j].createdAt > SESSION_GAP_MS) break;
      context.unshift({ role: msgs[j].role, content: text(msgs[j]) });
    }
    items.push({
      context,
      user: prev.content,
      assistant: text(m),
      original: m.corrected ? m.content : undefined,
      rating: m.rating ?? 0,
      corrected: Boolean(m.corrected),
      at: new Date(m.createdAt).toISOString(),
    });
  }
  const data = {
    app: 'ai-partner',
    kind: 'training',
    version: 1,
    exportedAt: new Date().toISOString(),
    persona: {
      name: persona.name,
      firstPerson: persona.firstPerson,
      style: persona.style,
      traits: persona.traits,
      likes: persona.likes,
    },
    system: trainingSystemPrompt(persona),
    items,
  };
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
  return { blob, filename: `ai-partner-training-${stamp()}.json`, count: items.length };
}
