// The account's Scan: two visible steps, one action, and each step's own results and settings.

import { Fragment, useEffect, useState, useSyncExternalStore } from 'react';
import { scanButton, setAnalysisFullSpeed } from '../shared/actions';
import { ALIVE_EVERY_MS, type AnalysisJob, type ScanJob } from '../shared/job';
import { EraseModel, eraseRequest } from '../shared/eraseModel';
import { copyButtonText, diagnosticsCopyText, protectionBoxes, scanCardView, withProtectionChoice, type ScanAction, type ScanSurface, type ShownTabs, type StepReportView } from '../shared/jobView';
import type { ReportView } from '../scan/report';
import { parseAutoAnalysisLimit, type ProtectionChoices } from '../shared/preferences';
import { USAGE_CONFIG } from '../shared/usage';
import { allowSiteAccess, extensionVersion, logFailure, openPhotos, send, setAutoAnalysisLimit, setProtectionChoices, store, useClock, useProblems, useStorageProblem, useUsageAnswer } from './hooks';

/** One Scan in two stages: reading the photo list, then analysing the new photos. */
export function ScanCard({ account, scan, analysis, report, surface, shown }: { account: string; scan: ScanJob | null; analysis: AnalysisJob | null; report: ReportView | null | undefined; surface: ScanSurface; shown?: ShownTabs }) {
  const view = scanCardView(scan, analysis, report, useClock(ALIVE_EVERY_MS), surface, extensionVersion(), shown);
  const act = (action: ScanAction, target: typeof view.target, actionLabel: string) => {
    if (action === 'open-photos') void openPhotos();
    else if (action === 'allow-access') void allowSiteAccess();
    else void scanButton({ action, target }, store, send, account, Date.now()).catch(logFailure(actionLabel));
  };
  if (view.firstRun) {
    return (
      <section className="card scan-card first-run" aria-live="polite">
        <button className="primary first-run-button" onClick={() => act(view.action, view.target, view.actionLabel)}>{view.actionLabel}</button>
      </section>
    );
  }
  return (
    <section className="card scan-card" aria-live="polite">
      <div className="scan-title">
        <h2>{view.tone && <span className={`dot tone-${view.tone}`} aria-hidden="true" />}{view.title}</h2>
        {view.actionShown && <button className={view.actionPrimary ? 'primary' : ''} onClick={() => act(view.action, view.target, view.actionLabel)}>{view.actionLabel}</button>}
      </div>
      <ol className="scan-steps" aria-label="Scan steps">
        {view.steps.map((step) => (
          <li key={step.number} className={`scan-step is-${step.state}`} aria-current={step.current ? 'step' : undefined}>
            <div className="step-heading">
              <span className="step-number" aria-hidden="true">{step.number}</span>
              <h3>{step.title}</h3>
              <span className="step-status">{step.statusText}</span>
            </div>
            <div className="step-body">
              <p className="muted">{step.description}</p>
              {step.phase && <p className="step-phase">{step.phase}</p>}
              {step.animating && (
                <div className="finder" aria-hidden="true">
                  {/* Rows of photos, the last the same as the first: the magnifier crosses a row, the rows scroll up and the next arrives, and the loop closes unseen. */}
                  <div className="finder-strip">
                    {['a', 'b', 'c', 'a'].map((kind, row) => (
                      <div key={row} className={`finder-row finder-row-${kind}`}>
                        {Array.from({ length: 8 }, (_, i) => <span key={i} className="finder-photo" />)}
                      </div>
                    ))}
                  </div>
                  <span className="finder-lens" />
                </div>
              )}
              {step.hints.map((hint) => <p key={hint} className="step-hint">{hint}</p>)}
              {step.indeterminate && <div className="bar indeterminate"><div /></div>}
              {step.percent !== null && <div className="bar"><div style={{ width: `${step.percent}%` }} /></div>}
              {step.lines.length > 0 && (
                <div className="lines-row">
                  <div className={step.number === 2 ? 'lines small' : 'lines'}>{step.lines.map((line) => <div key={line} className="mono">{line}</div>)}</div>
                  {step.perPhotoText && <PerPhotoTime text={step.perPhotoText} />}
                </div>
              )}
              {step.waiting && <p className="muted">{step.waiting}</p>}
              {step.notice && (
                <div className="scan-notice">
                  <p className="warn">{step.notice}</p>
                  {step.noticeAction && <button className={view.actionPrimary ? 'primary' : ''} onClick={() => act(step.noticeAction!.action, step.noticeAction!.target, step.noticeAction!.actionLabel)}>{step.noticeAction.actionLabel}</button>}
                </div>
              )}
              {step.problemLines.map((line) => <p key={line} className="mono muted support-line">{line}</p>)}
              {step.diagnosticsOffered && <Diagnostics scan={scan} analysis={analysis} report={report ?? null} />}
              {step.timesText && <p className="muted mono">{step.timesText}</p>}
              {step.fullSpeed !== null && (
                <label className="setting">
                  <input type="checkbox" checked={step.fullSpeed} onChange={(e) => void setAnalysisFullSpeed(store, account, e.target.checked, Date.now()).catch(logFailure('changing full speed'))} />
                  Full speed <span className="muted">(don't slow down while I use the computer or on battery)</span>
                </label>
              )}
              {/* Protection warnings stay outside the folded report. */}
              {step.report && <p>{step.report.report.summary}</p>}
              {step.report?.report.warningText && <p className="warn">{step.report.report.warningText}</p>}
              {step.report && <ProtectionDetails details={step.report} />}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Where each photo's time goes: behind a small speed icon, shown when it is pressed. */
function PerPhotoTime({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="ghost speed-icon" aria-expanded={open} title="Where each photo's time goes" aria-label="Where each photo's time goes" onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5.64 18.36a9 9 0 1 1 12.72 0" />
          <path d="M12 12l4 -4" />
          <circle cx="12" cy="12" r="1" />
        </svg>
      </button>
      {open && <div className="lines small per-photo"><div className="mono">{text}</div></div>}
    </>
  );
}

/** Folded away by default: when the scan ran and how many photos are protected, eligible or unknown. */
function ProtectionDetails({ details: { report, detailText, versionText, supportLines, copyText } }: { details: StepReportView }) {
  const [copied, setCopied] = useState(false);
  const copy = () => void navigator.clipboard.writeText(copyText).then(() => setCopied(true), logFailure('copying the report'));
  return (
    <details className="protection">
      <summary>Protection details</summary>
      <div className="protection-report">
        <div className="report-lines">
          <div className="report-times">
            <p className="mono">{report.timesLine}</p>
            {detailText && <p className="mono report-detail">{detailText}</p>}
          </div>
          {report.issueLines.map((line) => <p key={line} className="warn">{line}</p>)}
          {report.noteLines.map((line) => <p key={line} className="muted">{line}</p>)}
          <p className="mono muted version-line">{versionText}</p>
          {supportLines.map((line) => <p key={line} className="mono muted support-line">{line}</p>)}
        </div>
        <div className="tables">
          {report.tables.map((t) => (
            <table key={t.title} className="counts">
              <caption>{t.title}</caption>
              <tbody>
                {t.rows.map((r) => (
                  <tr key={r.label} className={r.indent ? 'count-detail' : 'count-total'}><th scope="row">{r.label}</th><td className="num">{r.value}</td></tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>
        <div className="report-actions"><button className="small" onClick={copy} title="Counts only, no album names">{copyButtonText(copied, 'Copy report')}</button></div>
      </div>
    </details>
  );
}

/**
 * What went wrong lately, for a problem report: one button copies it, and what it copies can be
 * looked at first. Never photos, album names or account details (see diagnostics.ts).
 */
function Diagnostics({ scan, analysis, report }: { scan: ScanJob | null; analysis: AnalysisJob | null; report: ReportView | null }) {
  const log = useProblems();
  const usageAnswer = useUsageAnswer();
  const [copied, setCopied] = useState(false);
  const [unfolded, setUnfolded] = useState(false);
  const text = diagnosticsCopyText({ log, usageAnswer, usageConfig: USAGE_CONFIG, version: extensionVersion(), nowMs: Date.now(), scan, analysis, report });
  const copy = () => {
    if (text !== null) void navigator.clipboard.writeText(text).then(() => setCopied(true), logFailure('copying the diagnostics'));
  };
  return (
    <div className="diagnostics">
      <button className="small" disabled={text === null} onClick={copy} title="For a problem report: no photos, album names or account details">{copyButtonText(copied, 'Copy diagnostics')}</button>
      {text !== null && (
        <details onToggle={(e) => setUnfolded(e.currentTarget.open)}>
          <summary>What it copies</summary>
          {unfolded && <textarea className="mono" readOnly rows={12} aria-label="Diagnostics" value={text} />}
        </details>
      )}
    </div>
  );
}

/** Always in the review tab's Settings: Copy diagnostics, also for a problem the Scan card doesn't show. */
export function DiagnosticsCard({ scan, analysis, report }: { scan: ScanJob | null; analysis: AnalysisJob | null; report: ReportView | null }) {
  return (
    <section className="card utility diagnostics-card">
      <p className="muted">Something not working? Copy what went wrong lately and paste it into your email or issue. It holds no photos, album names or account details.</p>
      <Diagnostics scan={scan} analysis={analysis} report={report} />
    </section>
  );
}

/**
 * Which kinds of photo are never trashed, all ticked unless the user unticks one. In Settings, and
 * named on every work tab by [ProtectionLine]: it decides what Duplicates and Search may offer for the trash.
 */
export function ProtectionCard({ account, choices }: { account: string; choices: ProtectionChoices }) {
  return (
    <section className="card protection-card">
      <h2>Never trash photos that are</h2>
      <div className="row protection-boxes">
        {protectionBoxes(choices).map((box) => (
          <label key={box.key}>
            <input type="checkbox" checked={box.checked} onChange={(e) => void setProtectionChoices(account, withProtectionChoice(choices, box.key, e.target.checked)).catch(logFailure('saving the protection choices'))} />{box.label}
          </label>
        ))}
      </div>
      <p className="muted">
        Photos of unknown status, whose details the scan couldn't read, are always kept. Trashing a photo also removes it from every album it's in.
      </p>
    </section>
  );
}

/**
 * Photo Cleaner's own check for new photos as it opens, and how many new photos it then analyses by itself. In
 * Settings. The number is saved when the field is left or Enter is pressed; anything but a whole number in range
 * puts the saved one back.
 */
export function AutoCheckCard({ account, limit }: { account: string; limit: number }) {
  const [text, setText] = useState(String(limit));
  useEffect(() => {
    setText(String(limit));
  }, [limit]);
  const commit = () => {
    const typed = parseAutoAnalysisLimit(text);
    setText(String(typed ?? limit));
    if (typed !== null) void setAutoAnalysisLimit(account, typed).catch(logFailure('saving the automatic analysis limit'));
  };
  return (
    <section className="card auto-check-card">
      <h2>Checking for new photos</h2>
      <p>
        When you open Photo Cleaner while Google Photos is open, it checks for new photos by itself about once a day,
        so trashing doesn't have to wait for a check.
      </p>
      <label className="setting">
        Analyse the new photos by itself when there are at most{' '}
        <input
          className="auto-analysis-limit" type="text" inputMode="numeric" aria-label="Most new photos to analyse by itself"
          value={text} onChange={(e) => setText(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        />
      </label>
      <p className="muted">With more, they wait until you press Check for new photos on the Scan tab. 0 never analyses by itself.</p>
    </section>
  );
}

/** The protection choices in a line (see [protectionText]), with the way to change them in Settings. */
export function ProtectionLine({ text, openSettings }: { text: string | null; openSettings: () => void }) {
  if (text === null) return null;
  return (
    <p className="protection-line muted">
      {text} <button className="link" onClick={openSettings}>Change</button>
    </p>
  );
}

/**
 * Erases what Photo Cleaner saved on this computer, in two clicks: the AI data only (keeping the user's choices), or
 * everything. The explanation (and that photos in Google Photos are not touched) appears after the first. When it is
 * done, every open Photo Cleaner page starts over.
 */
export function EraseCard() {
  const [model] = useState(() => new EraseModel({ erase: (choice) => send(eraseRequest(choice)) }));
  const view = useSyncExternalStore(model.subscribe, model.getView);
  return (
    <section className="card utility erase-card">
      <p className="muted erase-note">{view.noteText}</p>
      {view.step === 'button' ? (
        <div className="row erase-choices">
          {view.buttons.map((b) => <button key={b.choice} onClick={() => model.ask(b.choice)}>{b.label}</button>)}
        </div>
      ) : (
        <>
          <p className="confirm-text">
            {view.explanation.map((part, i) => (part.strong ? <strong key={i}>{part.text}</strong> : <Fragment key={i}>{part.text}</Fragment>))}
          </p>
          {view.problemText && <div className="warn" role="alert">{view.problemText}</div>}
          {view.doneText && <div role="status">{view.doneText}</div>}
          <div className="row erase-buttons">
            <button className="danger" disabled={view.busy} onClick={() => void model.confirm()}>{view.confirmLabel}</button>
            <button disabled={view.busy} onClick={() => model.cancel()}>Cancel</button>
          </div>
        </>
      )}
    </section>
  );
}

/** Shown above everything when the saved data can't be opened; disappears once it can. */
export function StorageProblem() {
  const problem = useStorageProblem();
  return problem ? <section className="banner tone-caution" role="alert"><strong>{problem}</strong></section> : null;
}
