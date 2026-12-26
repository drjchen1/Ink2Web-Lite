import type { Figure, Page, Settings } from '../types.ts';
import type { A11yFinding } from './a11yAudit.ts';
import { describedPatch } from './describe.ts';
import { blockText, commitBlock, estimateBlockBands, splitBlocks } from './editing.ts';
import { plainMath, polishAlt, wrapEndLines } from './exportHtml.ts';
import { browserRaster } from './images.ts';
import { chat, endpoint, isLightOnOcrModel, resolveTaskThink } from './model.ts';
import { describeFigure, type PipelineEnv } from './pipeline.ts';
import type { ChatMessage } from './ollama.ts';
import { cleanModelOutput, cleanReread, stripThinkingTraces } from './transcript.ts';

/**
 * Remediation engine for Accessibility Score Card findings:
 *  - Tier 1: pure deterministic fixes (clean LaTeX in alt/title, normalize heading skips, strip stray markup)
 *  - Tier 3: optional model-assisted proposals (never applied silently; user reviews before/after diff)
 */

export interface DeterministicFixResult {
  pages: Page[];
  title: string;
  changed: boolean;
  summary: string;
}

/** Normalizes skipped markdown heading depths in a page source while preserving math/text. */
function normalizeSourceHeadings(source: string): string {
  const lines = source.split('\n');
  let prevDepth = 0;
  let changed = false;
  const out = lines.map((line) => {
    const m = line.match(/^(#{1,6})\s*(.*?)\s*#*\s*$/);
    if (!m) return line;
    const text = m[2].trim();
    if (!text) {
      changed = true;
      return '';
    }
    const wanted = m[1].length;
    const next = prevDepth === 0 ? wanted : Math.min(wanted, prevDepth + 1);
    prevDepth = next;
    if (next !== wanted) {
      changed = true;
      return `${'#'.repeat(next)} ${text}`;
    }
    return line;
  });
  return changed ? out.join('\n').replace(/\n{3,}/g, '\n\n').trim() : source;
}

/** Strips stray Markdown code fences and empty/unrecognized `[[...]]` tags in a block or page. */
function cleanBrokenMarkupText(source: string): string {
  const VALID_INLINE_TAG =
    /^\[\[\s*(?:FIGURE\s+\d+|CLEAR|FIGROW(?:\s+\d+)+|note(?:\s+(?:red|green|orange|purple|blue))?\s*:[\s\S]*|where\s*:[\s\S]*|scratch\s*:[\s\S]*|(?:red|green|orange|purple|blue)\s*:[\s\S]*|box(?:\s*:[^\]]*)?|\/box|columns|next|\/columns)\s*\]\]$/i;
  let t = source.replace(/```[a-zA-Z]*\n?/g, '');
  // Unwrap unrecognized closed [[...]] tags to their inner content, or drop empty [[...]]
  t = t.replace(/\[\[([\s\S]*?)\]\]/g, (whole, inner: string) => {
    if (VALID_INLINE_TAG.test(whole)) return whole;
    return inner.trim();
  });
  // Drop orphaned unclosed `[[` tokens
  t = t.replace(/\[\[(?!\s*(?:FIGURE|CLEAR|FIGROW|note|where|scratch|red|green|orange|purple|blue|box|\/box|columns|next|\/columns)\b)/gi, '');
  return t.replace(/\n{3,}/g, '\n\n').trim();
}

/** Applies one deterministic (Tier 1) accessibility fix. Pure function. */
export function applyDeterministicFix(pages: Page[], title: string, finding: A11yFinding): DeterministicFixResult {
  if (finding.fixMode !== 'auto' || !finding.fixAction) {
    return { pages, title, changed: false, summary: 'No automatic fix available for this item.' };
  }

  if (finding.fixAction === 'clean-title') {
    const cleaned = plainMath(title);
    if (!cleaned || cleaned === title) return { pages, title, changed: false, summary: 'Title is already clean.' };
    return { pages, title: cleaned, changed: true, summary: `Cleaned LaTeX from title → "${cleaned}".` };
  }

  if (finding.fixAction === 'clean-alt' && finding.pageId && finding.figure !== undefined) {
    let changed = false;
    const nextPages = pages.map((p) => {
      if (p.id !== finding.pageId) return p;
      return {
        ...p,
        figures: p.figures.map((f) => {
          if (f.id !== finding.figure) return f;
          const nextAlt = polishAlt(f.alt);
          if (nextAlt === f.alt) return f;
          changed = true;
          return { ...f, alt: nextAlt };
        }),
      };
    });
    return {
      pages: nextPages,
      title,
      changed,
      summary: changed ? `Converted LaTeX in Figure ${finding.figure} alt text to plain words.` : 'Alt text already clean.',
    };
  }

  if (finding.fixAction === 'fix-headings' && finding.pageId) {
    let changed = false;
    const nextPages = pages.map((p) => {
      if (p.id !== finding.pageId) return p;
      const nextSrc = normalizeSourceHeadings(p.source);
      if (nextSrc === p.source) return p;
      changed = true;
      return { ...p, source: nextSrc };
    });
    return {
      pages: nextPages,
      title,
      changed,
      summary: changed ? `Normalized heading hierarchy on Page ${finding.pageNo ?? ''}.` : 'Headings already valid.',
    };
  }

  if (finding.fixAction === 'strip-broken-markup') {
    let changed = false;
    const targetId = finding.pageId;
    const nextPages = pages.map((p) => {
      if (p.status !== 'done') return p;
      if (targetId && p.id !== targetId) return p;
      const nextSrc = cleanBrokenMarkupText(p.source);
      if (nextSrc === p.source) return p;
      changed = true;
      return { ...p, source: nextSrc };
    });
    return {
      pages: nextPages,
      title,
      changed,
      summary: changed ? 'Removed stray markup/fences.' : 'No stray markup found.',
    };
  }

  return { pages, title, changed: false, summary: 'No automatic fix applied.' };
}

/** Applies every safe deterministic fix in `findings`, returning updated pages, title, and count. */
export function applyAllDeterministicFixes(
  pages: Page[],
  title: string,
  findings: A11yFinding[],
): { pages: Page[]; title: string; applied: number; summaries: string[] } {
  let curPages = pages;
  let curTitle = title;
  let applied = 0;
  const summaries: string[] = [];
  for (const f of findings) {
    if (f.fixMode !== 'auto') continue;
    const res = applyDeterministicFix(curPages, curTitle, f);
    if (res.changed) {
      curPages = res.pages;
      curTitle = res.title;
      applied++;
      summaries.push(res.summary);
    }
  }
  return { pages: curPages, title: curTitle, applied, summaries };
}

/* ---------------------------------------------------------------------------------
 * Tier 3: Optional Model-Assisted Fix Proposals
 * ------------------------------------------------------------------------------- */

export interface ModelFixProposal {
  findingId: string;
  kind: 'title' | 'figure' | 'block';
  pageId?: string;
  figureId?: number;
  block?: number;
  before: string;
  after: string;
  figurePatch?: Partial<Figure>;
  note: string;
}

const epOf = (settings: Settings, env?: PipelineEnv) =>
  settings.provider === 'genai' && env?.genaiUrl ? { provider: 'genai' as const, baseUrl: env.genaiUrl } : endpoint(settings);

/**
 * Generates an optional model-assisted proposal for one WCAG 2.2 AA finding.
 * Never mutates pages or title; returns a `ModelFixProposal` for user confirmation.
 */
export async function proposeModelFix(
  pages: Page[],
  finding: A11yFinding,
  settings: Settings,
  thinking: boolean,
  signal: AbortSignal,
  env?: PipelineEnv,
): Promise<ModelFixProposal | null> {
  if (!settings.model) throw new Error('Choose a model first.');
  const raster = env?.raster ?? browserRaster;
  const ep = epOf(settings, env);
  const base = {
    ...ep,
    ...(env?.apiKey ? { apiKey: env.apiKey } : {}),
    model: settings.model,
    think: resolveTaskThink('reread', { model: settings.model, supportsThinking: thinking, provider: settings.provider }),
    signal,
  };

  if (finding.fixAction === 'model-title') {
    const firstDone = pages.find((p) => p.status === 'done');
    if (!firstDone) return null;
    const snippet = firstDone.source.slice(0, 1200).trim();
    const prompt = `Read this excerpt from page 1 of handwritten math notes and reply with ONLY a short, descriptive plain-text document title (3 to 10 words, no LaTeX, no quotes, no trailing period).\n\nNotes:\n${snippet}`;
    const messages: ChatMessage[] = snippet
      ? [{ role: 'user', content: prompt }]
      : [{ role: 'user', content: prompt, images: [await raster.modelImage(firstDone.image, Math.min(settings.detail, 1024), settings.enhance)] }];
    const ans = await chat({ ...base, options: { temperature: 0, num_ctx: settings.numCtx, num_predict: 64 }, messages });
    const cleaned = plainMath(stripThinkingTraces(ans).split('\n')[0] ?? '')
      .replace(/^["“'\s]+|["”'\s.]+$/g, '')
      .trim();
    if (!cleaned) return null;
    return {
      findingId: finding.id,
      kind: 'title',
      before: '(filename or empty)',
      after: cleaned,
      note: 'Proposed document title from Page 1.',
    };
  }

  const page = pages.find((p) => p.id === finding.pageId);
  if (!page) return null;

  if (finding.fixAction === 'model-describe-figure' && finding.figure !== undefined) {
    const fig = page.figures.find((f) => f.id === finding.figure);
    if (!fig) return null;
    const d = await describeFigure(page.image, page.source, fig, settings, thinking, signal, env, false);
    if (!d || d.notAFigure) return null;
    const patch = describedPatch(d);
    const before = `Alt: ${fig.alt || '(empty)'}\nDescription: ${fig.description || '(empty)'}`;
    const after = `Alt: ${patch.alt ?? fig.alt}\nDescription: ${patch.description ?? fig.description ?? ''}`;
    return {
      findingId: finding.id,
      kind: 'figure',
      pageId: page.id,
      figureId: fig.id,
      before,
      after,
      figurePatch: patch,
      note: `Proposed accessible alt text and detailed description for Figure ${fig.id}.`,
    };
  }

  if (finding.block === undefined) return null;
  const blocks = splitBlocks(page.source, wrapEndLines(page.source, page.figures));
  const blk = blocks[finding.block];
  if (!blk || blk.fig !== undefined) return null;
  const orig = blockText(page.source, blk);

  if (finding.fixAction === 'model-repair-block') {
    if (isLightOnOcrModel(settings.model)) {
      throw new Error('Switch to a general vision model to run targeted accessibility repairs.');
    }
    const bands = estimateBlockBands(page.source, page.figures);
    const band = bands[finding.block] ?? { y0: 0, y1: 1 };
    const box = { x: 0, y: Math.max(0, band.y0 - 0.03), w: 1, h: Math.min(1 - Math.max(0, band.y0 - 0.03), band.y1 - band.y0 + 0.06) };
    const cropImg = await raster.regionImage(page.image, box, settings.enhance);
    const prompt = `Repair this single block of transcribed handwritten math notes so it is faithful to the cropped image and valid Markdown + LaTeX.
Issue to fix: ${finding.detail}
Rules:
- Every math symbol/expression must be inside $...$ or $$...$$ (never raw LaTeX outside dollar signs).
- Balance all braces {}, \\left/\\right, and \\begin/\\end environments.
- Replace [illegible] only if clearly readable in the crop; otherwise keep [illegible].
- Output ONLY the repaired Markdown/LaTeX block (no commentary, no code fences).

Current block:
${orig}`;
    const ans = await chat({
      ...base,
      options: { temperature: 0, num_ctx: settings.numCtx, num_predict: 1200 },
      messages: [{ role: 'user', content: prompt, images: [cropImg] }],
    });
    const repaired = cleanReread(ans);
    if (!repaired || repaired === orig) return null;
    return {
      findingId: finding.id,
      kind: 'block',
      pageId: page.id,
      block: finding.block,
      before: orig,
      after: repaired,
      note: 'Proposed LaTeX/readability repair from scan region.',
    };
  }

  if (finding.fixAction === 'model-table-caption') {
    const prompt = `Write a concise, descriptive plain-words table title (3 to 8 words, no period, no quotes) for this Markdown table from math notes.\n\n${orig}`;
    const ans = await chat({
      ...base,
      options: { temperature: 0, num_ctx: settings.numCtx, num_predict: 64 },
      messages: [{ role: 'user', content: prompt }],
    });
    const cap = plainMath(stripThinkingTraces(ans).split('\n')[0] ?? '')
      .replace(/^["“'\s*]+|["”'\s.*]+$/g, '')
      .trim();
    if (!cap) return null;
    return {
      findingId: finding.id,
      kind: 'block',
      pageId: page.id,
      block: finding.block,
      before: orig,
      after: `**${cap}**\n${orig}`,
      note: 'Adds an accessible <caption> above the table.',
    };
  }

  if (finding.fixAction === 'model-color-note') {
    const prompt = `This block uses \\color{...} or \\textcolor{...} inside math, which fails WCAG 1.4.1 (Use of Color) if no non-color text cue explains the highlight.
Keep all math exact, and add a brief [[note: term | explanation]] line right after the equation (or a \\underbrace{term}_{\\text{note}}) so screen-reader and color-blind users understand why the term is colored.
Output ONLY the updated Markdown/LaTeX block (no commentary, no code fences).

Block:
${orig}`;
    const ans = await chat({
      ...base,
      options: { temperature: 0, num_ctx: settings.numCtx, num_predict: 900 },
      messages: [{ role: 'user', content: prompt }],
    });
    const updated = cleanModelOutput(ans);
    if (!updated || updated === orig) return null;
    return {
      findingId: finding.id,
      kind: 'block',
      pageId: page.id,
      block: finding.block,
      before: orig,
      after: updated,
      note: 'Adds a text/structural cue alongside the math color.',
    };
  }

  return null;
}

/** Applies an accepted `ModelFixProposal` onto pages/title. */
export function applyModelFixProposal(
  pages: Page[],
  title: string,
  proposal: ModelFixProposal,
): { pages: Page[]; title: string; titleAuto?: boolean } {
  if (proposal.kind === 'title') {
    return { pages, title: proposal.after, titleAuto: false };
  }
  if (proposal.kind === 'figure' && proposal.pageId && proposal.figureId !== undefined && proposal.figurePatch) {
    return {
      title,
      pages: pages.map((p) =>
        p.id === proposal.pageId
          ? { ...p, figures: p.figures.map((f) => (f.id === proposal.figureId ? { ...f, ...proposal.figurePatch } : f)) }
          : p,
      ),
    };
  }
  if (proposal.kind === 'block' && proposal.pageId && proposal.block !== undefined) {
    return {
      title,
      pages: pages.map((p) => {
        if (p.id !== proposal.pageId) return p;
        const blocks = splitBlocks(p.source, wrapEndLines(p.source, p.figures));
        const blk = blocks[proposal.block!];
        if (!blk) return p;
        return { ...p, source: commitBlock(p.source, blk, proposal.before, proposal.after) };
      }),
    };
  }
  return { pages, title };
}
