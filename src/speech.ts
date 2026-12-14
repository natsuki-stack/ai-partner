// 声で聞く・声で話す部分（ブラウザに入っている Web Speech API を使います）。

import { dlog } from './diag';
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
 *
 * 「ずっと聞き取る」モードでは、タップで始めた聞き取りを止めずに続けます。
 * iPhone では、いったん止めて始め直した聞き取りにマイクの音が届かない（audio-capture になる）ため、
 * AIが考えている間・話している間は、聞き取りを止めずに「聞こえた内容を無視する」だけにします。
 *
 * 「タップしたときだけ」モードでは、1回の発言ごとに聞き取りを区切ります。
 */
export class Listener {
  readonly supported: boolean;
  private Ctor: SRConstructor | null;
  private rec: SRInstance | null = null;
  /** いまの聞き取りが「止めずに続ける」聞き取りか */
  private keep = false;
  /** いまの聞き取りがタップから始まったか */
  private fromTap = false;
  private wantContinuous = false;
  private paused = false;
  /** 聞こえた内容を無視している（AIが考え中・話し中） */
  private muted = false;
  /** すでに渡した（または無視した）ところまでの聞き取り結果 */
  private consumed = '';
  private lastFull = '';
  private latest = '';
  private silenceTimer = 0;
  private restartTimer = 0;
  private startTimer = 0;
  private unmuteTimer = 0;
  private recentEnds: number[] = [];
  private session = 0;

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

  /** タップされたときに呼ぶ。いまの聞き取りを捨てて、タップの中で新しく始める（iPhone でも確実に許可される） */
  listenNow(continuous: boolean): void {
    dlog('listener.listenNow', { continuous });
    this.wantContinuous = continuous;
    this.paused = false;
    this.muted = false;
    this.clearTimers();
    this.abort();
    this.begin(continuous, true);
  }

  stop(): void {
    dlog('listener.stop');
    this.wantContinuous = false;
    this.paused = false;
    this.muted = false;
    this.clearTimers();
    this.abort();
    this.h.onState('off');
  }

  /** AIが考えている間・話している間。続けている聞き取りは止めずに、聞こえた内容を無視する */
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    window.clearTimeout(this.silenceTimer);
    window.clearTimeout(this.unmuteTimer);
    this.latest = '';
    if (this.keep && this.rec) {
      dlog('listener.pause (mute)');
      this.muted = true;
      this.consumed = this.lastFull;
      this.h.onState('paused');
      return;
    }
    dlog('listener.pause (abort)');
    this.clearTimers();
    this.abort();
    if (this.wantContinuous) this.h.onState('paused');
  }

  /** 読み上げが終わったら、また聞き取る */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    if (!this.wantContinuous) {
      this.h.onState('off');
      return;
    }
    if (this.keep && this.rec) {
      // 話し終わった直後に届く、AI自身の声の聞き取り結果は捨てる
      dlog('listener.resume (unmute)');
      window.clearTimeout(this.unmuteTimer);
      this.unmuteTimer = window.setTimeout(() => {
        this.consumed = this.lastFull;
        this.muted = false;
        this.h.onState('listening');
      }, 500);
      return;
    }
    // 聞き取りが途中で終わっていた場合は、始め直す（タップなし。iPhone では失敗することがある）
    dlog('listener.resume (restart)');
    this.muted = false;
    this.restartTimer = window.setTimeout(() => this.begin(true, false), 600);
  }

  private begin(keep: boolean, fromTap: boolean): void {
    if (!this.Ctor) return;
    if (this.rec) this.abort();
    const id = ++this.session;
    const rec = new this.Ctor();
    rec.lang = 'ja-JP';
    rec.continuous = keep;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    this.keep = keep;
    this.fromTap = fromTap;
    this.consumed = '';
    this.lastFull = '';
    this.latest = '';
    // 止めたあとの聞き取りから遅れて届いた知らせは無視する
    const current = () => this.rec === rec;

    rec.onstart = () => {
      dlog(`rec#${id} onstart`, { current: current(), keep, fromTap });
      if (!current()) return;
      window.clearTimeout(this.startTimer);
      if (!this.muted) this.h.onState('listening');
    };
    const ext = rec as unknown as Record<string, unknown>;
    for (const name of ['audiostart', 'speechstart', 'speechend', 'audioend']) {
      ext[`on${name}`] = () => dlog(`rec#${id} on${name}`);
    }
    rec.onresult = (ev) => {
      if (!current()) return;
      let full = '';
      let allFinal = true;
      for (let i = 0; i < ev.results.length; i++) {
        full += ev.results[i][0].transcript;
        if (!ev.results[i].isFinal) allFinal = false;
      }
      this.lastFull = full;
      if (this.muted || this.paused) {
        // AIが考え中・話し中に聞こえたもの（AI自身の声など）は捨てる
        this.consumed = full;
        dlog(`rec#${id} onresult (ignored)`, { len: full.length });
        return;
      }
      const fresh = (full.startsWith(this.consumed) ? full.slice(this.consumed.length) : full).trim();
      dlog(`rec#${id} onresult`, { allFinal, len: fresh.length });
      if (!fresh) return;
      this.latest = fresh;
      if (allFinal) {
        this.deliver();
        return;
      }
      this.h.onInterim(fresh);
      // iPhone では「言い終わり」の合図が来ないことがあるので、少し黙ったら区切る
      window.clearTimeout(this.silenceTimer);
      this.silenceTimer = window.setTimeout(() => this.deliver(), 1300);
    };
    rec.onerror = (ev) => {
      dlog(`rec#${id} onerror`, ev.error, { current: current() });
      if (!current()) return;
      const code = ev.error;
      if (code === 'no-speech' || code === 'aborted') return;
      window.clearTimeout(this.startTimer);
      if (code === 'audio-capture' && !this.fromTap) {
        // タップなしで始めた聞き取りに、iPhone がマイクの音を渡さなかった
        this.wantContinuous = false;
        this.abort();
        this.h.onState('off');
        this.h.onError('start-timeout');
        return;
      }
      if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
        this.wantContinuous = false;
      }
      this.h.onError(code);
    };
    rec.onend = () => {
      dlog(`rec#${id} onend`, { current: current(), continuous: this.wantContinuous, paused: this.paused });
      if (!current()) return;
      window.clearTimeout(this.startTimer);
      window.clearTimeout(this.silenceTimer);
      this.rec = null;
      if (this.latest && !this.muted && !this.paused) this.deliver();
      if (this.wantContinuous && !this.paused) {
        // 聞き取りが終わってしまったら始め直す（タップなし）。すぐ終わる状態が続くときは間をあける
        const now = Date.now();
        this.recentEnds = this.recentEnds.filter((t) => now - t < 4000);
        this.recentEnds.push(now);
        const delay = this.recentEnds.length > 4 ? 1500 : 150;
        this.restartTimer = window.setTimeout(() => this.begin(true, false), delay);
      } else if (!this.wantContinuous && !this.paused) {
        this.h.onState('off');
      }
      // 考え中・話し中に終わった場合は、resume() のときに始め直す
    };

    // 3秒たっても始まらなければ、断られたとみなして「タップで聞き取り」に切り替える
    window.clearTimeout(this.startTimer);
    this.startTimer = window.setTimeout(() => {
      if (!current()) return;
      dlog(`rec#${id} start-timeout`);
      this.abort();
      this.wantContinuous = false;
      this.h.onState('off');
      this.h.onError('start-timeout');
    }, 3000);

    this.rec = rec;
    try {
      rec.start();
      dlog(`rec#${id} start()`, { keep, fromTap });
    } catch (e) {
      dlog(`rec#${id} start() threw`, String(e));
      window.clearTimeout(this.startTimer);
      this.rec = null;
      this.h.onState('off');
      this.h.onError('start-failed');
    }
  }

  /** 聞き取った発言を渡す。続けている聞き取りは止めず、1回ずつの聞き取りは区切る */
  private deliver(): void {
    window.clearTimeout(this.silenceTimer);
    const text = this.latest;
    if (!text) return;
    this.latest = '';
    this.consumed = this.lastFull;
    dlog('listener.final', { len: text.length, keep: this.keep });
    if (!this.keep) {
      try {
        this.rec?.stop();
      } catch {
        /* すでに止まっている */
      }
    }
    this.h.onFinal(text);
  }

  private abort(): void {
    const r = this.rec;
    this.rec = null;
    if (!r) return;
    window.clearTimeout(this.startTimer);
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
    window.clearTimeout(this.unmuteTimer);
  }
}

export function listenerErrorMessage(code: string): string {
  switch (code) {
    case 'start-timeout':
      return '自動では聞き取りを再開できませんでした。キャラクターをタップすると聞き取ります。';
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
    dlog('speaker.enqueue', { len: t.length });
    this.queue.push(t);
    if (!this.speaking) void this.next();
  }

  stop(): void {
    dlog('speaker.stop', { speaking: this.speaking });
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
        dlog('utter watchdog', { speaking: speechSynthesis.speaking, checks });
        if (speechSynthesis.speaking && checks++ < 6) {
          timer = window.setTimeout(watchdog, 500);
          return;
        }
        finish();
      };
      u.onstart = () => dlog('utter onstart');
      u.onend = () => {
        dlog('utter onend');
        finish();
      };
      u.onerror = (e) => {
        dlog('utter onerror', e.error);
        finish();
      };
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
