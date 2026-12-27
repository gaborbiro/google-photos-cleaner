// The toolbar popup: the front door. Says what to do next, depending on where things stand.

import { createRoot } from 'react-dom/client';
import { UsageCard, useUsageSurface } from '../ui/UsageCard';
import { send, usePageWatch, useSignedInScan, useStartOverWhenErased } from '../ui/hooks';
import { ScanCard, StorageProblem } from '../ui/JobCard';
import { ALLOW_ACCESS_LABEL } from '../shared/siteAccess';

function Popup() {
  useUsageSurface('popup');
  usePageWatch('popup');
  useStartOverWhenErased();
  const { view, scan, analysis, report, launch, allowAccess, showPhotos } = useSignedInScan();
  // Firefox leaves the popup open after the review tab opens (Chrome closes it on its own), so it is closed here once the request is sent.
  const openReview = () => {
    void send({ kind: 'app-open-review', account: view.account, tab: launch.tab }).then(() => window.close());
  };
  return (
    <main className="popup">
      <header>
        <h1>Photo Cleaner</h1>
        {view.accountName && <p className="account mono" title="The Google account signed in to Google Photos">{view.accountName}</p>}
      </header>
      <StorageProblem />
      {view.state === 'looking' && <p className="muted">Looking for Google Photos…</p>}
      {view.state === 'opening' && <p className="muted" role="status">Opening Google Photos…</p>}
      {view.state === 'no-photos' && <p>Photo Cleaner works inside Google Photos. Open it to scan your library.</p>}
      {view.state === 'problem' && <p className="warn">{view.problemText}</p>}
      {view.offerPhotos && <button className="primary" onClick={showPhotos}>Open Google Photos</button>}
      {view.offerAccess && <button className="primary" onClick={allowAccess}>{ALLOW_ACCESS_LABEL}</button>}
      {view.account && scan !== undefined && analysis !== undefined && <ScanCard account={view.account} scan={scan} analysis={analysis} report={report} surface="popup" />}
      {view.state !== 'looking' && <UsageCard place="surface" />}
      {view.account && (
        <div className="launch">
          {/* Pinned to the popup's bottom (app.css), so the way on is one click away however long the card above is. */}
          <button className="primary" onClick={openReview}>{launch.text} <span aria-hidden="true">↗</span></button>
        </div>
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Popup />);
