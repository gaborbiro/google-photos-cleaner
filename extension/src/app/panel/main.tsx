// The panel beside photos.google.com (Chrome's side panel, closed with Chrome's own button): the
// control room for the account signed in to its tab.

import { createRoot } from 'react-dom/client';
import { UsageCard, useUsageSurface } from '../ui/UsageCard';
import { versionLabel } from '../shared/jobView';
import { panelTab } from '../shared/messages';
import { LOCAL_BUILD, WORKTREE } from '../shared/version';
import { extensionVersion, send, usePageWatch, useSignedInScan, useStartOverWhenErased } from '../ui/hooks';
import { ScanCard, StorageProblem } from '../ui/JobCard';
import { ALLOW_ACCESS_LABEL } from '../shared/siteAccess';

const TAB_ID = panelTab(location.search);
const VERSION_LABEL = versionLabel(extensionVersion(), LOCAL_BUILD, WORKTREE);

function Panel() {
  useUsageSurface('panel', 'panel');
  usePageWatch('panel');
  useStartOverWhenErased();
  const { view, scan, analysis, report, launch, allowAccess } = useSignedInScan(TAB_ID);
  return (
    <main className="panel">
      <header className="surface-header">
        <div>
          <h1>Photo Cleaner</h1>
          {view.accountName && <p className="account mono" title="The Google account signed in to Google Photos">{view.accountName}</p>}
        </div>
      </header>
      <StorageProblem />
      <UsageCard place="surface" />
      {view.state === 'looking' && <p className="muted">Checking which account is signed in…</p>}
      {view.problemText && <p className="warn">{view.problemText}</p>}
      {view.offerAccess && <button className="primary" onClick={allowAccess}>{ALLOW_ACCESS_LABEL}</button>}
      {view.account && scan !== undefined && analysis !== undefined && <ScanCard account={view.account} scan={scan} analysis={analysis} report={report} surface="panel" />}
      <div className="explanation">
        <p>
          <strong>Photos never leave your computer.</strong> It runs in the extension's background, so closing this panel doesn't stop it; pausing keeps its progress.
        </p>
      </div>
      {view.account && (
        <div className="launch">
          <button onClick={() => void send({ kind: 'app-open-review', account: view.account, tab: launch.tab })}>{launch.text} <span aria-hidden="true">↗</span></button>
        </div>
      )}
      <p className="version mono" title="Photo Cleaner's version">{VERSION_LABEL}</p>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Panel />);
