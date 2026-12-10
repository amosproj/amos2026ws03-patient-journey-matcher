"""Qwen4-35B-A3B on a document set: one forward pass per question, the probability of each option's single-token code.

  python qwen4_topics.py --gpu-mem 0.6 --runs single:sample.jsonl:qwen4-single.json,... [--model PATH] [--tokenizer PATH]
Needs vLLM with Qwen4 support (a nightly build in December 2026). Document files are read from this folder.
"""

import argparse
import itertools
import json
import math
import string
import time
from pathlib import Path

from classify import (AREA_INSTRUCTIONS, AREA_LABEL, AREA_OPTIONS, AREA_TO_ID, INSTRUCTIONS, LABEL_TO_ID, OPTIONS,
                      SHORT_NONE_OPTIONS, SHORT_OPTIONS, chosen_areas, document_block, step_two_options)

HERE = Path(__file__).resolve().parent
# Codes that read as a medical or common abbreviation could pull the answer towards them.
AVOID = set("AI AD AF AS BP CA CD CF CO CT CV DM ED ER GI HD HF HR ID IV MI MR MS OK OR PD PE PT RA TB UK US UT "
            "HIV ALS COPD IBS IBD OA RA SLE UTI STI ENT".split())


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--gpu-mem", type=float, required=True)
    p.add_argument("--model", default="Qwen/Qwen4-35B-A3B-FP8")
    p.add_argument("--tokenizer")
    p.add_argument("--runs", required=True, help="mode:docs-file-in-data:out-name, comma-separated")
    a = p.parse_args()
    from vllm import LLM, SamplingParams

    llm = LLM(a.model, tokenizer=a.tokenizer or a.model, gpu_memory_utilization=a.gpu_mem,
              max_model_len=8192, enable_prefix_caching=True, logprobs_mode="processed_logprobs",
              max_logprobs=len(SHORT_NONE_OPTIONS), limit_mm_per_prompt={"image": 0, "video": 0}, max_num_seqs=256)
    tok = llm.get_tokenizer()
    pool = [x + y for x, y in itertools.product(string.ascii_uppercase, repeat=2)
            if x + y not in AVOID and len(tok.encode(x + y, add_special_tokens=False)) == 1]

    def prompt(options: dict, instructions: str, d: dict):
        codes = pool[: len(options)]
        listing = "\n".join(f"{c}: {label}" + (f" ({text})" if text else "") for c, (label, text) in zip(codes, options.items()))
        text = tok.apply_chat_template(
            [{"role": "user", "content": f"{instructions}\n\nOptions:\n{listing}\n\nDocument:\n{document_block(d)}\n\n"
                                         "Answer with the option's code only."}],
            tokenize=False, add_generation_prompt=True, enable_thinking=False)
        ids = [tok.encode(c, add_special_tokens=False)[0] for c in codes]
        params = SamplingParams(max_tokens=1, logprobs=len(ids), temperature=0.0, allowed_token_ids=ids)
        return text, params, dict(zip(codes, options))

    def run(items):
        results = llm.generate([t for t, _, _ in items], [s for _, s, _ in items], use_tqdm=False)
        out = []
        for (_, _, code_to_label), r in zip(items, results):
            lp = {x.decoded_token.strip(): x.logprob for x in r.outputs[0].logprobs[0].values()}
            z = max(lp.values())
            w = {code_to_label[c]: math.exp(v - z) for c, v in lp.items() if c in code_to_label}
            total = sum(w.values())
            out.append(({k: v / total for k, v in w.items()}, len(r.prompt_token_ids)))
        return out

    for job in a.runs.split(","):
        mode, docs_name, out_name = job.split(":")
        one_run(mode, HERE / docs_name, out_name, prompt, run)


def one_run(mode, docs_path, out_name, prompt, run):
    docs = [json.loads(line) for line in open(docs_path)]
    first_options = {"single": OPTIONS, "short": SHORT_OPTIONS, "short-none": SHORT_NONE_OPTIONS, "twostep": AREA_OPTIONS}[mode]
    first_instructions = AREA_INSTRUCTIONS if mode == "twostep" else INSTRUCTIONS
    run([prompt(first_options, first_instructions, d) for d in docs[:10]])
    start = time.perf_counter()
    first = run([prompt(first_options, first_instructions, d) for d in docs])
    rows = []
    if mode == "twostep":
        areas = [{AREA_TO_ID[k]: v for k, v in p1.items()} for p1, _ in first]
        chosen = [chosen_areas(ap) for ap in areas]
        options = [step_two_options(c) for c in chosen]
        todo = [i for i, o in enumerate(options) if len(o) > 1]
        second = dict(zip(todo, run([prompt(options[i], INSTRUCTIONS, docs[i]) for i in todo])))
        for i, d in enumerate(docs):
            p2, n2 = second.get(i, ({next(iter(options[i])): 1.0}, 0))
            rows.append({"id": d["id"], "areas": areas[i], "chosen": chosen[i],
                         "probabilities": {LABEL_TO_ID[k]: v for k, v in p2.items()}, "input_tokens": first[i][1] + n2})
    else:
        for d, (p1, n1) in zip(docs, first):
            rows.append({"id": d["id"], "probabilities": {LABEL_TO_ID[k]: v for k, v in p1.items()}, "input_tokens": n1})
    seconds = time.perf_counter() - start
    out = {"backend": "vllm", "model": "Qwen/Qwen4-35B-A3B-FP8", "mode": mode, "docs": docs_path.name,
           "documents": len(rows), "seconds": seconds, "docs_per_s": len(rows) / seconds,
           "input_tokens": sum(r["input_tokens"] for r in rows), "errors": [], "rows": rows}
    (HERE / "runs").mkdir(exist_ok=True)
    (HERE / "runs" / out_name).write_text(json.dumps(out, indent=1))
    print("QWEN4_DONE", out_name, json.dumps({k: v for k, v in out.items() if k != "rows"}), flush=True)


if __name__ == "__main__":
    main()
