// The status bar along the bottom of the review tab: draws what shared/statusBar.ts says, nothing more. While it is out
// it publishes its height as `--status-h` (0 while away, eased by the stylesheet), which what sits at the bottom of the page
// (the tabs' scrolling frames, the toasts) leaves room for, so the bar covers nothing but the content that scrolls.

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { StatusBar as StatusBarModel, type StatusBarView, type StatusInputs } from '../shared/statusBar';

/** The model for this page, fed the jobs, the trash queue and Clutter's work as they change. */
export function useStatusBar(inputs: Omit<StatusInputs, 'nowMs'>): { view: StatusBarView; step: (by: 1 | -1) => void } {
  const model = useMemo(() => new StatusBarModel({ set: (fn, ms) => setTimeout(fn, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) }), []);
  useEffect(() => () => model.dispose(), [model]);
  const { scan, analysis, queue, clutter, clutterTabShown } = inputs;
  useEffect(() => {
    model.update({ scan, analysis, queue, clutter, clutterTabShown, nowMs: Date.now() });
  }, [model, scan, analysis, queue, clutter, clutterTabShown]);
  const view = useSyncExternalStore(model.subscribe, model.getView);
  return { view, step: (by) => model.step(by) };
}

/** Sets `--status-h` to the bar's height while it is out, and to nothing while it is away. */
function useStatusHeight(element: React.RefObject<HTMLElement | null>, visible: boolean): void {
  useEffect(() => {
    const el = element.current;
    const root = document.documentElement.style;
    if (!el || !visible) {
      root.setProperty('--status-h', '0px');
      return;
    }
    const observer = new ResizeObserver(() => root.setProperty('--status-h', `${el.getBoundingClientRect().height}px`));
    observer.observe(el);
    return () => observer.disconnect();
  }, [element, visible]);
}

export function StatusBar({ view, onStep }: { view: StatusBarView; onStep: (by: 1 | -1) => void }) {
  const bar = useRef<HTMLElement>(null);
  useStatusHeight(bar, view.visible);
  return (
    <aside ref={bar} className={`status-bar${view.visible ? ' is-out' : ''}`} role="status" aria-live="polite">
      {view.trash !== null && (
        <div className="status-row status-trash">
          <span className="spinner-inline" aria-hidden="true" />
          <span className="status-text">{view.trash}</span>
          {view.trashBar !== null && (
            <span className={view.trashBar.percent === null ? 'status-progress working' : 'status-progress'} role="progressbar" aria-label="Trashing" aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.trashBar.percent ?? undefined}>
              <span className="fill" style={view.trashBar.percent === null ? undefined : { width: `${view.trashBar.percent}%` }} />
            </span>
          )}
        </div>
      )}
      {view.line !== null && (
        <div className={view.result ? 'status-row is-result' : 'status-row'}>
          {!view.result && <span className="spinner-inline" aria-hidden="true" />}
          <span className="status-text" key={view.lineKey}>{view.line}</span>
          {view.dots !== null && (
            <span className="status-switch">
              <button className="status-arrow" aria-label="Previous status" onClick={() => onStep(-1)}>‹</button>
              <span className="status-dots" aria-hidden="true">
                {Array.from({ length: view.dots.count }, (_, i) => <span key={i} className={i === view.dots!.active ? 'dot active' : 'dot'} />)}
              </span>
              <button className="status-arrow" aria-label="Next status" onClick={() => onStep(1)}>›</button>
            </span>
          )}
        </div>
      )}
    </aside>
  );
}
