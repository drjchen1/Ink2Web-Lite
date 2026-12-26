import { useEffect, useMemo, useRef, useState } from 'react';
import type { A11yFinding, A11yPrinciple, A11yReport } from '../lib/a11yAudit.ts';
import type { ModelFixProposal } from '../lib/a11yFix.ts';

interface BarProps {
  report: A11yReport;
  onOpen: () => void;
  onApplyAllAuto: () => void;
}

const GRADE_ICON: Record<A11yReport['grade'], string> = {
  pass: '✓',
  review: '!',
  fail: '✕',
};

/**
 * Compact Accessibility Score Card strip shown above the workspace after
 * pages are converted. Never conveys status by color alone.
 */
export function A11yScoreBar({ report, onOpen, onApplyAllAuto }: BarProps) {
  if (!report.auditedPages) return null;
  const { counts } = report;
  return (
    <div className={`a11y-bar grade-${report.grade}`} role="region" aria-label="Accessibility Score Card summary">
      <span className={`a11y-score-pill grade-${report.grade}`}>
        <span aria-hidden="true">{GRADE_ICON[report.grade]}</span> WCAG 2.2 AA · {report.score}/100
      </span>
      <span className="a11y-bar-label">
        <strong>{report.label}</strong>
        {counts.errors > 0 || counts.warnings > 0 || counts.infos > 0 ? (
          <span className="a11y-bar-counts">
            {' '}
            ({counts.errors} blocker{counts.errors === 1 ? '' : 's'}, {counts.warnings} warning
            {counts.warnings === 1 ? '' : 's'}
            {counts.infos > 0 ? `, ${counts.infos} tip${counts.infos === 1 ? '' : 's'}` : ''})
          </span>
        ) : (
          <span className="a11y-bar-counts"> (all automated checks passing)</span>
        )}
      </span>
      <div className="actions a11y-bar-actions">
        {counts.autoFixable > 0 && (
          <button type="button" className="chip" onClick={onApplyAllAuto}>
            Apply safe fixes ({counts.autoFixable})
          </button>
        )}
        <button type="button" className="primary" onClick={onOpen}>
          Score Card
        </button>
      </div>
    </div>
  );
}

interface DialogProps {
  report: A11yReport;
  currentPageId: string | null;
  canUseModel: boolean;
  modelBlockedReason: string;
  onJumpTo: (pageId: string, figure?: number, block?: number) => void;
  onApplyAutoFix: (finding: A11yFinding) => void;
  onApplyAllAuto: () => void;
  onProposeModelFix: (finding: A11yFinding, signal: AbortSignal) => Promise<ModelFixProposal | null>;
  onAcceptModelFix: (proposal: ModelFixProposal) => void;
  onDownloadReport: () => void;
}

type FilterTab = 'all' | 'errors' | 'warnings' | 'page' | 'checks';

const PRINCIPLE_LABELS: Record<A11yPrinciple, string> = {
  perceivable: 'Perceivable',
  operable: 'Operable',
  understandable: 'Understandable',
  robust: 'Robust',
};

const SEV_LABEL: Record<A11yFinding['severity'], string> = {
  error: 'Blocker',
  warning: 'Warning',
  info: 'Suggestion',
};

/** Detailed WCAG 2.2 AA Score Card dialog with POUR breakdown and guided/model fixes. */
export function A11yScoreDialogContent(props: DialogProps) {
  const {
    report,
    currentPageId,
    canUseModel,
    modelBlockedReason,
    onJumpTo,
    onApplyAutoFix,
    onApplyAllAuto,
    onProposeModelFix,
    onAcceptModelFix,
    onDownloadReport,
  } = props;

  const [tab, setTab] = useState<FilterTab>('all');
  const [runningId, setRunningId] = useState<string | null>(null);
  const [proposal, setProposal] = useState<ModelFixProposal | null>(null);
  const [modelMsg, setModelMsg] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const filteredFindings = useMemo(() => {
    if (tab === 'errors') return report.findings.filter((f) => f.severity === 'error');
    if (tab === 'warnings') return report.findings.filter((f) => f.severity === 'warning' || f.severity === 'info');
    if (tab === 'page') return report.findings.filter((f) => !f.pageId || f.pageId === currentPageId);
    return report.findings;
  }, [report.findings, tab, currentPageId]);

  const firstModelFinding = useMemo(
    () => report.findings.find((f) => f.fixMode === 'model' && f.severity !== 'info') ?? report.findings.find((f) => f.fixMode === 'model'),
    [report.findings],
  );

  const runModelFix = async (finding: A11yFinding) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setRunningId(finding.id);
    setProposal(null);
    setModelMsg(`Asking the model to suggest a fix for "${finding.title}"…`);
    try {
      const p = await onProposeModelFix(finding, ac.signal);
      if (ac.signal.aborted) return;
      if (!p) {
        setModelMsg('The model did not produce a usable change. Try jumping to the item and editing directly.');
      } else {
        setProposal(p);
        setModelMsg('');
      }
    } catch (e) {
      if (ac.signal.aborted) setModelMsg('Model fix cancelled.');
      else setModelMsg((e as Error).message);
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
      setRunningId(null);
    }
  };

  return (
    <div className="a11y-card">
      {/* Headline score + POUR cards */}
      <div className="a11y-hero">
        <div className={`a11y-gauge grade-${report.grade}`}>
          <div className="a11y-gauge-num">{report.score}</div>
          <div className="a11y-gauge-sub">/ 100</div>
        </div>
        <div className="a11y-hero-meta">
          <div className="a11y-hero-status">
            <span className={`a11y-score-pill grade-${report.grade}`}>
              <span aria-hidden="true">{GRADE_ICON[report.grade]}</span> {report.label}
            </span>
            <span className="hint">
              {report.auditedPages} page{report.auditedPages === 1 ? '' : 's'} · {report.format.toUpperCase()} ({report.look})
            </span>
          </div>
          <p className="hint">
            {report.counts.errors > 0
              ? 'Resolve AA blockers before sharing with students. Score is capped below 80 while blockers remain.'
              : report.counts.warnings > 0
                ? 'No hard WCAG 2.2 AA blockers found. Review warnings below for an even smoother screen-reader experience.'
                : 'All automated WCAG 2.2 AA checks pass. Give the Human Verification Reminders a quick check against your original scan.'}
          </p>
        </div>
      </div>

      <div className="a11y-pour" role="region" aria-label="POUR principle scores">
        {(['perceivable', 'operable', 'understandable', 'robust'] as A11yPrinciple[]).map((pr) => {
          const s = report.principles[pr];
          return (
            <div key={pr} className="a11y-pour-card">
              <div className="a11y-pour-head">
                <strong>{PRINCIPLE_LABELS[pr]}</strong>
                <span>{s.score}/100</span>
              </div>
              <progress value={s.score} max={100} aria-label={`${PRINCIPLE_LABELS[pr]} score ${s.score} out of 100`} />
              <div className="hint a11y-pour-sub">
                {s.passed}/{s.total} checks · {s.errors} blocker{s.errors === 1 ? '' : 's'} · {s.warnings} warn
              </div>
            </div>
          );
        })}
      </div>

      {/* Action bar */}
      <div className="actions a11y-toolbar">
        {report.counts.autoFixable > 0 && (
          <button type="button" className="primary" onClick={onApplyAllAuto}>
            Apply all safe fixes ({report.counts.autoFixable})
          </button>
        )}
        {firstModelFinding && (
          runningId ? (
            <button type="button" onClick={() => abortRef.current?.abort()}>
              Stop model
            </button>
          ) : (
            <button
              type="button"
              disabled={!canUseModel}
              title={!canUseModel ? modelBlockedReason : 'Ask the configured model to propose a fix for the top item'}
              onClick={() => void runModelFix(firstModelFinding)}
            >
              Suggest next fix with model
            </button>
          )
        )}
        <button type="button" onClick={onDownloadReport}>
          Download report (.md)
        </button>
      </div>

      {modelMsg && (
        <p className="hint a11y-model-status" role="status" aria-live="polite">
          {modelMsg}
        </p>
      )}

      {/* Model proposal diff card */}
      {proposal && (
        <section className="a11y-proposal" aria-label="Proposed model fix">
          <div className="a11y-proposal-head">
            <strong>Model Suggestion</strong>
            <span className="hint">{proposal.note}</span>
          </div>
          <div className="a11y-diff-grid">
            <div>
              <div className="a11y-diff-lbl">Before</div>
              <pre className="a11y-diff-pre">{proposal.before}</pre>
            </div>
            <div>
              <div className="a11y-diff-lbl">Proposed</div>
              <pre className="a11y-diff-pre proposed">{proposal.after}</pre>
            </div>
          </div>
          <div className="actions">
            <button
              type="button"
              className="primary"
              onClick={() => {
                onAcceptModelFix(proposal);
                setProposal(null);
              }}
            >
              Accept change
            </button>
            <button type="button" onClick={() => setProposal(null)}>
              Discard
            </button>
          </div>
        </section>
      )}

      {/* Filter tabs */}
      <div className="seg a11y-tabs" role="group" aria-label="Filter Score Card">
        <button type="button" aria-pressed={tab === 'all'} onClick={() => setTab('all')}>
          Findings ({report.findings.length})
        </button>
        <button type="button" aria-pressed={tab === 'errors'} onClick={() => setTab('errors')}>
          Blockers ({report.counts.errors})
        </button>
        <button type="button" aria-pressed={tab === 'warnings'} onClick={() => setTab('warnings')}>
          Warnings & Tips ({report.counts.warnings + report.counts.infos})
        </button>
        {currentPageId && (
          <button type="button" aria-pressed={tab === 'page'} onClick={() => setTab('page')}>
            This Page
          </button>
        )}
        <button type="button" aria-pressed={tab === 'checks'} onClick={() => setTab('checks')}>
          All Checks ({report.checks.length})
        </button>
      </div>

      {tab === 'checks' ? (
        <ul className="a11y-check-list">
          {report.checks.map((c) => (
            <li key={c.id} className={c.passed ? 'passed' : 'failed'}>
              <span className={`a11y-check-mark ${c.passed ? 'ok' : 'fail'}`} aria-hidden="true">
                {c.passed ? '✓' : '✕'}
              </span>
              <span className="a11y-sc-tag">WCAG {c.wcag}</span>
              <span className="a11y-check-lbl">{c.label}</span>
              <span className="hint">{c.passed ? 'Pass' : `${c.count} item${c.count === 1 ? '' : 's'}`}</span>
            </li>
          ))}
        </ul>
      ) : filteredFindings.length === 0 ? (
        <p className="ok-text">No findings in this view.</p>
      ) : (
        <ul className="a11y-findings">
          {filteredFindings.map((f) => (
            <li key={f.id} className={`a11y-finding sev-${f.severity}`}>
              <div className="a11y-finding-head">
                <span className={`badge ${f.severity === 'error' ? 'error' : f.severity === 'warning' ? 'locating' : 'queued'}`}>
                  {SEV_LABEL[f.severity]}
                </span>
                <span className="a11y-sc-tag">WCAG {f.wcag}</span>
                <strong>{f.title}</strong>
              </div>
              <p className="a11y-finding-detail">{f.detail}</p>
              <p className="hint a11y-finding-sug">
                <strong>Suggested fix:</strong> {f.suggestion}
              </p>
              <div className="actions">
                {f.pageId && (
                  <button type="button" onClick={() => onJumpTo(f.pageId!, f.figure, f.block)}>
                    Jump to item
                  </button>
                )}
                {f.fixMode === 'auto' && (
                  <button type="button" className="primary" onClick={() => onApplyAutoFix(f)}>
                    Apply fix
                  </button>
                )}
                {f.fixMode === 'model' && (
                  <button
                    type="button"
                    disabled={!canUseModel || runningId !== null}
                    title={!canUseModel ? modelBlockedReason : 'Ask the model to propose a fix for review'}
                    onClick={() => void runModelFix(f)}
                  >
                    {runningId === f.id ? 'Generating…' : 'Fix with model'}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <details className="a11y-manual">
        <summary>Human verification reminders (automated checks cannot judge accuracy)</summary>
        <ul>
          {report.manualReminders.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}
