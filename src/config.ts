// アプリ全体の設定値と、選べるAIモデル（頭脳）の一覧。

export const APP_VERSION = '0.1.0';

/** モデルの系統。系統によってプロンプトの渡し方が少し違う。 */
export type ModelFamily = 'gemma' | 'qwen3' | 'lfm';

export interface ModelOption {
  /** WebLLM のモデルID（半精度シェーダーが使える端末向け） */
  id: string;
  /** 半精度シェーダーが使えない端末で代わりに使うモデルID */
  f32Id?: string;
  label: string;
  note: string;
  /** 必要なメモリのおおよその量（GB） */
  sizeGB: number;
  family: ModelFamily;
  /** スマホでも動かしやすいか */
  forPhone: boolean;
}

export const MODEL_OPTIONS: ModelOption[] = [
  {
    id: 'gemma-2-2b-jpn-it-q4f16_1-MLC',
    f32Id: 'gemma-2-2b-jpn-it-q4f32_1-MLC',
    label: 'Gemma 2 2B 日本語版',
    note: '日本語の会話がいちばん自然です。おすすめ。',
    sizeGB: 1.9,
    family: 'gemma',
    forPhone: true,
  },
  {
    id: 'Qwen3-1.7B-q4f16_1-MLC',
    f32Id: 'Qwen3-1.7B-q4f32_1-MLC',
    label: 'Qwen3 1.7B',
    note: '記憶の整理が得意なバランス型です。',
    sizeGB: 2.0,
    family: 'qwen3',
    forPhone: true,
  },
  {
    id: 'LFM2.5-1.2B-Instruct-q4f16_1-MLC',
    f32Id: 'LFM2.5-1.2B-Instruct-q4f32_1-MLC',
    label: 'LFM2.5 1.2B',
    note: '軽くて返事が速いです。読み込めないときはこちら。',
    sizeGB: 1.0,
    family: 'lfm',
    forPhone: true,
  },
  {
    id: 'gemma3-1b-it-q4f16_1-MLC',
    label: 'Gemma 3 1B',
    note: 'いちばん軽いモデルです。賢さは控えめです。',
    sizeGB: 0.7,
    family: 'gemma',
    forPhone: true,
  },
  {
    id: 'Qwen3-4B-q4f16_1-MLC',
    f32Id: 'Qwen3-4B-q4f32_1-MLC',
    label: 'Qwen3 4B（PC向け）',
    note: '賢いぶん重いです。PCで使うときに。',
    sizeGB: 3.4,
    family: 'qwen3',
    forPhone: false,
  },
];

export const DEFAULT_MODEL_ID = MODEL_OPTIONS[0].id;
/** 読み込みに失敗したときに勧める軽いモデル */
export const LIGHT_MODEL_ID = 'LFM2.5-1.2B-Instruct-q4f16_1-MLC';

export function findModelOption(id: string): ModelOption | undefined {
  return MODEL_OPTIONS.find((m) => m.id === id || m.f32Id === id);
}

export function familyOf(modelId: string): ModelFamily {
  if (/qwen/i.test(modelId)) return 'qwen3';
  if (/lfm/i.test(modelId)) return 'lfm';
  return 'gemma';
}

/** 返事の長さの上限（トークン数）。音声で読み上げるので短めにする。 */
export const REPLY_MAX_TOKENS = 220;
/** 会話の文脈として渡す過去の発言の最大数と、文字数の上限（スマホで返事を早くするため控えめ） */
export const HISTORY_MAX_MESSAGES = 8;
export const HISTORY_MAX_CHARS = 1100;
/** この時間より前の発言は「前回の会話」とみなして文脈に入れない（ミリ秒） */
export const SESSION_GAP_MS = 6 * 60 * 60 * 1000;
/** 一度に思い出す記憶の数 */
export const RECALL_LIMIT = 6;
