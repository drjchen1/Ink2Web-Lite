import { useEffect, useState } from 'react';
import type { Page } from '../types.ts';
import { pageIssues, type PageIssue } from '../lib/editing.ts';
import type { A11yReport } from '../lib/a11yAudit.ts';
import type { ExportFormat } from '../lib/exportFormats.ts';
import type { ExportLook } from '../lib/exportHtml.ts';

const LANGUAGES: { code: string; label: string }[] = [
  { code: 'en', label: 'English (en)' },
  { code: 'es', label: 'Spanish (es)' },
  { code: 'fr', label: 'French (fr)' },
  { code: 'de', label: 'German (de)' },
  { code: 'zh', label: 'Chinese (zh)' },
  { code: 'ja', label: 'Japanese (ja)' },
  { code: 'ko', label: 'Korean (ko)' },
  { code: 'pt', label: 'Portuguese (pt)' },
  { code: 'it', label: 'Italian (it)' },
  { code: 'ar', label: 'Arabic (ar)' },
];

interface Props {
  pages: Page[];
  /** The title will be replaced by the first heading in the notes (it's the file name). */
  titleFromHeading: boolean;
  lang: string;
  onLang: (lang: string) => void;
  a11yReport?: A11yReport;
  onOpenScoreCard?: () => void;
  format: ExportFormat;
  onFormat: (format: ExportFormat) => void;
  pageMarkers: boolean;
  onPageMarkers: (on: boolean) => void;
  /** Classic (one column) or cards (3.2). */
  look: ExportLook;
  onLook: (look: ExportLook) => void;
  /** The original file's name, when it can be linked (a PDF or image), else null. */
  sourceFile: string | null;
  linkSource: boolean;
  onLinkSource: (on: boolean) => void;
  offlineMath: boolean;
  onOfflineMath: (on: boolean) => void;
  exporting?: boolean;
  onDownload: () => void;
  onCopyLms?: () => Promise<boolean>;
  /** Close the dialog and show this page (and figure or block). */
  onGoTo: (pageId: string, figure?: number, block?: number) => void;
  dismissedCount?: number;
  onDismissIssue?: (pageId: string, issue: PageIssue) => void;
  onRestoreDismissed?: () => void;
}

const FORMAT_HINTS: Record<ExportFormat, string> = {
  html: 'Self-contained accessible web page with MathJax 3 equations and expandable figure descriptions.',
  lms: 'Inline-styled HTML snippet (no <head> or <script>) ready to paste into the Canvas, Brightspace, or Moodle HTML editor.',
  tex: 'Overleaf-compilable LaTeX (.tex) article with equations, tables, ink colors, and figure captions.',
  md: 'Clean portable Markdown (.md) with standard $…$ / $$…$$ math for Quarto, JupyterBook, or Obsidian.',
};

const DOWNLOAD_LABEL: Record<ExportFormat, string> = {
  html: 'Download HTML',
  lms: 'Download LMS HTML',
  tex: 'Download .tex',
  md: 'Download .md',
};

/** The export step (2.1): a checklist of what still needs a look, then Download / Copy. */
export function ExportPanel(props: Props) {
  const { pages, titleFromHeading, lang, onLang, a11yReport, onOpenScoreCard, format, onFormat, pageMarkers, onPageMarkers, onDownload, onCopyLms, onGoTo } = props;
  const { look, onLook, sourceFile, linkSource, onLinkSource, offlineMath, onOfflineMath, exporting } = props;
  const { dismissedCount = 0, onDismissIssue, onRestoreDismissed } = props;
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [format]);

  const done = pages.filter((p) => p.status === 'done');
  const notDone = pages.length - done.length;
  const items = done.flatMap((p) => pageIssues(p).map((issue) => ({ page: p, n: pages.indexOf(p) + 1, issue })));
  const missingAlt = items.filter((i) => i.issue.kind === 'alt-missing').length;

  const copyLms = async () => {
    if (!onCopyLms) return;
    if (await onCopyLms()) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  };

  return (
    <div className="export">
      <p>
        {done.length
          ? `Exports ${done.length} converted page${done.length > 1 ? 's' : ''}.`
          : 'No page is converted yet, so there is nothing to export.'}
        {notDone > 0 && ` ${notDone} page${notDone > 1 ? 's' : ''} not converted will be left out.`}
      </p>
      <p className="hint">
        {titleFromHeading
          ? 'The title is still the file name, so the first heading in your notes becomes the document title. Type a title at the top to use your own.'
          : 'The title at the top becomes the document title and its main heading.'}
      </p>

      <h3>Before you export</h3>
      {a11yReport && a11yReport.auditedPages > 0 && (
        <div className={`a11y-export-summary grade-${a11yReport.grade}`}>
          <div>
            <strong>WCAG 2.2 AA Score Card: {a11yReport.score}/100</strong>
            <div className="hint">
              {a11yReport.label} · {a11yReport.counts.errors} blocker{a11yReport.counts.errors === 1 ? '' : 's'},{' '}
              {a11yReport.counts.warnings} warning{a11yReport.counts.warnings === 1 ? '' : 's'}
            </div>
          </div>
          {onOpenScoreCard && (
            <button type="button" onClick={onOpenScoreCard}>
              Open Score Card
            </button>
          )}
        </div>
      )}
      {items.length ? (
        <ul className="checklist">
          {items.map(({ page, n, issue }, k) => (
            <li key={k}>
              <button type="button" className="link" onClick={() => onGoTo(page.id, issue.figure, issue.block)}>
                Page {n}
              </button>
              :{' '}
              {issue.text}
              {onDismissIssue && (
                <button
                  type="button"
                  className="link checklist-dismiss"
                  onClick={() => onDismissIssue(page.id, issue)}
                  aria-label={`Dismiss Page ${n}: ${issue.text}`}
                >
                  Dismiss
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="ok-text">{done.length ? 'Nothing flagged. Still worth a final read against the originals.' : '—'}</p>
      )}
      {dismissedCount > 0 && onRestoreDismissed && (
        <p className="hint">
          {dismissedCount} dismissed issue{dismissedCount === 1 ? '' : 's'}.{' '}
          <button type="button" className="link" onClick={onRestoreDismissed}>
            Show dismissed again
          </button>
        </p>
      )}
      {missingAlt > 0 && (
        <p className="warn">
          {missingAlt} figure{missingAlt > 1 ? 's have' : ' has'} no alt text. Screen-reader users will only hear “Hand-drawn figure.”
        </p>
      )}

      <h3 id="format-h">Format</h3>
      <div className="seg" role="group" aria-labelledby="format-h">
        <button type="button" aria-pressed={format === 'html'} onClick={() => onFormat('html')}>
          HTML web page
        </button>
        <button type="button" aria-pressed={format === 'lms'} onClick={() => onFormat('lms')}>
          Canvas / LMS
        </button>
        <button type="button" aria-pressed={format === 'tex'} onClick={() => onFormat('tex')}>
          LaTeX (.tex)
        </button>
        <button type="button" aria-pressed={format === 'md'} onClick={() => onFormat('md')}>
          Markdown (.md)
        </button>
      </div>
      <p className="hint">{FORMAT_HINTS[format]}</p>

      {format === 'html' && (
        <>
          <h3 id="look-h">Look</h3>
          <div className="seg" role="group" aria-labelledby="look-h">
            <button type="button" aria-pressed={look === 'cards'} onClick={() => onLook('cards')}>
              Page cards
            </button>
            <button type="button" aria-pressed={look === 'classic'} onClick={() => onLook('classic')}>
              Classic
            </button>
          </div>
          <p className="hint">
            {look === 'cards'
              ? 'Each page of your notes on its own card, with a page badge, figure captions, and a “Detailed description” under each figure that has one. Prints one card per letter-size sheet.'
              : 'One continuous column of text, as in earlier versions.'}
          </p>
        </>
      )}

      <div className="checks">
        <label className="export-lang">
          Document language:{' '}
          <select value={lang} onChange={(e) => onLang(e.target.value)} aria-label="Document language">
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
            {!LANGUAGES.some((l) => l.code === lang) && <option value={lang}>{lang}</option>}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={pageMarkers} onChange={(e) => onPageMarkers(e.target.checked)} />{' '}
          {format === 'html' && look === 'cards'
            ? 'Show page badges (Page 1 of 3)'
            : format === 'lms'
              ? 'Show page badges (Page 1 of 3)'
              : 'Mark page boundaries'}
        </label>
        {format === 'html' && look === 'cards' && sourceFile && (
          <label>
            <input type="checkbox" checked={linkSource} onChange={(e) => onLinkSource(e.target.checked)} /> Link to the original (
            {sourceFile}) at the top. Put that file in the same folder as the HTML.
          </label>
        )}
        {format === 'html' && (
          <label>
            <input type="checkbox" checked={offlineMath} onChange={(e) => onOfflineMath(e.target.checked)} /> Work offline
            (pre-render equations into the file so no internet connection is needed to view)
          </label>
        )}
      </div>

      <div className="actions">
        {format === 'lms' && onCopyLms && (
          <button type="button" className="primary" onClick={() => void copyLms()} disabled={!done.length || exporting}>
            {copied ? 'Copied for Canvas / LMS!' : 'Copy for Canvas / LMS'}
          </button>
        )}
        <button
          type="button"
          className={format === 'lms' ? undefined : 'primary'}
          onClick={onDownload}
          disabled={!done.length || exporting}
        >
          {format === 'html' && exporting ? 'Preparing offline equations…' : DOWNLOAD_LABEL[format]}
        </button>
      </div>
    </div>
  );
}
