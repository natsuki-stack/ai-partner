// AIの頭脳（WebLLM）を、画面とは別のスレッドで動かすためのファイル。
// 重い計算をこちらに逃がすことで、考えている間も画面が固まらないようにします。
import { WebWorkerMLCEngineHandler } from '@mlc-ai/web-llm';

const handler = new WebWorkerMLCEngineHandler();
self.onmessage = (msg: MessageEvent) => {
  handler.onmessage(msg);
};
