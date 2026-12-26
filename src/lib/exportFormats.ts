import type { Figure, Page } from '../types.ts';
import { buildCardsDocument, pageHtml, polishAlt, resolveTitle, type ExportOptions } from './exportHtml.ts';
import { placeSvg, redrawState, shownAs } from './figureRedraw.ts';
import { INK_COLORS, clapTextLabels, composeNotes, protectMath, type MathToken, type RenderContext } from './markdown.ts';

/**
 * Multi-format publishing exports (Markdown, Overleaf LaTeX, and Canvas/Brightspace
 * paste-ready HTML), alongside standard standalone HTML. Zero DOM dependencies so
 * both the browser UI and Node CLI run identically.
 */

export type ExportFormat = 'html' | 'lms' | 'tex' | 'md';

const INK_NAMES = Object.keys(INK_COLORS).join('|');
const PH_OPEN = '\u0001';
const PH_RE = /\u0001(\d+)\u0002/g;
const PH_LINE = /^\s*\u0001(\d+)\u0002\s*$/;

const STANDALONE_DISPLAY_ENV =
  /^\s*\\begin\{(align\*?|equation\*?|gather\*?|multline\*?|eqnarray\*?)\}[\s\S]*\\end\{\1\}\s*$/;

/* ---------------------------------------------------------------------------------
 * 1. Clean Portable Markdown (.md)
 * ------------------------------------------------------------------------------- */

function figureMarkdown(fig: Figure | undefined, pageNo: number): string {
  if (!fig) return '';
  const alt = polishAlt(fig.alt).replace(/[\[\]]/g, '');
  const show = shownAs(fig);
  const state = redrawState(fig);
  const parts: string[] = [];

  if (show !== 'image' && state.kind === 'ready') {
    const svg = placeSvg(state.result.svg, `fig-${pageNo}-${fig.id}`);
    const svgUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    parts.push(`![${alt}](${svgUri})`);
    if (show === 'both' && fig.src) {
      parts.push(`<details>\n<summary>Original sketch</summary>\n\n![Original hand-drawn sketch. ${alt}](${fig.src})\n\n</details>`);
    }
  } else if (fig.src) {
    parts.push(`![${alt}](${fig.src})`);
  }

  const capText = fig.caption.trim() || (fig.title?.trim() ?? '');
  if (capText) parts.push(`*Figure ${pageNo}.${fig.id}: ${capText.replace(/\s*\n\s*/g, ' ')}*`);

  const desc =
    fig.description?.trim() || (show !== 'image' && state.kind === 'ready' ? state.result.alt.markdown.trim() : '');
  if (desc) {
    parts.push(`<details>\n<summary>Detailed description</summary>\n\n${desc}\n\n</details>`);
  }
  return parts.join('\n\n');
}

function inlineNotesToMarkdown(s: string): string {
  let t = s;
  t = t.replace(/<u>([\s\S]+?)<\/u>/gi, '**$1**');
  t = t.replace(new RegExp(`\\[\\[\\s*(?:${INK_NAMES})\\s*:\\s*([\\s\\S]+?)\\s*\\]\\]`, 'gi'), '*$1*');
  t = t.replace(new RegExp(`\\\\textcolor\\s*\\{(?:${INK_NAMES})\\}\\s*\\{([^{}]+)\\}`, 'gi'), '*$1*');
  t = t.replace(/\[\[\s*(?:where|note)\s*:\s*([\s\S]+?)\s*\]\]/gi, (_, inner: string) => `*${inner.replace(/\*+/g, '').trim()}*`);
  return t;
}

function pageMarkdown(page: Page, pageNo: number): string {
  const composed = composeNotes(page.source.replace(/\r\n?/g, '\n'), 'prose');
  const { text, math } = protectMath(composed);
  const lines = text.split('\n');
  const out: string[] = [];
  let inBox = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[\[(?:columns|next|\/columns|CLEAR)\]\]$/i.test(trimmed)) continue;

    const boxStart = trimmed.match(/^\[\[\s*box(?:\s*:\s*([^\]]*))?\s*\]\]$/i);
    if (boxStart) {
      inBox = true;
      const heading = boxStart[1]?.trim();
      if (heading) out.push(`> **${inlineNotesToMarkdown(heading)}**`);
      continue;
    }
    if (/^\[\[\s*\/box\s*\]\]$/i.test(trimmed)) {
      inBox = false;
      out.push('');
      continue;
    }

    const fig = trimmed.match(/^\[\[\s*FIGURE\s+(\d+)\s*\]\]$/i);
    if (fig) {
      const rendered = figureMarkdown(
        page.figures.find((f) => f.id === Number(fig[1])),
        pageNo,
      );
      if (rendered) {
        if (inBox) {
          out.push(...rendered.split('\n').map((l) => `> ${l}`));
        } else {
          out.push(rendered);
        }
      }
      continue;
    }

    const clean = inlineNotesToMarkdown(line);
    out.push(inBox ? (clean.trim() ? `> ${clean}` : '>') : clean);
  }

  return out
    .join('\n')
    .replace(PH_RE, (_, rawIdx: string) => {
      const m = math[Number(rawIdx)];
      if (!m) return '';
      if (m.tex === '\\$') return '\\$';
      return m.display ? `$$\n${m.tex}\n$$` : `$${m.tex}$`;
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Exports converted notes as clean, portable Markdown with standard $...$ / $$...$$ math. */
export function buildMarkdownDocument(inputPages: Page[], opts: ExportOptions): string {
  const resolved = resolveTitle(inputPages, opts.title, opts.titleFromFileName);
  const pages = resolved.pages;
  const docTitle = (resolved.title.trim() || 'Notes').replace(/\s+/g, ' ');
  const parts: string[] = [`# ${docTitle}`];
  const n = pages.length;

  pages.forEach((p, i) => {
    const body = pageMarkdown(p, i + 1);
    if (!body) return;
    if (opts.pageMarkers && n > 1) parts.push(`---\n\n*Page ${i + 1} of ${n}*\n\n${body}`);
    else if (i > 0 && n > 1) parts.push(`---\n\n${body}`);
    else parts.push(body);
  });

  return `${parts.join('\n\n').trim()}\n`;
}

/* ---------------------------------------------------------------------------------
 * 2. Standalone Compilable LaTeX (.tex for Overleaf / pdflatex)
 * ------------------------------------------------------------------------------- */

function escapeLatexText(s: string): string {
  return s
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([#$%&_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
}

function prepareLatexMath(tex: string): string {
  const named = tex.replace(
    new RegExp(`\\\\(color|textcolor)\\s*\\{\\s*(${INK_NAMES})\\s*\\}`, 'gi'),
    (_, cmd: string, c: string) => `\\${cmd}{ink${c.toLowerCase()}}`,
  );
  return clapTextLabels(named);
}

function restoreLatexMath(s: string, math: MathToken[]): string {
  return s.replace(PH_RE, (_, rawIdx: string) => {
    const m = math[Number(rawIdx)];
    if (!m) return '';
    if (m.tex === '\\$') return '\\$';
    const baseTex = m.display ? m.tex : m.tex.replace(/\\(begin|end)\{(align|gather)\*?\}/g, '\\$1{$2ed}');
    const tex = prepareLatexMath(baseTex);
    if (!m.display) return `$${tex}$`;
    if (STANDALONE_DISPLAY_ENV.test(tex)) return tex;
    return `\\[\n${tex}\n\\]`;
  });
}

function latexInline(input: string): string {
  // Single shared hold table for this line so arbitrarily nested marks resolve cleanly.
  const segments: string[] = [];
  const hold = (val: string) => {
    segments.push(val);
    return `\u0003${segments.length - 1}\u0004`;
  };

  const convert = (s: string, escapePlain: boolean): string => {
    let t = s.replace(/`([^`]+)`/g, (_, code: string) => hold(`\\texttt{${escapeLatexText(code)}}`));
    t = t.replace(/<u>([\s\S]+?)<\/u>/gi, (_, inner: string) => hold(`\\uline{${convert(inner, true)}}`));
    t = t.replace(
      new RegExp(`\\[\\[\\s*(${INK_NAMES})\\s*:\\s*([\\s\\S]+?)\\s*\\]\\]`, 'gi'),
      (_, c: string, inner: string) => hold(`\\textcolor{ink${c.toLowerCase()}}{\\textit{${convert(inner, true)}}}`),
    );
    t = t.replace(
      new RegExp(`\\\\textcolor\\s*\\{(${INK_NAMES})\\}\\s*\\{([^{}]+)\\}`, 'gi'),
      (_, c: string, inner: string) => hold(`\\textcolor{ink${c.toLowerCase()}}{\\textit{${convert(inner, true)}}}`),
    );
    t = t.replace(/\[\[\s*(?:where|note)\s*:\s*([\s\S]+?)\s*\]\]/gi, (_, inner: string) =>
      hold(`\\textit{${convert(inner, true)}}`),
    );
    t = t.replace(/\*\*(?!\s)(.+?)(?<!\s)\*\*/g, (_, inner: string) => hold(`\\textbf{${convert(inner, true)}}`));
    t = t.replace(/__(?!\s)(.+?)(?<!\s)__/g, (_, inner: string) => hold(`\\textbf{${convert(inner, true)}}`));
    t = t.replace(/(?<![\w*])\*(?![\s*])(.+?)(?<![\s*])\*(?![\w*])/g, (_, inner: string) =>
      hold(`\\textit{${convert(inner, true)}}`),
    );
    t = t.replace(/(?<![\w_])_(?![\s_])(.+?)(?<![\s_])_(?![\w_])/g, (_, inner: string) =>
      hold(`\\textit{${convert(inner, true)}}`),
    );
    if (!escapePlain) return t;
    const parts = t.split(/(\u0003\d+\u0004|\u0001\d+\u0002)/g);
    return parts
      .map((part) => (part.startsWith('\u0003') || part.startsWith(PH_OPEN) ? part : escapeLatexText(part)))
      .join('');
  };

  let res = convert(input, true);
  while (/\u0003\d+\u0004/.test(res)) {
    res = res.replace(/\u0003(\d+)\u0004/g, (_, idx: string) => segments[Number(idx)] ?? '');
  }
  return res;
}

function latexProse(s: string): string {
  const { text, math } = protectMath(s);
  return restoreLatexMath(latexInline(text), math);
}

function figureLatex(fig: Figure | undefined, pageNo: number): string {
  if (!fig) return '';
  const alt = polishAlt(fig.alt);
  const cap = fig.caption.trim() || fig.title?.trim() || alt;
  const imgName = `fig-p${pageNo}-${fig.id}.png`;
  const lines = [
    '\\begin{figure}[htbp]',
    '\\centering',
    `% To embed the cropped figure image in Overleaf, upload ${imgName} and uncomment the line below:`,
    `% \\includegraphics[width=0.68\\linewidth]{${imgName}}`,
    `\\fbox{\\parbox{0.82\\linewidth}{\\small\\textbf{Figure ${pageNo}.${fig.id}:} ${escapeLatexText(alt)}}}`,
    `\\caption{${latexProse(cap.replace(/\s*\n\s*/g, ' '))}}`,
  ];
  const desc = fig.description?.trim();
  if (desc) {
    lines.push(
      `\\par\\smallskip\\begin{minipage}{0.88\\linewidth}\\footnotesize\\textit{Detailed description:} ${latexProse(desc.replace(/\s*\n+\s*/g, ' '))}\\end{minipage}`,
    );
  }
  lines.push('\\end{figure}');
  return lines.join('\n');
}

const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const LIST_ITEM_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const splitPipeRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());

function pageLatex(page: Page, pageNo: number): string {
  const composed = composeNotes(page.source.replace(/\r\n?/g, '\n'), 'prose');
  const { text, math } = protectMath(composed);
  const lines = text.split('\n');
  const out: string[] = [];
  let para: string[] = [];
  const lists: { indent: number; env: 'itemize' | 'enumerate' }[] = [];
  let boxOpen = 0;

  const flushPara = () => {
    if (!para.length) return;
    out.push(para.map((l) => latexInline(l)).join(' \\\\\n') + '\n');
    para = [];
  };
  const closeLists = (to = 0) => {
    while (lists.length > to) {
      out.push(`\\end{${lists.pop()!.env}}`);
    }
  };
  const closeBlocks = () => {
    flushPara();
    closeLists();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      flushPara();
      const next = lines.slice(i + 1).find((l) => l.trim());
      if (!next || !LIST_ITEM_RE.test(next)) closeLists();
      continue;
    }

    if (/^\[\[(?:columns|next|\/columns|CLEAR)\]\]$/i.test(trimmed)) continue;

    const boxStart = trimmed.match(/^\[\[\s*box(?:\s*:\s*([^\]]*))?\s*\]\]$/i);
    if (boxStart) {
      closeBlocks();
      boxOpen++;
      const label = boxStart[1]?.trim();
      out.push(label ? `\\begin{notebox}[${latexInline(label)}]` : '\\begin{notebox}');
      continue;
    }
    if (/^\[\[\s*\/box\s*\]\]$/i.test(trimmed)) {
      closeBlocks();
      if (boxOpen > 0) {
        out.push('\\end{notebox}');
        boxOpen--;
      }
      continue;
    }

    const fig = trimmed.match(/^\[\[\s*FIGURE\s+(\d+)\s*\]\]$/i);
    if (fig) {
      closeBlocks();
      const block = figureLatex(
        page.figures.find((f) => f.id === Number(fig[1])),
        pageNo,
      );
      if (block) out.push(block);
      continue;
    }

    const disp = line.match(PH_LINE);
    if (disp && math[Number(disp[1])]?.display) {
      closeBlocks();
      out.push(disp[0].trim());
      continue;
    }

    const h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      closeBlocks();
      const depth = h[1].length;
      const cmd = depth <= 1 ? '\\section*' : depth === 2 ? '\\subsection*' : '\\subsubsection*';
      out.push(`${cmd}{${latexInline(h[2])}}`);
      continue;
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      closeBlocks();
      out.push('\\par\\medskip\\hrule\\medskip\\par');
      continue;
    }

    if (trimmed.startsWith('|') && TABLE_SEP_RE.test(lines[i + 1] ?? '')) {
      closeBlocks();
      const head = splitPipeRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(splitPipeRow(lines[i++]));
      i--;
      const cols = Math.max(1, head.length);
      const spec = 'l'.repeat(cols);
      out.push(
        `\\begin{center}\n\\begin{tabular}{${spec}}\n\\toprule\n` +
          `${head.map((c) => `\\textbf{${latexInline(c)}}`).join(' & ')} \\\\\n\\midrule\n` +
          rows.map((r) => `${Array.from({ length: cols }, (_, k) => latexInline(r[k] ?? '')).join(' & ')} \\\\`).join('\n') +
          `\n\\bottomrule\n\\end{tabular}\n\\end{center}`,
      );
      continue;
    }

    if (/^\s*>/.test(line)) {
      closeBlocks();
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      i--;
      out.push(`\\begin{quote}\n${quote.map((l) => latexInline(l)).join(' \\\\\n')}\n\\end{quote}`);
      continue;
    }

    const li = line.match(LIST_ITEM_RE);
    if (li) {
      flushPara();
      const indent = li[1].replace(/\t/g, '    ').length;
      const env: 'itemize' | 'enumerate' = /\d/.test(li[2]) ? 'enumerate' : 'itemize';
      while (lists.length && indent < lists[lists.length - 1].indent) closeLists(lists.length - 1);
      const top = lists[lists.length - 1];
      if (!top || indent > top.indent) {
        out.push(`\\begin{${env}}`);
        lists.push({ indent, env });
      } else if (top.env !== env) {
        out.push(`\\end{${top.env}}`, `\\begin{${env}}`);
        top.env = env;
      }
      out.push(`  \\item ${latexInline(li[3])}`);
      continue;
    }

    closeLists();
    para.push(trimmed);
  }

  closeBlocks();
  while (boxOpen-- > 0) out.push('\\end{notebox}');

  return restoreLatexMath(out.join('\n'), math).replace(/\n{3,}/g, '\n\n').trim();
}

/** Exports converted notes as a standalone, Overleaf-compilable LaTeX (.tex) article. */
export function buildLatexDocument(inputPages: Page[], opts: ExportOptions): string {
  const resolved = resolveTitle(inputPages, opts.title, opts.titleFromFileName);
  const pages = resolved.pages;
  const rawTitle = resolved.title.trim() || 'Notes';
  const texTitle = latexProse(rawTitle);

  const colorDefs = Object.entries(INK_COLORS)
    .map(([name, hex]) => `\\definecolor{ink${name}}{HTML}{${hex.slice(1)}}`)
    .join('\n');

  const bodyChunks: string[] = [];
  const n = pages.length;
  pages.forEach((p, i) => {
    const content = pageLatex(p, i + 1);
    if (!content) return;
    if (opts.pageMarkers && n > 1) {
      bodyChunks.push(`% --- Page ${i + 1} of ${n} ---\n\\subsection*{Page ${i + 1} of ${n}}\n${content}`);
    } else {
      bodyChunks.push(content);
    }
  });

  return `% Generated by Ink2Web Lite — upload to Overleaf or compile with pdflatex
\\documentclass[11pt]{article}
\\usepackage[utf8]{inputenc}
\\usepackage[T1]{fontenc}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb,mathtools,graphicx,xcolor,booktabs,hyperref}
\\usepackage[normalem]{ulem}

${colorDefs}
\\definecolor{noteaccent}{HTML}{4F46E5}
\\definecolor{notebg}{HTML}{F8FAFC}

\\newsavebox{\\noteboxsave}
\\newenvironment{notebox}[1][Highlighted note]{%
  \\begin{lrbox}{\\noteboxsave}%
  \\begin{minipage}{\\dimexpr\\linewidth-2\\fboxsep-2\\fboxrule\\relax}%
  \\textbf{#1}\\par\\smallskip
}{%
  \\end{minipage}%
  \\end{lrbox}%
  \\par\\medskip\\noindent\\fcolorbox{noteaccent}{notebg}{\\usebox{\\noteboxsave}}\\par\\medskip
}

\\title{${texTitle}}
\\date{}

\\begin{document}
\\maketitle

${bodyChunks.join('\n\n')}

\\end{document}
`;
}

/* ---------------------------------------------------------------------------------
 * 3. Canvas / Brightspace LMS Paste-Ready HTML (inline styles, no <head>/<script>)
 * ------------------------------------------------------------------------------- */

function addInlineStyle(attrs: string, css: string): string {
  if (/style="([^"]*)"/i.test(attrs)) {
    return attrs.replace(/style="([^"]*)"/i, (_, existing: string) => {
      const sep = existing.trim().endsWith(';') || !existing.trim() ? '' : ';';
      return `style="${existing}${sep}${css}"`;
    });
  }
  return `${attrs} style="${css}"`;
}

function styleTagByClass(html: string, tag: string, classMatch: string | RegExp, css: string): string {
  const re = new RegExp(`<${tag}([^>]*\\bclass="([^"]*)"[^>]*)>`, 'gi');
  return html.replace(re, (full, attrs: string, cls: string) => {
    const hit = typeof classMatch === 'string' ? cls.split(/\s+/).includes(classMatch) : classMatch.test(cls);
    return hit ? `<${tag}${addInlineStyle(attrs, css)}>` : full;
  });
}

function stylePlainTag(html: string, tag: string, css: string): string {
  const re = new RegExp(`<${tag}((?:\\s+[^>]*)?)>`, 'gi');
  return html.replace(re, (_, attrs: string) => `<${tag}${addInlineStyle(attrs, css)}>`);
}

function applyLmsInlineStyles(raw: string): string {
  let out = raw;
  out = styleTagByClass(
    out,
    'section',
    'doc-page',
    'background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:1.5rem 1.75rem;margin-bottom:1.5rem;',
  );
  out = styleTagByClass(out, 'div', 'page-bar', 'border-bottom:1px solid #e2e8f0;padding-bottom:.5rem;margin-bottom:1.25rem;');
  out = styleTagByClass(
    out,
    'span',
    'page-badge',
    'display:inline-block;font-size:.75rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#475569;background:#f1f5f9;padding:.2rem .6rem;border-radius:9999px;border:1px solid #e2e8f0;',
  );
  out = styleTagByClass(out, 'header', 'doc-header', 'border-bottom:2px solid #e2e8f0;padding-bottom:1rem;margin-bottom:1.5rem;');
  out = styleTagByClass(
    out,
    'div',
    'notebox',
    'border-left:4px solid #4f46e5;background:#f8fafc;padding:.9rem 1.15rem;margin:1.25rem 0;border-radius:0 8px 8px 0;border-top:1px solid #cbd5e1;border-right:1px solid #cbd5e1;border-bottom:1px solid #cbd5e1;',
  );
  out = styleTagByClass(
    out,
    'div',
    'side-by-side',
    'display:grid;grid-template-columns:repeat(auto-fit,minmax(16rem,1fr));gap:1.25rem;align-items:start;margin:1.25rem 0;',
  );
  out = styleTagByClass(out, 'div', 'fig-row', 'display:flex;flex-wrap:wrap;gap:1rem;align-items:flex-start;margin:1rem 0;');
  out = styleTagByClass(out, 'div', 'table-wrap', 'overflow-x:auto;margin:1rem 0;');
  out = styleTagByClass(out, 'div', 'math-display', 'margin:1.1rem 0;overflow-x:auto;');
  out = styleTagByClass(
    out,
    'figure',
    'fig',
    'margin:1.25rem auto;max-width:100%;border:1px solid #e2e8f0;border-radius:10px;padding:.75rem;background:#fff;',
  );
  out = stylePlainTag(out, 'figcaption', 'margin-top:.6rem;padding-top:.5rem;border-top:1px solid #e2e8f0;color:#334155;font-size:.9rem;');
  out = stylePlainTag(out, 'img', 'display:block;max-width:100%;height:auto;margin:0 auto;');
  out = stylePlainTag(out, 'table', 'width:100%;border-collapse:collapse;margin:.5rem 0;');
  out = stylePlainTag(out, 'th', 'border:1px solid #cbd5e1;padding:.45rem .7rem;background:#f8fafc;text-align:left;');
  out = stylePlainTag(out, 'td', 'border:1px solid #cbd5e1;padding:.45rem .7rem;text-align:left;');
  out = stylePlainTag(out, 'blockquote', 'border-left:4px solid #4338ca;background:#f8fafc;padding:.75rem 1.1rem;margin:1rem 0;');
  out = styleTagByClass(out, 'strong', 'ul', 'font-weight:600;text-decoration:underline;');
  out = styleTagByClass(out, 'span', 'ink', 'font-style:italic;');
  out = styleTagByClass(
    out,
    'span',
    'sr-only',
    'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;',
  );
  for (const [name, hex] of Object.entries(INK_COLORS)) {
    out = styleTagByClass(out, 'span', `ink-${name}`, `color:${hex};`);
  }
  return out;
}

/** Demotes headings by 1 level (h1->h2 ... h5->h6) so LMS snippets never duplicate the LMS page h1. */
function demoteLmsHeadings(html: string): string {
  return html.replace(/<(\/?)h([1-5])(\b[^>]*)>/gi, (_, slash: string, lvl: string, rest: string) => `<${slash}h${Number(lvl) + 1}${rest}>`);
}

/**
 * Generates a self-contained, inline-styled HTML fragment (no <head>, <style>, or
 * <script>) safe to paste into Canvas, Brightspace, or Moodle HTML editors, while
 * keeping \(...\) and \[...\] LaTeX delimiters intact for native LMS MathJax.
 */
export function buildLmsHtmlSnippet(inputPages: Page[], opts: ExportOptions): string {
  // Reuse buildCardsDocument's <main> inner content so headings, page cards, notes,
  // and MathJax \(...\)/\[...\] rendering match the Web UI identically.
  const full = buildCardsDocument(inputPages, { ...opts, sourceFile: undefined });
  const m = full.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  const inner = (m ? m[1] : inputPages.map((p, i) => pageHtml(p, i + 1, { lastHeading: 1 } as RenderContext, 'cards')).join('\n')).trim();
  const styled = applyLmsInlineStyles(demoteLmsHeadings(inner));
  return `<div style="max-width:52rem;margin:0 auto;color:#0f172a;font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;line-height:1.7;">\n${styled}\n</div>\n`;
}
