// 声で聞く・声で話す部分（ブラウザに入っている Web Speech API を使います）。

import { forSpeech } from './text';

export type ListenerState = 'off' | 'listening' | 'paused';

export interface ListenerHandlers {
  onInterim(text: string): void;
  onFinal(text: string): void;
  onState(state: ListenerState): void;
  onError(code: string): void;
}

/**
 * 音声認識。
 * 「ずっと聞き取る」モードでは、1回の発言ごとに認識を区切り、終わったら自動で次を始めます。
 * AIが考えている間・話している間は一時停止し、AIの声を拾わないようにします。
 */
export class Listener {
  readonly supported: boolean;
  private Ctor: SRConstructor | null;
  private rec: SRInstance | null = null;
  private wantContinuous = false;
  private paused = false;
  private latest = '';
  private emitted = false;
  private silenceTimer = 0;
  private restartTimer = 0;
  private startTimer = 0;
  private recentEnds: number[] = [];

  constructor(private h: ListenerHandlers) {
    this.Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
    this.supported = this.Ctor !== null;
  }

  /** ずっと聞き取るモードがオンか */
  get continuous(): boolean {
    return this.wantContinuous;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** ずっと聞き取るモードを始める（タップされたときに呼ぶ） */
  startContinuous(): void {
    this.wantContinuous = true;
    this.paused = false;
    this.begin();
  }

  /** 1回だけ聞き取る */
  listenOnce(): void {
    this.wantContinuous = false;
    this.paused = false;
    this.begin();
  }

  stop(): void {
    this.wantContinuous = false;
    this.paused = false;
    this.clearTimers();
    this.abort();
    this.h.onState('off');
  }

  /** AIが考えている間・話している間は止めておく */
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.clearTimers();
    this.abort();
    if (this.wantContinuous) this.h.onState('paused');
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    if (this.wantContinuous) this.restartTimer = window.setTimeout(() => this.begin(), 350);
  }

  private begin(): void {
    if (!this.Ctor || this.rec) return;
    const rec = new this.Ctor();
    rec.lang = 'ja-JP';
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    this.latest = '';
    this.emitted = false;

    rec.onstart = () => {
      window.clearTimeout(this.startTimer);
      this.h.onState('listening');
    };
    // タップなしで再開しようとすると、iPhone に断られて何も起きないことがある。
    // 3秒たっても始まらなければ、あきらめて「タップで再開」を案内する。
    window.clearTimeout(this.startTimer);
    this.startTimer = window.setTimeout(() => {
      if (this.rec !== rec) return;
      this.abort();
      this.wantContinuous = false;
      this.h.onState('off');
      this.h.onError('start-timeout');
    }, 3000);
    rec.onresult = (ev) => {
      let text = '';
      let isFinal = false;
      for (let i = 0; i < ev.results.length; i++) {
        text += ev.results[i][0].transcript;
        if (ev.results[i].isFinal) isFinal = true;
      }
      text = text.trim();
      if (!text) return;
      this.latest = text;
      if (isFinal) {
        this.finish();
        return;
      }
      this.h.onInterim(text);
      // iPhone では「言い終わり」の合図が来ないことがあるので、少し黙ったら区切る
      window.clearTimeout(this.silenceTimer);
      this.silenceTimer = window.setTimeout(() => this.finish(), 1300);
    };
    rec.onerror = (ev) => {
      const code = ev.error;
      if (code === 'no-speech' || code === 'aborted') return;
      window.clearTimeout(this.startTimer);
      if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
        this.wantContinuous = false;
      }
      this.h.onError(code);
    };
    rec.onend = () => {
      window.clearTimeout(this.startTimer);
      this.rec = null;
      window.clearTimeout(this.silenceTimer);
      if (!this.emitted && this.latest) this.emit();
      if (this.wantContinuous && !this.paused) {
        // すぐに終わってしまう状態が続くときは、少し間をあけて再開する
        const now = Date.now();
        this.recentEnds = this.recentEnds.filter((t) => now - t < 4000);
        this.recentEnds.push(now);
        const delay = this.recentEnds.length > 4 ? 1500 : 150;
        this.restartTimer = window.setTimeout(() => this.begin(), delay);
      } else if (!this.wantContinuous) {
        this.h.onState('off');
      }
    };

    this.rec = rec;
    try {
      rec.start();
    } catch {
      this.rec = null;
      this.h.onError('start-failed');
    }
  }

  private finish(): void {
    window.clearTimeout(this.silenceTimer);
    if (!this.emitted && this.latest) this.emit();
    try {
      this.rec?.stop();
    } catch {
      /* すでに止まっている */
    }
  }

  private emit(): void {
    this.emitted = true;
    const text = this.latest;
    this.latest = '';
    this.h.onFinal(text);
  }

  private abort(): void {
    const r = this.rec;
    this.rec = null;
    if (!r) return;
    r.onend = null;
    r.onresult = null;
    r.onerror = null;
    try {
      r.abort();
    } catch {
      /* すでに止まっている */
    }
  }

  private clearTimers(): void {
    window.clearTimeout(this.silenceTimer);
    window.clearTimeout(this.restartTimer);
    window.clearTimeout(this.startTimer);
  }
}

export function listenerErrorMessage(code: string): string {
  switch (code) {
    case 'start-timeout':
      return '聞き取りを自動で再開できませんでした。キャラクターをタップすると再開します。';
    case 'not-allowed':
      return '聞き取りを始められませんでした。キャラクターをタップすると再開します。それでも聞き取れないときは、ブラウザの設定でマイクを許可してください。';
    case 'service-not-allowed':
      return '音声認識が使えません。iPhone は「設定」→「一般」→「キーボード」で「音声入力」をオンにしてから、もう一度タップしてください。';
    case 'audio-capture':
      return 'マイクが見つかりません。マイクがつながっているか確かめてください。';
    case 'network':
      return '音声認識の通信に失敗しました。ネットの接続を確かめてから、もう一度タップしてください。';
    case 'language-not-supported':
      return 'このブラウザは日本語の音声認識に対応していません。文字で話しかけてください。';
    default:
      return '音声認識を始められませんでした。もう一度タップしてください。';
  }
}

/**
 * 読み上げ。文ごとに区切って順番に話します。
 * （長い文章を一度に渡すと、途中で止まる端末があるため）
 */
export class Speaker {
  readonly supported: boolean;
  voices: SpeechSynthesisVoice[] = [];
  voiceURI = '';
  rate = 1;
  pitch = 1;
  onSpeakingChange: (speaking: boolean) => void = () => {};
  onVoicesChange: () => void = () => {};
  private queue: string[] = [];
  private speaking = false;
  private generation = 0;
  private idleWaiters: Array<() => void> = [];

  constructor() {
    this.supported = 'speechSynthesis' in window;
    if (!this.supported) return;
    const load = () => {
      // iPhone は同じ声を2回返すことがあるので、重複を取り除く
      const seen = new Set<string>();
      this.voices = speechSynthesis.getVoices().filter((v) => {
        if (!/^ja/i.test(v.lang)) return false;
        const quality = /premium/i.test(v.voiceURI) ? 'premium' : /enhanced/i.test(v.voiceURI) ? 'enhanced' : 'standard';
        const key = `${v.name}|${quality}`;
        if (seen.has(v.voiceURI) || seen.has(key)) return false;
        seen.add(v.voiceURI);
        seen.add(key);
        return true;
      });
      this.onVoicesChange();
    };
    load();
    speechSynthesis.addEventListener('voiceschanged', load);
  }

  /** iPhone では、最初の読み上げをタップの中で行う必要があるため、無音で一度鳴らしておく */
  unlock(): void {
    if (!this.supported) return;
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    speechSynthesis.speak(u);
  }

  get busy(): boolean {
    return this.speaking || this.queue.length > 0;
  }

  enqueue(text: string): void {
    const t = forSpeech(text);
    if (!t || !this.supported) return;
    this.queue.push(t);
    if (!this.speaking) void this.next();
  }

  stop(): void {
    this.generation++;
    this.queue = [];
    if (this.supported) speechSynthesis.cancel();
    this.setSpeaking(false);
  }

  whenIdle(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  pickVoice(): SpeechSynthesisVoice | null {
    if (!this.voices.length) return null;
    const chosen = this.voices.find((v) => v.voiceURI === this.voiceURI);
    if (chosen) return chosen;
    const preferred = [/Nanami/i, /Kyoko/i, /O-?ren/i, /Google 日本語/i, /Haruka/i, /Ayumi/i, /Otoya/i, /Hattori/i];
    for (const p of preferred) {
      const v = this.voices.find((x) => p.test(x.name));
      if (v) return v;
    }
    return this.voices[0];
  }

  private async next(): Promise<void> {
    const gen = this.generation;
    const text = this.queue.shift();
    if (text === undefined) {
      this.setSpeaking(false);
      return;
    }
    this.setSpeaking(true);
    await this.speakOne(text);
    if (gen !== this.generation) return;
    void this.next();
  }

  private speakOne(text: string): Promise<void> {
    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ja-JP';
      const voice = this.pickVoice();
      if (voice) u.voice = voice;
      u.rate = this.rate;
      u.pitch = this.pitch;
      let done = false;
      let checks = 0;
      const finish = () => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        resolve();
      };
      // 終わりの合図が来ない端末への備え。まだ話していれば少し待つ。
      const watchdog = () => {
        if (speechSynthesis.speaking && checks++ < 6) {
          timer = window.setTimeout(watchdog, 500);
          return;
        }
        finish();
      };
      u.onend = finish;
      u.onerror = finish;
      let timer = window.setTimeout(watchdog, Math.max(2500, (text.length * 230) / this.rate + 1200));
      speechSynthesis.speak(u);
    });
  }

  private setSpeaking(on: boolean): void {
    if (this.speaking !== on) {
      this.speaking = on;
      this.onSpeakingChange(on);
    }
    if (!on) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      waiters.forEach((w) => w());
    }
  }
}

/** 聞き取り中に画面が消えないようにする */
export class ScreenAwake {
  private sentinel: WakeLockSentinel | null = null;
  private wanted = false;

  async set(on: boolean): Promise<void> {
    this.wanted = on;
    if (on) await this.acquire();
    else {
      const s = this.sentinel;
      this.sentinel = null;
      await s?.release().catch(() => undefined);
    }
  }

  async onVisible(): Promise<void> {
    if (this.wanted) await this.acquire();
  }

  private async acquire(): Promise<void> {
    if (!('wakeLock' in navigator) || this.sentinel || document.visibilityState !== 'visible') return;
    try {
      this.sentinel = await navigator.wakeLock.request('screen');
      this.sentinel.addEventListener('release', () => {
        this.sentinel = null;
      });
    } catch {
      /* 省電力モードなどで使えないことがある */
    }
  }
}
