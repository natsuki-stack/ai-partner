"""アプリで選べる頭脳と、追加学習に使う元のモデルの対応表。

- label: アプリの設定画面での表示名
- hf:    追加学習の土台にする Hugging Face のモデル
- mlc:   スマホ用に変換済みのモデル（設定ファイルと文字の辞書をここから借りる）
- quant: スマホ用に小さくするときの形式（アプリの実行ファイルと同じにする必要がある）
- fold_system: システムの説明文を受け付けないモデル（Gemma）は True
"""

PRESETS = {
    "gemma-2-2b-jpn-it-q4f16_1-MLC": {
        "label": "Gemma 2 2B 日本語版",
        "hf": "google/gemma-2-2b-jpn-it",
        "mlc": "mlc-ai/gemma-2-2b-jpn-it-q4f16_1-MLC",
        "quant": "q4f16_1",
        "fold_system": True,
    },
    "Qwen3-1.7B-q4f16_1-MLC": {
        "label": "Qwen3 1.7B",
        "hf": "Qwen/Qwen3-1.7B",
        "mlc": "mlc-ai/Qwen3-1.7B-q4f16_1-MLC",
        "quant": "q4f16_1",
        "fold_system": False,
    },
    "LFM2.5-1.2B-Instruct-q4f16_1-MLC": {
        "label": "LFM2.5 1.2B",
        "hf": "LiquidAI/LFM2.5-1.2B-Instruct",
        "mlc": "mlc-ai/LFM2.5-1.2B-Instruct-q4f16_1-MLC",
        "quant": "q4f16_1",
        "fold_system": False,
    },
    "gemma3-1b-it-q4f16_1-MLC": {
        "label": "Gemma 3 1B",
        "hf": "google/gemma-3-1b-it",
        "mlc": "mlc-ai/gemma3-1b-it-q4f16_1-MLC",
        "quant": "q4f16_1",
        "fold_system": True,
    },
}

DEFAULT_BASE = "gemma-2-2b-jpn-it-q4f16_1-MLC"

# アプリが Gemma に説明文を渡すときの区切り（src/brain.ts の assembleMessages と同じ）
FOLD_SEPARATOR = "\n\n---\n\n"
