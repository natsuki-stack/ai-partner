/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

// 音声認識（Web Speech API）の本体の型は TypeScript に含まれていないため、ここで定義します。
// イベントの型（SpeechRecognitionEvent など）は TypeScript 標準のものを使います。
interface SRInstance extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechRecognitionEvent) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEvent) => void) | null;
  onend: ((ev: Event) => void) | null;
  onstart: ((ev: Event) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

interface SRConstructor {
  new (): SRInstance;
}

interface Window {
  SpeechRecognition?: SRConstructor;
  webkitSpeechRecognition?: SRConstructor;
}
