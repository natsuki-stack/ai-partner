import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// GitHub Pages では「/リポジトリ名/」の下に公開されるため、
// デプロイ用のワークフローが BASE_PATH を渡します。ふだんは「/」です。
const base = process.env.BASE_PATH || '/';

export default defineConfig({
  base,
  server: {
    host: true,
    // Cloudflare のお試しトンネルで iPhone から開くときに必要
    allowedHosts: ['.trycloudflare.com'],
  },
  preview: {
    host: true,
    allowedHosts: ['.trycloudflare.com'],
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    // WebLLM 本体が大きいため、警告の基準を上げておく
    chunkSizeWarningLimit: 8000,
  },
  plugins: [
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'AIパートナー',
        short_name: 'AIパートナー',
        description: 'スマホの中で育つ、声でも文字でも話せるAI',
        lang: 'ja',
        start_url: '.',
        scope: '.',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#E4EEF0',
        theme_color: '#1B3A5C',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,wasm}'],
        // WebLLM のスクリプトが大きいので、キャッシュ上限を広げる
        maximumFileSizeToCacheInBytes: 40 * 1024 * 1024,
        navigateFallback: 'index.html',
      },
    }),
  ],
});
