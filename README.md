# Ink2Web Lite

**Ink2Web Lite** turns handwritten math notes (scanned PDFs, tablet exports, or phone photos) into clean, WCAG-accessible HTML with MathJax equations, structured handwriting marks, cropped or mathematically redrawn SVG figures, and computed alt text.

By default, everything runs **locally on your own computer** using a vision model in [Ollama](https://ollama.com):

- **Private by default** — notes never leave your machine when running with Ollama.
- **No cloud lock-in or required keys** — works offline after initial model download.
- **Runs on everyday hardware** — works with any Ollama vision model and works best with `qwen3.5:4b-mlx` (Apple Silicon), `qwen3-vl:4b-instruct` (Windows/Linux/Intel Mac), or `glm-ocr` (fast option for simpler documents), with optional support for larger local models or **[Purdue GenAI Studio](#purdue-genai-studio-optional)**.
- **Human-in-the-loop editing** — Ink2Web Lite prepares a faithful first draft; you inspect beside the original, click any paragraph, equation, or figure to refine it, and export when ready.

Version **3.7.0** · User guide: **[HELP.md](HELP.md)** · Redraw engine reference: **[docs/REDRAW.md](docs/REDRAW.md)** · Training-set tools: **[docs/TRAINSET.md](docs/TRAINSET.md)**

---

## Key Capabilities

- **Transcription that respects your notes:** Converts prose, headings, lists, aligned display equations, `cases`, matrices, boxed results (`\boxed{...}`), skipped-step dots (`⋮`), underlines, and accessible ink-colored annotations (`[[red: ...]]`).
- **Arrow & brace notes without breaking MathJax:** Model-extracted `[[note: term | words]]` annotations become clean *"where…"* callouts (inline sentences in Classic look, or `.notebox` lists in Page Cards).
- **Layout-aware PDF/image ingestion:** Ink analysis splits two-column handouts and dense pages into readable bands for small models, detects standalone and inline drawings automatically, and groups side-by-side or stacked figures cleanly.
- **Clean-Slate Mathematical Redraw (v2):** Figures backed by an equation or schematic can be automatically or manually redrawn as crisp inline SVGs using a compact **Line-DSL** with a native LaTeX expression compiler, nearby **Equation Menu (`@eq1`)** grounding, pre-model sketch CV, bidirectional Chamfer ink verification, pure-SVG math typesetting, transparent **Overlay sketch** alignment checking, and computed accessibility descriptions — while **always preserving the original cropped sketch** (`Image` / `Redrawn` / `Both`).
- **Guided Touch-Up & Review Mode:** Cross-page **Review Queue bar** jumps straight to `[illegible]` spots, LaTeX warnings, or flagged figures; synced **Scan Spotlight** and **2.5× Loupe** match blocks to handwriting; **Page-Wide Undo/Redo** (`⌘/Ctrl+Z`), a **Symbols** quick-palette, and **Split / Merge** controls let you polish notes rapidly—even with Ollama closed (**Review mode (offline)**).
- **Headless Batch CLI (`npm run convert`):** Convert PDFs and images in Terminal with ~150 MB overhead (freeing 1.5–3 GB of browser/GPU RAM on 8 GB machines), auto-unload Ollama (`keep_alive: 0`), write `.ink2web.json` for fast UI touch-up, and optionally pre-render `--offline` MathJax HTML.
- **Resilient local persistence:** Browser autosave (IndexedDB) with multi-tab conflict protection, **Recent sessions** history on the welcome screen, and portable `.ink2web.json` project files.
- **Phone-photo & sideways scan cleanup (zero AI cost):** **↻ Rotate** fixes sideways photos in one click (transforming figure boxes alongside the image); local illumination normalization flattens uneven shadows while preserving colored ink hues, and ink segmentation strips horizontal notebook rules without breaking vertical strokes crossing them.
- **Accessible multi-format export:** Single-file **HTML** output (**Page cards** or **Classic** look, with optional **Work offline** MathJax SVG + assistive MathML embedding), one-click **Copy for Canvas / LMS** inline-styled HTML snippets, Overleaf-ready **LaTeX (`.tex`)**, and clean portable **Markdown (`.md`)** — in both the Web UI and `--tex` / `--md` / `--lms` CLI flags.

---

## Quick Start

### Requirements

| Tool | Version | Purpose |
|---|---|---|
| [Node.js](https://nodejs.org) | 22.6+ (the CLI, training-set tools, and tests run TypeScript directly with `--experimental-strip-types`) | Runs the dev server, proxy, build, and tests |
| [Ollama](https://ollama.com/download) | Current release | Runs local vision models |
| Vision model | See [Recommended Models](#recommended-models) | Reads handwritten pages and figures |

### 1. Install Ollama & Pull a Vision Model

- **macOS (Apple Silicon):** Install Ollama (plus Node.js 22.6+ if building from source), launch Ollama once, then pull `qwen3.5:4b-mlx` (or `glm-ocr` for simpler documents):
  ```bash
  ollama pull qwen3.5:4b-mlx
  # fast option for simpler documents:
  ollama pull glm-ocr
  ```
- **Windows / Linux / Intel Mac:** Install Ollama (on Linux: `curl -fsSL https://ollama.com/install.sh | sh`), then pull `qwen3-vl:4b-instruct` (or `glm-ocr` for simpler documents):
  ```bash
  ollama pull qwen3-vl:4b-instruct
  # fast option for simpler documents:
  ollama pull glm-ocr
  ```

### 2. Download/clone and Run Ink2Web Lite

```bash
git clone https://github.com/drjchen1/Ink2Web-Lite
cd Ink2Web-Lite
npm install
npm run dev
```

Open **http://localhost:5173** in Chrome, Edge, Firefox, or Safari. Drop a PDF or page images anywhere in the window, pick your model in the top bar, and click **Convert this page** or **Convert all**.

#### Zero-dependency Python 3 launcher (`start.sh`)

If `dist/` is already built (or built automatically via `--build`), you can serve Ink2Web Lite and proxy Ollama / GenAI Studio without running Vite or keeping Node open:

```bash
./start.sh              # starts serve.py on http://127.0.0.1:5173 and opens the browser
./start.sh --build      # rebuilds dist/ with npm run build first
NO_OPEN=1 ./start.sh    # starts the server without launching a browser tab
```

#### Compiled preview or macOS desktop app

For a compiled Node preview on `http://localhost:4173`, or to bundle the native macOS `.app` / `.dmg` with Tauri:

```bash
npm run build
npm run preview
# macOS desktop app (.app and .dmg in src-tauri/target/release/bundle/):
npm run tauri:dmg
```

> **Note:** Browsers isolate IndexedDB autosave by origin/port (`5173` vs `4173`). Use **Save** / **Open** (`.ink2web.json`) to move work between dev, preview, or another computer.

To connect to Ollama on another host:

```bash
OLLAMA_HOST=http://192.168.1.20:11434 npm run dev
```

### 3. Optional: Headless Batch CLI (Great for 8 GB Macs / Overnight Runs)

Keep your browser closed while Ollama runs, convert one or many PDFs/images from Terminal into portable `.ink2web.json` + `.html`, and open the `.ink2web.json` project in the Web UI later in zero-Ollama **Review mode**:

```bash
# Convert with the 8 GB preset (num_ctx = 4096, crop-only by default for fast conversion) and auto-unload Ollama:
npm run convert -- notes/lecture05.pdf --8gb

# Opt into mathematical SVG redraw during CLI conversion (`--redraw`):
npm run convert -- notes/*.pdf --model qwen3.5:4b-mlx --redraw --offline --out ./out

# Re-export an edited .ink2web.json project directly to offline HTML (no Ollama needed):
npm run convert -- lecture05.ink2web.json --offline --look cards

# Print all CLI flags:
npm run convert -- --help
```

---

## Recommended Models

**Any vision model** in Ollama or Purdue GenAI Studio works with the built-in prompts. For everyday laptops, these three local Ollama models cover the core use cases:

| Model | Install | Best For |
|---|---|---|
| **`qwen3.5:4b-mlx`** | `ollama pull qwen3.5:4b-mlx` | **Apple Silicon (M-series Macs):** strongest overall handwriting math transcription, layout fidelity, and SVG redraws |
| **`qwen3-vl:4b-instruct`** | `ollama pull qwen3-vl:4b-instruct` | **Non-Apple systems (Windows, Linux, Intel Mac):** strong cross-platform math & LaTeX transcription |
| **`glm-ocr`** | `ollama pull glm-ocr` | **Fast option:** quick OCR for simpler documents |

### Per-Task Thinking & Context Window (`num_ctx`)

- **Automatic task-aware thinking:** Ink2Web Lite sets Ollama's `think` parameter per task automatically:
  - **Off (`think: false`):** Page transcription, cropped re-reads, short alt text, figure locating (`format`), detailed figure descriptions (`describe`), and Round 1 auto-redraw drafts — prevents chain-of-thought stalls and JSON grammar conflicts.
  - **On (`think: true`):** Interactive manual figure redraws and Round 2 redraw repairs on thinking-capable ≥4B models (`qwen3.5:4b-mlx`, 8B+ models) so the model verifies geometry, bounds, and LaTeX carefully. Non-thinking instruct and compact OCR models (`qwen3-vl:4b-instruct`, `glm-ocr`) keep thinking off automatically.
- **Context Window (`num_ctx`):**
  - **8 GB machines:** **`4096`** with `qwen3.5:4b-mlx` or `qwen3-vl:4b-instruct` to avoid swap, or **`4096–8192`** with `glm-ocr` (weights plus KV cache share the ~5 GB usable GPU/unified RAM budget before hitting swap).
  - **16 GB+ machines:** **`8192`** for standard pages, or **`12288–16384`** for dense **High detail** pages and multi-step figure redraws.

### Built-in Prompts & Customization

Under **Model and settings › Transcription prompt**, choose:
- **Everyday hardware** *(default)*: concise rules tailored for 3B–4B models.
- **Larger models**: richer rules for 8B+ local models or GenAI Studio, plus an optional second pass that writes a short title (rendered with math in Page Cards) and a collapsible **Detailed description** for each figure.

To customize prompts without changing source code, open **Model and settings › Advanced › Transcription prompt › Inspect or change** to edit, validate format tags, save named presets in your browser, and set a default startup prompt. For code-level model tuning, see [`src/lib/prompts.ts`](src/lib/prompts.ts) and post-processing cleanup in [`src/lib/transcript.ts`](src/lib/transcript.ts).

---

## Purdue GenAI Studio (Optional)

If you have access to [Purdue GenAI Studio](https://genai.rcac.purdue.edu), you can run larger hosted vision models through Ink2Web Lite's local server proxy:

1. Generate an API key in GenAI Studio (**Settings › Account › API Keys**).
2. Copy `.env.example` to `.env.local` (already git-ignored) and set `GENAI_API_KEY`:
   ```bash
   cp .env.example .env.local
   # edit .env.local and add GENAI_API_KEY=sk-...
   ```
3. Restart `npm run dev` (or `npm run preview`).
4. Open **Model and settings › Where the model runs › Purdue GenAI Studio** (`☁`), pick a vision model, and optionally enable the **Larger models** prompt.

**Privacy & proxy rules:** `.env.local` stays on your machine — the key is attached by Vite's local proxy (`/genai`), never exposed to browser JavaScript. Keep Vite bound to `localhost` (do not use `--host` on shared networks). GenAI Studio is approved for public and sensitive (L2) lecture materials; **never send student work (FERPA)**.

---

## What's New

### 3.7.0
- **WCAG 2.2 AA Accessibility Score Card & Remediation (`A11yScoreCard`, `a11yAudit.ts`, `a11yFix.ts`):** Adds a deterministic WCAG 2.2 AA auditor shared across the Web UI, desktop app, and CLI, with a Score Card summary bar & dialog, one-click deterministic fixes (alt-text/title cleanup, heading hierarchy normalization, stray markup removal), and reviewable model-assisted fix proposals.
- **Document language selector & CLI accessibility flags:** Adds a persisted document language setting (`lang`) in the Export panel, `.ink2web.json` projects, and CLI (`--lang`), plus `--a11y-report` (`.a11y.md` / `.a11y.json`) and `--strict-a11y` (exit code 2 on WCAG 2.2 AA blockers).
- **WCAG AA contrast & ARIA export upgrades:** Darkens redraw SVG colors and field lines (`#595959`, higher-contrast curve palette) for AA contrast, switches SVG accessibility attributes to `aria-labelledby` + `aria-describedby`, and improves semantic HTML/table/LMS export accessibility.

### 3.6.1
- **Native `\underbrace` / `\overbrace`, inline arrow comments, and smart commentary notes:** Keeps meaningful braces inline (with automatic balanced multi-line `\substack` wrapping for long brace labels via `mathtools`), transcribes end-of-line annotation arrows as `\quad \leftarrow\ \text{...}`, and adds `⏟ Brace` / `← Note` controls and snippets to `MarkupToolbar`.
- **Three-layer boxed-expression figure fix:** Prevents hand-drawn boxed equations from producing stray auto-detected figures via a post-merge occupancy-grid frame detector (handling lifted-pen corners and arrow gaps), model `NONE` veto + `\boxed{...}` band cross-checking, and a one-click **Remove figure** button in the Review Queue bar.
- **Guided first-run setup & workspace polish:** Adds `SetupGuide` (in-app Ollama model downloads with progress and desktop GenAI API key setup), dismissible review/export issues, a hidable left pages sidebar (`⌘\` / `Ctrl+\`), and clearable Recent sessions.
- **Python 3 launcher (`start.sh` / `serve.py`) & macOS desktop bundle:** Run the built app and Ollama/GenAI proxy using only Python 3 (`./start.sh`) or bundle a native macOS `.app` / `.dmg` with Tauri (`npm run tauri:dmg`).
- **Benchmark document & Page Cards table fix:** Adds a 4-page handwriting regression document ([`docs/BENCHMARK_TEST_DOC.md`](docs/BENCHMARK_TEST_DOC.md) and [`docs/BENCHMARK_TEST_DOC.html`](docs/BENCHMARK_TEST_DOC.html)) and fixes Markdown pipe-table grouping in `Page cards` export mode.

### 3.6.0
- **Training-set tools (`npm run trainset`, [docs/TRAINSET.md](docs/TRAINSET.md)):** build a page-level fine-tuning data set for a small local model. A GenAI Studio "teacher" corrects the local model's draft while looking at the page (`teach`), you check the result in the app, and `collect` stores student / teacher / checked versions with correction counts. `freeze-test` fixes a never-trained-on test set, `score` measures any model on it (corrections per page, character error rate), and `export-mlx` writes train/valid/test JSONL (plus optional DPO/ORPO preference pairs) for LoRA fine-tuning with `mlx-vlm`.
- **Fix:** when the model mentioned more figures than the ink detector found, every unmatched figure was dropped as soon as one unmatched drawing existed, so a figure could silently disappear. Now only as many are replaced as there are drawings to stand in for them; the rest are kept for review.
- **Fix:** a thinking model that got stuck in a reasoning loop before answering returned an empty answer silently; it now reports the problem, and the stream is cancelled so the model stops generating. Stray non-JSON lines in Ollama's stream are skipped instead of failing the page.
- **Type checking now covers the CLI and tests** (`tsconfig.node.json`; two type errors fixed). Added `@types/node`; `engines` now requires Node 22.6+, matching the scripts.

### 3.5.1
- **Scan & Phone-Photo Cleanup (Zero AI Cost):** Added **↻ Rotate** (`Shift+click` counter-clockwise) in the page header (rotating figure crops & boxes together and persisting to IndexedDB), local background illumination normalization (`estimateLocalPaper` + upgraded `enhancePixels` shared across browser and CLI) so desk-lamp/hand shadows become crisp white while preserving ink hues, and stroke-preserving ruled-line removal in `buildInkMap`.
- **Multi-Format Publishing Exports (`exportFormats.ts`):** Added one-click **Copy for Canvas / LMS** inline-styled HTML snippets (no `<head>` / `<style>` / `<script>`, preserving native `\(...\)` / `\[...\]` MathJax), Overleaf-compilable **LaTeX (`.tex`)** with `lrbox` callouts, `booktabs` tables, and accessible ink colors, and clean portable **Markdown (`.md`)** — available in both the **Export** dialog and CLI (`--tex`, `--md`, `--lms`, `--no-html`).
- **Curated 3-Model Everyday Lineup & Prompt Polish:** Prioritizes `qwen3.5:4b-mlx` → `qwen3-vl:4b-instruct-q4_K_M` → `qwen2.5vl:3b` for 8 GB hardware while keeping any other Ollama vision model supported, tightens `TRANSCRIBE_USER` / `REREAD_USER`, and improves Hugging Face split-GGUF (`mmproj`) detection & error guidance (`inferOllamaVision`).
- **Single-Pass Inline Math & Audit Fixes:** Fixed single-`$` inline equations containing `\begin{bmatrix}` / `\begin{cases}` / `\begin{aligned}` (shared left-to-right `protectMath`), fixed `applySnippet` cursor placement with selected text, fixed Undo/Rotate/Crop timer races in `PageView`, and fixed `2.5×` loupe magnification alignment.

### 3.5.0
- **Headless Batch CLI (`npm run convert`):** Added [`cli/convert.ts`](cli/convert.ts) backed by `@napi-rs/canvas`, `pdfjs-dist` legacy Node build, and MathJax 3 `liteAdaptor` ([`cli/nodeRaster.ts`](cli/nodeRaster.ts), [`cli/nodeMathjax.ts`](cli/nodeMathjax.ts)) sharing [`src/lib/pipeline.ts`](src/lib/pipeline.ts) via a pluggable `RasterBackend`. Close the browser on 8 GB machines so Ollama keeps all RAM, generate `.ink2web.json` + `.html` (with optional `--offline`, `--8gb`, `--genai`), and review in the browser afterward.
- **Automatic Ollama RAM Unload & Zero-Ollama Review Mode:** Added `unloadModel()` (`keep_alive: 0`), automatic post-queue unloading (toggleable in Settings), a **Free RAM** button in Settings, and calm **Review mode (offline)** in the top bar when viewing completed `.ink2web.json` projects without Ollama running.
- **Guided Touch-Up UX ([`src/components/ReviewBar.tsx`](src/components/ReviewBar.tsx), [`PageView.tsx`](src/components/PageView.tsx), [`CropCanvas.tsx`](src/components/CropCanvas.tsx)):**
  - Cross-page **Review Queue bar** (`Alt+[` / `Alt+]`) jumping straight to flagged figures and exact `[illegible]` / LaTeX warning blocks, with one-click **Looks right / Keep image / Show both** actions.
  - **Synced Scan Spotlight** and **2.5× Loupe** (toggle button or hold `Alt` over the scan) for checking subscripts.
  - **Ghost Sketch Overlay** toggle + opacity slider in Redraw to compare the original sketch transparently underneath the SVG.
  - **Page-Wide Undo/Redo** (`⌘/Ctrl+Z`, `⌘/Ctrl+Shift+Z`), one-click **Symbols ▾** Math Palette in [`MarkupToolbar.tsx`](src/components/MarkupToolbar.tsx), and **Split at cursor / Merge next** block actions in [`BlockEditor.tsx`](src/components/BlockEditor.tsx).

### 3.4.0
- **Everyday Hardware 5-Model Suite & General Vision Support:** Prioritizes and tunes the Everyday pipeline for `qwen3.5:4b-mlx`, `Maternion/LightOnOCR-3:4b-q4_K_M` / `lightonocr-3:3b`, `ministral-3:3b`, `qwen3.5:2b-mlx`, and `gemma4:e2b-it-qat`, while broadening `VISION_NAME` detection (`internvl`, `moondream`, `bakllava`, `cogvlm`, `glm-4v`, `deepseek-vl`, `llama*vision`, `phi*vision`, `granite*vision`) and keeping built-in prompts general across any vision model.
- **Task-Aware Automatic `thinking` Control (`resolveTaskThink`):** Automatically sends `think: false` for page transcription, cropped re-reads, JSON figure locating/describing, and fast Round 1 auto-redraws, while enabling `think: true` on ≥4B thinking models for Round 2 redraw repairs and interactive manual redraws (and keeping thinking off on ≤3B fallback models and LightOnOCR-3). Includes automatic HTTP 400 retry without `think` and strips `<think>`, `[THINK]`, and Gemma `<|channel>thought` / `<|thought|>` traces.
- **Robust LightOnOCR-3 Grounding & Math Cleanup:** Routes LightOnOCR models unconditionally through their native protocol, strips inline `![title](...)`, `![text](...)`, `![formula](...)`, and `![aside_text](...)` grounding prefixes, drops hallucinated plot-to-table extractions under `![image]` / `![chart]` sketches while rejoining valid `![table]` pipe rows, and safely unescapes paired `\$math\$` tokens (`\$f(x)\$` → `$f(x)$`) without altering escaped currency (`\$5`).
- **Promoted Context Window (`num_ctx`) & Hardware Presets:** Moves **Context window (`num_ctx`)** to main Ollama settings with one-click **`4096 / 8192 / 16384`** presets and 8 GB vs 16 GB+ guidance.

### 3.3.0
- **Clean-Slate Redraw v2 Engine** ([`src/lib/redraw/v2/`](src/lib/redraw/v2/), [`docs/REDRAW.md`](docs/REDRAW.md)):
  - **Compact Line-DSL + JSON support:** Small models write readable line directives (`from:`, `axes:`, `param:`, `curve:`, `shade:`, `field:`, `flow:`, `point:`, `pole:`, `zero:`, `roc:`, `sign:`, `interval:`, `node:`, `edge:`) instead of brittle nested JSON schemas, with automatic repair over a 2-turn conversation.
  - **Native LaTeX & piecewise expression compiler:** Evaluates `\frac`, `\sqrt`, `\sin^2 t`, `\tan^{-1}`, `|x|`, `u_c(t)`, Greek symbols, constants (`\pi/2`), and `\begin{cases}...\end{cases}` safely with zero `eval()`.
  - **Equation Menu (`@eq1`, `@eq2`):** Extracts nearby display/inline equations around a figure marker so the model can reference exact formulas rather than re-transcribing them from pixels.
  - **Pre-model Sketch CV & Bidirectional Ink Verification:** `analyzeSketch` gives the model the sketch's axes, quadrant ink density, and aspect ratio; `verifySceneAgainstInk` runs bidirectional Chamfer distance scoring and gates automatic document display by confidence (`high` → **Redrawn**, `medium` → **Both** + review prompt, `low` → keeps **Image** + review prompt).
  - **Expanded figure coverage & pure-SVG math typesetter:** Cartesian, piecewise, polar, parametric, implicit contours, Riemann rectangles/trapezoids, slope & vector fields with RK4 trajectories, 1D sign/interval charts, complex $s$-plane pole-zero & ROC plots, and non-coordinate grid diagrams (`box`, `sum`, `mass`, `wall`, `spring`, `damper`). Labels render via `mathSvg.ts` into tight self-closing SVG shapes with collision-aware placement.
  - **Two-way UI & backwards compatibility:** `RedrawSection` retains the **Image · Redrawn · Both** switch at all times, adds visual **Scene & layer controls** synced two-way with a collapsible Line-DSL/JSON drawer, and offers one-click upgrade of legacy v1 JSON specs (`upgradeV1ToScene`). `figure-lab.html` now includes both v2 and v1 presets.
- **Self-Contained Offline Export:** Check **Work offline** in **Export** to pre-render every page equation into MathJax SVG + assistive MathML directly inside the downloaded `.html` file so it opens with zero internet connection.
- **Higher Accuracy on Small Models & Dense Pages:**
  - Pre-OCR dense small-model pages and two-column handouts split automatically into overlapping horizontal bands before vision transcription (configurable in Settings).
  - Rescues tabular / D-I integration-by-parts scratch columns into structured MathJax arrays (`rescueScratchNotes`).
  - Stacked beside-text figure groups, `.notebox` list callouts in Page Cards, keyboard shortcuts in the block editor (`⌘/Ctrl+M` or `$`, `⌘/Ctrl+B`, `⌘/Ctrl+U`, `⌘/Ctrl+Enter`), **Recent sessions** restore list on the home screen, and multi-tab autosave conflict warnings.
- **Documentation & Version Bump:** Rewritten `README.md`, `HELP.md`, `docs/REDRAW.md`, `figure-lab.html`, and `.env.example` for v3.3.0 and GitHub publication.

<details>
<summary>Previous releases (3.2.x – 1.6)</summary>

- **3.2.1:** Math rendered in Page Cards figure caption bars; improved plain-word alt text for fractions and grouped exponents; reduced redundant figure-pass calls.
- **3.2.0:** **Page cards** export look (`1 card per page` print styling), figure **Detailed description** pass with Larger models, Tab-navigable equations.
- **3.0.0:** Optional **Purdue GenAI Studio** provider (`☁`) via local proxy, automatic rate-limit retries, per-provider model memory.
- **2.2.x:** First mathematical SVG redraw engine (`kind: graph | region | phase`), `figure-lab.html`, side-by-side figure rows, math constants in spec fields (`"pi/2"`).
- **2.1.x:** Single-page workspace with left page list, in-place figure panels, export checklist, **Larger models** prompt, and saved browser prompt library.
- **2.0.x:** **Re-read from image…** cropped re-transcription, serialized model queue, failed re-conversion rollback.
- **1.6 – 1.9.5:** Click-to-edit blocks with live preview & toolbar, Prompt Inspector, **Check alt text** & **Move to notes**, IndexedDB autosave + `.ink2web.json` project files, `[[note: ...]]` prose notes, and WCAG-accessible color/mark rendering.

</details>

---

## How It Works

```
PDF / Photo ──► Render page image + extract ink layout (margins, columns, drawings)
                     │
                     ├──► Optional dense / 2-column band splitting (small models)
                     │
                     ├──► Vision model (Ollama or GenAI Studio) ──► Markdown + LaTeX + marks + [[note:]] + [[FIGURE:]]
                     │                                                       │
                     ├──► Transcript clean-up & figure matching ◄────────────┘
                     │         ├──► Optional figure title / detailed description pass
                     │         └──► Redraw v2 (Sketch CV + @eq menu + Line-DSL + Chamfer check)
                     │
                     └──► Deterministic accessible HTML builder ──► MathJax (CDN or pre-rendered offline)
```

1. **Deterministic HTML structure:** Models write only Markdown/LaTeX and simple markers; code generates semantic HTML landmarks, heading hierarchy, figure roles, assistive MathML, and color-independent markers.
2. **Post-processing over bloated prompts:** Model quirks are repaired in `src/lib/transcript.ts` rather than crowding small-model context windows.
3. **Serialized model calls:** Transcription, cropped re-reads, figure descriptions, and redraws run one request at a time so 8 GB machines stay responsive.

---

## Project Layout

```
index.html                  App entry HTML
figure-lab.html             Developer Figure Lab (Line-DSL v2 & Legacy JSON v1 sandbox)
start.sh / serve.py         Zero-dependency Python 3 server & Ollama/GenAI proxy launcher
cli/
  convert.ts                Headless batch CLI entry (npm run convert)
  nodeRaster.ts / nodeMathjax.ts   Node @napi-rs/canvas raster + MathJax offline prerenderer
src/
  App.tsx                   App state, conversion queue, review mode, recent sessions
  types.ts                  Page, Figure, Settings, and Prompt data models
  figure-lab.ts             Controller for figure-lab.html
  components/
    PageView.tsx            Original-left / Document-right workspace, undo/redo, spotlight
    ReviewBar.tsx           Cross-page guided review queue bar
    SetupGuide.tsx          First-run Ollama pull & GenAI Studio setup guide
    PageList.tsx            Page thumbnails, status badges, and queue controls
    BlockEditor.tsx         Click-to-edit block textarea, split/merge, shortcuts, live preview
    MarkupToolbar.tsx       LaTeX, Symbols palette, Note, Box, Columns, Underline, Color buttons
    FigurePanel.tsx         In-place figure editor (alt text, caption, crop, layout)
    RedrawSection.tsx       Image / Redrawn / Both, Ghost overlay, Scene & Layer controls, Line-DSL
    CropCanvas.tsx          Interactive crop, re-read box, scan spotlight & 2.5x loupe
    SettingsPanel.tsx       Provider (Ollama / GenAI), Free RAM, num_ctx, prompts, toggles
    PromptInspector.tsx     Live prompt editor, validator, browser prompt library
    ExportPanel.tsx         Accessibility checklist, Page Cards vs Classic, Work offline export
    Preview.tsx & Dialog.tsx
  lib/
    ollama.ts / genai.ts / model.ts   Unified local Ollama (with unloadModel) & GenAI Studio clients
    raster.ts / images.ts             Pluggable RasterBackend + PDF.js / browser canvas imaging
    cliArgs.ts                        Pure CLI flag parser & help text
    history.ts                        Bounded per-page undo/redo snapshot history
    prompts.ts / promptLibrary.ts     Built-in prompts (Everyday / Larger) & browser presets
    pipeline.ts                       End-to-end page conversion, band splitting, figure passes
    layout.ts / placement.ts / figureRows.ts   Ink map, column/band splits, figure placement & rows
    transcript.ts / describe.ts       Output cleanup, IBP rescue, figure title & description parsing
    markdown.ts / editing.ts          Markdown+marks parser, review queue, spotlights, math snippets
    exportHtml.ts / exportFormats.ts / mathjax.ts   HTML, LMS snippet, LaTeX (.tex), Markdown (.md), & offline MathJax
    storage.ts                        IndexedDB autosave, session history, .ink2web.json files
    figureRedraw.ts                   UI SVG cache and per-figure ID isolation
    redraw/                           Mathematical SVG redraw engine (docs/REDRAW.md)
      index.ts, spec.ts, expr.ts, analyze.ts, region.ts, phase.ts, slope.ts, line.ts,
      inkCheck.ts, describe.ts, nice.ts, sample.ts, svg.ts, conversation.ts, prompt.ts, examples.ts
      v2/                             Clean-Slate Redraw v2 modules
        latexExpr.ts, eqMenu.ts, mathSvg.ts, scene.ts, sketchCv.ts,
        evaluate.ts, describeScene.ts, render.ts, converseV2.ts
tests/                                24 automated Node/TypeScript test suites + Python serve.test.py
```

---

## Development & Testing

```bash
npm test                     # Runs all 24 Node test suites (--experimental-strip-types; requires Node 22.6+)
python3 tests/serve.test.py -v # Runs tests for the Python 3 server & proxy (serve.py)
npm run convert              # Runs the headless batch CLI (pass -- --help for flags)
npm run trainset             # Training-set tools for fine-tuning a small model (pass -- help; see docs/TRAINSET.md)
npm run typecheck            # Type-checks the app (tsconfig.json) and the CLI, lib, and tests (tsconfig.node.json)
npm run build                # Type-checks and builds production bundle into dist/
```

---

## Known Limitations & Quick Fixes

| Issue | Workaround in App |
|---|---|
| Text beside a drawing ends up inside its alt text | Look for the **Check alt text** badge, highlight the misplaced sentence, and click **Move to notes**. |
| Misread handwritten digit or symbol (e.g., `7` vs `9`) | Open that block and use **Re-read from image…** or fix the source directly. Enabling **High detail** also helps. |
| Redraw doesn't match a rough qualitative sketch | Toggle **In the document** back to **Image** (or **Both**), or adjust **Scene & layer controls** / `axes:` window. |
| `LightOnOCR-3` leaves `"Hand-drawn figure."` or skips redraw | LightOnOCR-3 is OCR-only: switch the top-bar model to a general VLM such as `qwen3.5:4b-mlx` or `qwen3-vl:4b-instruct-q4_K_M` and click **Describe with the model** or **Redraw with the model** on the figure (no need to re-convert the page). |
| Very flat or faint drawings missed by ink detector | Click **+ Add** in the **Figures** row above the original page image. |
| Editing source vs rendered math | Click-to-edit opens Markdown/LaTeX source with a live preview underneath and toolbar buttons. |
| Sharing notes with offline viewers | Enable **Work offline** inside the **Export** dialog before clicking **Download HTML**. |

---

## License

See [LICENSE](LICENSE). Developed for educators and students everywhere.
