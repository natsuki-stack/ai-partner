// AIの頭脳（言語モデル）を読み込み、返事を作る部分。
// 実際の計算は WebLLM がスマホのGPUで行います。サーバーには何も送りません。

import type {
  AppConfig,
  ChatCompletionMessageParam,
  ChatCompletionRequestNonStreaming,
  ChatCompletionRequestStreaming,
  MLCEngineInterface,
  ModelRecord,
} from '@mlc-ai/web-llm';
import { familyOf, findModelOption, MODEL_OPTIONS, type ModelFamily } from './config';
import { MockEngine } from './mock';
import type { Settings } from './settings';
import { clip, safeParseJSON } from './text';

export interface ChatMsg {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenOptions {
  temperature: number;
  maxTokens: number;
}

export type JsonTask = 'extract' | 'reflect';

export interface Engine {
  stream(messages: ChatMsg[], opts: GenOptions, onText: (full: string) => void): Promise<string>;
  json(task: JsonTask, messages: ChatMsg[], schema: object, maxTokens: number): Promise<unknown | null>;
  interrupt(): void;
  unload(): Promise<void>;
}

export interface LoadProgress {
  ratio: number;
  text: string;
}

export interface ModelTarget {
  modelId: string;
  family: ModelFamily;
  label: string;
  appConfig?: AppConfig;
}

// ---- 端末のチェック ----

export interface GPUReport {
  ok: boolean;
  /** 半精度（f16）の計算に対応しているか */
  f16: boolean;
}

export async function checkGPU(): Promise<GPUReport> {
  if (!('gpu' in navigator) || !navigator.gpu) return { ok: false, f16: false };
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return { ok: false, f16: false };
    return { ok: true, f16: adapter.features.has('shader-f16') };
  } catch {
    return { ok: false, f16: false };
  }
}

// ---- どのモデルを読み込むか ----

export async function resolveTarget(s: Settings, f16: boolean): Promise<ModelTarget> {
  const webllm = await import('@mlc-ai/web-llm');
  const base = webllm.prebuiltAppConfig;

  if (s.custom.enabled && s.custom.url.trim() && s.custom.modelId.trim()) {
    const baseRecord = base.model_list.find((m) => m.model_id === s.custom.baseId);
    if (!baseRecord) throw new Error(`土台のモデル（${s.custom.baseId}）が見つかりません。`);
    // 土台モデルの実行ファイル（model_lib）を使い回し、重み（model）だけ自分のものに差し替える
    const { integrity: _i, model_manifest: _m, ...rest } = baseRecord;
    const record: ModelRecord = {
      ...rest,
      model: s.custom.url.trim().replace(/\/+$/, ''),
      model_id: s.custom.modelId.trim(),
    };
    return {
      modelId: record.model_id,
      family: familyOf(s.custom.baseId),
      label: `${record.model_id}（自分で鍛えたモデル）`,
      appConfig: { ...base, model_list: [...base.model_list, record] },
    };
  }

  const opt = findModelOption(s.modelId) ?? MODEL_OPTIONS[0];
  const modelId = !f16 && opt.f32Id ? opt.f32Id : opt.id;
  return { modelId, family: opt.family, label: opt.label, appConfig: base };
}

export async function isModelDownloaded(target: ModelTarget): Promise<boolean> {
  const webllm = await import('@mlc-ai/web-llm');
  try {
    return await webllm.hasModelInCache(target.modelId, target.appConfig);
  } catch {
    return false;
  }
}

export async function deleteDownloadedModel(target: ModelTarget): Promise<void> {
  const webllm = await import('@mlc-ai/web-llm');
  await webllm.deleteModelAllInfoInCache(target.modelId, target.appConfig);
}

// ---- WebLLM を使う本物の頭脳 ----

class WebLLMEngine implements Engine {
  constructor(
    private engine: MLCEngineInterface,
    private family: ModelFamily,
    private worker: Worker | null,
  ) {}

  async stream(messages: ChatMsg[], opts: GenOptions, onText: (full: string) => void): Promise<string> {
    const req: ChatCompletionRequestStreaming = {
      messages: messages as ChatCompletionMessageParam[],
      stream: true,
      temperature: opts.temperature,
      top_p: 0.9,
      repetition_penalty: 1.05,
      max_tokens: opts.maxTokens,
    };
    // Qwen 系は「考える」文章を出さないようにする（返事が遅くなるため）
    if (this.family === 'qwen3') req.extra_body = { enable_thinking: false };
    const chunks = await this.engine.chat.completions.create(req);
    let full = '';
    for await (const chunk of chunks) {
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) {
        full += delta;
        onText(full);
      }
    }
    return full;
  }

  async json(_task: JsonTask, messages: ChatMsg[], schema: object, maxTokens: number): Promise<unknown | null> {
    const req: ChatCompletionRequestNonStreaming = {
      messages: messages as ChatCompletionMessageParam[],
      stream: false,
      temperature: 0.2,
      max_tokens: maxTokens,
      // 出力を決まった形の JSON に固定する（小さなモデルでも崩れにくくなる）
      response_format: { type: 'json_object', schema: JSON.stringify(schema) },
    };
    if (this.family === 'qwen3') req.extra_body = { enable_thinking: false };
    const res = await this.engine.chat.completions.create(req);
    return safeParseJSON(res.choices[0]?.message?.content ?? '');
  }

  interrupt(): void {
    this.engine.interruptGenerate();
  }

  async unload(): Promise<void> {
    try {
      await this.engine.unload();
    } finally {
      this.worker?.terminate();
    }
  }
}

function looksLikeGpuProblem(e: unknown): boolean {
  const text = `${(e as { name?: string })?.name ?? ''} ${(e as { message?: string })?.message ?? String(e)}`;
  return /WebGPU|navigator\.gpu|requestAdapter/i.test(text);
}

async function createWebLLMEngine(target: ModelTarget, onProgress: (p: LoadProgress) => void): Promise<Engine> {
  const webllm = await import('@mlc-ai/web-llm');
  const config = {
    appConfig: target.appConfig,
    initProgressCallback: (r: { progress: number; text: string }) => onProgress({ ratio: r.progress, text: r.text }),
  };
  // まずは別スレッド（ワーカー）で動かす。ワーカーで GPU が使えない端末では、画面と同じスレッドで動かす。
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  try {
    const engine = await webllm.CreateWebWorkerMLCEngine(worker, target.modelId, config);
    return new WebLLMEngine(engine, target.family, worker);
  } catch (e) {
    worker.terminate();
    if (!looksLikeGpuProblem(e)) throw e;
    const engine = await webllm.CreateMLCEngine(target.modelId, config);
    return new WebLLMEngine(engine, target.family, null);
  }
}

// ---- 読み込みに失敗したときの説明 ----

export interface LoadErrorInfo {
  message: string;
  /** 軽いモデルを勧めるべきか */
  suggestLight: boolean;
}

export function describeLoadError(e: unknown): LoadErrorInfo {
  const name = (e as { name?: string })?.name ?? '';
  const msg = (e as { message?: string })?.message ?? String(e);
  const all = `${name} ${msg}`;
  if (/WebGPUNotAvailable|WebGPUNotFound|navigator\.gpu/i.test(all)) {
    return {
      message: 'このブラウザでは頭脳を動かせません。iPhone は Safari（iOS 26 以降）、PC は Chrome か Edge の最新版で開いてください。',
      suggestLight: false,
    };
  }
  if (/QuotaExceeded|quota/i.test(all)) {
    return {
      message: '保存できる容量が足りません。不要なアプリや写真を整理してから、もう一度読み込んでください。',
      suggestLight: true,
    };
  }
  if (/DeviceLost|out of memory|OutOfMemory|allocation|maxStorageBufferBindingSize|maxBufferSize|buffer size/i.test(all)) {
    return {
      message: 'メモリが足りず、頭脳を読み込めませんでした。軽い頭脳に切り替えると動くことがあります。',
      suggestLight: true,
    };
  }
  if (/fetch|network|Load failed|NetworkError|status 4\d\d|status 5\d\d/i.test(all)) {
    return {
      message: '頭脳のダウンロードに失敗しました。ネットの接続を確かめてから、もう一度読み込んでください。',
      suggestLight: false,
    };
  }
  return {
    message: `頭脳を読み込めませんでした（${clip(msg, 140)}）。もう一度読み込むか、軽い頭脳に切り替えてください。`,
    suggestLight: true,
  };
}

/** 頭脳が途中で止まってしまった（GPU のメモリ不足など）ことを示すエラーか */
export function isBrainLost(e: unknown): boolean {
  const text = `${(e as { name?: string })?.name ?? ''} ${(e as { message?: string })?.message ?? String(e)}`;
  return /ModelNotLoaded|already been disposed|DeviceLost|Device was lost|EngineNotLoaded/i.test(text);
}

/** 読み込み中の英語の進み具合を、日本語の短い説明にする */
export function progressLabel(p: LoadProgress): string {
  const pct = Math.round(p.ratio * 100);
  if (/Fetching|download/i.test(p.text)) return `頭脳をダウンロードしています ${pct}%`;
  if (/cache/i.test(p.text)) return `頭脳を読み込んでいます ${pct}%`;
  if (/shader|GPU|compil/i.test(p.text)) return `頭脳を準備しています ${pct}%`;
  return `頭脳を準備しています ${pct}%`;
}

// ---- 会話の組み立て ----

/**
 * 説明文（システムプロンプト）と会話履歴を、モデルに渡す形に組み立てる。
 * Gemma 系は「システム」の発言を受け付けないため、最初のユーザー発言の前に説明文を付ける。
 */
export function assembleMessages(system: string, history: ChatMsg[], family: ModelFamily): ChatMsg[] {
  const merged: ChatMsg[] = [];
  for (const m of history) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === m.role) prev.content += `\n${m.content}`;
    else merged.push({ role: m.role, content: m.content });
  }
  while (merged.length && merged[0].role !== 'user') merged.shift();
  if (family === 'gemma') {
    if (merged.length) merged[0] = { role: 'user', content: `${system}\n\n---\n\n${merged[0].content}` };
    return merged;
  }
  return [{ role: 'system', content: system }, ...merged];
}

// ---- 頭脳の管理（返事を最優先にする順番待ち） ----

type BackgroundTask = (engine: Engine, cancelled: () => boolean) => Promise<void>;

export class Brain {
  private engine: Engine | null = null;
  target: ModelTarget | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private foregroundWaiting = 0;
  private backgroundRunning = false;
  private queue: BackgroundTask[] = [];
  private pumping = false;
  /** 頭脳が途中で止まったときに呼ばれる */
  onLost: () => void = () => {};

  get ready(): boolean {
    return this.engine !== null;
  }

  async load(target: ModelTarget, onProgress: (p: LoadProgress) => void, demo: boolean): Promise<void> {
    await this.unload();
    this.engine = demo ? new MockEngine() : await createWebLLMEngine(target, onProgress);
    this.target = target;
  }

  async unload(): Promise<void> {
    const e = this.engine;
    this.engine = null;
    this.queue = [];
    if (e) {
      e.interrupt();
      await e.unload().catch(() => undefined);
    }
  }

  /** 同時に1つずつしか頭脳を使わないようにする */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** ユーザーへの返事を作る。裏で記憶の整理をしていたら、中断して返事を優先する。 */
  async reply(messages: ChatMsg[], opts: GenOptions, onText: (full: string) => void): Promise<string> {
    if (!this.engine) throw new Error('頭脳がまだ読み込まれていません。');
    this.foregroundWaiting++;
    if (this.backgroundRunning) this.engine.interrupt();
    try {
      return await this.exclusive(() => {
        const e = this.engine;
        if (!e) throw new Error('頭脳がまだ読み込まれていません。');
        return e.stream(messages, opts, onText);
      });
    } finally {
      this.foregroundWaiting--;
      void this.pump();
    }
  }

  /** 返事の生成を止める */
  stop(): void {
    this.engine?.interrupt();
  }

  /** 手が空いたときに行う作業（記憶の整理・ふりかえり）を予約する */
  enqueueBackground(task: BackgroundTask): void {
    this.queue.push(task);
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length && this.engine && this.foregroundWaiting === 0) {
        const task = this.queue.shift()!;
        await this.exclusive(async () => {
          const e = this.engine;
          if (!e || this.foregroundWaiting > 0) {
            this.queue.unshift(task);
            return;
          }
          this.backgroundRunning = true;
          try {
            await task(e, () => this.foregroundWaiting > 0);
          } catch (err) {
            console.warn('[頭脳] 裏の作業に失敗しました', err);
            if (isBrainLost(err)) this.onLost();
          } finally {
            this.backgroundRunning = false;
          }
        });
      }
    } finally {
      this.pumping = false;
    }
  }
}
