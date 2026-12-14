"""追加学習用のデータを作る。

アプリの「学習用データを書き出す」で保存したファイルと、見本の会話を合わせて、
学習に使う train.jsonl を作ります。中身を目で確かめられるよう、preview.txt も作ります。

使い方:
    python prepare_data.py --export ai-partner-training-XXXX.json [--export 別のファイル.json] [--only-good]
"""

from __future__ import annotations

import argparse
import json
import random
import re
from pathlib import Path

HERE = Path(__file__).parent

# アプリの初期設定のハルと同じ説明文（書き出しファイルがあれば、そちらの説明文を使う）
DEFAULT_SYSTEM = """あなたは「ハル」。ユーザーのスマホの中で暮らすAIで、会話を重ねて少しずつ成長している。
話し方: 一人称は「わたし」。親しみのあるタメ口で話す。返事は短めにして、質問を返して話を広げる。
性格: 明るい、素直、好奇心旺盛。
守ること:
- 返事は1〜3文の短い話し言葉にする。声で読み上げるので、箇条書き・記号・絵文字は使わない。
- 覚えていないことや知らないことは、正直にわからないと言う。作り話はしない。"""

# 学習したモデルは Hugging Face で公開されるため、個人情報らしいものを含む会話は使わない
PERSONAL_PATTERNS = [
    re.compile(r"0\d{1,4}-?\d{1,4}-?\d{3,4}"),  # 電話番号
    re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+"),  # メールアドレス
    re.compile(r"〒?\d{3}-\d{4}"),  # 郵便番号
    re.compile(r"(都|道|府|県).{1,6}(市|区|町|村).{0,10}\d+-\d+"),  # 住所らしいもの
    re.compile(r"(パスワード|暗証番号|口座番号|カード番号)"),
]


def looks_personal(text: str) -> bool:
    return any(p.search(text) for p in PERSONAL_PATTERNS)


def merge_roles(conv: list[dict]) -> list[dict]:
    """同じ人の発言が続いたら1つにまとめる（Gemma は交互でないと学習できないため）。"""
    out: list[dict] = []
    for m in conv:
        if out and out[-1]["role"] == m["role"]:
            out[-1] = {"role": m["role"], "content": out[-1]["content"] + "\n" + m["content"]}
        else:
            out.append({"role": m["role"], "content": m["content"]})
    return out


def load_samples(path: Path) -> list[list[dict]]:
    convs = []
    with path.open(encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                convs.append(json.loads(line)["messages"])
    return convs


def load_export(path: Path) -> tuple[str | None, list[dict]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("app") != "ai-partner" or data.get("kind") != "training":
        raise SystemExit(f"{path.name} はアプリの「学習用データを書き出す」で作ったファイルではないようです。")
    return data.get("system"), data.get("items", [])


def main() -> None:
    ap = argparse.ArgumentParser(description="追加学習用のデータを作る")
    ap.add_argument("--export", action="append", default=[], help="アプリで書き出した学習用データ（何個でも指定可）")
    ap.add_argument("--samples", default=str(HERE / "data" / "sample_conversations.jsonl"), help="見本の会話")
    ap.add_argument("--no-samples", action="store_true", help="見本の会話を使わない")
    ap.add_argument("--only-good", action="store_true", help="「いい返事」か「直した返事」だけを使う")
    ap.add_argument("--out", default=str(HERE / "data" / "train.jsonl"))
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    system = None
    items: list[dict] = []
    for p in args.export:
        s, its = load_export(Path(p))
        system = system or s
        items.extend(its)
    system = system or DEFAULT_SYSTEM

    examples: list[list[dict]] = []
    stats = {"見本": 0, "会話": 0, "直した返事（2倍）": 0, "イマイチで除外": 0, "評価なしで除外": 0, "個人情報らしく除外": 0}

    if not args.no_samples:
        for conv in load_samples(Path(args.samples)):
            examples.append([{"role": "system", "content": system}, *conv])
            stats["見本"] += 1

    for it in items:
        rating = it.get("rating", 0)
        corrected = bool(it.get("corrected"))
        if rating < 0 and not corrected:
            stats["イマイチで除外"] += 1
            continue
        if args.only_good and rating <= 0 and not corrected:
            stats["評価なしで除外"] += 1
            continue
        context = list(it.get("context", []))
        # 説明文のすぐ後はユーザーの発言から始まるようにする
        while context and context[0]["role"] != "user":
            context.pop(0)
        conv = merge_roles(
            [*context, {"role": "user", "content": it["user"]}, {"role": "assistant", "content": it["assistant"]}]
        )
        if any(looks_personal(m["content"]) for m in conv):
            stats["個人情報らしく除外"] += 1
            continue
        ex = [{"role": "system", "content": system}, *conv]
        examples.append(ex)
        stats["会話"] += 1
        if corrected:  # 直した返事は大事なお手本なので、2回学ぶ
            examples.append(ex)
            stats["直した返事（2倍）"] += 1

    # 同じものを除く（直した返事の2倍分は残す）
    seen: dict[str, int] = {}
    unique = []
    for ex in examples:
        key = json.dumps(ex, ensure_ascii=False)
        seen[key] = seen.get(key, 0) + 1
        if seen[key] <= 2:
            unique.append(ex)

    random.Random(args.seed).shuffle(unique)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8") as f:
        for ex in unique:
            f.write(json.dumps({"messages": ex}, ensure_ascii=False) + "\n")

    preview = out.with_name("preview.txt")
    with preview.open("w", encoding="utf-8") as f:
        for i, ex in enumerate(unique, 1):
            f.write(f"=== {i} ===\n")
            for m in ex[1:]:
                who = "あなた" if m["role"] == "user" else "AI"
                f.write(f"{who}: {m['content']}\n")
            f.write("\n")

    print(f"学習データを作りました: {out}（{len(unique)}件）")
    for k, v in stats.items():
        print(f"  {k}: {v}")
    print(f"中身の確認用: {preview}")
    if len(unique) < 30:
        print("※ 件数が少ないと効果が出にくいです。会話を増やしてから、もう一度書き出すのがおすすめです。")


if __name__ == "__main__":
    main()
