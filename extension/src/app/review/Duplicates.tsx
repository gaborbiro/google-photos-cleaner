// The Duplicates review in the review tab: status lines that scroll away, a pinned action bar,
// one group at a time, the viewer and toasts. All state and texts come from DuplicatesReview.

import { type CSSProperties, Fragment, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { gridKey } from '../duplicates/keys';
import type { QueueProblemsModel } from '../duplicates/queueProblems';
import type { RatingCardModel } from '../shared/ratingCardModel';
import { DuplicatesReview, type DuplicatesView, type TileView } from '../duplicates/reviewModel';
import { trashQueueProblems, trashQueueStatus } from '../duplicates/session';
import { MONTH_HEADS, type MilestoneView, type MonthView, type ProgressView } from '../duplicates/monthProgress';
import type { TrashQueueStatus } from '../duplicates/trash';
import { onJobsChanged } from '../shared/store';
import type { HistoryLine, TrashHistoryView } from '../duplicates/trashHistory';
import { HistoryIcon } from '../ui/HistoryIcon';
import { frameOf, ScrollFrame } from '../ui/scrollFrames';
import { MarkBox, SizeButtons, StillLooking, ToggleNote, tileSizeStyle, Toast, useFocusFeedback, usePinnedHeight, useWorkbenchKeys, Viewer } from '../ui/Workbench';
import type { ProtectionView } from '../shared/jobView';
import { ProtectionToggles } from '../ui/JobCard';
import type { EmbeddingStats } from './embeddingStats';
import type { MediaKey } from '../../shared/ids';

/** The space between the pinned bar and the group (the gap in .duplicates-body). */
const GAP_PX = 24;

/**
 * When another group comes on while the last one was scrolled down, scrolls up just enough to
 * show its top row under the pinned bar. Never further: collapsed headers stay collapsed, and
 * nothing moves while the top row is already in view.
 */
function useTopRowInView(groupId: string | null, bar: RefObject<HTMLElement | null>, card: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    if (groupId === null || !bar.current || !card.current) return;
    const hiddenBy = bar.current.getBoundingClientRect().bottom + GAP_PX - card.current.getBoundingClientRect().top;
    if (hiddenBy > 0) frameOf(card.current).scrollBy({ top: -hiddenBy });
  }, [groupId, bar, card]);
}

/**
 * Reads the background trash queue's status for sweeps from Search and Clutter as well as Duplicates' decisions,
 * for the Duplicates counts, and what went wrong in it, for the banner above the tabs; when it can't be read,
 * the banner says so.
 */
export function useTrashQueueStatus(account: string | null, review: DuplicatesReview | null, problems: QueueProblemsModel, rating: RatingCardModel): TrashQueueStatus | null {
  const [latest, setLatest] = useState<TrashQueueStatus | null>(null);
  useEffect(() => {
    if (account === null || review === null) return;
    let alive = true;
    const load = () => {
      void Promise.all([trashQueueStatus(account), trashQueueProblems(account)]).then(
        ([status, found]) => {
          if (!alive) return;
          setLatest(status);
          review.setQueueStatus(status, found.stopped);
          problems.set(found, status);
          rating.queueChanged(status.counts);
        },
        (error: unknown) => {
          console.error('Photo Cleaner: could not read the trash queue', error);
          if (alive) problems.readFailed();
        },
      );
    };
    load();
    const stop = onJobsChanged(load);
    return () => {
      alive = false;
      stop();
    };
  }, [account, review, problems, rating]);
  // The status bar says what the queue is doing (shared/statusBar.ts), from any tab.
  return latest;
}

function Tile({ tile, focusPulse, review, stats }: { tile: TileView; focusPulse: number; review: DuplicatesReview; stats: EmbeddingStats }) {
  const ref = useRef<HTMLElement>(null);
  const image = useRef<HTMLDivElement>(null);
  useFocusFeedback(ref, image, tile.focused, tile.current, focusPulse);
  return (
    <figure ref={ref} className={`tile tone-${tile.tone}${tile.focused ? ' focused' : ''}`}>
      <div className="tile-image" ref={image} onContextMenu={() => stats.pointAt(tile.mediaKey)} onClick={(e) => review.tileClicked(tile.mediaKey, e.shiftKey, e.ctrlKey || e.metaKey)}>
        {tile.imageUrl ? <img src={tile.imageUrl} alt="" draggable={false} /> : <span className="muted small">{tile.error ?? 'Loading…'}</span>}
        {tile.newBadge && <span className="new-badge">NEW</span>}
        <button className="expand" title="View large (Enter)" aria-label="View large" tabIndex={-1} onClick={(e) => { e.stopPropagation(); review.openViewer(tile.mediaKey); }}>⤢</button>
      </div>
      <figcaption>
        <strong>{tile.label}</strong>
        {tile.similarityText && <span className="similarity">{tile.similarityText} <span className="similarity-percent">{tile.similarityPercentText}</span></span>}
        {tile.reasons.length > 0 && <span className="reasons">{tile.reasons.map((r) => <span key={r}>{r}</span>)}</span>}
        <span className="muted mono">{tile.caption}</span>
        <a href={tile.link} target="_blank" rel="noreferrer" tabIndex={-1}>Open in Google Photos <span aria-hidden="true">↗</span></a>
      </figcaption>
    </figure>
  );
}

function MapMonth({ month, review }: { month: MonthView; review: DuplicatesReview }) {
  const look = `map-month ${month.state} weight-${month.weight}${month.current ? ' current' : ''}`;
  // Only a month with groups to go leads anywhere.
  return month.state === 'to-go'
    ? <button className={look} title={month.title} aria-label={month.title} aria-current={month.current || undefined} onClick={() => review.openMonth(month.key)}>{month.badge}</button>
    : <span className={look} title={month.title} aria-label={month.title} role="img">{month.badge}</span>;
}

/** Esc closes what is [open] over the photos. */
function useEscape(open: boolean, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') latest.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
}

function RestoreButton({ line, review }: { line: HistoryLine; review: DuplicatesReview }) {
  return <button tabIndex={-1} aria-label={`${line.restoreText}: ${line.name}`} onClick={() => review.askRestore(line.key)}>{line.restoreText}</button>;
}

/** The clock at the far right, and under it what was trashed here, by month and year, each with Restore. */
function TrashHistory({ history, review }: { history: TrashHistoryView; review: DuplicatesReview }) {
  const close = () => review.showHistory(false);
  useEscape(history.open, close);
  return (
    <div className="trash-history">
      <button className={history.open ? 'history-button open' : 'history-button'} tabIndex={-1} aria-expanded={history.open} aria-haspopup="dialog" aria-label={history.title} title={history.tooltip}
        onClick={() => review.showHistory(!history.open)}><HistoryIcon /></button>
      {history.open && (
        <>
          <div className="month-map-away" onClick={(e) => { e.stopPropagation(); close(); }} />
          <section className="history-panel" role="dialog" aria-label={history.title}>
            <div className="history-panel-head">
              <strong>{history.title}</strong>
              <span className="muted">{history.countText}</span>
              <button tabIndex={-1} className="ghost" title="Close" aria-label={`Close ${history.title}`} onClick={close}>×</button>
            </div>
            {history.confirm ? (
              <>
                <p>{history.confirm.text}</p>
                <div className="buttons">
                  <button tabIndex={-1} className="primary" onClick={() => review.confirmRestore()}>{history.confirm.buttonText}</button>
                  <button tabIndex={-1} onClick={() => review.cancelRestore()}>Cancel</button>
                </div>
              </>
            ) : (
              <div className="history-lines">
                {history.years.map((y) => (
                  <Fragment key={y.key}>
                    <div className="history-line">
                      <button className="history-year" tabIndex={-1} aria-expanded={y.open} onClick={() => review.toggleHistoryYear(y.key)}>{y.open ? '▾' : '▸'} {y.name}</button>
                      <span className="muted">{y.text}</span>
                      <RestoreButton line={y} review={review} />
                    </div>
                    {y.months.map((m) => (
                      <div key={m.key} className="history-line month">
                        <span>{m.name}</span>
                        <span className="muted">{m.text}</span>
                        <RestoreButton line={m} review={review} />
                      </div>
                    ))}
                  </Fragment>
                ))}
                {history.noDate && (
                  <div className="history-line">
                    <span>{history.noDate.name}</span>
                    <span className="muted">{history.noDate.text}</span>
                    <RestoreButton line={history.noDate} review={review} />
                  </div>
                )}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

/** The button that opens the map of the whole library, a row per year: what is left in each month, and where to go next. */
function MonthPicker({ progress, open, review }: { progress: ProgressView; open: boolean; review: DuplicatesReview }) {
  useEscape(open, () => review.showMonths(false));
  return (
    <div className="month-picker">
      <button className="small month-picker-button" title="Go to another month" tabIndex={-1} aria-expanded={open} aria-haspopup="dialog" onClick={() => review.showMonths(!open)}>{progress.pickerText} <span aria-hidden="true">{open ? '▴' : '▾'}</span></button>
      {open && (
        <>
          <div className="month-map-away" onClick={(e) => { e.stopPropagation(); review.showMonths(false); }} />
          <div className="month-map" role="dialog" aria-label="Months">
            <p className="muted map-legend">Number: groups to go · <span className="map-tick">✓</span> reviewed, nothing left · dot: no duplicates found</p>
            <div className="map-row map-heads" aria-hidden="true">
              <span />
              {MONTH_HEADS.map((m) => <span key={m}>{m}</span>)}
            </div>
            {progress.years.map((y) => (
              <div key={y.key} className={y.reviewed ? 'map-row reviewed' : 'map-row'}>
                <span className="map-year">{y.key}</span>
                {y.months.map((m, i) => (m ? <MapMonth key={m.key} month={m} review={review} /> : <span key={i} />))}
              </div>
            ))}
            {progress.noDate && (
              <div className="map-row">
                <span className="map-year">No date</span>
                <MapMonth month={progress.noDate} review={review} />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** How many sparks fly for each: a year is a bigger thing than a month. */
const SPARKS = { month: 16, year: 36, all: 36 } as const;

/** A month or a year was finished: in place of the next group, until Enter. */
function MilestoneCard({ milestone, review }: { milestone: MilestoneView; review: DuplicatesReview }) {
  const sparks = SPARKS[milestone.kind];
  return (
    <section className={`milestone milestone-${milestone.kind}`} role="status">
      <div className="milestone-mark" aria-hidden="true">
        ✓
        <span className="sparkles">
          {Array.from({ length: sparks }, (_, i) => <span key={i} className="spark" style={{ '--a': `${(i * 360) / sparks}deg`, '--d': `${90 + (i % 3) * 45}px`, animationDelay: `${(i % 4) * 0.12}s` } as CSSProperties} />)}
        </span>
      </div>
      <h2>{milestone.title}</h2>
      {milestone.lines.map((line) => <p key={line}>{line}</p>)}
      {milestone.buttonText && <button tabIndex={-1} className="primary" onClick={() => review.carryOn()}><kbd>Enter</kbd> · {milestone.buttonText}</button>}
    </section>
  );
}

function Status({ view, account, protection, openScan }: { view: DuplicatesView; account: string; protection: ProtectionView | null; openScan: () => void }) {
  return (
    <section className="collapsing status-lines">
      {/* Why nothing can be reviewed yet, or why nothing can be trashed yet. */}
      {view.blockedText && (
        <div className="banner tone-caution">
          <strong>⚠ {view.blockedText}</strong>
          <button onClick={openScan}>Open Scan</button>
        </div>
      )}
      {/* What counts as a duplicate, on request. */}
      <ToggleNote label="How are duplicates found?" text={view.ruleText} />
      <StillLooking text={view.stillLookingText} />
      <StillLooking text={view.notAnalysedText} paused />
      {/* At the top right on a wide page; on a narrow one it stays here, under the progress notes. */}
      <ProtectionToggles account={account} view={protection} />
      {view.queueText && <span className="muted status-note">{view.queueText}</span>}
      {view.queueWaitingText && <span className="warn">{view.queueWaitingText}</span>}
    </section>
  );
}

const BUTTONS: { key: string; label: string; act: (r: DuplicatesReview) => void; trash?: boolean }[] = [
  { key: 'D', label: 'Trash marked', act: (r) => r.approve(), trash: true },
  { key: 'K', label: 'Keep these', act: (r) => r.keep() },
  { key: 'S', label: 'Skip for now', act: (r) => r.defer() },
  { key: 'A', label: 'Select all photos', act: (r) => r.focusAll() },
  { key: 'Z', label: 'Undo', act: (r) => r.undo() },
];

/**
 * The Duplicates tab. [refreshKey]: null while the jobs are still loading; the groups are (re)built
 * when it becomes or changes to a value. [analysisStep]: null unless the analysis is running, else how far it has gone,
 * in steps of REFRESH_EVERY_PHOTOS: the groups are built again at each new step. [onSearchLike]: "Search more like these" with the group's photos.
 */
export function Duplicates({ review, stats, active, refreshKey, analysisStep, account, protection, openScan, onSearchLike }: {
  review: DuplicatesReview; active: boolean; refreshKey: string | null; analysisStep: number | null; account: string; protection: ProtectionView | null;
  stats: EmbeddingStats;
  openScan: () => void; onSearchLike: (mediaKeys: MediaKey[]) => void;
}) {
  // Built when the tab opens, and again when a library scan or analysis finishes.
  useEffect(() => {
    if (refreshKey !== null) review.show();
  }, [review, refreshKey]);
  // While the analysis runs, and this tab is shown, again each time it has gone a step on (the page's duplicatesStep).
  useEffect(() => {
    review.setAnalysing(analysisStep !== null);
  }, [review, analysisStep !== null]);
  useEffect(() => {
    if (active && analysisStep !== null) review.analysisGrew();
  }, [review, active, analysisStep]);
  return <DuplicatesScreen review={review} stats={stats} active={active} account={account} protection={protection} openScan={openScan} onSearchLike={onSearchLike} />;
}

/** What the Duplicates tab shows and how it answers keys and clicks. [active]: shown and answering keys. */
export function DuplicatesScreen({ review, stats, active, account, protection, openScan, onSearchLike }: {
  review: DuplicatesReview; active: boolean; account: string; protection: ProtectionView | null;
  stats: EmbeddingStats;
  openScan: () => void; onSearchLike: (mediaKeys: MediaKey[]) => void;
}) {
  const view = useSyncExternalStore(review.subscribe, review.getView);
  useEffect(() => { review.setUsageActive(active); return () => review.setUsageActive(false); }, [review, active]);
  // Leaving the tab closes the map of months and what was trashed.
  useEffect(() => {
    if (active) return;
    review.showMonths(false);
    review.showHistory(false);
  }, [review, active]);
  useWorkbenchKeys({
    // Behind the open map or history no key decides on a group.
    active: active && !view.monthsOpen && !view.history?.open,
    viewerOpen: view.viewer !== null,
    gridKey,
    onGrid: {
      approve: () => review.approve(), keep: () => review.keep(), defer: () => review.defer(), focusAll: () => review.focusAll(),
      undo: () => review.undo(), open: () => review.openFocused(), toggle: () => review.toggleFocused(),
      smaller: () => review.resize(-1), larger: () => review.resize(1),
      left: (h, s) => review.focusMove(-1, 0, h, s), right: (h, s) => review.focusMove(1, 0, h, s), up: (h, s) => review.focusMove(0, -1, h, s), down: (h, s) => review.focusMove(0, 1, h, s),
    },
    onViewer: {
      close: () => review.viewerClose(), previous: () => review.viewerStep(-1), next: () => review.viewerStep(1), toggle: () => review.viewerToggle(),
      rotate: () => review.viewerRotate(1),
    },
  });

  const grid = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLElement>(null);
  const card = useRef<HTMLElement>(null);
  useTopRowInView(view.group?.id ?? null, bar, card);
  usePinnedHeight(bar, '--bar-h');
  useEffect(() => {
    const el = grid.current;
    if (!el) return;
    // A hidden tab measures 0: keep the last real width.
    const observer = new ResizeObserver(([entry]) => entry!.contentRect.width > 0 && review.gridWidthMeasured(entry!.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, [review, view.group !== null]);

  return (
    <ScrollFrame className="duplicates" active={active} style={tileSizeStyle(view.tilePx)} onClick={(e) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.tile-image, button, a, input, select, textarea')) review.clearOutline();
    }}>
      <Status view={view} account={account} protection={protection} openScan={openScan} />
      <div className={view.group?.warningText ? 'duplicates-body with-warning' : 'duplicates-body'}>
        <section className="pinned-bar" ref={bar}>
          {view.problemText && <div className="banner tone-negative" role="alert"><strong>{view.problemText}</strong></div>}
          {/* The month being reviewed, in sight while a long group is scrolled: its name opens the map of months. */}
          {(view.progress?.canChoose || view.history) && (
            <div className="month-goal">
              {view.progress?.canChoose && <MonthPicker progress={view.progress} open={view.monthsOpen} review={review} />}
              {view.progress?.canChoose && view.progress.goal && (
                <>
                  <span className="muted">{view.progress.goal.countText}</span>
                  <span className="month-track" role="progressbar" aria-label={view.progress.goal.title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.progress.goal.percent}>
                    <span className="fill" style={{ width: `${view.progress.goal.percent}%` }} />
                  </span>
                </>
              )}
              {view.history && <TrashHistory history={view.history} review={review} />}
            </div>
          )}
          {/* One row: the group's selection (and what is being done), the buttons, and the photo size at the far end. */}
          <div className="bar-row">
            {view.group && <div className="selection">{view.group.selectionText}</div>}
            {view.workingText && <span className="working" role="status"><span className="spinner-inline" />{view.workingText}</span>}
            <div className="buttons">
              {BUTTONS.map((b) => (
                <Fragment key={b.key}>
                  <button tabIndex={-1} className={b.trash ? 'danger-outline' : ''} onClick={() => b.act(review)}><kbd>{b.key}</kbd> · {b.label}</button>
                  {/* Space beside Trash, as a checkbox of the outlined photos. */}
                  {b.trash && <MarkBox state={view.markState} onToggle={() => review.toggleFocused()} />}
                </Fragment>
              ))}
              <button tabIndex={-1} onClick={() => { const keys = review.groupKeysOrSay(); if (keys) onSearchLike(keys); }}>Search more like these</button>
            </div>
            <div className="bar-end">
              <SizeButtons canShrink={view.canShrink} canGrow={view.canGrow} onResize={(d) => review.resize(d)} />
            </div>
          </div>
          {/* Its own line, there while empty too: in the row it pushed the buttons along and wrapped them as it came and
              went with each Space (the user, 2026-12-07). */}
          {view.group && <p className="bar-warning tone-text-negative">{view.group.warningText}</p>}
          {view.keptNote && (
            <div className="banner tone-caution" role="status">
              <span>{view.keptNote.text}</span>
              <button tabIndex={-1} onClick={() => review.stopKeeping()}>{view.keptNote.buttonText}</button>
              <button tabIndex={-1} onClick={() => review.dismissKeptNote()}>OK</button>
            </div>
          )}
        </section>
        {view.loadingText && <p className="working" role="status"><span className="spinner-inline" />{view.loadingText}</p>}
        {view.emptyText && <p className="muted">{view.emptyText}</p>}
        {view.milestone && <MilestoneCard milestone={view.milestone} review={review} />}
        {view.group && (
          <section className="group" ref={card}>
            <div className="tiles" ref={grid}>
              {view.group.tiles.map((t) => <Tile key={t.mediaKey} tile={t} focusPulse={view.group!.focusPulse} review={review} stats={stats} />)}
            </div>
          </section>
        )}
      </div>
      {view.viewer && (
        <Viewer viewer={view.viewer} onContextPhoto={(mediaKey) => stats.pointAt(mediaKey)} onPrevious={() => review.viewerStep(-1)} onNext={() => review.viewerStep(1)} onToggle={() => review.viewerToggle()} onRotate={(d) => review.viewerRotate(d)} onClose={() => review.viewerClose()} />
      )}
      <Toast notice={view.notice} />
    </ScrollFrame>
  );
}
