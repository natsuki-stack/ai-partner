"""追加学習（ファインチューニング）。GPU のある環境（Google Colab など）で動かします。

LoRA という方法で、元のモデルに「ハルらしさ」を少しだけ上書きします。
学習が終わったら、元のモデルと合体させた版（merged）を保存します。

使い方:
    python train_unsloth.py --base gemma-2-2b-jpn-it-q4f16_1-MLC --data data/train.jsonl
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

from presets import DEFAULT_BASE, FOLD_SEPARATOR, PRESETS

HERE = Path(__file__).parent


def fold_system(messages: list[dict]) -> list[dict]:
    """説明文（system）を受け付けないモデル向けに、最初のユーザー発言の前へ説明文を付ける（アプリと同じ形）。"""
    if not messages or messages[0]["role"] != "system":
        return messages
    system = messages[0]["content"]
    rest = [dict(m) for m in messages[1:]]
    if rest and rest[0]["role"] == "user":
        rest[0]["content"] = system + FOLD_SEPARATOR + rest[0]["content"]
    return rest


def detect_parts(tokenizer) -> tuple[str, str]:
    """返事の部分だけを学習するため、ユーザーと返事の区切りの文字列を調べる。"""
    sample = [{"role": "user", "content": "こんにちは"}, {"role": "assistant", "content": "やあ"}]
    text = tokenizer.apply_chat_template(sample, tokenize=False)
    for inst, resp in [
        ("<|im_start|>user\n", "<|im_start|>assistant\n"),
        ("<start_of_turn>user\n", "<start_of_turn>model\n"),
    ]:
        if inst in text and resp in text:
            return inst, resp
    raise SystemExit(f"このモデルの会話の形式に対応していません:\n{text}")


def main() -> None:
    ap = argparse.ArgumentParser(description="ハルの追加学習")
    ap.add_argument("--base", default=DEFAULT_BASE, choices=sorted(PRESETS), help="アプリで使っている頭脳")
    ap.add_argument("--data", default=str(HERE / "data" / "train.jsonl"))
    ap.add_argument("--out", default=str(HERE / "outputs"))
    ap.add_argument("--epochs", type=float, default=3)
    ap.add_argument("--lr", type=float, default=2e-4)
    ap.add_argument("--rank", type=int, default=16, help="LoRA の大きさ。大きいほど強く変わる")
    ap.add_argument("--max-len", type=int, default=2048)
    ap.add_argument("--batch", type=int, default=2)
    ap.add_argument("--grad-accum", type=int, default=4)
    args = ap.parse_args()

    preset = PRESETS[args.base]
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    token = os.environ.get("HF_TOKEN")
    is_qwen3 = "qwen3" in preset["hf"].lower()
    template_kwargs = {"enable_thinking": False} if is_qwen3 else {}

    # unsloth は transformers / trl より先に読み込む必要がある
    from unsloth import FastLanguageModel  # noqa: I001
    import torch
    from datasets import load_dataset
    from trl import SFTConfig, SFTTrainer
    from unsloth.chat_templates import train_on_responses_only

    if not torch.cuda.is_available():
        raise SystemExit("GPU が見つかりません。Colab なら「ランタイム」→「ランタイムのタイプを変更」で GPU を選んでください。")

    print(f"土台のモデル: {preset['hf']}")
    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=preset["hf"],
        max_seq_length=args.max_len,
        load_in_4bit=True,
        token=token,
    )
    model = FastLanguageModel.get_peft_model(
        model,
        r=args.rank,
        lora_alpha=args.rank,
        lora_dropout=0,
        bias="none",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        use_gradient_checkpointing="unsloth",
        random_state=3407,
    )

    raw = load_dataset("json", data_files=args.data, split="train")
    system_for_test = raw[0]["messages"][0]["content"] if raw[0]["messages"][0]["role"] == "system" else ""
    bos = tokenizer.bos_token or ""

    def to_text(example: dict) -> dict:
        msgs = fold_system(example["messages"]) if preset["fold_system"] else example["messages"]
        text = tokenizer.apply_chat_template(msgs, tokenize=False, **template_kwargs)
        # 学習時に先頭の記号（BOS）が二重に付かないよう、文字列からは外しておく
        if bos and text.startswith(bos):
            text = text[len(bos):]
        return {"text": text}

    dataset = raw.map(to_text, remove_columns=raw.column_names)
    print(f"学習データ: {len(dataset)}件")
    print("---- 1件目の中身 ----")
    print(dataset[0]["text"][:600])
    print("--------------------")

    config = SFTConfig(
        dataset_text_field="text",
        per_device_train_batch_size=args.batch,
        gradient_accumulation_steps=args.grad_accum,
        num_train_epochs=args.epochs,
        learning_rate=args.lr,
        warmup_steps=5,
        logging_steps=5,
        optim="adamw_8bit",
        weight_decay=0.01,
        lr_scheduler_type="linear",
        seed=3407,
        output_dir=str(out / "checkpoints"),
        save_strategy="no",
        report_to="none",
    )
    try:
        trainer = SFTTrainer(model=model, processing_class=tokenizer, train_dataset=dataset, args=config)
    except TypeError:
        trainer = SFTTrainer(model=model, tokenizer=tokenizer, train_dataset=dataset, args=config)

    inst, resp = detect_parts(tokenizer)
    trainer = train_on_responses_only(trainer, instruction_part=inst, response_part=resp)
    trainer.train()

    # 学習の結果を少しだけ試す
    FastLanguageModel.for_inference(model)
    print("\n---- 学習後のお試し ----")
    for q in ["こんばんは", "おすすめの曲ある？", "最近ちょっと疲れてて"]:
        msgs = [{"role": "system", "content": system_for_test}, {"role": "user", "content": q}]
        if preset["fold_system"]:
            msgs = fold_system(msgs)
        prompt = tokenizer.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True, **template_kwargs)
        inputs = tokenizer(prompt, return_tensors="pt", add_special_tokens=False).to("cuda")
        output = model.generate(**inputs, max_new_tokens=80, do_sample=True, temperature=0.7, top_p=0.9)
        answer = tokenizer.decode(output[0][inputs["input_ids"].shape[1]:], skip_special_tokens=True)
        print(f"あなた: {q}\nAI: {answer.strip()}\n")

    print("保存しています（数分かかります）…")
    model.save_pretrained(str(out / "lora"))
    tokenizer.save_pretrained(str(out / "lora"))
    model.save_pretrained_merged(str(out / "merged"), tokenizer, save_method="merged_16bit")
    (out / "base.json").write_text(json.dumps({"base": args.base}, ensure_ascii=False), encoding="utf-8")
    print(f"完了しました。合体させたモデル: {out / 'merged'}")
    print("次は convert_to_mlc.py で、スマホ用に変換します。")


if __name__ == "__main__":
    main()
