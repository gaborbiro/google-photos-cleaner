// The review tab's Settings: what applies to every tab rather than to one. The account's protection
// choices first, and its check for new photos on opening; then help and feedback (where to write, diagnostics), this computer's (usage statistics,
// erasing), and the version at the foot.
// It works with no account too: diagnostics and erasing cover every account.

import type { ReportView } from '../scan/report';
import type { FeedbackView } from '../shared/feedback';
import type { AnalysisJob, ScanJob } from '../shared/job';
import type { ProtectionChoices } from '../shared/preferences';
import { AutoCheckCard, DiagnosticsCard, EraseCard, ProtectionCard } from '../ui/JobCard';
import { ScrollFrame } from '../ui/scrollFrames';
import { UsageCard } from '../ui/UsageCard';

/**
 * [account]: null with no account yet, when there are no protection choices to show. [scan] and
 * [analysis]: null for none, undefined while loading (diagnostics wait for them). [autoAnalysisLimit]:
 * undefined while loading.
 */
export function Settings({ account, choices, autoAnalysisLimit, scan, analysis, report, feedback, versionLabel, active }: {
  account: string | null;
  choices: ProtectionChoices | undefined;
  autoAnalysisLimit: number | undefined;
  scan: ScanJob | null | undefined;
  analysis: AnalysisJob | null | undefined;
  report: ReportView | null | undefined;
  feedback: FeedbackView;
  versionLabel: string;
  active: boolean;
}) {
  return (
    <ScrollFrame className="scan-tab settings-tab" active={active}>
      {account !== null && choices !== undefined && <ProtectionCard account={account} choices={choices} />}
      {account !== null && autoAnalysisLimit !== undefined && <AutoCheckCard account={account} limit={autoAnalysisLimit} />}
      <h2 className="settings-heading">Help and feedback</h2>
      <section className="card utility feedback-card">
        <p>
          Questions, ideas, or something that could work better? I'd love to hear from you:{' '}
          <a href={feedback.mailto}>{feedback.email}</a>, or <a href={feedback.issuesUrl} target="_blank" rel="noreferrer">open an issue on GitHub</a>.
        </p>
        <p>
          If Photo Cleaner helped you, <a href={feedback.ratingUrl} target="_blank" rel="noreferrer">rating it on the Chrome Web Store</a> helps other people find it.
        </p>
      </section>
      {scan !== undefined && analysis !== undefined && <DiagnosticsCard scan={scan} analysis={analysis} report={report ?? null} />}
      <h2 className="settings-heading">This computer</h2>
      <UsageCard />
      <EraseCard />
      <p className="version mono" title="Photo Cleaner's version">{versionLabel}</p>
    </ScrollFrame>
  );
}
