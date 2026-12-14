import { DEFAULT_MODEL_ID, LIGHT_MODEL_ID } from './config';

/** スマホ（指で操作する端末）では、メモリの少ない軽い頭脳から始める */
const isPhone = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

export type ListenMode = 'continuous' | 'push';

/** 自分で追加学習したモデル（フェーズ6）を使うための設定 */
export interface CustomModel {
  enabled: boolean;
  /** Hugging Face のモデルのURL（例: https://huggingface.co/ユーザー名/haru-gemma2-q4f16_1-MLC） */
  url: string;
  /** アプリの中で使う名前（他と重ならなければ何でもよい） */
  modelId: string;
  /** 追加学習の土台にしたモデル（このモデルの実行ファイルを使い回す） */
  baseId: string;
}

export interface Settings {
  modelId: string;
  custom: CustomModel;
  voiceURI: string;
  rate: number;
  pitch: number;
  autoSpeak: boolean;
  listenMode: ListenMode;
  autoMemory: boolean;
  autoGrow: boolean;
  reflectEvery: number;
  temperature: number;
}

export const DEFAULT_SETTINGS: Settings = {
  modelId: isPhone ? LIGHT_MODEL_ID : DEFAULT_MODEL_ID,
  custom: { enabled: false, url: '', modelId: '', baseId: DEFAULT_MODEL_ID },
  voiceURI: '',
  rate: 1.0,
  pitch: 1.0,
  autoSpeak: true,
  listenMode: 'continuous',
  autoMemory: true,
  autoGrow: true,
  reflectEvery: 8,
  temperature: 0.7,
};
