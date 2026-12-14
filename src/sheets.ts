// 下から出てくる画面（設定・記憶・成長）。

import type { GPUReport, ModelTarget } from './brain';
import { APP_VERSION, MODEL_OPTIONS } from './config';
import { db, type MemoryKind } from './db';
import { addOrMerge, forDisplay, fromDisplay, KIND_LABEL, KIND_ORDER } from './memory';
import { levelInfo, type Persona, type Stats } from './persona';
import type { Settings } from './settings';
import type { Speaker } from './speech';
import { diagText } from './diag';
import { formatDateTime, formatShortDate } from './text';
import { el, esc, type ToastAction } from './ui';

export interface AppApi {
  persona: Persona;
  settings: Settings;
  stats: Stats;
  target: ModelTarget | null;
  gpu: GPUReport;
  demo: boolean;
  brainReady: boolean;
  speaker: Speaker;
  listenerSupported: boolean;
  savePersona(): Promise<void>;
  saveSettings(): Promise<void>;
  applyVoice(): void;
  switchModel(): Promise<void>;
  deleteModel(): Promise<void>;
  exportBackup(): Promise<void>;
  importBackup(file: File): Promise<void>;
  exportTraining(): Promise<void>;
  deleteAllData(): Promise<void>;
  reflectNow(): void;
  toast(text: string, action?: ToastAction): void;
  refreshHeader(): void;
  refreshSheet(): void;
}

// ---- 部品 ----

function section(title: string, ...children: (Node | string)[]): HTMLElement {
  return el('section', { class: 'group' }, [el('h3', { class: 'group__title', text: title }), ...children]);
}

function field(label: string, control: HTMLElement, help?: string): HTMLElement {
  const id = `f-${Math.random().toString(36).slice(2, 8)}`;
  // ラベルが中の入力欄を指すようにする（スライダーなど、入力欄を包んだ部品にも対応）
  const target = control.matches('input, select, textarea')
    ? control
    : (control.querySelector<HTMLElement>('input, select, textarea') ?? control);
  target.id = id;
  const node = el('div', { class: 'field' }, [el('label', { class: 'field__label', for: id, text: label }), control]);
  if (help) node.append(el('p', { class: 'field__help', text: help }));
  return node;
}

function textInput(value: string, onChange: (v: string) => void, placeholder = ''): HTMLInputElement {
  const input = el('input', { class: 'input', type: 'text', placeholder });
  input.value = value;
  input.addEventListener('change', () => onChange(input.value.trim()));
  return input;
}

function textArea(value: string, onChange: (v: string) => void): HTMLTextAreaElement {
  const area = el('textarea', { class: 'input', rows: '2' });
  area.value = value;
  area.addEventListener('change', () => onChange(area.value.trim()));
  return area;
}

function toggle(label: string, checked: boolean, onChange: (v: boolean) => void, help?: string): HTMLElement {
  const input = el('input', { type: 'checkbox', class: 'switch', role: 'switch' });
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  const row = el('label', { class: 'toggle' }, [el('span', { class: 'toggle__label', text: label }), input]);
  const node = el('div', { class: 'field' }, [row]);
  if (help) node.append(el('p', { class: 'field__help', text: help }));
  return node;
}

function range(value: number, min: number, max: number, step: number, onChange: (v: number) => void, format: (v: number) => string): HTMLElement {
  const input = el('input', { type: 'range', class: 'range', min: String(min), max: String(max), step: String(step) });
  input.value = String(value);
  const out = el('output', { class: 'range__value', text: format(value) });
  input.addEventListener('input', () => (out.textContent = format(Number(input.value))));
  input.addEventListener('change', () => onChange(Number(input.value)));
  return el('div', { class: 'range__row' }, [input, out]);
}

function button(label: string, onClick: () => void | Promise<void>, kind: 'primary' | 'plain' | 'danger' = 'plain'): HTMLButtonElement {
  const b = el('button', { type: 'button', class: `btn ${kind === 'primary' ? 'btn--primary' : kind === 'danger' ? 'btn--danger' : ''}`, text: label });
  b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      await onClick();
    } finally {
      b.disabled = false;
    }
  });
  return b;
}

const list = (s: string) =>
  s
    .split(/[、,，\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);

// ---- 設定 ----

export function settingsSheet(api: AppApi): HTMLElement {
  const p = api.persona;
  const s = api.settings;
  const savedPersona = async (msg = '保存しました') => {
    await api.savePersona();
    api.refreshHeader();
    api.toast(msg);
  };

  const who = section(
    `${p.name}の設定`,
    field('名前', textInput(p.name, (v) => v && ((p.name = v), void savedPersona()))),
    field('一人称', textInput(p.firstPerson, (v) => v && ((p.firstPerson = v), void savedPersona()))),
    field('話し方', textArea(p.style, (v) => v && ((p.style = v.replace(/[。.]+$/, '')), void savedPersona())), '会話を重ねると、ふりかえりで少しずつ変わっていきます。'),
    field('性格（「、」で区切る）', textInput(p.traits.join('、'), (v) => ((p.traits = list(v).slice(0, 6)), void savedPersona()))),
    field('あなたの呼び方', textInput(p.userName, (v) => ((p.userName = v), void savedPersona()), '空欄なら会話の中で覚えます')),
  );

  // 声
  const voiceSelect = el('select', { class: 'input' });
  const fillVoices = () => {
    voiceSelect.replaceChildren(el('option', { value: '', text: 'おまかせ' }));
    // 同じ名前の声（標準版と高音質版など）を区別できるように、名前に印を付ける
    const quality = (v: SpeechSynthesisVoice) =>
      /premium/i.test(v.voiceURI) ? 'プレミアム' : /enhanced/i.test(v.voiceURI) ? '拡張' : /compact/i.test(v.voiceURI) ? '標準' : '';
    const seen = new Map<string, number>();
    for (const v of api.speaker.voices) {
      const q = quality(v);
      let label = q ? `${v.name}（${q}）` : v.name;
      const n = (seen.get(label) ?? 0) + 1;
      seen.set(label, n);
      if (n > 1) label += ` ${n}`;
      if (!v.localService) label += '（ネット）';
      voiceSelect.append(el('option', { value: v.voiceURI, text: label }));
    }
    voiceSelect.value = s.voiceURI;
  };
  fillVoices();
  voiceSelect.addEventListener('change', async () => {
    s.voiceURI = voiceSelect.value;
    api.applyVoice();
    await api.saveSettings();
  });
  const voice = section(
    '声',
    toggle('返事を読み上げる', s.autoSpeak, async (v) => {
      s.autoSpeak = v;
      await api.saveSettings();
    }),
    api.speaker.supported
      ? field('声の種類', voiceSelect, api.speaker.voices.length ? undefined : 'この端末には日本語の声が見つかりませんでした。')
      : el('p', { class: 'field__help', text: 'このブラウザは読み上げに対応していません。' }),
    field(
      '話す速さ',
      range(s.rate, 0.7, 1.5, 0.05, async (v) => {
        s.rate = v;
        api.applyVoice();
        await api.saveSettings();
      }, (v) => `${v.toFixed(2)}倍`),
    ),
    field(
      '声の高さ',
      range(s.pitch, 0.6, 1.5, 0.05, async (v) => {
        s.pitch = v;
        api.applyVoice();
        await api.saveSettings();
      }, (v) => v.toFixed(2)),
    ),
    el('div', { class: 'actions' }, [
      button('試しに聞く', () => {
        api.speaker.stop();
        api.speaker.enqueue(`こんにちは、${p.name}だよ。この声でどうかな？`);
      }),
    ]),
    el('p', {
      class: 'field__help',
      text: 'iPhone は「設定」→「アクセシビリティ」→「読み上げコンテンツ」→「声」→「日本語」で、より自然な声を追加できます。',
    }),
  );

  // 会話
  const modeName = 'listen-mode';
  const modeRow = (value: Settings['listenMode'], label: string, help: string) => {
    const input = el('input', { type: 'radio', name: modeName, value });
    input.checked = s.listenMode === value;
    input.addEventListener('change', async () => {
      if (!input.checked) return;
      s.listenMode = value;
      await api.saveSettings();
    });
    return el('label', { class: 'choice' }, [input, el('span', { class: 'choice__text' }, [el('strong', { text: label }), el('small', { text: help })])]);
  };
  const intervals = el('select', { class: 'input' });
  for (const n of [5, 8, 12, 20]) intervals.append(el('option', { value: String(n), text: `${n}回話すごと` }));
  intervals.value = String(s.reflectEvery);
  intervals.addEventListener('change', async () => {
    s.reflectEvery = Number(intervals.value);
    await api.saveSettings();
  });
  const talk = section(
    '会話',
    el('fieldset', { class: 'choices' }, [
      el('legend', { class: 'field__label', text: '聞き取りの方法' }),
      modeRow('continuous', '話しかけるとずっと聞き取る', 'タップで開始。アプリを開いている間、話しかけるたびに返事をします。'),
      modeRow('push', 'タップしたときだけ聞き取る', '1回話すごとに、タップして話しかけます。'),
    ]),
    api.listenerSupported ? '' : el('p', { class: 'field__help', text: 'このブラウザは音声認識に対応していません。文字で話しかけてください。' }),
    toggle('会話から自動で覚える', s.autoMemory, async (v) => {
      s.autoMemory = v;
      await api.saveSettings();
    }, 'あなたの好きなものや予定などを、会話の中から見つけて覚えます。'),
    toggle('性格を成長させる', s.autoGrow, async (v) => {
      s.autoGrow = v;
      await api.saveSettings();
    }),
    field('ふりかえりの間隔', intervals, `会話をふりかえって、${p.name}の性格や話し方を少しずつ更新します。`),
    field(
      '返事の自由さ',
      range(s.temperature, 0.2, 1.0, 0.05, async (v) => {
        s.temperature = v;
        await api.saveSettings();
      }, (v) => v.toFixed(2)),
      '高いほど返事にバリエーションが出て、低いほど落ち着いた返事になります。',
    ),
  );

  // 頭脳
  const brainName = 'model-choice';
  const modelRows = MODEL_OPTIONS.map((m) => {
    const input = el('input', { type: 'radio', name: brainName, value: m.id });
    input.checked = !s.custom.enabled && s.modelId === m.id;
    input.addEventListener('change', async () => {
      if (!input.checked) return;
      s.modelId = m.id;
      s.custom.enabled = false;
      customToggle.checked = false;
      await api.saveSettings();
    });
    return el('label', { class: 'choice' }, [
      input,
      el('span', { class: 'choice__text' }, [
        el('strong', { text: m.label }),
        el('small', { text: m.note }),
        el('small', { text: `必要なメモリ：約${m.sizeGB}GB${m.forPhone ? '' : '（スマホでは重すぎることがあります）'}` }),
      ]),
    ]);
  });
  const current = api.target ? api.target.label : 'まだ読み込んでいません';
  const customToggle = el('input', { type: 'checkbox', class: 'switch', role: 'switch' });
  customToggle.checked = s.custom.enabled;
  customToggle.addEventListener('change', async () => {
    s.custom.enabled = customToggle.checked;
    if (s.custom.enabled) modelRows.forEach((r) => ((r.querySelector('input') as HTMLInputElement).checked = false));
    await api.saveSettings();
  });
  const baseSelect = el('select', { class: 'input' });
  for (const m of MODEL_OPTIONS) baseSelect.append(el('option', { value: m.id, text: m.label }));
  baseSelect.value = s.custom.baseId;
  baseSelect.addEventListener('change', async () => {
    s.custom.baseId = baseSelect.value;
    await api.saveSettings();
  });
  const custom = el('details', { class: 'details' }, [
    el('summary', { text: '自分で鍛えた頭脳を使う' }),
    el('p', { class: 'field__help', text: '追加学習した頭脳を Hugging Face に置いたら、ここに入力します。手順は finetune フォルダの説明書にあります。' }),
    el('label', { class: 'toggle' }, [el('span', { class: 'toggle__label', text: '自分の頭脳を使う' }), customToggle]),
    field('Hugging Face のURL', textInput(s.custom.url, async (v) => {
      s.custom.url = v;
      await api.saveSettings();
    }, 'https://huggingface.co/あなたの名前/モデル名')),
    field('頭脳の名前（アプリ内での呼び名）', textInput(s.custom.modelId, async (v) => {
      s.custom.modelId = v;
      await api.saveSettings();
    }, '例: haru-v1')),
    field('土台にした頭脳', baseSelect),
  ]);
  const usage = el('p', { class: 'field__help', text: '使っている容量を調べています…' });
  void navigator.storage?.estimate?.().then((e) => {
    const gb = (e.usage ?? 0) / 1024 ** 3;
    usage.textContent = `このアプリが使っている容量：約${gb.toFixed(2)}GB`;
  });
  const brain = section(
    '頭脳（AIモデル）',
    el('p', { class: 'field__help', html: `いま使っている頭脳：<strong>${esc(current)}</strong>` }),
    el('fieldset', { class: 'choices' }, [el('legend', { class: 'visually-hidden', text: '頭脳の種類' }), ...modelRows]),
    custom,
    el('div', { class: 'actions' }, [button('選んだ頭脳に切り替える', () => api.switchModel(), 'primary')]),
    el('p', { class: 'field__help', text: '切り替えると、はじめて使う頭脳はダウンロードが必要です（Wi-Fi 推奨）。' }),
    usage,
    el('div', { class: 'actions' }, [button('ダウンロード済みの頭脳を削除', () => api.deleteModel(), 'danger')]),
  );

  // データ
  const fileInput = el('input', { type: 'file', accept: 'application/json,.json', class: 'visually-hidden' });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) await api.importBackup(file);
  });
  const data = section(
    'データ',
    el('p', {
      class: 'field__help',
      text: '会話や記憶は、このスマホの中だけに保存されています。ブラウザのデータを消すと失われるので、ときどきバックアップを保存してください。',
    }),
    el('div', { class: 'actions' }, [button('バックアップを保存', () => api.exportBackup(), 'primary'), button('バックアップから戻す', () => fileInput.click())]),
    fileInput,
    el('div', { class: 'actions' }, [button('学習用データを書き出す', () => api.exportTraining())]),
    el('p', { class: 'field__help', text: '追加学習（フェーズ6）で使うファイルです。直した返事や「いい返事」の印もいっしょに書き出します。' }),
    el('div', { class: 'actions' }, [button('すべてのデータを消す', () => api.deleteAllData(), 'danger')]),
  );

  const yes = (b: boolean) => (b ? '使えます' : '使えません');
  const about = section(
    'このアプリについて',
    el('dl', { class: 'facts' }, [
      el('dt', { text: 'バージョン' }),
      el('dd', { text: `${APP_VERSION}${api.demo ? '（デモモード）' : ''}` }),
      el('dt', { text: 'GPU（WebGPU）' }),
      el('dd', { text: yes(api.gpu.ok) }),
      el('dt', { text: '半精度の計算' }),
      el('dd', { text: yes(api.gpu.f16) }),
      el('dt', { text: '音声認識' }),
      el('dd', { text: yes(api.listenerSupported) }),
      el('dt', { text: '読み上げ' }),
      el('dd', { text: yes(api.speaker.supported) }),
    ]),
  );

  const logBox = el('textarea', { class: 'input', rows: '6', readonly: true, 'aria-label': '動作の記録' });
  logBox.value = diagText();
  const debug = section(
    '不具合の調査',
    el('p', {
      class: 'field__help',
      text: '聞き取りや読み上げがうまくいかないときは、症状が出たあとにここを開いて「記録をコピー」を押し、開発者に送ってください。会話の中身は記録していません。',
    }),
    logBox,
    el('div', { class: 'actions' }, [
      button('記録をコピー', async () => {
        const text = diagText();
        logBox.value = text;
        try {
          await navigator.clipboard.writeText(text);
          api.toast('記録をコピーしました');
        } catch {
          logBox.focus();
          logBox.select();
          api.toast('自動でコピーできませんでした。枠の中を長押ししてコピーしてください');
        }
      }),
    ]),
  );

  return el('div', { class: 'sheet-content' }, [who, voice, talk, brain, data, about, debug]);
}

// ---- 記憶 ----

export async function memorySheet(api: AppApi, filter: MemoryKind | 'all' = 'all', onFilter?: (f: MemoryKind | 'all') => void): Promise<HTMLElement> {
  const all = (await db.memories.toArray()).sort((a, b) => b.updatedAt - a.updatedAt);
  const shown = filter === 'all' ? all : all.filter((m) => m.kind === filter);

  // 追加フォーム
  const kindSelect = el('select', { class: 'input input--small', 'aria-label': '種類' });
  for (const k of KIND_ORDER) kindSelect.append(el('option', { value: k, text: KIND_LABEL[k] }));
  kindSelect.value = 'knowledge';
  const newText = el('input', { class: 'input', type: 'text', placeholder: '例: 好きな色は青', 'aria-label': '覚えてほしいこと' });
  const add = el('form', { class: 'addrow' }, [
    newText,
    kindSelect,
    el('button', { type: 'submit', class: 'btn btn--primary', text: '追加' }),
  ]);
  add.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = newText.value.trim();
    if (!text) return;
    await addOrMerge(kindSelect.value as MemoryKind, fromDisplay(text), 'manual');
    api.toast('記憶に追加しました');
    api.refreshSheet();
  });

  // 絞り込み
  const counts = new Map<string, number>();
  for (const m of all) counts.set(m.kind, (counts.get(m.kind) ?? 0) + 1);
  const filters = el('div', { class: 'filters', role: 'group', 'aria-label': '種類で絞り込む' });
  const addFilter = (value: MemoryKind | 'all', label: string, n: number) => {
    const b = el('button', { type: 'button', class: 'filter', 'aria-pressed': String(filter === value), text: `${label} ${n}` });
    b.addEventListener('click', () => onFilter?.(value));
    filters.append(b);
  };
  addFilter('all', 'すべて', all.length);
  for (const k of KIND_ORDER) if (counts.get(k)) addFilter(k, KIND_LABEL[k], counts.get(k)!);

  const rows = shown.map((m) => {
    const text = el('p', { class: 'mem__text', text: forDisplay(m.content) });
    const how = m.source === 'taught' ? '教わった' : m.source === 'manual' ? '自分で追加' : '会話から';
    const meta = el('p', { class: 'mem__meta', text: `${KIND_LABEL[m.kind]}・${how}・${formatShortDate(m.updatedAt)}` });
    const edit = el('button', { type: 'button', class: 'btn btn--small', text: '直す' });
    const del = el('button', { type: 'button', class: 'btn btn--small btn--danger', text: '消す' });
    const row = el('li', { class: 'mem' }, [el('div', { class: 'mem__main' }, [text, meta]), el('div', { class: 'mem__actions' }, [edit, del])]);
    del.addEventListener('click', async () => {
      await db.memories.delete(m.id!);
      api.toast('記憶を消しました', {
        label: '元に戻す',
        run: async () => {
          await db.memories.put(m);
          api.refreshSheet();
        },
      });
      api.refreshSheet();
    });
    edit.addEventListener('click', () => {
      const input = el('input', { class: 'input', type: 'text', 'aria-label': '記憶の内容' });
      input.value = forDisplay(m.content);
      const save = el('button', { type: 'button', class: 'btn btn--small btn--primary', text: '保存' });
      const cancel = el('button', { type: 'button', class: 'btn btn--small', text: 'やめる' });
      const editor = el('div', { class: 'mem__edit' }, [input, el('div', { class: 'mem__actions' }, [cancel, save])]);
      row.replaceChildren(editor);
      input.focus();
      cancel.addEventListener('click', () => api.refreshSheet());
      save.addEventListener('click', async () => {
        const v = input.value.trim();
        if (v) await db.memories.put({ ...m, content: fromDisplay(v), updatedAt: Date.now() });
        api.refreshSheet();
      });
    });
    return row;
  });

  const lead = el('p', {
    class: 'sheet-lead',
    text: all.length
      ? `${api.persona.name}が覚えていることは${all.length}件です。話題に関係するものを、会話のたびに思い出して使います。`
      : `まだ何も覚えていません。会話の中で「〜って覚えて」と話しかけると、${api.persona.name}が覚えます。`,
  });

  return el('div', { class: 'sheet-content' }, [
    lead,
    add,
    all.length ? filters : '',
    rows.length ? el('ul', { class: 'mems' }, rows) : '',
  ]);
}

// ---- 成長 ----

export async function growthSheet(api: AppApi): Promise<HTMLElement> {
  const p = api.persona;
  const info = levelInfo(api.stats.turns);
  const days = api.stats.firstMetAt ? Math.floor((Date.now() - api.stats.firstMetAt) / 86_400_000) + 1 : 1;

  const level = el('div', { class: 'lvcard' }, [
    el('p', { class: 'lvcard__lv', text: `Lv.${info.level}` }),
    el('div', { class: 'meter meter--large', 'aria-hidden': 'true' }, [el('span', { class: 'meter__fill', style: `width:${Math.round(info.progress * 100)}%` })]),
    el('p', {
      class: 'lvcard__next',
      text: info.toNext ? `次のレベルまで、あと${info.toNext}回の会話` : 'いちばん上のレベルまで育ちました',
    }),
    el('p', { class: 'lvcard__stats', text: `出会ってから${days}日目・話しかけた回数 ${api.stats.turns}回` }),
  ]);

  const rows: [string, string][] = [
    ['性格', p.traits.join('、')],
    ['話し方', p.style],
    ['好きな話題', p.likes.join('、') || 'まだ見つけていない'],
    ['あなたとの関係', p.relationship],
    ['あなたの呼び方', p.userName || 'まだ知らない'],
    ['覚えた口ぐせ', p.phrases.length ? p.phrases.map((x) => `「${x}」`).join('') : 'まだない'],
    ['最近の会話', p.summary || 'まだふりかえっていない'],
  ];
  const profile = el(
    'dl',
    { class: 'profile' },
    rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]),
  );

  const entries = (await db.growth.orderBy('createdAt').reverse().limit(60).toArray()).map((g) =>
    el('li', { class: `tl tl--${g.kind}` }, [el('time', { class: 'tl__date', text: formatDateTime(g.createdAt) }), el('p', { class: 'tl__note', text: g.note })]),
  );

  return el('div', { class: 'sheet-content' }, [
    level,
    section(`いまの${p.name}`, profile, el('div', { class: 'actions' }, [button('今すぐふりかえる', () => api.reflectNow(), 'primary')]),
      el('p', { class: 'field__help', text: `ふりかえると、最近の会話をもとに${p.name}の性格や話し方が少し変わります。` })),
    section('成長の記録', entries.length ? el('ol', { class: 'timeline' }, entries) : el('p', { class: 'field__help', text: 'まだ記録がありません。' })),
  ]);
}
