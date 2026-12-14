"""学習したモデルを、スマホのブラウザ（WebLLM）で動く形に変換して、Hugging Face に置く。

変換は GPU がなくてもできます。設定ファイルと文字の辞書は、アプリが使っている
変換済みモデル（mlc-ai/...）から借りるので、アプリの実行ファイルをそのまま使い回せます。

使い方:
    python convert_to_mlc.py --repo あなたのHFユーザー名/haru-v1-q4f16_1-MLC
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

from presets import PRESETS

HERE = Path(__file__).parent

# 借りるファイル（設定と文字の辞書）
BORROW_PATTERNS = [
    "mlc-chat-config.json",
    "tokenizer*",
    "vocab*",
    "merges.txt",
    "added_tokens.json",
    "special_tokens_map.json",
    "*.tiktoken",
]


def run(cmd: list[str]) -> None:
    print("$", " ".join(cmd))
    subprocess.run(cmd, check=True)


def main() -> None:
    ap = argparse.ArgumentParser(description="スマホ用に変換して Hugging Face に置く")
    ap.add_argument("--merged", default=str(HERE / "outputs" / "merged"), help="train_unsloth.py が作ったモデル")
    ap.add_argument("--base", default=None, choices=sorted(PRESETS), help="省略すると学習時の設定を使う")
    ap.add_argument("--out", default=str(HERE / "outputs" / "mlc"))
    ap.add_argument("--repo", default=None, help="置き場所（例: yourname/haru-v1-q4f16_1-MLC）。省略すると変換だけ")
    args = ap.parse_args()

    base = args.base
    if base is None:
        info = Path(args.merged).parent / "base.json"
        if not info.exists():
            raise SystemExit("--base を指定してください（例: --base gemma-2-2b-jpn-it-q4f16_1-MLC）")
        base = json.loads(info.read_text(encoding="utf-8"))["base"]
    preset = PRESETS[base]

    if shutil.which("mlc_llm") is None:
        raise SystemExit(
            "mlc_llm が見つかりません。次のコマンドで入れてください:\n"
            "  python -m pip install --pre -U -f https://mlc.ai/wheels mlc-llm-nightly-cpu mlc-ai-nightly-cpu"
        )

    out = Path(args.out)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    # 1. 重みを小さくして、ブラウザで読める形に変換
    run(["mlc_llm", "convert_weight", args.merged, "--quantization", preset["quant"], "-o", str(out)])

    # 古い版の変換ツールは目次ファイルの名前が違うので、今の WebLLM が読む名前にそろえる
    old, new = out / "ndarray-cache.json", out / "tensor-cache.json"
    if old.exists() and not new.exists():
        shutil.copy(old, new)
    if not new.exists():
        raise SystemExit("変換結果に tensor-cache.json がありません。mlc_llm を最新版にしてから、もう一度試してください。")

    # 2. 設定ファイルと文字の辞書を、アプリが使っている変換済みモデルから借りる
    from huggingface_hub import snapshot_download

    borrowed = Path(snapshot_download(preset["mlc"], allow_patterns=BORROW_PATTERNS))
    for f in borrowed.iterdir():
        if f.is_file():
            shutil.copy(f, out / f.name)
    print(f"設定ファイルを {preset['mlc']} から借りました")

    size_gb = sum(f.stat().st_size for f in out.iterdir() if f.is_file()) / 1024**3
    print(f"変換できました: {out}（約{size_gb:.2f}GB）")

    if not args.repo:
        print("--repo を付けると、Hugging Face に置くところまで行います。")
        return

    # 3. Hugging Face に置く（アプリから読めるように、公開の置き場所にする）
    from huggingface_hub import HfApi

    api = HfApi()
    api.create_repo(args.repo, exist_ok=True, private=False)
    api.upload_folder(folder_path=str(out), repo_id=args.repo, commit_message="ハルの頭脳を更新")
    url = f"https://huggingface.co/{args.repo}"
    print("\nアップロードできました。アプリの「設定」→「頭脳」→「自分で鍛えた頭脳を使う」に、次のとおり入力してください。")
    print(f"  Hugging Face のURL : {url}")
    print(f"  頭脳の名前         : {args.repo.split('/')[-1]}")
    print(f"  土台にした頭脳     : {preset['label']}")


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as e:
        sys.exit(f"変換に失敗しました（{e}）。上に表示されたエラーを確かめてください。")
