// 画面の組み立てと更新。

import type { Message } from './db';
import type { LevelInfo, Persona } from './persona';
import { presenceSVG } from './presence';
import { formatDate } from './text';

export const ICONS = {
  mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 3.5 3.5 10.6l6.9 2.9 2.9 6.9z"/><path d="m10.4 13.5 10.1-10"/></svg>',
  stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2.2"/></svg>',
  speak: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.6L12.5 18V6L7.6 9.5z"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6"/><path d="M18 6.8a7.5 7.5 0 0 1 0 10.4"/></svg>',
  good: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 10.5V20h-3v-9.5z"/><path d="M7.5 10.5 11 4a1.9 1.9 0 0 1 3.4 1.5l-.9 4.2h5.3a2 2 0 0 1 2 2.4l-1.2 5.9a2.4 2.4 0 0 1-2.3 1.9H7.5"/></svg>',
  bad: '<svg viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(180deg)"><path d="M7.5 10.5V20h-3v-9.5z"/><path d="M7.5 10.5 11 4a1.9 1.9 0 0 1 3.4 1.5l-.9 4.2h5.3a2 2 0 0 1 2 2.4l-1.2 5.9a2.4 2.4 0 0 1-2.3 1.9H7.5"/></svg>',
  fix: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 19.5h3.8L19 8.8 15.2 5 4.5 15.7z"/><path d="m13.4 6.8 3.8 3.8"/></svg>',
  leaf: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19C5 11 11 5 19.5 4.5 19 13 13 19 5 19z"/><path d="M5 19 13.5 10.5"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
};

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** 小さな DOM 作成の道具 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | undefined> = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === 'class') node.className = String(v);
    else if (k === 'html') node.innerHTML = String(v);
    else if (k === 'text') node.textContent = String(v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) node.append(c);
  return node;
}

export type PresenceState = 'sleeping' | 'loading' | 'idle' | 'listening' | 'thinking' | 'speaking';

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface MessageView {
  el: HTMLElement;
  setText(text: string): void;
  setStreaming(on: boolean): void;
  setMessage(msg: Message): void;
}

export interface ViewHandlers {
  onPresenceTap(): void;
  onMicTap(): void;
  onSend(text: string): void;
  onOpenSheet(name: 'memory' | 'growth' | 'settings'): void;
  onMessageAction(id: number, action: 'speak' | 'good' | 'bad' | 'fix'): void;
}

export class View {
  readonly root: HTMLElement;
  private name: HTMLElement;
  private lv: HTMLElement;
  private meter: HTMLElement;
  private levelBox: HTMLElement;
  private presence: HTMLButtonElement;
  private caption: HTMLElement;
  private heard: HTMLElement;
  readonly log: HTMLElement;
  private logInner: HTMLElement;
  private panelSlot: HTMLElement;
  private input: HTMLTextAreaElement;
  private mic: HTMLButtonElement;
  private send: HTMLButtonElement;
  private toastEl: HTMLElement;
  private toastTimer = 0;
  private sheet: HTMLElement;
  private sheetTitle: HTMLElement;
  private sheetBody: HTMLElement;
  private sheetOnClose: (() => void) | null = null;
  private lastFocus: HTMLElement | null = null;
  private lastDateLabel = '';
  private level = 0;
  private views = new Map<number, MessageView>();

  constructor(mount: HTMLElement, private h: ViewHandlers) {
    mount.innerHTML = `
<div class="app" data-talk="idle" data-phase="boot">
  <header class="bar">
    <div class="bar__who">
      <span class="bar__name"></span>
      <span class="bar__level">
        <span class="bar__lv"></span>
        <span class="meter" aria-hidden="true"><span class="meter__fill"></span></span>
      </span>
    </div>
    <nav class="bar__nav" aria-label="メニュー">
      <button type="button" class="navbtn" data-sheet="memory">記憶</button>
      <button type="button" class="navbtn" data-sheet="growth">成長</button>
      <button type="button" class="navbtn" data-sheet="settings">設定</button>
    </nav>
  </header>
  <section class="stage">
    <button type="button" class="presence" data-state="sleeping" aria-describedby="caption"></button>
    <p class="stage__caption" id="caption" aria-live="polite"></p>
    <p class="stage__heard" aria-live="polite"></p>
  </section>
  <main class="log">
    <div class="log__inner">
      <div class="log__panel"></div>
    </div>
  </main>
  <form class="composer" autocomplete="off">
    <button type="button" class="iconbtn composer__mic" aria-pressed="false" aria-label="声で話す">${ICONS.mic}</button>
    <label class="visually-hidden" for="composer-input">メッセージ</label>
    <textarea id="composer-input" class="composer__input" rows="1" placeholder="メッセージを入力" enterkeyhint="send"></textarea>
    <button type="submit" class="iconbtn composer__send" aria-label="送信">${ICONS.send}</button>
  </form>
  <div class="toast" role="status" aria-live="polite" hidden></div>
  <div class="sheet" hidden>
    <div class="sheet__backdrop"></div>
    <section class="sheet__panel" role="dialog" aria-modal="true" aria-labelledby="sheet-title" tabindex="-1">
      <header class="sheet__head">
        <h2 class="sheet__title" id="sheet-title"></h2>
        <button type="button" class="iconbtn sheet__close" aria-label="閉じる">${ICONS.close}</button>
      </header>
      <div class="sheet__body"></div>
    </section>
  </div>
</div>`;
    const $ = <T extends HTMLElement>(sel: string) => mount.querySelector(sel) as T;
    this.root = $('.app');
    this.name = $('.bar__name');
    this.lv = $('.bar__lv');
    this.meter = $('.meter__fill');
    this.levelBox = $('.bar__level');
    this.presence = $('.presence');
    this.caption = $('.stage__caption');
    this.heard = $('.stage__heard');
    this.log = $('.log');
    this.logInner = $('.log__inner');
    this.panelSlot = $('.log__panel');
    this.input = $('.composer__input');
    this.mic = $('.composer__mic');
    this.send = $('.composer__send');
    this.toastEl = $('.toast');
    this.sheet = $('.sheet');
    this.sheetTitle = $('.sheet__title');
    this.sheetBody = $('.sheet__body');

    this.presence.addEventListener('click', () => h.onPresenceTap());
    this.mic.addEventListener('click', () => h.onMicTap());
    mount.querySelectorAll<HTMLButtonElement>('.navbtn').forEach((b) =>
      b.addEventListener('click', () => h.onOpenSheet(b.dataset.sheet as 'memory' | 'growth' | 'settings')),
    );
    $('.composer').addEventListener('submit', (e) => {
      e.preventDefault();
      this.submit();
    });
    this.input.addEventListener('keydown', (e) => {
      // 日本語入力の変換確定の Enter では送信しない
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        this.submit();
      }
    });
    this.input.addEventListener('input', () => this.autosize());
    this.logInner.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const btn = target.closest<HTMLButtonElement>('button[data-act]');
      if (btn) {
        const id = Number(btn.closest<HTMLElement>('.msg')?.dataset.id);
        if (id) h.onMessageAction(id, btn.dataset.act as 'speak' | 'good' | 'bad' | 'fix');
        return;
      }
      const bubble = target.closest<HTMLElement>('.msg--ai .msg__text');
      if (bubble) bubble.parentElement?.classList.toggle('is-open');
    });
    $('.sheet__close').addEventListener('click', () => this.closeSheet());
    $('.sheet__backdrop').addEventListener('click', () => this.closeSheet());
    this.sheet.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeSheet();
    });
  }

  private submit(): void {
    const text = this.input.value.trim();
    if (!text) return;
    this.input.value = '';
    this.autosize();
    this.h.onSend(text);
  }

  private autosize(): void {
    this.input.style.height = 'auto';
    this.input.style.height = `${Math.min(this.input.scrollHeight, 132)}px`;
  }

  setPhase(phase: string): void {
    this.root.dataset.phase = phase;
  }

  setHeader(p: Persona, info: LevelInfo): void {
    this.name.textContent = p.name;
    this.lv.textContent = `Lv.${info.level}`;
    this.meter.style.width = `${Math.round(info.progress * 100)}%`;
    this.levelBox.setAttribute(
      'aria-label',
      info.toNext ? `レベル${info.level}。次のレベルまで、あと${info.toNext}回の会話` : `レベル${info.level}（最大）`,
    );
    document.title = `${p.name} | AIパートナー`;
    if (info.level !== this.level) {
      this.level = info.level;
      this.presence.innerHTML = presenceSVG(info.level);
    }
  }

  setPresence(state: PresenceState, label: string): void {
    this.presence.dataset.state = state;
    this.presence.setAttribute('aria-label', label);
    this.root.dataset.talk = state;
    const active = state === 'listening';
    this.mic.setAttribute('aria-pressed', String(active));
    const stopMode = state === 'thinking' || state === 'speaking';
    this.mic.innerHTML = stopMode ? ICONS.stop : ICONS.mic;
    this.mic.setAttribute('aria-label', stopMode ? '止める' : active ? '聞き取りを止める' : '声で話す');
  }

  setProgress(ratio: number): void {
    const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
    const ring = this.presence.querySelector<SVGCircleElement>('.pr-progress');
    if (ring) ring.style.strokeDasharray = `${pct} 100`;
  }

  setCaption(text: string): void {
    this.caption.textContent = text;
  }

  setHeard(text: string): void {
    this.heard.textContent = text;
  }

  setInputEnabled(on: boolean): void {
    this.send.disabled = !on;
    this.mic.disabled = !on;
  }

  /** 会話ログの上に表示する案内（はじめまして・エラーなど） */
  showPanel(content: HTMLElement | null): void {
    this.panelSlot.replaceChildren(...(content ? [content] : []));
    if (content) this.log.scrollTop = 0;
  }

  clearMessages(): void {
    this.logInner.querySelectorAll('.msg, .note, .datelabel').forEach((n) => n.remove());
    this.lastDateLabel = '';
    this.views.clear();
  }

  private nearBottom(): boolean {
    return this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 120;
  }

  scrollToEnd(force = false): void {
    if (force || this.nearBottom()) this.log.scrollTop = this.log.scrollHeight;
  }

  private dateLabel(ts: number): void {
    const label = formatDate(ts);
    if (label === this.lastDateLabel) return;
    this.lastDateLabel = label;
    this.logInner.append(el('p', { class: 'datelabel', text: label }));
  }

  addMessage(msg: Message): MessageView {
    this.dateLabel(msg.createdAt);
    const mine = msg.role === 'user';
    const text = el('p', { class: 'msg__text' });
    const node = el('article', { class: `msg ${mine ? 'msg--me' : 'msg--ai'}` }, [text]);
    let tools: HTMLElement | null = null;
    let note: HTMLElement | null = null;
    if (!mine) {
      tools = el('div', { class: 'msg__tools', html: this.toolsHTML() });
      note = el('p', { class: 'msg__note', text: 'あなたが直した返事' });
      node.append(note, tools);
      // 操作ボタンは最新の返事にだけ出す（古い返事は吹き出しをタップすると出る）
      this.logInner.querySelectorAll('.msg--ai.is-latest').forEach((n) => n.classList.remove('is-latest'));
      node.classList.add('is-latest');
    }
    const view: MessageView = {
      el: node,
      setText: (t) => {
        text.textContent = t;
        this.scrollToEnd();
      },
      setStreaming: (on) => node.classList.toggle('is-streaming', on),
      setMessage: (m) => {
        if (m.id !== undefined) {
          node.dataset.id = String(m.id);
          this.views.set(m.id, view);
        }
        text.textContent = m.role === 'assistant' ? (m.corrected ?? m.content) : m.content;
        if (tools && note) {
          note.hidden = !m.corrected;
          tools.querySelector('[data-act="good"]')?.setAttribute('aria-pressed', String(m.rating === 1));
          tools.querySelector('[data-act="bad"]')?.setAttribute('aria-pressed', String(m.rating === -1));
        }
      },
    };
    view.setMessage(msg);
    this.logInner.append(node);
    this.scrollToEnd(true);
    return view;
  }

  private toolsHTML(): string {
    return `<button type="button" class="tool" data-act="speak" aria-label="もう一度読み上げる">${ICONS.speak}</button>
<button type="button" class="tool" data-act="good" aria-pressed="false" aria-label="いい返事">${ICONS.good}</button>
<button type="button" class="tool" data-act="bad" aria-pressed="false" aria-label="イマイチな返事">${ICONS.bad}</button>
<button type="button" class="tool" data-act="fix" aria-label="返事を直す">${ICONS.fix}</button>`;
  }

  findMessage(id: number): HTMLElement | null {
    return this.logInner.querySelector(`.msg[data-id="${id}"]`);
  }

  updateMessage(msg: Message): void {
    if (msg.id !== undefined) this.views.get(msg.id)?.setMessage(msg);
  }

  /** 「覚えたこと」などの小さなお知らせを会話の流れに入れる */
  addNote(text: string): void {
    this.logInner.append(el('p', { class: 'note', html: `${ICONS.leaf}<span>${esc(text)}</span>` }));
    this.scrollToEnd();
  }

  toast(text: string, action?: ToastAction): void {
    window.clearTimeout(this.toastTimer);
    this.toastEl.replaceChildren(el('span', { text }));
    if (action) {
      const b = el('button', { type: 'button', class: 'toast__action', text: action.label });
      b.addEventListener('click', () => {
        action.run();
        this.toastEl.hidden = true;
      });
      this.toastEl.append(b);
    }
    this.toastEl.hidden = false;
    this.toastTimer = window.setTimeout(() => (this.toastEl.hidden = true), action ? 8000 : 4500);
  }

  get sheetOpen(): boolean {
    return !this.sheet.hidden;
  }

  get sheetName(): string {
    return this.sheet.dataset.name ?? '';
  }

  openSheet(name: string, title: string, body: HTMLElement, onClose?: () => void): void {
    if (this.sheet.hidden) this.lastFocus = document.activeElement as HTMLElement | null;
    this.sheet.dataset.name = name;
    this.sheetTitle.textContent = title;
    this.sheetBody.replaceChildren(body);
    this.sheetOnClose = onClose ?? null;
    this.sheet.hidden = false;
    this.root.classList.add('has-sheet');
    (this.sheet.querySelector('.sheet__panel') as HTMLElement).focus();
  }

  /** 開いているシートの中身だけ入れ替える（スクロール位置は保つ） */
  replaceSheetBody(body: HTMLElement): void {
    const scroller = this.sheet.querySelector('.sheet__panel') as HTMLElement;
    const top = scroller.scrollTop;
    this.sheetBody.replaceChildren(body);
    scroller.scrollTop = top;
  }

  closeSheet(): void {
    if (this.sheet.hidden) return;
    this.sheet.hidden = true;
    delete this.sheet.dataset.name;
    this.root.classList.remove('has-sheet');
    const cb = this.sheetOnClose;
    this.sheetOnClose = null;
    cb?.();
    this.lastFocus?.focus?.();
  }

  focusInput(): void {
    this.input.focus();
  }
}

/** 返事を直すための入力欄を、吹き出しの中に出す */
export function openInlineEditor(
  host: HTMLElement,
  initial: string,
  onSave: (text: string) => void,
): void {
  if (host.querySelector('.editor')) return;
  const area = el('textarea', { class: 'editor__input', rows: '3', 'aria-label': 'こう返してほしかった、という返事' });
  area.value = initial;
  const save = el('button', { type: 'button', class: 'btn btn--primary', text: '保存する' });
  const cancel = el('button', { type: 'button', class: 'btn', text: 'やめる' });
  const hint = el('p', { class: 'editor__hint', text: '直した返事は、次の会話と追加学習のお手本になります。' });
  const box = el('div', { class: 'editor' }, [area, hint, el('div', { class: 'editor__row' }, [cancel, save])]);
  host.append(box);
  area.focus();
  cancel.addEventListener('click', () => box.remove());
  save.addEventListener('click', () => {
    const t = area.value.trim();
    if (!t) return;
    box.remove();
    onSave(t);
  });
}
