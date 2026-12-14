// 不具合の調査用の記録。聞き取り・読み上げ・タップの順番を、時刻付きで残します。
// 「設定」→「不具合の調査」からコピーできます（端末の外には送りません）。

const lines: string[] = [];
const started = Date.now();

export function dlog(...parts: unknown[]): void {
  const sec = ((Date.now() - started) / 1000).toFixed(2).padStart(7, ' ');
  const text = parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ');
  lines.push(`${sec}s ${text}`);
  if (lines.length > 400) lines.shift();
}

export function diagText(): string {
  return [`UA: ${navigator.userAgent}`, `standalone: ${matchMedia('(display-mode: standalone)').matches}`, ...lines].join('\n');
}
