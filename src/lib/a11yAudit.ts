import type { Page } from '../types.ts';
import { altTextIssue, blockText, hasBrokenMarkup, splitBlocks } from './editing.ts';
import { buildLmsHtmlSnippet, type ExportFormat } from './exportFormats.ts';
import { buildDocument, looksLikeFileName, plainMath, resolveTitle, wrapEndLines, type ExportLook } from './exportHtml.ts';
import { redrawState, shownAs } from './figureRedraw.ts';
import { latexWarnings, protectMath } from './markdown.ts';

/**
 * Deterministic WCAG 2.2 AA Accessibility Auditor (zero DOM dependencies).
 * Shared identically by the Web UI, Tauri desktop app, and Node CLI.
 */

export type A11yPrinciple = 'perceivable' | 'operable' | 'understandable' | 'robust';
export type A11ySeverity = 'error' | 'warning' | 'info';
export type A11yFixMode = 'auto' | 'model' | 'manual';

export type A11yFixAction =
  | 'clean-alt'
  | 'clean-title'
  | 'fix-headings'
  | 'strip-broken-markup'
  | 'model-describe-figure'
  | 'model-title'
  | 'model-repair-block'
  | 'model-table-caption'
  | 'model-color-note';

export interface A11yFinding {
  id: string;
  ruleId: string;
  wcag: string;
  wcagName: string;
  principle: A11yPrinciple;
  severity: A11ySeverity;
  scope: 'document' | 'page' | 'block' | 'figure';
  pageId?: string;
  pageNo?: number;
  block?: number;
  figure?: number;
  title: string;
  detail: string;
  suggestion: string;
  fixMode: A11yFixMode;
  fixAction?: A11yFixAction;
}

export interface PrincipleScore {
  score: number;
  errors: number;
  warnings: number;
  infos: number;
  passed: number;
  total: number;
}

export interface A11yCheckSummary {
  id: string;
  wcag: string;
  label: string;
  principle: A11yPrinciple;
  passed: boolean;
  count: number;
}

export interface A11yReport {
  score: number;
  grade: 'pass' | 'review' | 'fail';
  label: string;
  counts: {
    errors: number;
    warnings: number;
    infos: number;
    autoFixable: number;
    modelFixable: number;
  };
  principles: Record<A11yPrinciple, PrincipleScore>;
  checks: A11yCheckSummary[];
  findings: A11yFinding[];
  manualReminders: string[];
  format: ExportFormat;
  look: ExportLook;
  auditedPages: number;
}

export interface AuditOptions {
  title: string;
  titleFromFileName?: boolean;
  lang?: string;
  look?: ExportLook;
  format?: ExportFormat;
  pageMarkers?: boolean;
  mathErrorsByPage?: Record<string, number>;
}

const GENERIC_ALT_RE = /^(?:hand[- ]drawn\s+figure|figure|image|graph|diagram|sketch|drawing|plot|chart)\.?$/i;
const RAW_LATEX_ATTR_RE = /\$[^$]*\$|\\[\(\)\[\]]|\\(?:frac|dfrac|tfrac|sqrt|int|sum|prod|lim|alpha|beta|gamma|delta|epsilon|theta|lambda|omega|pi|sigma|vec|text|mathrm|mathbf|begin|end)\b/;
const NAKED_LATEX_RE = /\\(?:frac|dfrac|tfrac|sqrt|int|iint|sum|prod|lim|partial|infty|alpha|beta|gamma|delta|epsilon|varepsilon|theta|lambda|mu|nu|xi|pi|rho|sigma|tau|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Sigma|Omega|le|leq|ge|geq|ne|neq|approx|equiv|pm|mp|times|cdot|to|rightarrow|leftarrow|Rightarrow|Leftarrow|in|notin|subset|cup|cap|emptyset|sin|cos|tan|log|ln|exp|begin|end|underbrace|overbrace|boxed|vec|hat|bar|dot|ddot|mathcal|mathbb|mathbf|vdots|cdots|ldots)\b/;
const MATH_COLOR_RE = /\\(?:color|textcolor)\s*\{[^}]+\}/;
const BCP47_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

export const isGenericAlt = (alt: string): boolean => {
  const t = alt.trim();
  return !t || GENERIC_ALT_RE.test(t);
};

function relativeLuminance(hex: string): number | null {
  const h = hex.replace('#', '').trim();
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(h)) return null;
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const rgb = [0, 2, 4]
    .map((i) => parseInt(full.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

export function contrastRatio(hexA: string, hexB: string): number | null {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  if (l1 === null || l2 === null) return null;
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Finds naked LaTeX commands sitting outside $...$ / $$...$$ / `...` in Markdown source. */
export function findNakedLatex(source: string): string[] {
  const stripped = protectMath(source)
    .text.replace(/`[^`]+`/g, ' ')
    .replace(/\\textcolor\s*\{(?:red|green|orange|purple|blue)\}\s*\{[^{}]+\}/gi, ' ');
  const found = new Set<string>();
  for (const m of stripped.matchAll(new RegExp(NAKED_LATEX_RE.source, 'g'))) {
    found.add(m[0]);
  }
  return [...found];
}

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

const CHECK_CATALOG: { id: string; wcag: string; label: string; principle: A11yPrinciple }[] = [
  { id: 'alt-text', wcag: '1.1.1', label: 'Meaningful alt text on all images & figures', principle: 'perceivable' },
  { id: 'figure-descriptions', wcag: '1.1.1', label: 'Detailed descriptions for complex figures', principle: 'perceivable' },
  { id: 'headings', wcag: '1.3.1', label: 'Valid, non-skipping heading hierarchy', principle: 'robust' },
  { id: 'tables', wcag: '1.3.1', label: 'Semantic table headers & captions', principle: 'perceivable' },
  { id: 'landmarks', wcag: '1.3.1', label: 'Distinct landmark region labels', principle: 'robust' },
  { id: 'math-integrity', wcag: '1.3.1', label: 'Valid LaTeX & MathJax rendering', principle: 'perceivable' },
  { id: 'color-cue', wcag: '1.4.1', label: 'Non-color cues for colored math/notes', principle: 'perceivable' },
  { id: 'contrast', wcag: '1.4.3 / 1.4.11', label: 'WCAG AA color contrast (text & SVG)', principle: 'perceivable' },
  { id: 'keyboard-bypass', wcag: '2.1.1 / 2.4.1', label: 'Skip link & keyboard-scrollable math/tables', principle: 'operable' },
  { id: 'page-title', wcag: '2.4.2', label: 'Descriptive, LaTeX-free document title', principle: 'operable' },
  { id: 'language', wcag: '3.1.1', label: 'Valid document language attribute', principle: 'understandable' },
  { id: 'readability', wcag: '3.1.2 / 3.3', label: 'No [illegible] spots or broken [[…]] markup', principle: 'understandable' },
  { id: 'name-role-value', wcag: '4.1.2', label: 'Unique IDs & valid SVG/IMG roles', principle: 'robust' },
];

/** Audits converted pages and their rendered HTML/LMS export against WCAG 2.2 Level AA. */
export function auditAccessibility(inputPages: Page[], opts: AuditOptions): A11yReport {
  const donePages = inputPages.filter((p) => p.status === 'done');
  const format: ExportFormat = opts.format ?? 'html';
  const look: ExportLook = opts.look ?? 'cards';
  const lang = (opts.lang ?? 'en').trim();

  if (!donePages.length) {
    const emptyP = (): PrincipleScore => ({ score: 100, errors: 0, warnings: 0, infos: 0, passed: 0, total: 0 });
    return {
      score: 100,
      grade: 'review',
      label: 'No converted pages yet',
      counts: { errors: 0, warnings: 0, infos: 0, autoFixable: 0, modelFixable: 0 },
      principles: { perceivable: emptyP(), operable: emptyP(), understandable: emptyP(), robust: emptyP() },
      checks: CHECK_CATALOG.map((c) => ({ ...c, passed: true, count: 0 })),
      findings: [],
      manualReminders: [],
      format,
      look,
      auditedPages: 0,
    };
  }

  const findings: A11yFinding[] = [];
  let seq = 0;
  const push = (f: Omit<A11yFinding, 'id'>) => {
    findings.push({ id: `f-${++seq}-${f.ruleId}`, ...f });
  };

  // Map page id -> 1-based page number among converted pages (matching exported document)
  const resolved = resolveTitle(donePages, opts.title, opts.titleFromFileName);
  const titleText = resolved.title.trim();

  /* ---------------- 1. Document-level checks ---------------- */
  if (!lang || !BCP47_RE.test(lang)) {
    push({
      ruleId: 'language',
      wcag: '3.1.1',
      wcagName: 'Language of Page',
      principle: 'understandable',
      severity: 'error',
      scope: 'document',
      title: 'Missing or invalid document language',
      detail: `Language code "${lang || '(empty)'}" is not a valid BCP-47 tag (such as "en" or "es").`,
      suggestion: 'Select the primary language of the notes in the Export panel.',
      fixMode: 'manual',
    });
  }

  if (!titleText || looksLikeFileName(titleText)) {
    push({
      ruleId: 'page-title',
      wcag: '2.4.2',
      wcagName: 'Page Titled',
      principle: 'operable',
      severity: 'error',
      scope: 'document',
      title: 'Document title looks like a raw file name',
      detail: titleText
        ? `The title "${titleText}" appears to be a scanner or camera file name, and no heading was found on Page 1 to replace it.`
        : 'The document has no title.',
      suggestion: 'Enter a descriptive topic title at the top of the workspace or ask the model to suggest one from Page 1.',
      fixMode: 'model',
      fixAction: 'model-title',
    });
  } else if (/\\(?:[a-zA-Z]+|[()[\]])/.test(opts.title) && !opts.titleFromFileName && !looksLikeFileName(opts.title)) {
    // User-typed title has raw LaTeX commands
    if (plainMath(opts.title) !== opts.title.replace(/\$+/g, '').trim()) {
      push({
        ruleId: 'page-title',
        wcag: '2.4.2',
        wcagName: 'Page Titled',
        principle: 'operable',
        severity: 'warning',
        scope: 'document',
        title: 'Document title contains raw LaTeX commands',
        detail: `The workspace title "${opts.title}" includes LaTeX commands; plain words make titles clearer in browser tabs and screen readers.`,
        suggestion: 'Convert LaTeX in the workspace title to plain words.',
        fixMode: 'auto',
        fixAction: 'clean-title',
      });
    }
  }

  /* ---------------- 2. Per-page, figure, and block checks ---------------- */
  donePages.forEach((p, idx) => {
    const pageNo = idx + 1;
    const blocks = p.source ? splitBlocks(p.source, wrapEndLines(p.source, p.figures)) : [];

    // Figures
    for (const f of p.figures) {
      const show = shownAs(f);
      const state = redrawState(f);
      const redrawnOnly = show === 'redrawn' && state.kind === 'ready';

      if ((f.redraw?.show ?? 'image') !== 'image' && state.kind === 'broken') {
        push({
          ruleId: 'alt-text',
          wcag: '1.1.1',
          wcagName: 'Non-text Content',
          principle: 'perceivable',
          severity: 'warning',
          scope: 'figure',
          pageId: p.id,
          pageNo,
          figure: f.id,
          title: `Page ${pageNo}, Figure ${f.id}: SVG redraw has errors`,
          detail: state.errors[0] || 'Redraw spec failed validation, so the output falls back to the cropped sketch.',
          suggestion: 'Open the figure panel to repair the redraw spec or switch to the cropped image.',
          fixMode: 'manual',
        });
      }

      if (!redrawnOnly) {
        if (!f.alt.trim()) {
          push({
            ruleId: 'alt-text',
            wcag: '1.1.1',
            wcagName: 'Non-text Content',
            principle: 'perceivable',
            severity: 'error',
            scope: 'figure',
            pageId: p.id,
            pageNo,
            figure: f.id,
            title: `Page ${pageNo}, Figure ${f.id}: missing alt text`,
            detail: 'Without alt text, screen-reader users only hear the generic fallback "Hand-drawn figure."',
            suggestion: 'Write concise plain-word alt text describing the drawing, or generate it with the model.',
            fixMode: 'model',
            fixAction: 'model-describe-figure',
          });
        } else if (isGenericAlt(f.alt)) {
          push({
            ruleId: 'alt-text',
            wcag: '1.1.1',
            wcagName: 'Non-text Content',
            principle: 'perceivable',
            severity: 'error',
            scope: 'figure',
            pageId: p.id,
            pageNo,
            figure: f.id,
            title: `Page ${pageNo}, Figure ${f.id}: generic placeholder alt text`,
            detail: `Current alt text ("${f.alt.trim()}") does not convey what the figure shows.`,
            suggestion: 'Replace with a specific description of the diagram type, axes, curves, and labels.',
            fixMode: 'model',
            fixAction: 'model-describe-figure',
          });
        } else {
          if (RAW_LATEX_ATTR_RE.test(f.alt)) {
            push({
              ruleId: 'alt-text',
              wcag: '1.1.1',
              wcagName: 'Non-text Content',
              principle: 'perceivable',
              severity: 'warning',
              scope: 'figure',
              pageId: p.id,
              pageNo,
              figure: f.id,
              title: `Page ${pageNo}, Figure ${f.id}: LaTeX syntax in alt text`,
              detail: 'Alt attributes are read literally by screen readers; raw LaTeX like "$f(x)$" or "\\frac" sounds garbled.',
              suggestion: 'Strip LaTeX syntax into plain spoken words (safe deterministic fix).',
              fixMode: 'auto',
              fixAction: 'clean-alt',
            });
          }
          const copyIssue = altTextIssue(f.alt);
          if (copyIssue) {
            push({
              ruleId: 'alt-text',
              wcag: '1.1.1',
              wcagName: 'Non-text Content',
              principle: 'perceivable',
              severity: 'warning',
              scope: 'figure',
              pageId: p.id,
              pageNo,
              figure: f.id,
              title: `Page ${pageNo}, Figure ${f.id}: alt text may include adjacent notes`,
              detail: copyIssue,
              suggestion: 'Open the figure panel and use "Move to notes" for prose written beside the drawing.',
              fixMode: 'manual',
            });
          }
        }

        if (!f.description?.trim()) {
          push({
            ruleId: 'figure-descriptions',
            wcag: '1.1.1',
            wcagName: 'Non-text Content',
            principle: 'perceivable',
            severity: 'info',
            scope: 'figure',
            pageId: p.id,
            pageNo,
            figure: f.id,
            title: `Page ${pageNo}, Figure ${f.id}: no detailed description`,
            detail: 'Adding a 2–5 sentence collapsible description helps blind students explore curves, asymptotes, and marked points.',
            suggestion: 'Use "Describe with the model" to generate a detailed description alongside the alt text.',
            fixMode: 'model',
            fixAction: 'model-describe-figure',
          });
        }
      }
    }

    // Check heading skips inside source (before markdownToHtml clamps them silently)
    let prevSourceDepth: number | null = null;
    blocks.forEach((b, bi) => {
      if (b.fig !== undefined) return;
      const txt = blockText(p.source, b);

      // Headings in block
      for (const line of txt.split('\n')) {
        const hm = line.match(/^(#{1,6})\s*(.*?)\s*#*\s*$/);
        if (hm) {
          const depth = hm[1].length;
          if (!hm[2].trim()) {
            push({
              ruleId: 'headings',
              wcag: '1.3.1',
              wcagName: 'Info and Relationships',
              principle: 'robust',
              severity: 'error',
              scope: 'block',
              pageId: p.id,
              pageNo,
              block: bi,
              title: `Page ${pageNo}: empty heading`,
              detail: 'An empty Markdown heading produces an empty <h2>–<h6> element for screen readers.',
              suggestion: 'Remove the empty heading or add descriptive heading text.',
              fixMode: 'auto',
              fixAction: 'fix-headings',
            });
          } else if (prevSourceDepth !== null && depth > prevSourceDepth + 1) {
            push({
              ruleId: 'headings',
              wcag: '1.3.1',
              wcagName: 'Info and Relationships',
              principle: 'robust',
              severity: 'warning',
              scope: 'block',
              pageId: p.id,
              pageNo,
              block: bi,
              title: `Page ${pageNo}: skipped heading level (${'#'.repeat(prevSourceDepth)} → ${'#'.repeat(depth)})`,
              detail: 'Jumping heading levels breaks outline navigation for assistive technologies.',
              suggestion: 'Normalize heading depth so levels step down by one at a time.',
              fixMode: 'auto',
              fixAction: 'fix-headings',
            });
          }
          if (hm[2].trim()) prevSourceDepth = depth;
        }
      }

      // LaTeX structural warnings
      const lWarns = latexWarnings(txt);
      if (lWarns.length) {
        push({
          ruleId: 'math-integrity',
          wcag: '1.3.1',
          wcagName: 'Info and Relationships',
          principle: 'perceivable',
          severity: 'error',
          scope: 'block',
          pageId: p.id,
          pageNo,
          block: bi,
          title: `Page ${pageNo}, Block ${bi + 1}: broken LaTeX syntax`,
          detail: lWarns[0],
          suggestion: 'Fix the delimiter/brace mismatch or re-read this block with the model.',
          fixMode: 'model',
          fixAction: 'model-repair-block',
        });
      }

      // Naked LaTeX outside $...$
      const naked = findNakedLatex(txt);
      if (naked.length) {
        push({
          ruleId: 'math-integrity',
          wcag: '1.3.1',
          wcagName: 'Info and Relationships',
          principle: 'perceivable',
          severity: 'error',
          scope: 'block',
          pageId: p.id,
          pageNo,
          block: bi,
          title: `Page ${pageNo}, Block ${bi + 1}: LaTeX command outside math delimiters`,
          detail: `Found ${naked.slice(0, 3).join(', ')} outside $…$; it will render as raw code instead of accessible MathML.`,
          suggestion: 'Wrap the math expression in $…$ or $$…$$, or repair with the model.',
          fixMode: 'model',
          fixAction: 'model-repair-block',
        });
      }

      // Color-only math cue without accompanying note or underbrace
      const { math } = protectMath(txt);
      const hasMathColor = math.some((m) => MATH_COLOR_RE.test(m.tex));
      if (hasMathColor) {
        const hasTextAnnotation = /\[\[\s*note\b|\\(?:underbrace|overbrace)\b|\\text\s*\{/i.test(txt);
        if (!hasTextAnnotation) {
          push({
            ruleId: 'color-cue',
            wcag: '1.4.1',
            wcagName: 'Use of Color',
            principle: 'perceivable',
            severity: 'warning',
            scope: 'block',
            pageId: p.id,
            pageNo,
            block: bi,
            title: `Page ${pageNo}, Block ${bi + 1}: color used inside math without text cue`,
            detail: 'Colored terms inside LaTeX (\\color{…}) are not conveyed to screen readers or color-blind users without a text label.',
            suggestion: 'Add a [[note: term | reason]] or \\underbrace label explaining why the term is colored.',
            fixMode: 'model',
            fixAction: 'model-color-note',
          });
        }
      }

      // [illegible] markers
      const illegibles = (txt.match(/\[\s*illegible\s*\]/gi) ?? []).length;
      if (illegibles > 0) {
        push({
          ruleId: 'readability',
          wcag: '3.1.2 / 3.3',
          wcagName: 'Understandable Content',
          principle: 'understandable',
          severity: 'warning',
          scope: 'block',
          pageId: p.id,
          pageNo,
          block: bi,
          title: `Page ${pageNo}, Block ${bi + 1}: ${illegibles} [illegible] placeholder${illegibles > 1 ? 's' : ''}`,
          detail: 'Unresolved [illegible] spots leave gaps in the notes for students.',
          suggestion: 'Inspect the highlighted scan region and fill in the text, or ask the model to re-read this block.',
          fixMode: 'model',
          fixAction: 'model-repair-block',
        });
      }

      // Unrecognized [[...]] markup
      if (hasBrokenMarkup(txt)) {
        push({
          ruleId: 'readability',
          wcag: '3.1.2 / 3.3',
          wcagName: 'Understandable Content',
          principle: 'understandable',
          severity: 'error',
          scope: 'block',
          pageId: p.id,
          pageNo,
          block: bi,
          title: `Page ${pageNo}, Block ${bi + 1}: unrecognized [[…]] markup`,
          detail: 'Broken or unknown [[…]] tags leak into the exported page as raw bracket syntax.',
          suggestion: 'Fix or strip the broken [[…]] tag.',
          fixMode: 'auto',
          fixAction: 'strip-broken-markup',
        });
      }

      // Tables in block without explicit caption
      const lines = txt.split('\n');
      const tableSepIdx = lines.findIndex(
        (l, li) => li > 0 && lines[li - 1].trim().startsWith('|') && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l),
      );
      if (tableSepIdx >= 1) {
        const beforeLine = lines[tableSepIdx - 2]?.trim() ?? '';
        const hasCaption = /^(?:\*\*(.+?)\*\*|caption:\s*(.+))$/i.test(beforeLine);
        if (!hasCaption) {
          push({
            ruleId: 'tables',
            wcag: '1.3.1',
            wcagName: 'Info and Relationships',
            principle: 'perceivable',
            severity: 'info',
            scope: 'block',
            pageId: p.id,
            pageNo,
            block: bi,
            title: `Page ${pageNo}, Block ${bi + 1}: table has no caption`,
            detail: 'Tables with a concise <caption> are easier to identify in screen-reader table lists.',
            suggestion: 'Add a bold title line right above the table, or generate one with the model.',
            fixMode: 'model',
            fixAction: 'model-table-caption',
          });
        }
        // Empty header cell check
        const headCells = lines[tableSepIdx - 1]
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
        if (headCells.some((c) => !c)) {
          push({
            ruleId: 'tables',
            wcag: '1.3.1',
            wcagName: 'Info and Relationships',
            principle: 'perceivable',
            severity: 'error',
            scope: 'block',
            pageId: p.id,
            pageNo,
            block: bi,
            title: `Page ${pageNo}, Block ${bi + 1}: empty table header cell`,
            detail: 'Every column header (<th>) needs a label so screen readers can announce each cell’s column.',
            suggestion: 'Fill in the blank header cell in the Markdown pipe table.',
            fixMode: 'manual',
          });
        }
      }
    });

    // Live MathJax merror count from preview if available
    const mjErrors = opts.mathErrorsByPage?.[p.id] ?? 0;
    if (mjErrors > 0) {
      push({
        ruleId: 'math-integrity',
        wcag: '1.3.1',
        wcagName: 'Info and Relationships',
        principle: 'perceivable',
        severity: 'error',
        scope: 'page',
        pageId: p.id,
        pageNo,
        title: `Page ${pageNo}: ${mjErrors} MathJax render error${mjErrors > 1 ? 's' : ''}`,
        detail: 'MathJax reported an invalid macro or syntax error (merror), so screen-reader MathML may be incomplete.',
        suggestion: 'Open the page and inspect the red equation in the preview to correct the LaTeX.',
        fixMode: 'manual',
      });
    }
  });

  /* ---------------- 3. Rendered HTML / LMS output verification ---------------- */
  const exportOpts = {
    title: opts.title,
    titleFromFileName: opts.titleFromFileName,
    lang: lang || 'en',
    pageMarkers: opts.pageMarkers ?? true,
    look,
  };
  const renderedHtml = format === 'lms' ? buildLmsHtmlSnippet(donePages, exportOpts) : buildDocument(donePages, exportOpts);

  if (format !== 'lms') {
    const titleMatch = renderedHtml.match(/<title>([\s\S]*?)<\/title>/i);
    if (titleMatch && /\\[a-zA-Z]+/.test(titleMatch[1])) {
      push({
        ruleId: 'page-title',
        wcag: '2.4.2',
        wcagName: 'Page Titled',
        principle: 'operable',
        severity: 'error',
        scope: 'document',
        title: 'Rendered <title> contains raw LaTeX',
        detail: `The HTML <title> ("${titleMatch[1]}") still contains backslash commands.`,
        suggestion: 'Clean LaTeX out of the document title.',
        fixMode: 'auto',
        fixAction: 'clean-title',
      });
    }

    if (!renderedHtml.includes('class="skip-link"') || !/<main\b[^>]*\bid="main"[^>]*\btabindex="-1"/i.test(renderedHtml)) {
      push({
        ruleId: 'keyboard-bypass',
        wcag: '2.4.1',
        wcagName: 'Bypass Blocks',
        principle: 'operable',
        severity: 'error',
        scope: 'document',
        title: 'Skip link or focusable <main> landmark missing',
        detail: 'Keyboard users need a working skip link targeting <main id="main" tabindex="-1">.',
        suggestion: 'Ensure the HTML shell includes the skip link and focusable main landmark.',
        fixMode: 'manual',
      });
    }

    if (!renderedHtml.includes("el.setAttribute('tabindex', '0')")) {
      push({
        ruleId: 'keyboard-bypass',
        wcag: '2.1.1',
        wcagName: 'Keyboard',
        principle: 'operable',
        severity: 'error',
        scope: 'document',
        title: 'Display equations are not keyboard-focusable for scrolling',
        detail: 'Wide display equations need tabindex="0" so keyboard users can scroll horizontally.',
        suggestion: 'Ensure MathJax startup assigns tabindex="0" to display math containers.',
        fixMode: 'manual',
      });
    }
  }

  // Heading hierarchy in emitted HTML
  const bodySlice = format === 'lms' ? renderedHtml : (renderedHtml.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? renderedHtml);
  const bodyNoScriptStyle = bodySlice
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  const emittedHeadings = [...bodyNoScriptStyle.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map((m) => ({
    level: Number(m[1]),
    text: stripTags(m[2]),
  }));

  if (format === 'lms' && emittedHeadings.some((h) => h.level === 1)) {
    push({
      ruleId: 'headings',
      wcag: '1.3.1',
      wcagName: 'Info and Relationships',
      principle: 'robust',
      severity: 'error',
      scope: 'document',
      title: 'LMS HTML snippet contains an <h1>',
      detail: 'Canvas/Brightspace pages already provide an <h1>; an extra <h1> disrupts document structure.',
      suggestion: 'Demote snippet headings so the highest heading inside the snippet is <h2>.',
      fixMode: 'manual',
    });
  } else if (format !== 'lms') {
    const h1Count = emittedHeadings.filter((h) => h.level === 1).length;
    if (h1Count !== 1) {
      push({
        ruleId: 'headings',
        wcag: '1.3.1',
        wcagName: 'Info and Relationships',
        principle: 'robust',
        severity: 'error',
        scope: 'document',
        title: `Document has ${h1Count} <h1> elements (expected 1)`,
        detail: 'A standalone accessible document should have exactly one <h1> main title.',
        suggestion: 'Keep one document <h1> and use <h2>+ for page sections.',
        fixMode: 'manual',
      });
    }
  }

  // Duplicate landmark aria-labels
  const regionLabels = new Map<string, number>();
  for (const rm of bodyNoScriptStyle.matchAll(/role="region"[^>]*\baria-label="([^"]+)"/gi)) {
    const lbl = rm[1].trim();
    regionLabels.set(lbl, (regionLabels.get(lbl) ?? 0) + 1);
  }
  for (const [lbl, cnt] of regionLabels) {
    if (cnt > 1) {
      push({
        ruleId: 'landmarks',
        wcag: '1.3.1',
        wcagName: 'Info and Relationships',
        principle: 'robust',
        severity: 'warning',
        scope: 'document',
        title: `Duplicate region label "${lbl}" (${cnt}×)`,
        detail: 'Identical landmark labels make it hard for screen-reader users to distinguish regions.',
        suggestion: 'Give each boxed note or table a distinct label or caption.',
        fixMode: 'manual',
      });
    }
  }

  // Duplicate element IDs & SVG/IMG name-role-value
  const idCounts = new Map<string, number>();
  for (const idm of bodyNoScriptStyle.matchAll(/\bid="([^"]+)"/gi)) {
    idCounts.set(idm[1], (idCounts.get(idm[1]) ?? 0) + 1);
  }
  const dupIds = [...idCounts.entries()].filter(([, c]) => c > 1).map(([id]) => id);
  if (dupIds.length) {
    push({
      ruleId: 'name-role-value',
      wcag: '4.1.1 / 4.1.2',
      wcagName: 'Name, Role, Value',
      principle: 'robust',
      severity: 'error',
      scope: 'document',
      title: `Duplicate element id(s): ${dupIds.slice(0, 3).join(', ')}`,
      detail: 'Duplicate IDs break ARIA references (aria-labelledby / aria-describedby) and skip links.',
      suggestion: 'Ensure every figure and page section has a unique ID.',
      fixMode: 'manual',
    });
  }

  // SVG contrast check (text fill >= 4.5:1, strokes >= 3.0:1 against white #fff)
  for (const svgMatch of bodyNoScriptStyle.matchAll(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi)) {
    const svg = svgMatch[0];
    for (const tm of svg.matchAll(/<text\b[^>]*\bfill="(#[0-9a-f]{3,6})"/gi)) {
      const ratio = contrastRatio(tm[1], '#ffffff');
      if (ratio !== null && ratio < 4.5) {
        push({
          ruleId: 'contrast',
          wcag: '1.4.3',
          wcagName: 'Contrast (Minimum)',
          principle: 'perceivable',
          severity: 'error',
          scope: 'document',
          title: `SVG text color ${tm[1]} fails 4.5:1 contrast (${ratio.toFixed(2)}:1)`,
          detail: 'Low-contrast text inside a figure SVG is difficult to read for users with low vision.',
          suggestion: 'Use a darker WCAG AA ink shade (≥ 4.5:1 against white).',
          fixMode: 'manual',
        });
        break;
      }
    }
    for (const sm of svg.matchAll(/\bstroke="(#[0-9a-f]{3,6})"/gi)) {
      const ratio = contrastRatio(sm[1], '#ffffff');
      if (ratio !== null && ratio < 3.0) {
        push({
          ruleId: 'contrast',
          wcag: '1.4.11',
          wcagName: 'Non-text Contrast',
          principle: 'perceivable',
          severity: 'error',
          scope: 'document',
          title: `SVG stroke color ${sm[1]} fails 3:1 contrast (${ratio.toFixed(2)}:1)`,
          detail: 'Graphical curves and axes need at least 3:1 contrast against the white background.',
          suggestion: 'Use a darker curve/stroke color (≥ 3:1 against white).',
          fixMode: 'manual',
        });
        break;
      }
    }
  }

  // Raw markdown fences accidentally emitted
  if (/```/.test(bodyNoScriptStyle)) {
    push({
      ruleId: 'readability',
      wcag: '3.1.2',
      wcagName: 'Readable Content',
      principle: 'understandable',
      severity: 'error',
      scope: 'document',
      title: 'Stray Markdown code fence (```) in output',
      detail: 'Unstripped Markdown fences appear as literal backticks in the exported HTML.',
      suggestion: 'Remove the stray ``` fence from the page source.',
      fixMode: 'auto',
      fixAction: 'strip-broken-markup',
    });
  }

  /* ---------------- 4. Compute POUR scores & overall score ---------------- */
  const counts = {
    errors: findings.filter((f) => f.severity === 'error').length,
    warnings: findings.filter((f) => f.severity === 'warning').length,
    infos: findings.filter((f) => f.severity === 'info').length,
    autoFixable: findings.filter((f) => f.fixMode === 'auto').length,
    modelFixable: findings.filter((f) => f.fixMode === 'model').length,
  };

  const checks: A11yCheckSummary[] = CHECK_CATALOG.map((c) => {
    const matching = findings.filter((f) => f.ruleId === c.id);
    const blockingOrWarn = matching.filter((f) => f.severity !== 'info').length;
    return { ...c, passed: blockingOrWarn === 0, count: matching.length };
  });

  const principleList: A11yPrinciple[] = ['perceivable', 'operable', 'understandable', 'robust'];
  const principles = {} as Record<A11yPrinciple, PrincipleScore>;
  for (const pr of principleList) {
    const pf = findings.filter((f) => f.principle === pr);
    const pChecks = checks.filter((c) => c.principle === pr);
    const errors = pf.filter((f) => f.severity === 'error').length;
    const warnings = pf.filter((f) => f.severity === 'warning').length;
    const infos = pf.filter((f) => f.severity === 'info').length;
    const deduction = Math.min(100, errors * 18 + warnings * 6 + infos * 2);
    principles[pr] = {
      score: Math.max(0, 100 - deduction),
      errors,
      warnings,
      infos,
      passed: pChecks.filter((c) => c.passed).length,
      total: pChecks.length,
    };
  }

  const avg =
    (principles.perceivable.score * 0.35 +
      principles.operable.score * 0.2 +
      principles.understandable.score * 0.2 +
      principles.robust.score * 0.25);
  let score = Math.round(avg);
  // Honest AA gate: any unresolved AA blocker caps the headline score below 80.
  if (counts.errors > 0) score = Math.min(score, 79);

  const grade: A11yReport['grade'] = counts.errors > 0 ? 'fail' : score >= 90 && counts.warnings === 0 ? 'pass' : 'review';
  const label =
    grade === 'pass'
      ? 'WCAG 2.2 AA Ready'
      : grade === 'review'
        ? 'Needs Quick Review'
        : `${counts.errors} AA Blocker${counts.errors === 1 ? '' : 's'} Found`;

  const manualReminders = [
    'Verify each figure’s alt text accurately describes what is drawn against the original scan.',
    'Check two-column or margin notes read in the intended teaching order.',
    'Confirm handwritten symbols with look-alikes (t vs +, 1 vs l, u vs v, x vs ×) match the original.',
  ];

  return {
    score,
    grade,
    label,
    counts,
    principles,
    checks,
    findings,
    manualReminders,
    format,
    look,
    auditedPages: donePages.length,
  };
}

/** Concise plain-text summary for CLI output and logs. */
export function formatA11ySummaryText(report: A11yReport): string {
  const lines = [
    `WCAG 2.2 AA Score Card: ${report.score}/100 (${report.label}) — ${report.auditedPages} page(s)`,
    `  Perceivable: ${report.principles.perceivable.score}/100 | Operable: ${report.principles.operable.score}/100 | Understandable: ${report.principles.understandable.score}/100 | Robust: ${report.principles.robust.score}/100`,
    `  Findings: ${report.counts.errors} blocker(s), ${report.counts.warnings} warning(s), ${report.counts.infos} suggestion(s)`,
  ];
  for (const f of report.findings.slice(0, 12)) {
    const tag = f.severity === 'error' ? 'BLOCKER' : f.severity === 'warning' ? 'WARN' : 'INFO';
    lines.push(`  [${tag} WCAG ${f.wcag}] ${f.title} -> ${f.suggestion}`);
  }
  if (report.findings.length > 12) {
    lines.push(`  …and ${report.findings.length - 12} more item(s).`);
  }
  return lines.join('\n');
}

/** Full Markdown Accessibility Score Card report suitable for sharing or archiving. */
export function formatA11yReportMarkdown(report: A11yReport, title: string): string {
  const lines: string[] = [
    `# Accessibility Score Card (WCAG 2.2 Level AA): ${title.trim() || 'Untitled Notes'}`,
    '',
    `- **Overall Score:** ${report.score}/100 (${report.label})`,
    `- **Pages Audited:** ${report.auditedPages}`,
    `- **Export Target:** ${report.format.toUpperCase()} (${report.look})`,
    `- **Counts:** ${report.counts.errors} blocker(s), ${report.counts.warnings} warning(s), ${report.counts.infos} suggestion(s)`,
    '',
    '## POUR Breakdown',
    '',
    '| Principle | Score | Passed Checks | Blockers | Warnings |',
    '| --- | --- | --- | --- | --- |',
    ...(['perceivable', 'operable', 'understandable', 'robust'] as A11yPrinciple[]).map((p) => {
      const s = report.principles[p];
      const name = p.charAt(0).toUpperCase() + p.slice(1);
      return `| ${name} | ${s.score}/100 | ${s.passed}/${s.total} | ${s.errors} | ${s.warnings} |`;
    }),
    '',
    '## Automated Checks',
    '',
    ...report.checks.map((c) => `- [${c.passed ? 'x' : ' '}] **WCAG ${c.wcag}** — ${c.label}${c.count ? ` (${c.count} item${c.count === 1 ? '' : 's'})` : ''}`),
  ];

  if (report.findings.length) {
    lines.push('', '## Detailed Findings & Suggested Fixes', '');
    for (const f of report.findings) {
      const sev = f.severity === 'error' ? 'Blocker' : f.severity === 'warning' ? 'Warning' : 'Suggestion';
      lines.push(`### ${sev} · WCAG ${f.wcag} (${f.wcagName}) — ${f.title}`);
      lines.push(`- **Why it matters:** ${f.detail}`);
      lines.push(`- **Suggested fix (${f.fixMode}):** ${f.suggestion}`);
      lines.push('');
    }
  }

  lines.push('## Human Verification Reminders', '');
  for (const r of report.manualReminders) lines.push(`- [ ] ${r}`);
  lines.push('');
  return lines.join('\n');
}
