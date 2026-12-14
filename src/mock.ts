// 「画面だけ試す」ためのデモ用の頭脳。
// 本物のAIは使わず、決まった返事を返します（GPUがない環境での画面確認・テスト用）。

import type { ChatMsg, Engine, GenOptions, JsonTask } from './brain';
import { sleep } from './text';

function lastUserText(messages: ChatMsg[]): string {
  const last = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const parts = last.split('\n\n---\n\n');
  return parts[parts.length - 1];
}

const FALLBACKS = [
  'へえ、そうなんだ！もっと聞かせて？',
  'なるほどね。それで、どうなったの？',
  'いいね！わたしもちょっと気になってきた。',
  'そっか。今日はどんな一日だった？',
];

export class MockEngine implements Engine {
  private stopped = false;
  private turn = 0;

  async stream(messages: ChatMsg[], _opts: GenOptions, onText: (full: string) => void): Promise<string> {
    this.stopped = false;
    const reply = this.replyFor(messages);
    let out = '';
    for (const ch of reply) {
      if (this.stopped) break;
      out += ch;
      onText(out);
      await sleep(16);
    }
    return out;
  }

  private replyFor(messages: ChatMsg[]): string {
    const text = lastUserText(messages);
    const sys = messages.map((m) => m.content).join('\n');
    if (text.includes('アプリを開いた')) return 'はじめまして、わたしはハル！これからよろしくね。あなたのこと、なんて呼べばいい？';
    if (/覚えた。|を覚えた/.test(sys)) return 'うん、ちゃんと覚えたよ！';
    if (/忘れた（記憶から消した）/.test(sys)) return 'わかった、忘れたよ。';
    if (text.includes('こんばんは')) return 'こんばんは！何か用？';
    if (text.includes('おはよう')) return 'おはよう！よく眠れた？';
    if (text.includes('曲')) return 'おすすめの曲か～。どんなジャンルのものが良い？';
    if (/呼んで|名前/.test(text)) return 'わかった、これからはそう呼ぶね！';
    return FALLBACKS[this.turn++ % FALLBACKS.length];
  }

  async json(task: JsonTask, messages: ChatMsg[]): Promise<unknown | null> {
    await sleep(250);
    const prompt = messages[messages.length - 1]?.content ?? '';
    if (task === 'extract') {
      const userLine = /ユーザー: (.*)/.exec(prompt)?.[1] ?? '';
      const memories: { kind: string; content: string }[] = [];
      const like = /(.+?)が(好き|大好き)/.exec(userLine);
      if (like) memories.push({ kind: 'like', content: `ユーザーは${like[1].replace(/^.*[、。]/, '')}が好き` });
      const name = /(.+?)って呼んで/.exec(userLine);
      return { memories, user_name: name ? name[1].replace(/^.*[、。]/, '') : '' };
    }
    return {
      traits: ['明るい', '素直', '聞き上手'],
      style: '親しみのあるタメ口で話す。返事は短めにして、質問を返して話を広げる',
      likes: ['音楽'],
      relationship: '少し打ち解けてきた',
      phrases: [],
      summary: 'いろいろな話をして、少し仲良くなった。',
      note: '聞き上手になってきた',
    };
  }

  interrupt(): void {
    this.stopped = true;
  }

  async unload(): Promise<void> {}
}
