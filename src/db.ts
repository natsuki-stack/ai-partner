// スマホ（ブラウザ）の中にデータを保存するデータベース。
// 会話・記憶・成長の記録・設定をすべてここに置きます。サーバーには送りません。

import { Dexie, type EntityTable } from 'dexie';

export type Role = 'user' | 'assistant';

export interface Message {
  id?: number;
  role: Role;
  content: string;
  createdAt: number;
  /** 返事の評価。1 = いいね、-1 = イマイチ */
  rating?: 1 | -1;
  /** ユーザーが「こう返してほしかった」と直した返事 */
  corrected?: string;
}

export type MemoryKind = 'profile' | 'like' | 'event' | 'knowledge' | 'other';

export interface Memory {
  id?: number;
  kind: MemoryKind;
  content: string;
  /** auto = 会話から自動で、taught = 「覚えて」と頼まれて、manual = 画面から追加 */
  source: 'auto' | 'taught' | 'manual';
  createdAt: number;
  updatedAt: number;
  /** 会話で思い出した回数 */
  hits: number;
  lastUsedAt: number;
}

export interface GrowthEntry {
  id?: number;
  createdAt: number;
  kind: 'birth' | 'levelup' | 'reflect' | 'teach';
  note: string;
}

interface KV {
  key: string;
  value: unknown;
}

export const db = new Dexie('ai-partner') as Dexie & {
  messages: EntityTable<Message, 'id'>;
  memories: EntityTable<Memory, 'id'>;
  growth: EntityTable<GrowthEntry, 'id'>;
  kv: EntityTable<KV, 'key'>;
};

db.version(1).stores({
  messages: '++id, createdAt',
  memories: '++id, kind, updatedAt',
  growth: '++id, createdAt',
  kv: 'key',
});

/** 保存済みのオブジェクトを読み出す。新しい項目が増えても既定値で補う。 */
export async function loadObject<T extends object>(key: string, fallback: T): Promise<T> {
  const row = await db.kv.get(key);
  if (!row || typeof row.value !== 'object' || row.value === null) return structuredClone(fallback);
  return { ...structuredClone(fallback), ...(row.value as Partial<T>) };
}

export async function saveObject<T extends object>(key: string, value: T): Promise<void> {
  await db.kv.put({ key, value: structuredClone(value) });
}
