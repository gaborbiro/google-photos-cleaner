// The account's Scan: two visible steps, one action, and each step's own results and settings.

import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { scanButton, setAnalysisFullSpeed } from '../shared/actions';
import { ALIVE_EVERY_MS, type AnalysisJob, type ScanJob } from '../shared/job';
import { EraseModel, eraseRequest } from '../shared/eraseModel';
import { copyButtonText, diagnosticsCopyText, protectionToggled, protectionView, scanCardView, type ProtectionView, type ScanAction, type ScanSurface, type ShownTabs, type StepReportView } from '../shared/jobView';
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
                  {step.chromeCommand !== null && <CopyChromeCommand command={step.chromeCommand} />}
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

/** Chrome on Linux without WebGPU: copies the terminal command that starts Chrome with it on (see ai/graphics.ts). */
function CopyChromeCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => void navigator.clipboard.writeText(command).then(() => setCopied(true), logFailure('copying the Chrome command'));
  return <button className="small" onClick={copy} title={command}>{copyButtonText(copied, 'Copy Chrome command')}</button>;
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
 * Which kinds of photo are never trashed, all shut unless the user opens one: it decides what Duplicates and Search may
 * offer for the trash. The same padlocks as on Search, with what they mean always showing.
 */
export function ProtectionCard({ account, choices }: { account: string; choices: ProtectionChoices }) {
  return (
    <section className="card protection-card">
      <h2>Never trash photos that are</h2>
      <ProtectionToggles account={account} view={protectionView(choices)} label={null} always />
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

/** The glyphs of Google's own Material icons (Apache 2.0) for albums, favourites and archive. */
const KIND_ICONS: Record<keyof ProtectionChoices, string> = {
  albums: 'M18 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zM6 4h5v8l-2.5-1.5L6 12V4zm0 15l3-3.86 2.14 2.58 3-3.86L18 19H6z',
  favourites: 'M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z',
  archived: 'M20.54 5.23l-1.39-1.68C18.88 3.21 18.47 3 18 3H6c-.47 0-.88.21-1.16.55L3.46 5.23C3.17 5.57 3 6.02 3 6.5V19c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V6.5c0-.48-.17-.93-.46-1.27zM12 17.5L6.5 12H10v-2h4v2h3.5L12 17.5zM5.12 5l.81-1h12l.94 1H5.12z',
};

/** One kind of photo with a padlock on it: shut while the kind is protected, open while it is not. The shackle moves when that changes. */
function ProtectionIcon({ kind, name, locked }: { kind: keyof ProtectionChoices; name: string; locked: boolean }) {
  // Only a change of state animates (shutting with a snap, or swinging open), not the first drawing.
  const before = useRef(locked);
  const [moved, setMoved] = useState(false);
  useEffect(() => {
    if (before.current === locked) return;
    before.current = locked;
    setMoved(true);
  });
  return (
    <span className={`protect-icon ${locked ? 'locked' : 'unlocked'}${moved ? ' moved' : ''}`} role="img" aria-label={`${name}: ${locked ? 'protected' : 'not protected'}`}>
      <svg className="kind" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d={KIND_ICONS[kind]} fill="currentColor" /></svg>
      <svg className="padlock" viewBox="0 0 12 12" width="17" height="17" aria-hidden="true">
        <path className="shackle" d="M3.5 5.6V3.9a2.5 2.5 0 0 1 5 0v1.7" fill="none" strokeWidth="1.5" strokeLinecap="round" />
        <rect className="body" x="1.5" y="5.4" width="9" height="6.2" rx="1.5" />
        <circle className="keyhole" cx="6" cy="8.4" r="1.05" />
      </svg>
    </span>
  );
}

/**
 * What is never trashed, as a padlock for each kind of photo (favourites, archive, albums): click one to shut or open
 * it. It saves the choices at once, as Settings' boxes do. What the choices mean slides in under the row while the
 * pointer is over any of it (no delay, not a tooltip), in a line kept free for it so nothing moves.
 */
export function ProtectionToggles({ account, view, label = 'Photo protection:', always = false }: { account: string; view: ProtectionView | null; label?: string | null; always?: boolean }) {
  if (view === null) return null;
  return (
    <div className={`protect-block${always ? '' : ' protect-corner'}`}>
      <div className="protect-row">
        {label !== null && <span className="muted">{label}</span>}
        <span className="protect-locks">
          {view.locks.map((l) => (
            <button
              key={l.kind} tabIndex={-1} className={`protect-kind${l.locked ? ' locked' : ''}`} aria-pressed={l.locked}
              onClick={() => void setProtectionChoices(account, protectionToggled(view, l.kind)).catch(logFailure('saving the protection choices'))}
            >
              <ProtectionIcon kind={l.kind} name={l.name} locked={l.locked} />
              <span className="protect-kind-name">{l.name}</span>
            </button>
          ))}
        </span>
      </div>
      <div className={`protect-reveal${always ? ' always' : ''}`} aria-hidden={always ? undefined : true}>
        <p className="muted protect-text">{view.text}</p>
      </div>
    </div>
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
