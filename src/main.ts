// アプリ全体のまとめ役。会話・記憶・成長・声の流れをここで組み立てます。

import './style.css';
import { registerSW } from 'virtual:pwa-register';
import { exportBackup, exportTraining, importBackup, saveFile } from './backup';
import {
  assembleMessages,
  Brain,
  checkGPU,
  deleteDownloadedModel,
  describeLoadError,
  isBrainLost,
  isModelDownloaded,
  progressLabel,
  resolveTarget,
  type ChatMsg,
  type GPUReport,
  type LoadErrorInfo,
  type ModelTarget,
} from './brain';
import {
  findModelOption,
  HISTORY_MAX_CHARS,
  HISTORY_MAX_MESSAGES,
  LIGHT_MODEL_ID,
  REPLY_MAX_TOKENS,
  SESSION_GAP_MS,
} from './config';
import { db, loadObject, saveObject, type MemoryKind, type Message } from './db';
import {
  addOrMerge,
  applyExtraction,
  EXTRACT_SCHEMA,
  extractionPrompt,
  forDisplay,
  forgetBest,
  normalizeFact,
  parseForget,
  parseTeach,
  recall,
  worthExtracting,
} from './memory';
import {
  applyReflection,
  buildSystemPrompt,
  DEFAULT_PERSONA,
  DEFAULT_STATS,
  levelInfo,
  REFLECTION_SCHEMA,
  reflectionPrompt,
  type Persona,
  type Stats,
} from './persona';
import { DEFAULT_SETTINGS, type Settings } from './settings';
import { growthSheet, memorySheet, settingsSheet, type AppApi } from './sheets';
import { dlog } from './diag';
import { Listener, listenerErrorMessage, ScreenAwake, Speaker } from './speech';
import { cleanReply, SentenceFeeder } from './text';
import { el, openInlineEditor, View, type PresenceState, type ToastAction } from './ui';

/** 頭脳を読み込み中かどうかの印（アプリごと落ちたことを次回に検知するため） */
const LOADING_KEY = 'ai-partner-loading';

type Phase = 'boot' | 'welcome' | 'loading' | 'ready' | 'error' | 'unsupported';
type SheetName = 'memory' | 'growth' | 'settings';

class App implements AppApi {
  persona: Persona = structuredClone(DEFAULT_PERSONA);
  settings: Settings = structuredClone(DEFAULT_SETTINGS);
  stats: Stats = structuredClone(DEFAULT_STATS);
  readonly brain = new Brain();
  readonly speaker = new Speaker();
  readonly listener: Listener;
  readonly awake = new ScreenAwake();
  readonly view: View;
  readonly demo = new URLSearchParams(location.search).has('demo');
  gpu: GPUReport = { ok: false, f16: false };
  target: ModelTarget | null = null;

  private phase: Phase = 'boot';
  private busy = false;
  private listening = false;
  private audioUnlocked = false;
  private reflecting = false;
  /** タップで止められた返事は、残りを読み上げない */
  private silenced = false;
  private loadCaption = '';
  private memoryFilter: MemoryKind | 'all' = 'all';
  private updateSW: ((reload?: boolean) => Promise<void>) | null = null;

  constructor(mount: HTMLElement) {
    this.view = new View(mount, {
      onPresenceTap: () => this.onPresenceTap(),
      onMicTap: () => this.onMicTap(),
      onSend: (text) => {
        this.unlockAudio();
        void this.handleUser(text);
      },
      onOpenSheet: (name) => void this.openSheet(name),
      onMessageAction: (id, action) => void this.onMessageAction(id, action),
    });
    this.listener = new Listener({
      onInterim: (text) => this.view.setHeard(text),
      onFinal: (text) => {
        this.view.setHeard('');
        void this.handleUser(text);
      },
      onState: (state) => {
        this.listening = state === 'listening';
        if (state === 'off') this.view.setHeard('');
        this.updatePresence();
      },
      onError: (code) => {
        dlog('listener error', code);
        this.view.setHeard('');
        if (code !== 'start-timeout') this.view.toast(listenerErrorMessage(code));
        if (!this.listener.continuous) void this.awake.set(false);
        this.updatePresence();
      },
    });
    this.speaker.onSpeakingChange = () => this.updatePresence();
    this.brain.onLost = () => void this.handleBrainLost();
    this.speaker.onVoicesChange = () => {
      if (this.view.sheetName === 'settings') this.refreshSheet();
    };
  }

  get brainReady(): boolean {
    return this.brain.ready;
  }

  get listenerSupported(): boolean {
    return this.listener.supported;
  }

  private get family() {
    return this.target?.family ?? 'gemma';
  }

  // ---- 起動 ----

  async init(): Promise<void> {
    this.persona = await loadObject('persona', DEFAULT_PERSONA);
    this.settings = await loadObject('settings', DEFAULT_SETTINGS);
    this.settings.custom = { ...DEFAULT_SETTINGS.custom, ...this.settings.custom };
    this.stats = await loadObject('stats', DEFAULT_STATS);
    if (!this.stats.firstMetAt) {
      this.stats.firstMetAt = Date.now();
      await this.saveStats();
      await db.growth.add({ createdAt: Date.now(), kind: 'birth', note: `${this.persona.name}が生まれた` });
    }
    void navigator.storage?.persist?.();
    this.applyVoice();
    this.refreshHeader();
    await this.renderHistory();
    this.setupLifecycle();
    this.registerServiceWorker();

    this.gpu = this.demo ? { ok: true, f16: true } : await checkGPU();
    if (!this.gpu.ok) {
      this.view.setInputEnabled(false);
      this.setPhase('unsupported');
      this.view.showPanel(this.unsupportedPanel());
      return;
    }
    try {
      this.target = await this.resolve();
    } catch (e) {
      this.showError(describeLoadError(e));
      return;
    }
    // 前回、頭脳の読み込み中にアプリごと落ちていたら、同じことを繰り返さないよう自動では読み込まない
    const crashed = localStorage.getItem(LOADING_KEY);
    if (crashed) {
      localStorage.removeItem(LOADING_KEY);
      this.showError(
        {
          message:
            '前回、頭脳の読み込み中にアプリが止まってしまいました。メモリが足りなかった可能性が高いです。軽い頭脳に切り替えると動くことがあります。',
          suggestLight: true,
        },
        '頭脳を読み込めませんでした',
      );
      return;
    }
    const downloaded = this.demo || (await isModelDownloaded(this.target));
    if (downloaded) await this.loadBrain();
    else await this.showWelcome();
  }

  private async resolve(): Promise<ModelTarget> {
    if (this.demo) return { modelId: 'demo', family: 'gemma', label: 'デモ用の頭脳（決まった返事だけします）' };
    return resolveTarget(this.settings, this.gpu.f16);
  }

  private async loadBrain(): Promise<void> {
    if (!this.target) return;
    this.view.showPanel(null);
    this.view.setInputEnabled(false);
    this.loadCaption = '頭脳を準備しています';
    this.view.setProgress(0);
    this.setPhase('loading');
    localStorage.setItem(LOADING_KEY, this.target.modelId);
    try {
      await this.brain.load(
        this.target,
        (p) => {
          this.loadCaption = progressLabel(p);
          this.view.setProgress(p.ratio);
          this.updatePresence();
        },
        this.demo,
      );
    } catch (e) {
      console.error(e);
      localStorage.removeItem(LOADING_KEY);
      this.showError(describeLoadError(e));
      return;
    }
    localStorage.removeItem(LOADING_KEY);
    this.view.setInputEnabled(true);
    this.setPhase('ready');
    if ((await db.messages.count()) === 0) await this.greet();
  }

  private setPhase(phase: Phase): void {
    this.phase = phase;
    this.view.setPhase(phase);
    this.updatePresence();
  }

  private unlockAudio(): void {
    if (this.audioUnlocked) return;
    this.speaker.unlock();
    this.audioUnlocked = true;
  }

  // ---- 画面の状態 ----

  private updatePresence(): void {
    let state: PresenceState;
    let caption: string;
    let label: string;
    if (this.phase === 'loading') {
      state = 'loading';
      caption = this.loadCaption;
      label = caption;
    } else if (this.phase !== 'ready') {
      state = 'sleeping';
      caption = this.phase === 'boot' ? '' : this.phase === 'welcome' ? 'まだ眠っています' : '頭脳が動いていません';
      label = caption || '準備中';
    } else if (this.speaker.busy) {
      state = 'speaking';
      caption = '話しています。タップで止まります';
      label = '読み上げを止める';
    } else if (this.busy) {
      state = 'thinking';
      caption = '考えています';
      label = '考えるのを止める';
    } else if (this.listening) {
      state = 'listening';
      caption = '聞いています（聞こえていないときはタップ）';
      label = '聞き取りをやり直す';
    } else {
      state = 'idle';
      if (!this.listener.supported) caption = '文字で話しかけてください';
      else if (this.listener.continuous) caption = '聞き取りを再開しています（始まらないときはタップ）';
      else caption = 'タップすると聞き取ります';
      label = '聞き取りを始める';
    }
    this.view.setPresence(state, label);
    this.view.setCaption(caption);
  }

  refreshHeader(): void {
    this.view.setHeader(this.persona, levelInfo(this.stats.turns));
  }

  toast(text: string, action?: ToastAction): void {
    this.view.toast(text, action);
  }

  // ---- 案内パネル ----

  private actionButton(label: string, run: () => void, primary = false): HTMLButtonElement {
    const b = el('button', { type: 'button', class: `btn ${primary ? 'btn--primary' : ''}`, text: label });
    b.addEventListener('click', run);
    return b;
  }

  private async showWelcome(): Promise<void> {
    this.setPhase('welcome');
    this.view.setInputEnabled(false);
    const first = (await db.messages.count()) === 0;
    const opt = findModelOption(this.target?.modelId ?? '');
    // 半精度に対応していない端末では、少し大きい版をダウンロードする
    const gb = opt ? (this.target?.modelId === opt.f32Id ? opt.sizeGB * 1.3 : opt.sizeGB) : 0;
    const size = gb ? `約${gb.toFixed(1)}GB` : '数GB';
    const panel = el('section', { class: 'panel' }, [
      el('h2', { class: 'panel__title', text: first ? 'はじめまして' : '新しい頭脳をダウンロードします' }),
      el('p', {
        text: `${this.persona.name}の頭脳を、この端末にダウンロードします。最初の1回だけ${size}の通信があるので、Wi-Fi につないでください。`,
      }),
      el('p', { text: '頭脳はこの端末の中だけで動きます。話した内容がどこかに送られることはありません。' }),
      el('div', { class: 'panel__actions' }, [
        this.actionButton('ダウンロードして始める', () => void this.startFromWelcome(), true),
        this.actionButton('頭脳の種類を選ぶ', () => void this.openSheet('settings')),
      ]),
      el('p', { class: 'panel__small', text: `ダウンロードする頭脳：${this.target?.label ?? ''}` }),
    ]);
    this.view.showPanel(panel);
  }

  private async startFromWelcome(): Promise<void> {
    this.unlockAudio();
    void navigator.storage?.persist?.();
    await this.loadBrain();
  }

  private showError(info: LoadErrorInfo, title = '頭脳を読み込めませんでした'): void {
    this.setPhase('error');
    this.view.setInputEnabled(false);
    const actions = [this.actionButton('もう一度読み込む', () => void this.retryLoad(), true)];
    const usingLight = this.target?.modelId.startsWith('LFM2.5-1.2B');
    if (info.suggestLight && !usingLight && !this.demo) {
      actions.push(
        this.actionButton('軽い頭脳（LFM2.5 1.2B）に切り替える', async () => {
          this.settings.modelId = LIGHT_MODEL_ID;
          this.settings.custom.enabled = false;
          await this.saveSettings();
          await this.retryLoad();
        }),
      );
    }
    this.view.showPanel(
      el('section', { class: 'panel panel--alert', role: 'alert' }, [
        el('h2', { class: 'panel__title', text: title }),
        el('p', { text: info.message }),
        el('div', { class: 'panel__actions' }, actions),
      ]),
    );
  }

  /** 頭脳が途中で止まったら、話しかけるのをやめて、読み込み直しか軽い頭脳への切り替えを案内する */
  private async handleBrainLost(): Promise<void> {
    if (this.phase !== 'ready') return;
    this.listener.stop();
    void this.awake.set(false);
    this.speaker.stop();
    await this.brain.unload();
    this.showError({
      message:
        '頭脳が途中で止まってしまいました。GPU のメモリが足りなかった可能性があります。ほかのタブやアプリを閉じてから読み込み直すか、軽い頭脳に切り替えてください。',
      suggestLight: true,
    }, '頭脳が止まりました');
  }

  private async retryLoad(): Promise<void> {
    try {
      this.target = await this.resolve();
    } catch (e) {
      this.showError(describeLoadError(e));
      return;
    }
    const downloaded = this.demo || (await isModelDownloaded(this.target));
    if (downloaded) await this.loadBrain();
    else await this.startFromWelcome();
  }

  private unsupportedPanel(): HTMLElement {
    const demoLink = el('a', { class: 'btn btn--primary', href: '?demo=1', text: 'デモモードで開く' });
    return el('section', { class: 'panel panel--alert', role: 'alert' }, [
      el('h2', { class: 'panel__title', text: 'このブラウザでは頭脳を動かせません' }),
      el('p', { text: 'iPhone は Safari（iOS 26 以降）、PC は Chrome か Edge の最新版で開いてください。' }),
      el('p', { text: '画面の動きだけを確かめたいときは、デモモードで開けます。デモモードの返事は決まった文になります。' }),
      el('div', { class: 'panel__actions' }, [demoLink]),
    ]);
  }

  // ---- 会話 ----

  /** キャラクターをタップ：いつでも「今から聞き取る」。話している途中なら、止めてすぐ聞き取る */
  private onPresenceTap(): void {
    dlog('tap character', { phase: this.phase, busy: this.busy, speaking: this.speaker.busy, listening: this.listening });
    this.unlockAudio();
    if (this.phase === 'welcome') {
      void this.startFromWelcome();
      return;
    }
    if (this.phase !== 'ready') return;
    if (this.busy && !this.speaker.busy) {
      // 考えている途中：考えるのを止める
      this.silenced = true;
      this.brain.stop();
      return;
    }
    if (this.speaker.busy) {
      // 話している途中：声を止めて、そのまま聞き取りに入る
      this.silenced = true;
      this.speaker.stop();
      if (this.busy) this.brain.stop();
    }
    this.startListeningFromTap();
  }

  /** マイクのボタン：聞き取りのオン・オフを切り替える */
  private onMicTap(): void {
    dlog('tap mic', { phase: this.phase, busy: this.busy, speaking: this.speaker.busy, listening: this.listening });
    this.unlockAudio();
    if (this.phase === 'welcome') {
      void this.startFromWelcome();
      return;
    }
    if (this.phase !== 'ready') return;
    if (this.speaker.busy || this.busy) {
      this.silenced = true;
      this.speaker.stop();
      if (this.busy) this.brain.stop();
      return;
    }
    if (this.listener.continuous || this.listening) {
      this.listener.stop();
      void this.awake.set(false);
      this.updatePresence();
      return;
    }
    this.startListeningFromTap();
  }

  /** タップの中で聞き取りを始める（iPhone でも確実に許可される） */
  private startListeningFromTap(): void {
    if (!this.listener.supported) {
      this.view.toast('このブラウザは音声認識に対応していません。文字で話しかけてください。');
      this.view.focusInput();
      return;
    }
    const continuous = this.settings.listenMode === 'continuous';
    this.listener.listenNow(continuous);
    void this.awake.set(continuous);
    this.updatePresence();
  }

  private async handleUser(raw: string): Promise<void> {
    const text = raw.trim();
    dlog('handleUser', { len: text.length, busy: this.busy, phase: this.phase });
    if (!text) return;
    if (this.phase !== 'ready') {
      this.view.toast('頭脳の準備ができてから話しかけてください。');
      return;
    }
    if (this.busy) {
      this.view.toast('いま返事を考えています。少し待ってから話しかけてください。');
      return;
    }
    this.busy = true;
    this.listener.pause();
    this.speaker.stop();
    this.updatePresence();

    const now = new Date();
    const userMsg: Message = { role: 'user', content: text, createdAt: now.getTime() };
    userMsg.id = await db.messages.add(userMsg);
    this.view.addMessage(userMsg);
    await this.countTurn();

    const { hint, notes, skipExtraction } = await this.handleCommands(text, now);
    const lastAi = await db.messages
      .orderBy('createdAt')
      .reverse()
      .filter((m) => m.role === 'assistant')
      .first();
    const memories = await recall(`${text}\n${lastAi?.content ?? ''}`, undefined, now);
    const system = buildSystemPrompt(this.persona, memories, now, hint);
    const messages = assembleMessages(system, await this.recentHistory(), this.family);

    this.busy = false;
    const reply = await this.respond(messages, notes);
    if (reply) this.scheduleLearning(text, reply, skipExtraction);
    await this.afterReply();
  }

  /** 返事を作って表示し、読み上げる */
  private async respond(messages: ChatMsg[], notes: string[]): Promise<string | null> {
    this.busy = true;
    this.updatePresence();
    const view = this.view.addMessage({ role: 'assistant', content: '', createdAt: Date.now() });
    view.setStreaming(true);
    const feeder = new SentenceFeeder();
    const speak = this.settings.autoSpeak && this.audioUnlocked;
    this.silenced = false;
    let text = '';
    try {
      const raw = await this.brain.reply(
        messages,
        { temperature: this.settings.temperature, maxTokens: REPLY_MAX_TOKENS },
        (full) => {
          text = cleanReply(full, this.persona.name);
          view.setText(text);
          if (speak && !this.silenced) for (const s of feeder.feed(text, false)) this.speaker.enqueue(s);
        },
      );
      text = cleanReply(raw, this.persona.name).trim();
    } catch (e) {
      console.error(e);
      if (isBrainLost(e)) {
        view.el.remove();
        this.busy = false;
        await this.handleBrainLost();
        return null;
      }
      text = text.trim();
      if (!text) {
        view.el.remove();
        this.busy = false;
        this.view.toast('返事を作れませんでした。もう一度話しかけてください。');
        this.updatePresence();
        return null;
      }
    }
    if (!text) text = 'ごめん、うまく言葉が出てこなかった。もう一度話しかけてみて。';
    view.setText(text);
    view.setStreaming(false);
    if (speak && !this.silenced) for (const s of feeder.feed(text, true)) this.speaker.enqueue(s);
    const msg: Message = { role: 'assistant', content: text, createdAt: Date.now() };
    msg.id = await db.messages.add(msg);
    view.setMessage(msg);
    for (const n of notes) this.view.addNote(n);
    this.busy = false;
    this.updatePresence();
    return text;
  }

  /** 読み上げが終わってから、聞き取りを再開する */
  private async afterReply(): Promise<void> {
    dlog('afterReply wait', { speaking: this.speaker.busy });
    if (this.speaker.busy) await this.speaker.whenIdle();
    dlog('afterReply resume', { continuous: this.listener.continuous, hidden: document.hidden });
    this.updatePresence();
    if (this.listener.continuous && !document.hidden) this.listener.resume();
  }

  private async greet(): Promise<void> {
    const hint = 'はじめての会話。明るく短く自己紹介して、ユーザーをどう呼べばいいか聞く。';
    const system = buildSystemPrompt(this.persona, [], new Date(), hint);
    const messages = assembleMessages(system, [{ role: 'user', content: '（アプリを開いた）' }], this.family);
    await this.respond(messages, []);
    await this.afterReply();
  }

  /** 直近の会話を、文脈としてモデルに渡す形で取り出す */
  private async recentHistory(): Promise<ChatMsg[]> {
    const rows = (await db.messages.orderBy('createdAt').reverse().limit(HISTORY_MAX_MESSAGES).toArray()).reverse();
    const out: ChatMsg[] = [];
    let chars = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
      const m = rows[i];
      const next = rows[i + 1];
      if (next && next.createdAt - m.createdAt > SESSION_GAP_MS) break;
      const content = m.role === 'assistant' ? (m.corrected ?? m.content) : m.content;
      if (out.length && chars + content.length > HISTORY_MAX_CHARS) break;
      chars += content.length;
      out.unshift({ role: m.role, content });
    }
    return out;
  }

  private async countTurn(): Promise<void> {
    const before = levelInfo(this.stats.turns).level;
    this.stats.turns++;
    this.stats.lastTalkAt = Date.now();
    await this.saveStats();
    const after = levelInfo(this.stats.turns).level;
    this.refreshHeader();
    if (after > before) {
      await db.growth.add({ createdAt: Date.now(), kind: 'levelup', note: `レベル${after}になった` });
      this.view.toast(`${this.persona.name}がレベル${after}に育ちました`);
    }
  }

  /** 「覚えて」「忘れて」への対応 */
  private async handleCommands(
    text: string,
    now: Date,
  ): Promise<{ hint: string; notes: string[]; skipExtraction: boolean }> {
    const notes: string[] = [];
    const teach = parseTeach(text, now);
    if (teach) {
      let content: string | null = teach.kind === 'content' ? teach.content : null;
      if (teach.kind === 'previous') {
        const prev = await this.previousUserText();
        content = prev ? normalizeFact(prev, now) : null;
      }
      if (!content) return { hint: '何を覚えればいいかわからなかったので、聞き返す。', notes, skipExtraction: true };
      const { merged } = await addOrMerge('knowledge', content, 'taught');
      notes.push(`${merged ? '覚え直したこと' : '覚えたこと'}：${forDisplay(content)}`);
      if (this.view.sheetName === 'memory') this.refreshSheet();
      return { hint: `ユーザーに頼まれて「${content}」を覚えた。覚えたことを短く伝える。`, notes, skipExtraction: true };
    }
    const forget = parseForget(text);
    if (forget !== null) {
      if (!forget) return { hint: '何を忘れればいいか、聞き返す。', notes, skipExtraction: true };
      const removed = await forgetBest(forget);
      if (!removed) return { hint: `「${forget}」に当てはまる記憶は見つからなかった。そう伝える。`, notes, skipExtraction: true };
      this.view.toast(`記憶から消しました：${forDisplay(removed.content)}`, {
        label: '元に戻す',
        run: () => void db.memories.put(removed).then(() => this.view.sheetName === 'memory' && this.refreshSheet()),
      });
      if (this.view.sheetName === 'memory') this.refreshSheet();
      return {
        hint: `ユーザーに頼まれて「${removed.content}」を忘れた（記憶から消した）。そのことを短く伝える。`,
        notes,
        skipExtraction: true,
      };
    }
    return { hint: '', notes, skipExtraction: false };
  }

  private async previousUserText(): Promise<string | null> {
    const rows = await db.messages.orderBy('createdAt').reverse().limit(8).toArray();
    const prev = rows.slice(1).find((m) => m.role === 'user' && !parseTeach(m.content));
    return prev?.content ?? null;
  }

  // ---- 裏で行う学習（記憶の整理・ふりかえり） ----

  private scheduleLearning(userText: string, aiText: string, skipExtraction: boolean): void {
    if (this.settings.autoMemory && !skipExtraction && worthExtracting(userText)) {
      const name = this.persona.name;
      this.brain.enqueueBackground(async (engine, cancelled) => {
        if (cancelled()) return;
        const raw = await engine.json(
          'extract',
          [{ role: 'user', content: extractionPrompt(userText, aiText, name) }],
          EXTRACT_SCHEMA,
          220,
        );
        if (raw === null) return;
        const out = await applyExtraction(raw, userText);
        if (out.userName && out.userName !== this.persona.userName) {
          this.persona.userName = out.userName;
          await this.savePersona();
          await addOrMerge('profile', `ユーザーの呼び名は${out.userName}`, 'auto');
          this.view.addNote(`覚えたこと：あなたの呼び方は「${out.userName}」`);
        }
        for (const a of out.added) this.view.addNote(`覚えたこと：${forDisplay(a)}`);
        if (this.view.sheetName === 'memory') this.refreshSheet();
      });
    }
    if (this.settings.autoGrow && this.stats.turns - this.stats.lastReflectTurn >= this.settings.reflectEvery) {
      this.queueReflection(false);
    }
  }

  private queueReflection(manual: boolean): void {
    if (this.reflecting) {
      if (manual) this.view.toast('いま、ふりかえっているところです。');
      return;
    }
    this.reflecting = true;
    this.brain.enqueueBackground(async (engine, cancelled) => {
      try {
        if (cancelled()) return;
        const rows = (await db.messages.orderBy('createdAt').reverse().limit(16).toArray()).reverse();
        if (rows.length < 2) {
          if (manual) this.view.toast('ふりかえるには、もう少し話してください。');
          return;
        }
        const transcript = rows
          .map((m) => `${m.role === 'user' ? 'ユーザー' : this.persona.name}: ${m.role === 'assistant' ? (m.corrected ?? m.content) : m.content}`)
          .join('\n');
        const raw = await engine.json(
          'reflect',
          [{ role: 'user', content: reflectionPrompt(this.persona, transcript) }],
          REFLECTION_SCHEMA,
          420,
        );
        const result = applyReflection(
          this.persona,
          raw,
          rows.filter((m) => m.role === 'user').map((m) => m.content),
        );
        if (!result) {
          if (manual) this.view.toast('うまくふりかえれませんでした。もう少し話してから試してください。');
          return;
        }
        Object.assign(this.persona, result.persona);
        await this.savePersona();
        this.stats.lastReflectTurn = this.stats.turns;
        await this.saveStats();
        await db.growth.add({ createdAt: Date.now(), kind: 'reflect', note: result.note });
        this.refreshHeader();
        this.view.toast(`${this.persona.name}が少し成長しました：${result.note}`);
        if (this.view.sheetName === 'growth') this.refreshSheet();
      } finally {
        this.reflecting = false;
      }
    });
  }

  reflectNow(): void {
    if (!this.brain.ready) {
      this.view.toast('頭脳の準備ができてから試してください。');
      return;
    }
    this.view.toast('ふりかえっています…');
    this.queueReflection(true);
  }

  // ---- 吹き出しの操作 ----

  private async onMessageAction(id: number, action: 'speak' | 'good' | 'bad' | 'fix'): Promise<void> {
    const msg = await db.messages.get(id);
    if (!msg) return;
    if (action === 'speak') {
      this.unlockAudio();
      this.speaker.stop();
      this.speaker.enqueue(msg.corrected ?? msg.content);
      return;
    }
    if (action === 'good' || action === 'bad') {
      const r = action === 'good' ? 1 : -1;
      msg.rating = msg.rating === r ? undefined : r;
      await db.messages.put(msg);
      this.view.updateMessage(msg);
      if (msg.rating === -1) this.view.toast('「直す」から、こう返してほしかったという返事を教えられます。');
      return;
    }
    const node = this.view.findMessage(id);
    if (!node) return;
    openInlineEditor(node, msg.corrected ?? msg.content, async (text) => {
      msg.corrected = text;
      await db.messages.put(msg);
      this.view.updateMessage(msg);
      this.view.toast('直した返事を覚えました。次からのお手本にします。');
    });
  }

  // ---- シート（設定・記憶・成長） ----

  private async openSheet(name: SheetName): Promise<void> {
    const titles: Record<SheetName, string> = {
      memory: `${this.persona.name}の記憶`,
      growth: `${this.persona.name}の成長`,
      settings: '設定',
    };
    const body = await this.buildSheet(name);
    this.view.openSheet(name, titles[name], body, () => {
      this.memoryFilter = 'all';
    });
  }

  private buildSheet(name: SheetName): Promise<HTMLElement> {
    if (name === 'memory') {
      return memorySheet(this, this.memoryFilter, (f) => {
        this.memoryFilter = f;
        this.refreshSheet();
      });
    }
    if (name === 'growth') return growthSheet(this);
    return Promise.resolve(settingsSheet(this));
  }

  refreshSheet(): void {
    const name = this.view.sheetName as SheetName | '';
    if (!name) return;
    void this.buildSheet(name).then((body) => {
      if (this.view.sheetName === name) this.view.replaceSheetBody(body);
    });
  }

  // ---- 保存 ----

  async savePersona(): Promise<void> {
    await saveObject('persona', this.persona);
  }

  async saveSettings(): Promise<void> {
    await saveObject('settings', this.settings);
    if (this.settings.listenMode === 'push' && this.listener.continuous) {
      this.listener.stop();
      void this.awake.set(false);
    }
    this.updatePresence();
  }

  private async saveStats(): Promise<void> {
    await saveObject('stats', this.stats);
  }

  applyVoice(): void {
    this.speaker.voiceURI = this.settings.voiceURI;
    this.speaker.rate = this.settings.rate;
    this.speaker.pitch = this.settings.pitch;
  }

  private async renderHistory(): Promise<void> {
    this.view.clearMessages();
    const rows = (await db.messages.orderBy('createdAt').reverse().limit(80).toArray()).reverse();
    for (const m of rows) this.view.addMessage(m);
    this.view.scrollToEnd(true);
  }

  // ---- 頭脳の切り替え・データ ----

  async switchModel(): Promise<void> {
    let next: ModelTarget;
    try {
      next = await this.resolve();
    } catch (e) {
      this.view.toast(describeLoadError(e).message);
      return;
    }
    if (this.brain.ready && this.target?.modelId === next.modelId) {
      this.view.toast('すでにこの頭脳を使っています。');
      return;
    }
    this.listener.stop();
    void this.awake.set(false);
    this.speaker.stop();
    this.view.closeSheet();
    this.target = next;
    await this.brain.unload();
    const downloaded = this.demo || (await isModelDownloaded(next));
    if (downloaded) await this.loadBrain();
    else await this.showWelcome();
  }

  async deleteModel(): Promise<void> {
    if (!this.target || this.demo) {
      this.view.toast('削除できる頭脳はありません。');
      return;
    }
    const label = this.target.label;
    if (!confirm(`ダウンロード済みの頭脳（${label}）を削除します。次に使うときは、もう一度ダウンロードが必要です。削除しますか？`)) return;
    await deleteDownloadedModel(this.target);
    this.view.toast(`頭脳（${label}）を削除しました。`);
    this.refreshSheet();
  }

  async exportBackup(): Promise<void> {
    const { blob, filename } = await exportBackup();
    const r = await saveFile(blob, filename);
    if (r !== 'cancelled') this.view.toast('バックアップを保存しました。');
  }

  async importBackup(file: File): Promise<void> {
    if (!confirm('バックアップから戻すと、いまの会話と記憶はすべて置き換わります。戻しますか？')) return;
    try {
      const r = await importBackup(file);
      this.persona = await loadObject('persona', DEFAULT_PERSONA);
      this.settings = await loadObject('settings', DEFAULT_SETTINGS);
      this.settings.custom = { ...DEFAULT_SETTINGS.custom, ...this.settings.custom };
      this.stats = await loadObject('stats', DEFAULT_STATS);
      this.applyVoice();
      this.refreshHeader();
      await this.renderHistory();
      this.view.closeSheet();
      this.view.toast(`バックアップから戻しました（会話${r.messages}件・記憶${r.memories}件）。`);
    } catch (e) {
      this.view.toast((e as Error).message);
    }
  }

  async exportTraining(): Promise<void> {
    const { blob, filename, count } = await exportTraining(this.persona);
    if (!count) {
      this.view.toast('書き出せる会話がまだありません。');
      return;
    }
    const r = await saveFile(blob, filename);
    if (r !== 'cancelled') this.view.toast(`学習用データを書き出しました（${count}件）。`);
  }

  async deleteAllData(): Promise<void> {
    if (!confirm('会話・記憶・成長の記録・設定をすべて消します。元に戻せません。消しますか？')) return;
    this.listener.stop();
    this.speaker.stop();
    await this.brain.unload();
    await db.delete();
    location.reload();
  }

  // ---- そのほか ----

  private setupLifecycle(): void {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (this.listener.continuous) this.listener.pause();
        this.speaker.stop();
      } else {
        void this.awake.onVisible();
        // 考え中・話し中なら、終わったあとに afterReply() が再開する
        if (this.listener.continuous && !this.busy && !this.speaker.busy) this.listener.resume();
      }
    });
  }

  private registerServiceWorker(): void {
    if (import.meta.env.DEV) return;
    this.updateSW = registerSW({
      onNeedRefresh: () =>
        this.view.toast('新しいバージョンがあります。', { label: '更新する', run: () => void this.updateSW?.(true) }),
    });
  }
}

const mount = document.getElementById('app');
if (mount) {
  const app = new App(mount);
  app.init().catch((e) => {
    console.error(e);
    app.toast('起動中に問題が起きました。ページを読み込み直してください。');
  });
}
