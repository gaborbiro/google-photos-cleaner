// The Categories tab in the review tab (docs/categories-tab.md): the list of categories as folds, and each category's
// or tag's review page with every photo in a virtualised grid. All state and texts come from CategoriesModel.

import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { KEEP, type CategoriesModel, type FoldView, type PageTabView, type PreviewTile, type ReviewPageView, type SectionView } from '../categories/categoriesModel';
import type { HistoryView } from '../categories/history';
import { categoryListKey, categoryReviewKey } from '../categories/keys';
import { clickClearsSelection } from '../shared/gridSelection';
import { viewerKeyWithKeep } from '../shared/keys';
import { ScrollFrame, type FramePlace } from '../ui/scrollFrames';
import { VirtualGrid } from '../ui/VirtualGrid';
import { BlockedBanner, StillLooking, ToggleNote, CloseButton, Confirm, enter, ExpandButton, MarkBox, OrderButtons, SizeButtons, Thumb, TileCaption, tileSizeStyle, Toast, usePinnedHeight, useWorkbenchKeys, Viewer, type Motion } from '../ui/Workbench';
import type { ProtectionView } from '../shared/jobView';
import { ProtectionToggles } from '../ui/JobCard';
import type { EmbeddingStats } from './embeddingStats';

/** A magnifier, for the Like box (Tabler's "search" icon, MIT). */
function SearchIcon() {
  return (
    <svg className="search-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0" />
      <path d="M21 21l-6 -6" />
    </svg>
  );
}

/** The Like box grows out of the magnifier, leftwards over where the order's buttons were. */
const LIKE_OPENED: Motion = {
  keyframes: [{ clipPath: 'inset(0 0 0 calc(100% - 2.5em) round 8px)', opacity: 0.4 }, { clipPath: 'inset(0 0 0 0 round 8px)', opacity: 1 }],
  timing: { duration: 240, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
};

/** A lock, on protected photos (Tabler's "lock" icon, MIT). */
function LockIcon() {
  return (
    <svg className="lock-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 13a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-6z" />
      <path d="M11 16a1 1 0 1 0 2 0a1 1 0 0 0 -2 0" />
      <path d="M8 11v-4a4 4 0 1 1 8 0v4" />
    </svg>
  );
}

/** A glimpse of the category only: the photos can't be clicked; Review is where they are seen and chosen. */
function PreviewRow({ label, tiles, stats }: { label: string; tiles: PreviewTile[]; stats: EmbeddingStats }) {
  return (
    <div className="fold-preview">
      <span className="muted small">{label}</span>
      <div className="fold-photos">
        {tiles.map((t) => (
          <div key={t.mediaKey} className={t.className} title={t.title} onContextMenu={() => stats.pointAt(t.mediaKey)}>
            <Thumb imageUrl={t.imageUrl} error={t.error} />
            {t.locked && <LockIcon />}
            {t.note && <span className="tile-note">{t.note}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

/** A clock with an arrow turning back around it, for what was trashed and can be restored (Tabler's "history" icon, MIT). */
function HistoryIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 8l0 4l2 2" />
      <path d="M3.05 11a9 9 0 1 1 .5 4m-.5 5v-5h5" />
    </svg>
  );
}

/**
 * The history icon at the top right: Recently trashed on the list, a category's or tag's "Trashed from here" on its
 * page, with how many trashings can still be restored. A click opens [HistoryPanel] (the user, 2026-12-07).
 */
function HistoryButton({ history, model }: { history: HistoryView | null; model: CategoriesModel }) {
  if (!history) return null;
  return (
    <button className={history.buttonClassName} tabIndex={-1} aria-expanded={history.open} aria-label={history.title} title={history.tooltip} onClick={() => model.toggleHistory(history.id)}>
      <HistoryIcon />
      {history.badge && <span className="history-badge">{history.badge}</span>}
    </button>
  );
}

/** The trashings behind the history icon, each with Restore while Google still has the photos. */
function HistoryPanel({ history, model }: { history: HistoryView | null; model: CategoriesModel }) {
  if (!history?.open) return null;
  return (
    <section className="history-panel" aria-label={history.title}>
      <div className="history-panel-head">
        <strong>{history.title}</strong>
        <span className="muted">{history.countText}</span>
        <button tabIndex={-1} className="ghost" title="Close" aria-label={`Close ${history.title}`} onClick={() => model.toggleHistory(history.id)}>×</button>
      </div>
      {history.about && <p className="muted small">{history.about}</p>}
      <ul className="fold-history">
        {history.batches.map((b) => (
          <li key={b.decisionId} className={b.canRestore ? undefined : 'muted'}>
            {b.text}
            {b.canRestore && <button tabIndex={-1} onClick={() => model.restore(b.decisionId)}>Restore</button>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Fold({ fold, model, stats, onReview }: { fold: FoldView; model: CategoriesModel; stats: EmbeddingStats; onReview: (id: string) => void }) {
  return (
    <section className={fold.className}>
      <button className="fold-head" tabIndex={-1} aria-expanded={fold.open} onClick={() => model.toggleFold(fold.id)}>
        <span className="fold-arrow" aria-hidden="true">{fold.open ? '▾' : '▸'}</span>
        <strong>{fold.name}</strong>
        <span className="muted">{fold.countText}</span>
      </button>
      {fold.open && (
        <div className="fold-body">
          <p className="muted small">{fold.about}</p>
          {fold.folds.map((f) => <Fold key={f.id} fold={f} model={model} stats={stats} onReview={onReview} />)}
          {fold.previews.map((row) => <PreviewRow key={row.label} label={row.label} tiles={row.tiles} stats={stats} />)}
          {fold.canReview && <button tabIndex={-1} className="primary" onClick={() => onReview(fold.id)}>Review</button>}
        </div>
      )}
    </section>
  );
}

/** "Probably clutter", or the other categories, with their folds. */
function Section({ section, model, stats, onReview, introToggle, children }: { section: SectionView | null; model: CategoriesModel; stats: EmbeddingStats; onReview: (id: string) => void; introToggle?: string; children?: ReactNode }) {
  if (!section) return null;
  return (
    <section className="category-section">
      <h2>{section.title}</h2>
      {introToggle ? <ToggleNote label={introToggle} text={section.intro} /> : <p className="muted">{section.intro}</p>}
      {children}
      {section.folds.map((f) => <Fold key={f.id} fold={f} model={model} stats={stats} onReview={onReview} />)}
    </section>
  );
}

function ReviewPage({ page, model, stats, active, tilePx, canShrink, canGrow }: {
  page: ReviewPageView; model: CategoriesModel; stats: EmbeddingStats; active: boolean; tilePx: number; canShrink: boolean; canGrow: boolean;
}) {
  const bar = useRef<HTMLElement>(null);
  const like = useRef<HTMLInputElement>(null);
  const likeForm = useRef<HTMLFormElement>(null);
  usePinnedHeight(bar, '--bar-h');
  // Opening the Like box puts the cursor in it; one open when the page is drawn again (back to its tab) stays as it is.
  const likeWasOpen = useRef(page.likeOpen);
  useLayoutEffect(() => {
    if (likeWasOpen.current === page.likeOpen) return;
    likeWasOpen.current = page.likeOpen;
    if (!page.likeOpen) return;
    enter(likeForm.current, LIKE_OPENED);
    like.current?.focus();
  }, [page.likeOpen]);
  return (
    <div className="category-page" onClick={(e) => {
      if (clickClearsSelection(e.target as Element)) model.clearSelection();
    }}>
      {/* What the page is, with the history icon at the top right; then, on one line, what the grid leaves out. */}
      <section className="collapsing category-head">
        <div className="head-row">
          <div className="head-text">
            <h2>{page.title}</h2>
            <p className="muted">{page.about}</p>
            {page.kindNote && <p className="muted">{page.kindNote}</p>}
          </div>
          <HistoryButton history={page.history} model={model} />
        </div>
        <HistoryPanel history={page.history} model={model} />
        <div className="left-out">
          {page.keptText && (
            <p className="muted">{page.keptText} · <button tabIndex={-1} className="link" onClick={() => model.showKept()}>Show</button></p>
          )}
        </div>
      </section>
      <section className="pinned-bar category-bar" ref={bar} onMouseDown={(e) => { if (!(e.target as Element).closest('.like-form')) like.current?.blur(); }}>
        {/* One row: what is selected, what to do with it, and the order (or the Like box in its place). */}
        <div className="bar-row">
          <div className="selection">{page.barText}</div>
          <div className="buttons">
            <button tabIndex={-1} className="danger-outline" onClick={() => model.approve()}><kbd>D</kbd> · {page.trashButtonText}</button>
            <MarkBox state={page.markState} onToggle={() => model.markSelected()} />
            <button tabIndex={-1} onClick={() => model.keepSelected()}><kbd>K</kbd> · {KEEP}</button>
            <button tabIndex={-1} onClick={() => model.selectAll()}><kbd>A</kbd> · Select all</button>
            <button tabIndex={-1} onClick={() => model.focusEdge('last')}><kbd>End</kbd> · Least sure</button>
          </div>
          <div className="bar-end">
            {page.likeOpen ? (
              <form ref={likeForm} className="like-form" onSubmit={(e) => { e.preventDefault(); model.sortLike(); like.current?.blur(); }}>
                <SearchIcon />
                <input
                  ref={like} id="category-like" type="text" autoComplete="off" aria-label="Photos most like" placeholder="Photos most like… (Enter)"
                  value={page.likeText} onChange={(e) => model.setLikeText(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); model.closeLike(); } }}
                />
                {page.likeStatus && <span className="muted small like-status" role="status">{page.likeStatus}</span>}
                <button type="button" tabIndex={-1} className="like-close" title="Close: back to the order before" aria-label="Close the Like box" onClick={() => model.closeLike()}>×</button>
              </form>
            ) : (
              <OrderButtons options={page.sortButtons} onSort={(id) => model.setSort(id)}>
                <button tabIndex={-1} className="like-open" title="Photos most like a few words first" aria-label="Sort by words" onClick={() => model.openLike()}><SearchIcon /></button>
              </OrderButtons>
            )}
            <SizeButtons canShrink={canShrink} canGrow={canGrow} onResize={(d) => model.resize(d)} />
          </div>
        </div>
        {page.confirm && (
          <Confirm confirm={page.confirm} onEnter={() => model.enter()} onCancel={() => model.cancel()}>
            {page.confirm.leastSureUnseen && <button className="primary" onClick={() => model.showLeastSure()}>Show them</button>}
          </Confirm>
        )}
        {page.trashed && (
          <div className="banner tone-positive" role="status">
            <span>{page.trashed.text}</span>
            <span className="banner-buttons">
              {page.trashed.canUndo && <button onClick={() => model.undoTrash()}>Undo</button>}
              <CloseButton label="Close this message" onClose={() => model.dismissTrashed()} />
            </span>
          </div>
        )}
      </section>
      <VirtualGrid
        count={page.count}
        tilePx={tilePx}
        focusIndex={page.focusIndex}
        focusPulse={page.focusPulse}
        active={active}
        onRange={model.rangeShown}
        onColumns={model.columnsMeasured}
        renderTile={(i) => {
          const t = model.tileAt(i);
          return (
            <figure key={t.mediaKey} className={t.className}>
              <div className="search-tile-image" title={t.title} onContextMenu={() => stats.pointAt(t.mediaKey)} onClick={(e) => model.tileClicked(i, e.shiftKey, e.ctrlKey || e.metaKey)}>
                <Thumb imageUrl={t.imageUrl} error={t.error} />
                {t.locked && <LockIcon />}
                {t.note && <span className="tile-note">{t.note}</span>}
                <span className="badges">{t.badges.map((b) => <span key={b} className="badge">{b}</span>)}</span>
                <ExpandButton onOpen={() => model.openViewer(i)} />
              </div>
              <TileCaption link={t.link} caption={t.caption} />
            </figure>
          );
        }}
      />
    </div>
  );
}

/** The open categories' tabs, when the first one opens: they slide out from behind the Categories tab. */
const ROW_SHOWN: Motion = {
  keyframes: [{ opacity: 0, transform: 'translateX(-24px)' }, { opacity: 1, transform: 'none' }],
  timing: { duration: 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
};

/** A page opened for the first time slides in from the side of its new tab. */
const PAGE_OPENED: Motion = {
  keyframes: [{ opacity: 0, transform: 'translateX(32px)' }, { opacity: 1, transform: 'none' }],
  timing: { duration: 280, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
};
/** Going back to a tab already open: a short fade, so the change is seen but not dwelt on. */
const PAGE_SHOWN: Motion = {
  keyframes: [{ opacity: 0.3 }, { opacity: 1 }],
  timing: { duration: 160, easing: 'ease-out' },
};

/** A new tab drops into the tab row and glows in the accent colour [accent] for a moment. */
function tabOpened(accent: string): Motion {
  const glow = `color-mix(in srgb, ${accent} 28%, transparent)`;
  return {
    keyframes: [
      { opacity: 0, transform: 'translateY(-12px) scale(0.8)', backgroundColor: glow },
      { opacity: 1, transform: 'none', backgroundColor: glow, offset: 0.2 },
      { opacity: 1, transform: 'none', backgroundColor: glow, offset: 0.55 },
      { opacity: 1, transform: 'none', backgroundColor: 'transparent' },
    ],
    timing: { duration: 1600, easing: 'ease-out' },
  };
}

/** A tab of the open categories; it arrives with [tabOpened]. A click shows its page, from any main tab ([onShow]). */
function PageTab({ tab, model, onShow }: { tab: PageTabView; model: CategoriesModel; onShow: () => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    enter(el, tabOpened(getComputedStyle(el).getPropertyValue('--pc-accent').trim()));
  }, []);
  return (
    <span ref={ref} className={tab.selected ? 'page-tab selected' : 'page-tab'}>
      <button tabIndex={-1} aria-current={tab.selected ? 'page' : undefined} onClick={() => { model.showPage(tab.id); onShow(); }}>{tab.text}</button>
      <button tabIndex={-1} className="page-tab-close" title={`Close ${tab.text}`} aria-label={`Close ${tab.text}`} onClick={() => model.closePage(tab.id)}>×</button>
    </span>
  );
}

/**
 * [active]: shown and answering keys; a hidden tab keeps its state but ignores the keyboard. [tabsSlot]: the place in
 * the main tab row, right after "Categories", where the tabs of the open categories always are (the user, 2026-12-06);
 * [openTab] brings this tab forward when one of them is clicked from another.
 */
export function Categories({ model, stats, active, tabsSlot, openTab, account, protection, openScan, openSettings }: {
  model: CategoriesModel; stats: EmbeddingStats; active: boolean; tabsSlot: HTMLElement | null; openTab: () => void; account: string; protection: ProtectionView | null; openScan: () => void; openSettings: () => void;
}) {
  const view = useSyncExternalStore(model.subscribe, model.getView);
  // The progress notes, then the padlocks: at the top right on a wide page, under the notes on a narrow one.
  const notes = (
    <div className="section-notes">
      <StillLooking text={view.stillLookingText} />
      <StillLooking text={view.coverageText} paused />
      <ProtectionToggles account={account} view={protection} />
    </div>
  );
  const page = view.page;

  useEffect(() => {
    if (active) model.start();
  }, [active, model]);
  useEffect(() => { model.setUsageActive(active); return () => model.setUsageActive(false); }, [model, active]);

  // Each open category's tab scrolls in a frame of its own and comes back as far down as it was left; a page
  // opened for the first time, at its top (scrollFrames.tsx). Its frame is drawn anew each time, so its place is kept here.
  const opening = view.shownOpening;
  const places = useRef(new Map<number, FramePlace>());
  const placeOf = (n: number): FramePlace => {
    const kept = places.current.get(n) ?? { top: 0 };
    places.current.set(n, kept);
    return kept;
  };
  // The page under the tabs plays a movement at every switch: a new one slides in.
  const shown = useRef(opening);
  const seen = useRef(new Set([opening]));
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (shown.current === opening) return;
    shown.current = opening;
    const opened = !seen.current.has(opening);
    seen.current.add(opening);
    if (active) enter(content.current, opened ? PAGE_OPENED : PAGE_SHOWN);
  }, [opening]);
  const row = useRef<HTMLElement>(null);
  // The open categories' tabs slide out from behind the Categories tab when the first category opens; they fold
  // away into it when the last one closes (`.page-tabs[hidden]` in app.css).
  const rowShown = view.pageTabsShown;
  const rowWasShown = useRef(rowShown);
  useLayoutEffect(() => {
    if (rowWasShown.current === rowShown) return;
    rowWasShown.current = rowShown;
    if (rowShown && active) enter(row.current, ROW_SHOWN);
  }, [rowShown]);

  const viewer = {
    close: () => model.viewerClose(), previous: () => model.viewerStep(-1), next: () => model.viewerStep(1), toggle: () => model.viewerToggle(),
    rotate: () => model.viewerRotate(1), keep: () => model.viewerKeep(),
  };
  useWorkbenchKeys({
    active: active && page === null,
    viewerOpen: view.viewer !== null,
    gridKey: categoryListKey,
    viewerKey: viewerKeyWithKeep,
    onGrid: {
      up: () => model.listMove(-1), down: () => model.listMove(1), open: () => model.listOpen(), close: () => model.listClose(),
    },
    onViewer: viewer,
  });
  useWorkbenchKeys({
    active: active && page !== null,
    viewerOpen: view.viewer !== null,
    gridKey: categoryReviewKey,
    viewerKey: viewerKeyWithKeep,
    onGrid: {
      approve: () => model.approve(), mark: () => model.markSelected(), keep: () => model.keepSelected(), selectAll: () => model.selectAll(),
      enter: () => model.enter(), escape: () => model.escape(), first: () => model.focusEdge('first'), last: () => model.focusEdge('last'),
      left: (h, s) => model.focusMove(-1, 0, h, s), right: (h, s) => model.focusMove(1, 0, h, s), up: (h, s) => model.focusMove(0, -1, h, s), down: (h, s) => model.focusMove(0, 1, h, s),
      smaller: () => model.resize(-1), larger: () => model.resize(1),
    },
    onViewer: viewer,
  });

  const openPage = (id: string) => model.openReview(id);
  return (
    <div className="categories" hidden={!active} style={tileSizeStyle(view.tilePx)}>
      {/* In the main tab row whichever tab shows; there while empty too, hidden, so it can fold away when the last page
          closes. While another main tab shows, none of them is marked as showing (`.elsewhere`). */}
      {tabsSlot && createPortal(
        <span className={active ? 'page-tabs' : 'page-tabs elsewhere'} ref={row} role="group" aria-label="Open categories" hidden={!rowShown}>
          {view.pageTabs.map((t) => <PageTab key={t.opening} tab={t} model={model} onShow={openTab} />)}
        </span>,
        tabsSlot,
      )}
      {view.protectedNote && (
        <div className="banner tone-caution" role="status">
          <span>{view.protectedNote.text}</span>
          {view.protectedNote.settings && <button onClick={openSettings}>Open Settings</button>}
          {view.protectedNote.stopKeeping && <button onClick={() => model.stopKeepingNoted()}>{view.protectedNote.stopKeeping}</button>}
          <button onClick={() => model.dismissProtectedNote()}>OK</button>
        </div>
      )}
      <ScrollFrame key={opening} className="category-content" active={active} place={placeOf(opening)} frameRef={content}>
        {page ? (
          <ReviewPage key={page.id} page={page} model={model} stats={stats} active={active} tilePx={view.tilePx} canShrink={view.canShrink} canGrow={view.canGrow} />
        ) : (
          <div className="category-list">
            {view.recentlyTrashed && (
              <div className="head-row list-head">
                <HistoryButton history={view.recentlyTrashed} model={model} />
              </div>
            )}
            <HistoryPanel history={view.recentlyTrashed} model={model} />
            {view.workingText && <p className="working" role="status"><span className="spinner-inline" />{view.workingText}</p>}
            {view.failureText && <div className="banner tone-negative">{view.failureText}</div>}
            <BlockedBanner text={view.blockedText} openScan={openScan} />
            {view.emptyText && <p className="muted">{view.emptyText}</p>}
            {/* The title and what it is first, then how much is sorted so far, right under them. */}
            {view.clutter ? <Section section={view.clutter} model={model} stats={stats} onReview={openPage} introToggle="What is clutter?">{notes}</Section> : notes}
            {view.chipsText && (
              <div className="tag-chips">
                <span className="muted">{view.chipsText}</span>
                {view.chips.map((c) => <button key={c.id} tabIndex={-1} className="chip" onClick={() => openPage(c.id)}>{c.text}</button>)}
              </div>
            )}
            <Section section={view.other} model={model} stats={stats} onReview={openPage} />
          </div>
        )}
      </ScrollFrame>
      {view.viewer && (
        <Viewer viewer={view.viewer} onContextPhoto={(mediaKey) => stats.pointAt(mediaKey)} onPrevious={() => model.viewerStep(-1)} onNext={() => model.viewerStep(1)} onToggle={() => model.viewerToggle()} onRotate={(d) => model.viewerRotate(d)} onClose={() => model.viewerClose()} />
      )}
      <Toast notice={view.notice} />
    </div>
  );
}
