// Run: npm test   (Scan shadow normalization, ruled-pad filtering, page box rotation, Markdown/LaTeX/LMS exports, CLI flags)
import assert from 'node:assert/strict';
import type { Box, Page } from '../src/types.ts';
import { parseCliArgs } from '../src/lib/cliArgs.ts';
import { buildLatexDocument, buildLmsHtmlSnippet, buildMarkdownDocument } from '../src/lib/exportFormats.ts';
import { analyzeLayout, buildInkMap } from '../src/lib/layout.ts';
import { enhancePixels, rotateBox90 } from '../src/lib/raster.ts';

function fillRect(rgba: Uint8ClampedArray, w: number, h: number, x0: number, y0: number, x1: number, y1: number, rgb: [number, number, number]) {
  for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
      const i = (y * w + x) * 4;
      rgba[i] = rgb[0];
      rgba[i + 1] = rgb[1];
      rgba[i + 2] = rgb[2];
      rgba[i + 3] = 255;
    }
  }
}

/* ---------------- 1. Local illumination normalization in enhancePixels ---------------- */
{
  const w = 320;
  const h = 240;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Bright left half (240) and shadowed right half (105).
      const bg = x < w / 2 ? 240 : 105;
      const i = (y * w + x) * 4;
      rgba[i] = bg;
      rgba[i + 1] = bg;
      rgba[i + 2] = bg;
      rgba[i + 3] = 255;
    }
  }
  // Dark ink and red annotation inside the shadowed right half.
  fillRect(rgba, w, h, 210, 60, 260, 70, [22, 24, 30]);
  fillRect(rgba, w, h, 210, 140, 260, 150, [95, 20, 18]);

  enhancePixels(rgba, w, h);

  const shadowPaperIdx = (40 * w + 250) * 4;
  assert(rgba[shadowPaperIdx] >= 235 && rgba[shadowPaperIdx + 1] >= 235 && rgba[shadowPaperIdx + 2] >= 235,
    `shadowed paper should normalize white, got (${rgba[shadowPaperIdx]}, ${rgba[shadowPaperIdx + 1]}, ${rgba[shadowPaperIdx + 2]})`);

  const darkInkIdx = (65 * w + 235) * 4;
  const darkLum = (rgba[darkInkIdx] * 299 + rgba[darkInkIdx + 1] * 587 + rgba[darkInkIdx + 2] * 114) / 1000;
  assert(darkLum < 90, `shadowed dark ink should stay dark, got lum=${darkLum}`);

  const redInkIdx = (145 * w + 235) * 4;
  assert(rgba[redInkIdx] - rgba[redInkIdx + 2] > 60,
    `shadowed red ink should keep strong red chroma, got R=${rgba[redInkIdx]} B=${rgba[redInkIdx + 2]}`);
}

/* ---------------- 2. Shadow + dark ruled lines in buildInkMap & analyzeLayout ---------------- */
{
  const w = 800;
  const h = 600;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Smooth uneven desk-lamp shadow dropping from 245 on the left to 115 on the right.
      const bg = Math.round(245 - (130 * x) / (w - 1));
      const i = (y * w + x) * 4;
      rgba[i] = bg;
      rgba[i + 1] = bg;
      rgba[i + 2] = bg;
      rgba[i + 3] = 255;
    }
  }
  // Dark notebook horizontal rules (1 px tall spanning 80% of width).
  for (const ry of [90, 150, 210, 270, 330, 390, 450, 510]) {
    fillRect(rgba, w, h, 80, ry, 720, ry + 1, [45, 55, 80]);
  }
  // Handwriting words on the upper left (matching 12 px stroke height).
  for (let k = 0; k < 4; k++) fillRect(rgba, w, h, 90 + k * 45, 62, 120 + k * 45, 74, [20, 25, 60]);
  for (let k = 0; k < 4; k++) fillRect(rgba, w, h, 90 + k * 45, 118, 120 + k * 45, 130, [20, 25, 60]);

  // Hand-drawn graph crossing ruled lines at y=210, 270, 330 in the shadowed half-transition zone.
  fillRect(rgba, w, h, 220, 160, 224, 355, [15, 20, 50]); // vertical axis
  fillRect(rgba, w, h, 220, 352, 460, 355, [15, 20, 50]); // horizontal axis (30% of W)
  for (let t = 0; t <= 180; t++) {
    const cx = 225 + t;
    const cy = Math.round(340 - 150 * Math.pow(t / 180, 1.3));
    fillRect(rgba, w, h, cx, cy, cx + 3, cy + 3, [15, 20, 50]);
  }

  const map = buildInkMap(rgba, w, h);
  // Shadowed right margin paper should NOT become ink.
  assert.equal(map.ink[40 * w + 760], 0, 'shadowed paper must not trigger false ink');
  // Bare ruled line pixels away from strokes should be cleared.
  assert.equal(map.ink[150 * w + 600], 0, 'horizontal ruled line should be cleared');
  // Vertical graph axis pixels crossing ruled lines should stay connected.
  assert.equal(map.ink[210 * w + 222], 1, 'vertical axis pixel crossing y=210 rule must stay connected');
  assert.equal(map.ink[270 * w + 222], 1, 'vertical axis pixel crossing y=270 rule must stay connected');
  assert.equal(map.ink[330 * w + 222], 1, 'vertical axis pixel crossing y=330 rule must stay connected');

  const layout = analyzeLayout(map);
  assert.equal(layout.figures.length, 1, `should find exactly 1 graph despite ruled lines & shadow, got ${layout.figures.length}`);
  assert(layout.figures[0].h * h > 150, 'detected figure spans full graph height across rules');
}

/* ---------------- 3. 90-degree figure box rotation ---------------- */
{
  const orig: Box = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
  const cw = rotateBox90(orig, 'cw');
  assert(Math.abs(cw.x - 0.4) < 1e-6 && Math.abs(cw.y - 0.1) < 1e-6);
  assert(Math.abs(cw.w - 0.4) < 1e-6 && Math.abs(cw.h - 0.3) < 1e-6);

  const back = rotateBox90(cw, 'ccw');
  assert(Math.abs(back.x - orig.x) < 1e-6 && Math.abs(back.y - orig.y) < 1e-6);
  assert(Math.abs(back.w - orig.w) < 1e-6 && Math.abs(back.h - orig.h) < 1e-6);

  let four = orig;
  for (let i = 0; i < 4; i++) four = rotateBox90(four, 'cw');
  assert(Math.abs(four.x - orig.x) < 1e-6 && Math.abs(four.y - orig.y) < 1e-6);
}

/* ---------------- 4. Multi-format exports (Markdown, LaTeX, Canvas LMS) ---------------- */
{
  const samplePage: Page = {
    id: 'p1',
    label: 'Lecture 4, page 1',
    image: new Blob([], { type: 'image/png' }),
    url: '',
    width: 1000,
    height: 1400,
    status: 'done',
    source: `# Harmonic Motion

The [[red: natural frequency]] is important and <u>critically damped</u> notes follow.

Check matrix $\\vec{x}' = \\begin{bmatrix} -3 & 1 \\\\ 2 & -2 \\end{bmatrix} \\vec{x}$ here.

$$u(t) = \\cos(\\omega t)$$
[[note: \\omega | angular frequency]]

[[box: Theorem]]
Every solution satisfies $E(t) = E(0)$.
[[/box]]

| Mode | Formula |
|---|---|
| Undamped | $\\cos(\\omega t)$ |

[[FIGURE 1]]`,
    figures: [
      {
        id: 1,
        box: { x: 0.1, y: 0.5, w: 0.6, h: 0.3 },
        src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        alt: 'Oscillation plot of u(t)',
        caption: 'Free vibration response $u(t)$.',
        description: 'A decaying cosine curve oscillating about zero.',
        align: 'center',
        width: 80,
        wrap: false,
        besideLines: 0,
        needsReview: false,
        redraw: {
          show: 'redrawn',
          spec: JSON.stringify({ kind: 'graph', from: 'u(t) = \\cos(t)', axes: { x: 't', y: 'u' }, window: { x: [0, 6], y: [-1.5, 1.5] }, curves: [{ expr: 'cos(t)' }] }),
        },
      },
    ],
  };

  const opts = { title: 'scan_04.pdf', titleFromFileName: true, lang: 'en', pageMarkers: true, look: 'cards' as const };

  const md = buildMarkdownDocument([samplePage], opts);
  assert(md.startsWith('# Harmonic Motion\n'), 'resolves title from first heading');
  assert(md.includes('*where $\\omega$ is the angular frequency.*'), 'formats [[note:]] cleanly for Markdown');
  assert(md.includes('> **Theorem**'), 'converts [[box: Theorem]] into blockquote');
  assert(md.includes('![Oscillation plot of u(t).](data:image/svg+xml;charset=utf-8,'), 'embeds SVG data URI in Markdown');
  assert(md.includes('<details>\n<summary>Detailed description</summary>'), 'keeps figure description in <details>');
  assert(!md.includes('[[note:') && !md.includes('[[box:'), 'strips raw Ink2Web tags from Markdown');
  assert(md.includes("$\\vec{x}' = \\begin{bmatrix} -3 & 1 \\\\ 2 & -2 \\end{bmatrix} \\vec{x}$"), 'keeps inline bmatrix intact in Markdown');

  const tex = buildLatexDocument([samplePage], opts);
  assert(tex.includes('\\documentclass[11pt]{article}'), 'emits article preamble');
  assert(tex.includes('\\definecolor{inkred}{HTML}{B3261E}'), 'defines WCAG-accessible ink colors');
  assert(tex.includes('\\textcolor{inkred}{\\textit{natural frequency}}'), 'converts colored ink spans');
  assert(tex.includes('\\uline{critically damped}'), 'converts <u> to \\uline');
  assert(tex.includes('\\begin{notebox}[Theorem]'), 'converts callout box to notebox');
  assert(tex.includes('\\begin{lrbox}{\\noteboxsave}'), 'uses valid LaTeX2e lrbox framing in notebox environment');
  assert(tex.includes('\\caption{Free vibration response $u(t)$.}'), 'preserves math inside LaTeX figure captions');
  assert(tex.includes('\\begin{tabular}{ll}'), 'converts pipe table to booktabs tabular');
  assert(tex.includes('\\begin{figure}[htbp]'), 'emits figure environment');
  assert(tex.includes('\\begin{document}') && tex.includes('\\end{document}'), 'balanced document environment');
  assert(tex.includes("$\\vec{x}' = \\begin{bmatrix} -3 & 1 \\\\ 2 & -2 \\end{bmatrix} \\vec{x}$"), 'keeps inline bmatrix intact in LaTeX');

  const lms = buildLmsHtmlSnippet([samplePage], opts);
  assert(!/<script\b|<style\b|<head\b|<!DOCTYPE/i.test(lms), 'LMS snippet contains no <script>, <style>, <head>, or DOCTYPE');
  assert(lms.includes('\\(\\omega\\)') || lms.includes('\\[u(t) = \\cos(\\omega t)\\]'), 'preserves native LMS MathJax delimiters');
  assert(lms.includes('style="') && lms.includes('color:#B3261E'), 'inlines accessible styles & ink colors');
  assert(lms.includes('<figure') && lms.includes('<details'), 'preserves semantic figures & accessible descriptions');
  assert(!lms.includes('\u0001') && lms.includes('\\(\\vec{x}\' = \\begin{bmatrix}'), 'preserves inline bmatrix in LMS HTML');
}

/* ---------------- 5. CLI multi-format export flags ---------------- */
{
  const parsed = parseCliArgs(['notes/lec01.pdf', '--tex', '--md', '--lms', '--no-html']);
  assert.equal(parsed.tex, true);
  assert.equal(parsed.md, true);
  assert.equal(parsed.lms, true);
  assert.equal(parsed.noHtml, true);
}

console.log('Scan cleanup & multi-format export tests passed.');
