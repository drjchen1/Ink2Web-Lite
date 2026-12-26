// Run: npm test  (WCAG 2.2 AA output baseline, Score Card auditor, deterministic & model-assisted fixes, CLI flags)
import assert from 'node:assert/strict';
import {
  auditAccessibility,
  contrastRatio,
  findNakedLatex,
  formatA11yReportMarkdown,
  formatA11ySummaryText,
} from '../src/lib/a11yAudit.ts';
import {
  applyAllDeterministicFixes,
  applyDeterministicFix,
  applyModelFixProposal,
  proposeModelFix,
} from '../src/lib/a11yFix.ts';
import { parseCliArgs } from '../src/lib/cliArgs.ts';
import { buildLmsHtmlSnippet } from '../src/lib/exportFormats.ts';
import { buildDocument, plainMath } from '../src/lib/exportHtml.ts';
import { INK_COLORS } from '../src/lib/markdown.ts';
import { COLORS, GRAY } from '../src/lib/redraw/svg.ts';
import { redraw } from '../src/lib/redraw/index.ts';
import type { Figure, Page, Settings } from '../src/types.ts';

const mkPage = (id: string, source: string, figures: Figure[] = []): Page => ({
  id,
  label: `${id}.png`,
  image: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
  url: '',
  width: 800,
  height: 1000,
  status: 'done',
  source,
  figures,
});

const mkFig = (over: Partial<Figure> = {}): Figure => ({
  id: 1,
  box: { x: 0.1, y: 0.2, w: 0.5, h: 0.3 },
  alt: 'Graph of y = x^2 opening upward from the origin.',
  description: 'Coordinate graph with axes x and y showing the parabola y = x^2.',
  caption: '',
  src: 'data:image/png;base64,AAAA',
  needsReview: false,
  width: 60,
  align: 'center',
  wrap: false,
  besideLines: 0,
  ...over,
});

/* ---------------- 1. Contrast verification (WCAG 1.4.3 / 1.4.11) ---------------- */
for (const hex of [...COLORS, GRAY, ...Object.values(INK_COLORS)]) {
  const ratio = contrastRatio(hex, '#ffffff');
  assert(ratio !== null && ratio >= 4.5, `Expected >= 4.5:1 for ${hex} on #fff, got ${ratio?.toFixed(2)}`);
}

/* ---------------- 2. Multi-page heading hierarchy, title, landmarks, keyboard focus ---------------- */
{
  const p1 = mkPage('p1', '## Laplace Transform of $1$\n\n$$\n\\boxed{\\mathcal{L}\\{1\\} = \\frac{1}{s}}\n$$');
  const p2 = mkPage('p2', '## Eigenvalues\n\n$$\n\\boxed{A\\vec{v} = \\lambda\\vec{v}}\n$$\n\n| $k$ | $\\lambda_k$ |\n| --- | --- |\n| 1 | 2 |\n\n| $t$ | $y$ |\n| --- | --- |\n| 0 | 1 |');

  for (const look of ['cards', 'classic'] as const) {
    const html = buildDocument([p1, p2], {
      title: 'The $\\epsilon$-$\\delta$ and $\\vec{v}$ Notes',
      lang: 'es',
      pageMarkers: true,
      look,
    });
    assert(html.includes('<html lang="es">'), `${look}: respects custom lang`);
    assert(html.includes('<title>The epsilon-delta and vector v Notes</title>'), `${look}: plainMath cleans <title>`);
    assert(html.includes('<main id="main"') && html.includes('tabindex="-1">'), `${look}: focusable main skip target`);
    assert(html.includes("el.setAttribute('tabindex', '0')"), `${look}: keyboard-scrollable display math`);
    assert((html.match(/<h1>/g) ?? []).length === 1, `${look}: strictly one h1`);
    assert((html.match(/<h2>/g) ?? []).length === 2, `${look}: both Page 1 and Page 2 ## headings map to h2`);
    assert(!html.includes('<h3>'), `${look}: Page 2 ## not demoted to h3`);
    if (look === 'cards') {
      assert(html.includes('aria-label="Highlighted formula"'), `${look}: first boxed formula labeled`);
      assert(html.includes('aria-label="Highlighted formula 2"'), `${look}: second boxed formula disambiguated`);
    }
    assert(html.includes('aria-label="Table"') && html.includes('aria-label="Table 2"'), `${look}: unlabeled tables disambiguated`);
  }

  const lms = buildLmsHtmlSnippet([p1, p2], { title: 'My Course Notes', lang: 'en', pageMarkers: true });
  assert(!/<h1\b/i.test(lms), 'LMS snippet demotes h1 to h2 so it never collides with LMS page h1');
  assert(lms.includes('<h2') && lms.includes('<h3'), 'LMS snippet preserves heading hierarchy starting at h2');
}

/* ---------------- 3. plainMath screen-reader sanitization ---------------- */
assert.equal(plainMath('$\\vec{v} + \\text{offset}$'), 'vector v + offset');
assert.equal(plainMath('$\\frac{x + 1}{2} \\to \\infty$'), '(x + 1)/2 to infinity');

/* ---------------- 4. SVG ARIA & clean score on compliant document ---------------- */
{
  const r = redraw(
    {
      kind: 'graph',
      from: 'y = x^2',
      window: { x: [-2, 2], y: [0, 4] },
      axes: { x: 'x', y: 'y' },
      curves: [{ expr: 'x^2' }],
    },
    { id: 'fig-1-1' },
  );
  assert(r.ok);
  assert(r.svg.includes('aria-labelledby="fig-1-1-title"') && r.svg.includes('aria-describedby="fig-1-1-desc"'));

  const cleanDoc = [
    mkPage('p1', '## Clean Lecture\n\nConsider $f(x) = x^2$.\n\n[[FIGURE 1]]', [
      mkFig({ redraw: { spec: '{"kind":"graph","from":"y=x^2","window":{"x":[-2,2],"y":[0,4]},"curves":[{"expr":"x^2"}]}', show: 'redrawn' } }),
    ]),
    mkPage('p2', '## Next Topic\n\n**Summary table**\n| $x$ | $y$ |\n| --- | --- |\n| 1 | 1 |'),
  ];
  const rep = auditAccessibility(cleanDoc, { title: 'Clean Lecture', titleFromFileName: true, lang: 'en', look: 'cards', format: 'html' });
  assert.equal(rep.counts.errors, 0, `Unexpected blockers: ${JSON.stringify(rep.findings)}`);
  assert.equal(rep.counts.warnings, 0, `Unexpected warnings: ${JSON.stringify(rep.findings)}`);
  assert.equal(rep.score, 100);
  assert.equal(rep.grade, 'pass');
}

/* ---------------- 5. Auditor detects WCAG 2.2 AA issues & Tier 1 fixes resolve them ---------------- */
{
  const brokenPages = [
    mkPage(
      'p1',
      '## \n\n#### Skipped Heading\n\nNaked \\frac{1}{2} command.\n\n[[unknown_tag: bad]]\n\n$$\\color{red}{x^2} + 1$$\n\nMissing brace $a + {b$\n\n[illegible] work\n\n| | b |\n| --- | --- |\n| 1 | 2 |\n\n[[FIGURE 1]]\n[[FIGURE 2]]',
      [
        mkFig({ id: 1, alt: '' }),
        mkFig({ id: 2, alt: 'Graph of $f(x) = \\frac{1}{x}$' }),
      ],
    ),
  ];

  const report = auditAccessibility(brokenPages, {
    title: 'IMG_2041',
    titleFromFileName: true,
    lang: 'en',
    look: 'cards',
    format: 'html',
    mathErrorsByPage: { p1: 1 },
  });

  assert.equal(report.grade, 'fail');
  assert(report.score <= 79, 'score capped below 80 when blockers exist');
  const ruleIds = new Set(report.findings.map((f) => f.ruleId));
  for (const expected of ['page-title', 'alt-text', 'headings', 'math-integrity', 'color-cue', 'readability', 'tables']) {
    assert(ruleIds.has(expected), `Expected finding for rule "${expected}"`);
  }
  assert(findNakedLatex('See \\frac{1}{2} and $x^2$').includes('\\frac'));

  // Apply one deterministic fix (clean-alt) and then all deterministic fixes
  const altFinding = report.findings.find((f) => f.fixAction === 'clean-alt');
  assert(altFinding, 'should flag LaTeX inside alt text as auto-fixable');
  const oneFix = applyDeterministicFix(brokenPages, 'IMG_2041', altFinding);
  assert.equal(oneFix.changed, true);
  assert.equal(oneFix.pages[0].figures[1].alt, 'Graph of f(x) = 1/x.');

  const allAuto = applyAllDeterministicFixes(brokenPages, 'The $\\epsilon$ Notes', report.findings);
  assert(allAuto.applied >= 3, `expected >= 3 deterministic fixes, applied ${allAuto.applied}`);
  assert(!allAuto.pages[0].source.includes('[[unknown_tag:'), 'strips broken [[...]] tag');
  assert(allAuto.pages[0].source.includes('### Skipped Heading'), 'normalizes #### after no preceding heading to ### or ##');

  const md = formatA11yReportMarkdown(report, 'IMG_2041');
  const txt = formatA11ySummaryText(report);
  assert(md.includes('## POUR Breakdown') && txt.includes('WCAG 2.2 AA Score Card:'));
}

/* ---------------- 6. Tier 3 optional model-assisted fix proposals (mocked fetch) ---------------- */
{
  const realFetch = globalThis.fetch;
  const mockSettings: Settings = {
    provider: 'ollama',
    lastModels: {},
    baseUrl: 'http://127.0.0.1:11434',
    model: 'qwen3.5:4b-mlx',
    detail: 1024,
    enhance: false,
    locateFigures: true,
    numCtx: 4096,
    promptSet: 'everyday',
    describeFigures: true,
    autoRedraw: false,
    splitDensePages: false,
  };

  const page = mkPage(
    'p1',
    'Let us solve [illegible] for $x$.\n\n$$\\color{red}{x^2} + 1 = 0$$\n\n| $t$ | $y$ |\n| --- | --- |\n| 0 | 1 |',
  );
  const rep = auditAccessibility([page], { title: 'IMG_9999', titleFromFileName: true, lang: 'en' });

  const responses = [
    'Quadratic Formula Notes',
    'Let us solve $x^2 + 1 = 0$ for $x$.',
    '$$\\color{red}{x^2} + 1 = 0$$\n[[note red: x^2 | quadratic term]]',
    'Values of y over t',
  ];
  let callIdx = 0;
  globalThis.fetch = (async () => {
    const content = responses[callIdx++] ?? '';
    return new Response(JSON.stringify({ message: { content } }), { status: 200 });
  }) as typeof fetch;

  const mockRaster = {
    pageInkMap: async () => ({ w: 10, h: 10, ink: new Uint8Array(100) }),
    figureInkMap: async () => ({ w: 10, h: 10, ink: new Uint8Array(100) }),
    modelImage: async () => 'AAAA',
    squareImage: async () => 'AAAA',
    regionImage: async () => 'AAAA',
    cropBase64: async () => 'AAAA',
    cropFigure: async () => 'data:image/png;base64,AAAA',
    snapToInk: async (_b: Blob, box: Figure['box']) => box,
  };

  try {
    const ac = new AbortController();
    const titleFinding = rep.findings.find((f) => f.fixAction === 'model-title')!;
    const repairFinding = rep.findings.find((f) => f.fixAction === 'model-repair-block')!;
    const colorFinding = rep.findings.find((f) => f.fixAction === 'model-color-note')!;
    const tableFinding = rep.findings.find((f) => f.fixAction === 'model-table-caption')!;

    const pTitle = await proposeModelFix([page], titleFinding, mockSettings, false, ac.signal, { raster: mockRaster });
    assert.equal(pTitle?.after, 'Quadratic Formula Notes');
    const appliedTitle = applyModelFixProposal([page], 'IMG_9999', pTitle!);
    assert.equal(appliedTitle.title, 'Quadratic Formula Notes');
    assert.equal(appliedTitle.titleAuto, false);

    const pRepair = await proposeModelFix([page], repairFinding, mockSettings, false, ac.signal, { raster: mockRaster });
    assert.equal(pRepair?.after, 'Let us solve $x^2 + 1 = 0$ for $x$.');

    const pColor = await proposeModelFix([page], colorFinding, mockSettings, false, ac.signal, { raster: mockRaster });
    assert(pColor?.after.includes('[[note red: x^2 | quadratic term]]'));

    const pTable = await proposeModelFix([page], tableFinding, mockSettings, false, ac.signal, { raster: mockRaster });
    assert(pTable?.after.startsWith('**Values of y over t**\n'));
    const appliedTable = applyModelFixProposal([page], appliedTitle.title, pTable!);
    assert(appliedTable.pages[0].source.includes('**Values of y over t**'));
  } finally {
    globalThis.fetch = realFetch;
  }
}

/* ---------------- 7. CLI accessibility flags ---------------- */
{
  const parsed = parseCliArgs(['notes/lec01.pdf', '--lang', 'fr', '--a11y-report', '--strict-a11y']);
  assert.equal(parsed.lang, 'fr');
  assert.equal(parsed.a11yReport, true);
  assert.equal(parsed.strictA11y, true);
}

console.log('Accessibility audit, Score Card, and fix tests passed.');
