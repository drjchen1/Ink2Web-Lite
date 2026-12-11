# Training-set tools (3.6)

Tools for teaching a small local model (for example `qwen3.5:2b-mlx`) to read *your* handwriting better, and for measuring whether it worked.

```
local 2B model ──draft──▶ GenAI Studio teacher ──correction──▶ you check in the app ──▶ data set
   (npm run convert)        (trainset teach)                     (save *.final)         (trainset collect)
```

Each page in the data set keeps three versions:

| Version | Where it comes from | Used for |
|---|---|---|
| **student** | the local model's conversion | measuring the starting point; "rejected" side of preference pairs |
| **teacher** | GenAI Studio's correction, made while looking at the page | the training answer when you haven't checked the page |
| **final** | the teacher version after you checked it | the best training answer ("verified") |

The data set lives in `./trainset/` (git-ignored). Use your own notes only: no student work.

## 1. Convert with the student model

```bash
npm run convert -- notes/lecture07.pdf --model qwen3.5:2b-mlx --8gb --json-only --no-split
```

`--no-split` keeps each page as one model call, which matches how the training examples are built (one page image → one transcription).

## 2. Let the teacher correct it

```bash
npm run trainset -- teach notes/lecture07.ink2web.json --model <GenAI Studio vision model> --student-model qwen3.5:2b-mlx
```

This writes `lecture07.teacher.ink2web.json` and prints how many words the teacher changed on each page. It saves after every page; run it again to resume (`--force` redoes pages). `--pages 1,3-5` limits it to some pages.

## 3. Check the teacher's version (recommended)

Open `lecture07.teacher.ink2web.json` in Ink2Web Lite, fix anything the teacher missed, and **Save project** as `lecture07.final.ink2web.json` in the same folder. Checking is much faster than transcribing: you are mostly approving.

You don't have to check every lecture. Unchecked pages go in as "teacher" records; you can train on verified pages only with `--verified-only`.

## 4. Collect

```bash
npm run trainset -- collect notes/lecture07.ink2web.json
```

The teacher and final files are picked up automatically. Pages are identified by their image, so collecting again later (for example after checking more pages) updates them instead of adding duplicates. A checked page is never replaced by an unchecked one.

## 5. Freeze a test set — once

Pick 10–15 representative pages (different topics, a few figures, one or two messy ones), put them in one PDF, convert them, teach and **check** them, collect them, then:

```bash
npm run trainset -- freeze-test --from notes/testpages.ink2web.json
```

(or `--count 12` to choose at random, checked pages first). Test pages are kept out of training automatically. The command refuses to change an existing test set without `--force`, because changing it makes old scores incomparable.

## 6. Score models on the test set

Convert the test PDF with any model or setting, then score it:

```bash
npm run convert -- notes/testpages.pdf --model qwen3.5:2b-mlx --json-only --no-split --out runs/2b-base
npm run trainset -- score runs/2b-base/testpages.ink2web.json --name "2B untuned"
npm run trainset -- stats
```

`score` reports **corrections per page** (word-level edits needed to reach the checked version), corrections per 100 words, and the character error rate, and keeps a history in `trainset/scores.jsonl`. `stats` prints the history as a table, so the ladder (2B untuned → 2B tuned → 4B → teacher) builds up as you go.

## 7. Export for fine-tuning

```bash
npm run trainset -- export-mlx --detail 1024 --pairs
```

Writes `trainset/mlx/train.jsonl`, `valid.jsonl`, `test.jsonl` (and `pairs.jsonl` with `--pairs`). Each example uses the same system prompt, user prompt, and image preparation (resize + contrast) as the app, with the target as the assistant's answer, in the Qwen chat format that `mlx-vlm` documents for LoRA training. Images are written at 1024 px long side by default; smaller images use less memory when training on an 8 GB Mac.

### Training (not yet tested end to end)

The training step happens outside Ink2Web, with Apple's MLX via `mlx-vlm`. Points to confirm against the version you install:

- Training needs the model's MLX/Hugging Face weights (e.g. an `mlx-community` 4-bit build of the same Qwen 2B), not the Ollama tag itself.
- Check that `mlx-vlm`'s LoRA script loads a folder of JSONL files with an `images` column of file paths; if not, load the JSONL with the `datasets` library and pass that.
- Start with a tiny run (20 examples, a few steps, batch size 1) to confirm it fits in memory.
- To use the tuned model in Ink2Web, it must be served where the app can reach it (fused and imported into Ollama, or another local server). Confirm which route works for this model family before a long training run.

## Notes

- **Training target format.** The target is the page as the model would have written it: numbered figure markers become `[[FIGURE: alt text]]` again and app-only layout lines (`[[columns]]` etc.) are removed. It is otherwise the cleaned page text, which can differ slightly from a raw model answer; the app's clean-up is designed to accept both.
- **Teacher mistakes.** A teacher-only record can contain the teacher's errors. `stats` shows how many corrections the teacher needed on the pages you checked; if that number is high, prefer `--verified-only`.
- **Page images must match exactly** for `score` and `collect` to recognize a page. Rotating a page in the app changes its image; re-convert the original PDF instead.
