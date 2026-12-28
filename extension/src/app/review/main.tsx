// The review tab: the workbench. Scan shows the selected account's library scan, its full protection
// report and the analysis; Duplicates reviews the duplicate groups; Categories sorts the library into
// kinds of photo (clutter first) to review and trash a kind at a time; Search finds photos by
// description or example and sweeps them to the trash queue. Settings, apart at the far end, holds
// what applies to all of them: the protection choices, usage statistics, diagnostics, the version
// and erasing.

import { useTabIndicator } from '../ui/tabIndicator';
import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { startPage } from '../ui/startPage';
import { addressAccount, erasedNotice, erasedSearch, reviewAccount, reviewPageView } from '../shared/jobView';
import type { Erased } from '../shared/store';
import { isShowEmbeddingStats, type ReviewTab } from '../shared/messages';
import { browserTabMemory, ReviewTabs } from '../shared/reviewTabs';
import { tabSurface } from '../shared/usageClient';
import { LOCAL_BUILD, WORKTREE } from '../shared/version';
import { scanButton } from '../shared/actions';
import { extensionVersion, logFailure, openPhotos, send, store, usePageWatch, usePreviewTimingReports, useAccount, useAllJobs, useAnalysisJob, useAutoAnalysisLimit, useProtectionChoices, useReport, useScanJob, useSpinningTabIcon, useStartOverWhenErased } from '../ui/hooks';
import { ScanCard, StorageProblem } from '../ui/JobCard';
import { useRevealView, useTabReveal } from '../ui/revealHooks';
import { StatusBar, useStatusBar } from '../ui/StatusBar';
import { isThere } from '../shared/tabReveal';
import { QueueProblemsModel } from '../duplicates/queueProblems';
import { DuplicatesReview } from '../duplicates/reviewModel';
import { reviewDeps } from '../duplicates/session';
import { SearchModel } from '../search/searchModel';
import { searchDeps } from '../search/session';
import { CategoriesModel, type ClutterWork } from '../categories/categoriesModel';
import { categoriesDeps } from '../categories/session';
import { onJobsChanged } from '../shared/store';
import { Categories } from './Categories';
import { Duplicates, useTrashQueueStatus } from './Duplicates';
import { Search } from './Search';
import { Settings } from './Settings';
import { ScrollFrame, useOneScroll } from '../ui/scrollFrames';
import { usePinnedHeight } from '../ui/Workbench';
import { UsageCard, useUsageSurface } from '../ui/UsageCard';
import { RatingCard, useRatingCard } from '../ui/RatingCard';
import { EmbeddingStats, embeddingStatsDeps } from './embeddingStats';
import { EmbeddingStatsDialog } from './EmbeddingStatsDialog';
import type { MediaKey } from '../../shared/ids';

type Tab = ReviewTab;

/** After an erase: the page starts again from nothing and says what happened. */
/** For a model that is not there yet (no account): nothing to listen to. */
const NO_SUBSCRIBE = () => () => {};
/** Clutter's work before its model exists. */
const NO_CLUTTER_WORK: ClutterWork = { sorting: null, found: null };

function afterErase(erased: Erased): void {
  location.replace(`${location.pathname}${erasedSearch(erased)}`);
}

const ERASED = erasedNotice(location.search);

/**
 * Sparks flying out of a tab that bursts in (drawn by CSS; each flies along its own angle). Only downwards and sideways, over
 * the page: the tab bar sits at the very top of the page, and nothing can be drawn above it, over the browser's own bar.
 */
function Sparkles() {
  return (
    <span className="sparkles" aria-hidden="true">
      {Array.from({ length: 10 }, (_, i) => <span key={i} className="spark" style={{ '--a': `${i * 20}deg`, '--d': `${i % 2 === 0 ? 46 : 34}px` } as CSSProperties} />)}
    </span>
  );
}

/** The Settings tab's gear (Tabler's "settings" icon, MIT). */
/** The Scan tab's pause or play button: a pause bars while the scan runs, a triangle once it is paused. */
function ScanControlIcon({ action }: { action: 'pause' | 'resume' }) {
  return (
    <svg key={action} className="control-icon" viewBox="0 0 24 24" width="14" height="14" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
      {action === 'pause' ? <path d="M8 6.5v11M16 6.5v11" fill="none" strokeWidth="3.4" /> : <path d="M8.5 6.2v11.6L18 12z" />}
    </svg>
  );
}

function GearIcon() {
  return (
    <svg className="tab-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10.325 4.317c.426 -1.756 2.924 -1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543 -.94 3.31 .826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756 .426 1.756 2.924 0 3.35a1.724 1.724 0 0 0 -1.066 2.573c.94 1.543 -.826 3.31 -2.37 2.37a1.724 1.724 0 0 0 -2.572 1.065c-.426 1.756 -2.924 1.756 -3.35 0a1.724 1.724 0 0 0 -2.573 -1.066c-1.543 .94 -3.31 -.826 -2.37 -2.37a1.724 1.724 0 0 0 -1.065 -2.572c-1.756 -.426 -1.756 -2.924 0 -3.35a1.724 1.724 0 0 0 1.066 -2.573c-.94 -1.543 .826 -3.31 2.37 -2.37c1 .608 2.296 .07 2.572 -1.065z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function Review() {
  useStartOverWhenErased(afterErase);
  const { answer } = useAccount();
  const jobs = useAllJobs();
  const signedIn = answer?.account ?? null;
  const selected = reviewAccount(addressAccount(location.search), signedIn);
  const job = useScanJob(selected);
  const choices = useProtectionChoices(selected);
  const autoAnalysisLimit = useAutoAnalysisLimit(selected);
  const report = useReport(selected, job, choices);
  const analysis = useAnalysisJob(selected);
  const page = reviewPageView({ selected, signedIn, jobs, scan: job, analysis, choices, nowMs: Date.now(), version: extensionVersion(), localBuild: LOCAL_BUILD, worktree: WORKTREE });
  // Which tab is open and which were opened (each stays alive while hidden), as the model keeps them.
  const tabModel = useMemo(() => new ReviewTabs(browserTabMemory(), location.hash), []);
  const { tab, opened } = useSyncExternalStore(tabModel.subscribe, tabModel.getView);
  const open = (next: Tab) => tabModel.open(next);
  useUsageSurface(tabSurface(tab), 'review');
  usePageWatch(tabSurface(tab));
  usePreviewTimingReports();
  // Each tab scrolls in a frame of its own, kept as left; the page scrolls only to hide the header (scrollFrames.tsx).
  const header = useRef<HTMLElement>(null);
  useOneScroll(header);
  // The popup asks for a tab in the address ("#duplicates"), as this page opens or while it
  // is open. The request is then taken out of the address, so asking for the same tab again works. Listened
  // to once: the open tab is read from the model, not from this render.
  useEffect(() => {
    const follow = () => {
      if (tabModel.followAddress(location.hash)) history.replaceState(null, '', `${location.pathname}${location.search}`);
    };
    follow();
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, [tabModel]);
  // The Scan tab shows its status: "Scan (done)"; the browser tab its progress.
  const { documentTitle } = page;
  useEffect(() => {
    document.title = documentTitle;
  }, [documentTitle]);
  const { refreshKey, workTabs } = page;
  // A tab that isn't drawn (a library never scanned shows Scan alone) is not left open, whatever the address or memory asked for.
  useEffect(() => {
    if (tab !== 'settings' && !workTabs.includes(tab)) tabModel.open('scan');
  }, [tab, workTabs, tabModel]);
  // The workbenches, once per account; both show decisions handled by the background trash queue.
  const duplicates = useMemo(() => (selected === null ? null : new DuplicatesReview(reviewDeps(selected))), [selected]);
  const search = useMemo(() => (selected === null ? null : new SearchModel(searchDeps(selected))), [selected]);
  const categories = useMemo(() => (selected === null ? null : new CategoriesModel(categoriesDeps(selected))), [selected]);
  const stats = useMemo(() => (selected === null ? null : new EmbeddingStats(embeddingStatsDeps(selected))), [selected]);
  // The work tabs appear when there is something in them, bursting in while the Scan tab is looked at (tabReveal.ts).
  const reveal = useTabReveal(selected, page.revealFacts, duplicates, categories, page.duplicatesStep, tab);
  const revealView = useRevealView(reveal);
  const bigCategoryText = useSyncExternalStore(categories?.subscribe ?? NO_SUBSCRIBE, () => categories?.bigCategoryText() ?? null);
  useSpinningTabIcon(page.tabIconSpinning, revealView.waiting);
  useEffect(() => {
    if (stats === null) return;
    let alive = true;
    let show: ((message: unknown, sender: chrome.runtime.MessageSender) => void) | null = null;
    void chrome.tabs.getCurrent().then((current) => {
      if (!alive || current?.id === undefined) return;
      show = (message, sender) => {
        if (sender.id === chrome.runtime.id && isShowEmbeddingStats(message) && message.tabId === current.id) stats.openTarget();
      };
      chrome.runtime.onMessage.addListener(show);
    });
    return () => {
      alive = false;
      if (show) chrome.runtime.onMessage.removeListener(show);
    };
  }, [stats]);
  // What went wrong in the trash queue that Duplicates, Clutter and Search share: above the tabs, whichever is open.
  const queueProblems = useMemo(() => new QueueProblemsModel(), [selected]);
  const { lines: queueProblemLines } = useSyncExternalStore(queueProblems.subscribe, queueProblems.getView);
  // Once a clean-up has gone through: a rating on the Chrome Web Store, asked once (ratingCardModel.ts).
  const rating = useRatingCard();
  const queueStatus = useTrashQueueStatus(selected, duplicates, queueProblems, rating);
  // The bar along the bottom: what runs in the background, from any tab (shared/statusBar.ts).
  const clutterWork = useSyncExternalStore(categories?.subscribe ?? NO_SUBSCRIBE, () => categories?.workStatus() ?? NO_CLUTTER_WORK);
  const statusBar = useStatusBar({ scan: job, analysis, queue: queueStatus, clutter: clutterWork, clutterTabShown: isThere(revealView.state.categories) });
  useEffect(() => {
    if (refreshKey !== null) {
      search?.libraryChanged();
      categories?.libraryChanged();
    }
  }, [search, categories, refreshKey]);
  // Clutter's categories are worked out without waiting for its tab, while the background page is free. After the
  // effect above, so a first start that comes with a finished scan or analysis reads the library once, not twice.
  const { analysing } = page;
  useEffect(() => {
    categories?.setAnalysing(analysing);
    search?.setAnalysing(analysing);
  }, [categories, search, analysing]);
  // Clutter is sorted again at milestones of the analysis (categories/milestones.ts), not only when it ends.
  const analysedCount = page.revealFacts?.analysed ?? 0;
  useEffect(() => {
    categories?.analysisProgress(analysedCount);
  }, [categories, analysedCount]);
  const { backgroundIdle } = page;
  useEffect(() => {
    categories?.backgroundIdle(backgroundIdle);
  }, [categories, backgroundIdle]);
  // Previews that failed without Google Photos (or signed out) are tried again once a tab signed in to the account answers.
  const { photosReachable } = page;
  useEffect(() => {
    if (!photosReachable) return;
    duplicates?.photosReachable();
    search?.photosReachable();
    categories?.photosReachable();
  }, [duplicates, search, categories, photosReachable]);
  // All three record decisions in the same trash queue: what one decides, the others show.
  useEffect(() => {
    if (duplicates === null || search === null || categories === null) return;
    const fromSearch = search.onDecisionsChanged(() => {
      duplicates.decisionsChangedElsewhere();
      categories.decisionsChangedElsewhere();
    });
    const fromDuplicates = duplicates.onDecisionsChanged(() => {
      search.libraryChanged();
      categories.decisionsChangedElsewhere();
    });
    const fromCategories = categories.onDecisionsChanged(() => {
      duplicates.decisionsChangedElsewhere();
      search.libraryChanged();
    });
    return () => {
      fromSearch();
      fromDuplicates();
      fromCategories();
    };
  }, [duplicates, search, categories]);
  // The Categories tab's "Trashed from here" follows the trash queue (photos sent, restored).
  useEffect(() => {
    if (categories === null) return;
    return onJobsChanged(() => categories.queueChanged());
  }, [categories]);
  // The pinned action bars sit right under the tabs, however tall they wrap.
  const tabs = useRef<HTMLElement>(null);
  const tabLine = useRef<HTMLSpanElement>(null);
  useTabIndicator(tabs, tabLine);
  usePinnedHeight(tabs, '--tabs-h');
  // Where the Categories tab draws the categories open for review: in this row, right after its own tab.
  const [pageTabsSlot, setPageTabsSlot] = useState<HTMLElement | null>(null);
  // A click on a main tab. Categories shows its list: each category open for review has a tab of its own after it.
  const openTab = (t: Tab) => {
    open(t);
    if (t === 'categories') categories?.showList();
  };
  const openSettings = () => open('settings');
  const searchLike = (mediaKeys: MediaKey[]) => {
    open('search');
    search?.searchLike(mediaKeys);
  };
  return (
    <main className="review" onContextMenuCapture={() => stats?.clearTarget()}>
      <header className="collapsing page-header" ref={header}>
        <div className="surface-header">
          <div>
            <h1>Photo Cleaner</h1>
            {page.accountName && <p className="account mono" title="The Google account whose library this is">{page.accountName}</p>}
          </div>
          <button onClick={() => void openPhotos()}>Open Google Photos <span aria-hidden="true">↗</span></button>
        </div>
        <StorageProblem />
        {queueProblemLines.length > 0 && (
          <section className="banner tone-caution queue-problems" role="alert">
            {queueProblemLines.map((line) => <strong key={line}>{line}</strong>)}
          </section>
        )}
        {bigCategoryText !== null && reveal.isNew('categories') && (
          <section className="banner tone-positive" role="status">
            <strong>{bigCategoryText}</strong>
            <button className="small" onClick={() => openTab('categories')}>Open Clutter</button>
          </section>
        )}
        <RatingCard model={rating} />
        {ERASED && (
          <section className="card tone-good">
            <strong>{ERASED.title}</strong>
            <span>{ERASED.text}</span>
          </section>
        )}
      </header>
      <nav className="tabs" ref={tabs}>
        {reveal.shownTabs(page.workTabs).map((t) => (
          <Fragment key={t}>
            <button tabIndex={-1} className={`${t === tab ? 'tab selected' : 'tab'}${t === 'scan' && page.scanControl ? ' has-control' : ''}${reveal.playing(t) ? ` reveal-burst reveal-${t}` : ''}`} aria-current={t === tab ? 'page' : undefined} onClick={() => openTab(t)}>
              {page.tabLabels[t]}
              {reveal.isNew(t) && <span className="new-dot" role="img" aria-label="New" />}
              {reveal.playing(t) && <Sparkles />}
            </button>
            {t === 'scan' && page.scanControl && selected !== null && (
              <button className={`tab-control is-${page.scanControl.action}`} aria-label={page.scanControl.label} title={page.scanControl.label} onClick={() => void scanButton({ action: page.scanControl!.action, target: page.scanControl!.target }, store, send, selected, Date.now()).catch(logFailure(page.scanControl!.label))}>
                <ScanControlIcon action={page.scanControl.action} />
              </button>
            )}
            {t === 'categories' && <span className="page-tabs-slot" ref={setPageTabsSlot} />}
          </Fragment>
        ))}
        <button tabIndex={-1} className={tab === 'settings' ? 'tab settings-tab-button selected' : 'tab settings-tab-button'} aria-current={tab === 'settings' ? 'page' : undefined} onClick={() => open('settings')}>
          <GearIcon />{page.tabLabels.settings}
        </button>
        <span className="tab-indicator" ref={tabLine} aria-hidden="true" />
      </nav>
      {opened.has('settings') && (
        <Settings
          account={selected} choices={choices} autoAnalysisLimit={autoAnalysisLimit} scan={job} analysis={analysis} report={report}
          feedback={page.feedback} versionLabel={page.versionLabel} active={tab === 'settings'}
        />
      )}
      {selected === null ? (
        <ScrollFrame className="scan-tab" active={tab !== 'settings'}>
          <p className="muted">No account yet: open Google Photos and sign in to scan your library.</p>
          <UsageCard place="question" />
        </ScrollFrame>
      ) : (
        <>
          {opened.has('duplicates') && duplicates && stats && (
            <Duplicates review={duplicates} stats={stats} active={tab === 'duplicates'} refreshKey={refreshKey} analysisStep={page.duplicatesStep} account={selected!} protection={page.protection} openScan={() => open('scan')} onSearchLike={searchLike} />
          )}
          {opened.has('categories') && categories && stats && (
            <Categories model={categories} stats={stats} active={tab === 'categories'} tabsSlot={pageTabsSlot} openTab={() => open('categories')} account={selected!} protection={page.protection} openScan={() => open('scan')} openSettings={openSettings} />
          )}
          {opened.has('search') && search && stats && <Search model={search} stats={stats} active={tab === 'search'} account={selected!} protection={page.protection} openScan={() => open('scan')} />}
          {opened.has('scan') && (
            <ScrollFrame className="scan-tab" active={tab === 'scan'}>
              <UsageCard place="question" />
              {job !== undefined && analysis !== undefined && <ScanCard account={selected} scan={job} analysis={analysis} report={report} surface="tab" shown={{ duplicates: isThere(revealView.state.duplicates), clutter: isThere(revealView.state.categories) }} />}
              {page.otherAccounts.length > 0 && (
                <section className="card other-accounts">
                  <h2>Other accounts on this computer</h2>
                  <table>
                    <thead><tr><th>Account</th><th>Scan</th></tr></thead>
                    <tbody>
                      {page.otherAccounts.map((row) => (
                        <tr key={row.account}>
                          <td className="mono"><a href={row.href}>{row.label}</a></td>
                          <td>{row.scanTitle}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              )}
            </ScrollFrame>
          )}
        </>
      )}
      {stats && <EmbeddingStatsDialog stats={stats} />}
      <StatusBar view={statusBar.view} onHover={statusBar.hover} />
    </main>
  );
}

void startPage(<Review />, 'review');
