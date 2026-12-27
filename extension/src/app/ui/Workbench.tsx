// What the review tab's workbenches (Duplicates, Search and Clutter's pages) share: the keyboard (with held arrows
// that slide), the outline's bounce, the bar's pieces, a photo's tile pieces, the large photo viewer and the toast.

import { type CSSProperties, type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { HeldArrow, repeatsWhenHeld, viewerKey, type KeyPress, type KeyResult, type ViewerAction } from '../shared/keys';
import type { ConfirmBarView } from '../shared/confirm';
import type { MarkState } from '../shared/gridSelection';
import { markBoxLook } from '../shared/marking';
import type { MediaKey } from '../../shared/ids';

function pressOf(e: KeyboardEvent): KeyPress {
  const target = e.target as HTMLElement | null;
  const inTextField = !!target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
  return { key: e.key, repeat: e.repeat, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, inTextField };
}

/**
 * The keyboard of a workbench while it is [active]: [gridKey] maps a key press to an action, which
 * [onGrid] carries out ([held]: a repeat of a held arrow). While the viewer is open it takes every key.
 */
export function useWorkbenchKeys<A extends string, V extends string = ViewerAction>(options: {
  active: boolean;
  viewerOpen: boolean;
  gridKey: (press: KeyPress) => KeyResult<A>;
  onGrid: Record<A, (held: boolean, shift: boolean) => void>;
  viewerKey?: (press: KeyPress) => KeyResult<V>;
  onViewer: Record<V, () => void>;
}): void {
  const { active, viewerOpen, gridKey } = options;
  const mapViewerKey = options.viewerKey ?? viewerKey;
  // The latest handlers, so the listeners added below never act on an earlier render's.
  const handlers = useRef(options);
  handlers.current = options;
  useEffect(() => {
    if (!active) return;
    const held = new HeldArrow((ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    });
    /** Acts once now; a held arrow then keeps acting at our pace ([wasHeld] true for those repeats). */
    const act = (key: string, shift: boolean, action: (wasHeld: boolean, shift: boolean) => void) => {
      action(false, shift);
      if (repeatsWhenHeld(key)) held.hold(key, () => action(true, shift));
      else held.release();
    };
    const onKey = (e: KeyboardEvent) => {
      const press = pressOf(e);
      const result = viewerOpen ? mapViewerKey(press) : gridKey(press);
      if (result.kind === 'ignore') return;
      e.preventDefault();
      if (result.kind === 'swallow') return;
      if (viewerOpen) return act(press.key, false, handlers.current.onViewer[result.action as V]);
      act(press.key, press.shiftKey, handlers.current.onGrid[result.action as A]);
    };
    const onKeyUp = (e: KeyboardEvent) => held.released(e.key);
    const onBlur = () => held.release();
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      held.release();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [active, viewerOpen, gridKey, mapViewerKey]);
}

/** The outline's bounce: the photo lifts 3 px and settles back. */
const LIFT: Keyframe[] = [{ transform: 'translateY(0)' }, { transform: 'translateY(-3px)' }, { transform: 'translateY(0)' }];
const LIFT_TIMING: KeyframeAnimationOptions = { duration: 200, easing: 'ease-out' };

/** Whether the system asks for less motion. */
function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/** A movement to play once on an element. */
export interface Motion {
  keyframes: Keyframe[];
  timing: KeyframeAnimationOptions;
}

/**
 * [element] plays [motion] once, unless the system asks for less motion. Played from script rather than CSS, so
 * it plays when something arrives and not again each time its tab is shown.
 */
export function enter(element: HTMLElement | null, motion: Motion): void {
  if (element && !reducedMotion()) element.animate(motion.keyframes, motion.timing);
}

/**
 * A tile's response to focus: the photo the keys act on ([current]) is scrolled into view (A, which
 * outlines every photo, scrolls nothing), and every focus action bounces the outlined photos.
 */
export function useFocusFeedback(tile: RefObject<HTMLElement | null>, image: RefObject<HTMLElement | null>, focused: boolean, current: boolean, focusPulse: number): void {
  useEffect(() => {
    if (current) tile.current?.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, [tile, current, focusPulse]);
  useEffect(() => {
    if (focused && !reducedMotion()) image.current?.animate(LIFT, LIFT_TIMING);
  }, [image, focused, focusPulse]);
}

/**
 * The bounce alone, for a tile of a grid that draws only the rows near the screen (ui/VirtualGrid.tsx), which itself
 * brings the photo the keys act on into view: [current] lifts on each focus action, but not when its row is drawn
 * again as it scrolls near.
 */
export function useLift(image: RefObject<HTMLElement | null>, current: boolean, focusPulse: number): void {
  const seen = useRef(focusPulse);
  useEffect(() => {
    if (seen.current === focusPulse) return;
    seen.current = focusPulse;
    if (current && !reducedMotion()) image.current?.animate(LIFT, LIFT_TIMING);
  }, [image, current, focusPulse]);
}

/**
 * Keeps the CSS variable [name] at [element]'s height, for what is pinned below it (the tabs wrap
 * at narrow widths and zoom). A hidden element measures 0 and leaves the variable as it was.
 */
export function usePinnedHeight(element: RefObject<HTMLElement | null>, name: string): void {
  useEffect(() => {
    const el = element.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      const height = el.getBoundingClientRect().height;
      if (height > 0) document.documentElement.style.setProperty(name, `${height}px`);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [element, name]);
}

/** The photos' size for the stylesheet (`--tile-px`), on the workbench that holds them. */
export function tileSizeStyle(tilePx: number): CSSProperties {
  return { '--tile-px': `${tilePx}px` } as CSSProperties;
}

/**
 * Space as a checkbox (the user, 2026-12-07): ticked when every photo Space acts on is marked for the trash, half
 * ticked when some are (Space then marks the rest), empty when none are. A click does what Space does. With nothing
 * selected ([state] null) it isn't shown, but keeps its place, so the buttons beside it never move ([markBoxLook]).
 */
export function MarkBox({ state, onToggle }: { state: MarkState | null; onToggle: () => void }) {
  const look = markBoxLook(state);
  return (
    <button tabIndex={-1} role="checkbox" aria-checked={look.checked} className={look.className} onClick={onToggle}>
      <span className="mark-box-square" aria-hidden="true" />
      <kbd>Space</kbd> · Trash
    </button>
  );
}

/** − and +: the photos one size smaller or larger (the - and + keys do the same). */
export function SizeButtons({ canShrink, canGrow, onResize }: { canShrink: boolean; canGrow: boolean; onResize: (delta: 1 | -1) => void }) {
  return (
    <span className="segmented size-buttons" role="group" aria-label="Photo size">
      <button tabIndex={-1} disabled={!canShrink} title="Smaller photos (-)" aria-label="Smaller photos" onClick={() => onResize(-1)}>−</button>
      <button tabIndex={-1} disabled={!canGrow} title="Larger photos (+)" aria-label="Larger photos" onClick={() => onResize(1)}>+</button>
    </span>
  );
}

/** An option of the order's buttons ("Best", "Newest"…), as the models give them. */
export interface OrderButton {
  id: string;
  label: string;
  selected: boolean;
}

/** The order's buttons at the end of the bar; [children] after them (a Clutter page's magnifier). */
export function OrderButtons<I extends string>({ options, onSort, children }: { options: (OrderButton & { id: I })[]; onSort: (id: I) => void; children?: ReactNode }) {
  return (
    <span className="segmented" role="group" aria-label="Order">
      {options.map((o) => (
        <button key={o.id} tabIndex={-1} className={o.selected ? 'selected' : ''} aria-pressed={o.selected} onClick={() => onSort(o.id)}>{o.label}</button>
      ))}
      {children}
    </span>
  );
}

/** The question in the bar before something happens: Enter confirms, Esc cancels; [children] before Enter's button. */
export function Confirm({ confirm, onEnter, onCancel, children }: { confirm: ConfirmBarView; onEnter: () => void; onCancel: () => void; children?: ReactNode }) {
  return (
    <div className={confirm.className} role="alertdialog" aria-label={confirm.title}>
      {confirm.lines.map((line) => <strong key={line}>{line}</strong>)}
      <div className="buttons">
        {children}
        <button className={confirm.buttonClassName} onClick={onEnter}><kbd>Enter</kbd> · {confirm.buttonText}</button>
        <button onClick={onCancel}><kbd>Esc</kbd> · Cancel</button>
      </div>
    </div>
  );
}

/** The library can't be searched or sorted yet (not scanned, or the scan unfinished): why, and the way to the Scan tab. */
/** A small toggle header that opens its explanation underneath, in the size of the notes around it (Duplicates, Clutter). */
export function ToggleNote({ label, text }: { label: string; text: string | null }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  return (
    <div className="status-note-block">
      <button tabIndex={-1} className="toggle-note" aria-expanded={open} onClick={() => setOpen(!open)}>{label}</button>
      {open && <p className="muted status-note">{text}</p>}
    </div>
  );
}

/**
 * The quiet note about photos not looked at yet (shared/stillLooking.ts), with a small spinner while the analysis runs, or a pause
 * icon when it doesn't: no warning, just a nudge to carry on when the user likes. Nothing while [text] is null.
 */
export function StillLooking({ text, paused = false }: { text: string | null; paused?: boolean }) {
  if (!text) return null;
  return (
    <span className="muted still-looking">
      {paused
        ? <svg className="pause-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="3.5" y="2.5" width="3" height="11" rx="1" /><rect x="9.5" y="2.5" width="3" height="11" rx="1" /></svg>
        : <span className="spinner-inline" aria-hidden="true" />}
      {' '}{text}
    </span>
  );
}

export function BlockedBanner({ text, openScan }: { text: string | null; openScan: () => void }) {
  if (!text) return null;
  return (
    <div className="banner tone-caution">
      <strong>⚠ {text}</strong>
      <button onClick={openScan}>Open Scan</button>
    </div>
  );
}

/** A photo's thumbnail in a tile, or while there is none, why (or … while it loads). */
export function Thumb({ imageUrl, error }: { imageUrl: string | null; error: string | null }) {
  return imageUrl ? <img src={imageUrl} alt="" draggable={false} /> : <span className="muted small">{error ?? '…'}</span>;
}

/** ⤢ on a tile: views the photo large, without selecting it. */
export function ExpandButton({ onOpen }: { onOpen: () => void }) {
  return <button className="expand" title="View large (Enter)" aria-label="View large" tabIndex={-1} onClick={(e) => { e.stopPropagation(); onOpen(); }}>⤢</button>;
}

/** Under a tile: when the photo was taken (and more), a link to it in Google Photos. */
export function TileCaption({ link, caption }: { link: string; caption: string }) {
  return <figcaption className="small"><a href={link} target="_blank" rel="noreferrer" tabIndex={-1}>{caption}</a></figcaption>;
}

export interface ViewerProps {
  viewer: {
    mediaKey: MediaKey; imageUrl: string | null; loading: boolean; statusText: string | null; infoText: string; selectionText: string; tone: string; link: string;
    rotationDeg: number; sideways: boolean; rotationText: string | null;
    toggleText?: string;
    /** More about the photo (the Categories tab: its closest match); none when null. */
    detailText?: string | null;
    /** A number behind [detailText], small and grey (Duplicates: the exact similarity); none when null. */
    detailNote?: string | null;
  };
  onPrevious: () => void;
  onNext: () => void;
  onToggle: () => void;
  onRotate: (delta: 1 | -1) => void;
  onClose: () => void;
  onContextPhoto: (mediaKey: MediaKey) => void;
}

/** One photo large, framed in what will happen to it; turned for viewing when asked (nothing is saved). */
export function Viewer({ viewer, onPrevious, onNext, onToggle, onRotate, onClose, onContextPhoto }: ViewerProps) {
  return (
    <div className="viewer" role="dialog" aria-modal="true" aria-label="Photo">
      <div className={`viewer-photo tone-${viewer.tone}`}>
        {viewer.imageUrl
          ? <img src={viewer.imageUrl} alt="" onContextMenu={() => onContextPhoto(viewer.mediaKey)} className={viewer.sideways ? 'sideways' : ''} style={{ transform: `rotate(${viewer.rotationDeg}deg)` }} />
          : <span className="muted">Loading…</span>}
        {viewer.loading && viewer.imageUrl && <div className="spinner" />}
      </div>
      <div className="viewer-info">
        <span className="mono">{viewer.infoText}</span>
        <strong className={`tone-text-${viewer.tone}`}>{viewer.selectionText}</strong>
        {viewer.detailText && <span>{viewer.detailText}{viewer.detailNote && <> <span className="similarity-percent">{viewer.detailNote}</span></>}</span>}
        {viewer.statusText && <span className="muted">{viewer.statusText}</span>}
        {viewer.rotationText && <span className="muted">{viewer.rotationText}</span>}
      </div>
      <div className="viewer-buttons">
        <button tabIndex={-1} onClick={onPrevious}>← Previous</button>
        <button tabIndex={-1} onClick={onNext}>Next →</button>
        <button tabIndex={-1} onClick={onToggle}><kbd>Space</kbd> · {viewer.toggleText ?? 'Toggle trash'}</button>
        <button tabIndex={-1} title="Turn anticlockwise, for viewing only" onClick={() => onRotate(-1)}>↺ Rotate left</button>
        <button tabIndex={-1} title="Turn clockwise, for viewing only" onClick={() => onRotate(1)}><kbd>R</kbd> · Rotate right</button>
        <a href={viewer.link} target="_blank" rel="noreferrer"><button tabIndex={-1}>Open in Google Photos <span aria-hidden="true">↗</span></button></a>
        <button tabIndex={-1} onClick={onClose}><kbd>Esc</kbd> · Close</button>
      </div>
    </div>
  );
}

export interface ToastNotice {
  text: string;
  tone: string;
  sequence: number;
  visibleMs: number;
}

/** A small × that closes a message. */
export function CloseButton({ label, onClose }: { label: string; onClose: () => void }) {
  return <button type="button" tabIndex={-1} className="message-close" title={label} aria-label={label} onClick={onClose}>×</button>;
}

/** Bottom right; stays while the mouse is over it, so a longer message can be finished; × closes it at once. */
export function Toast({ notice }: { notice: ToastNotice | null }) {
  const [shown, setShown] = useState<ToastNotice | null>(null);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    setShown(notice);
  }, [notice]);
  useEffect(() => {
    if (!shown || held) return;
    const timer = setTimeout(() => setShown(null), shown.visibleMs);
    return () => clearTimeout(timer);
  }, [shown, held]);
  return shown ? (
    <div key={shown.sequence} className={`toast tone-${shown.tone}`} role="status" onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)}>
      <span>{shown.text}</span>
      <CloseButton label="Close this message" onClose={() => { setShown(null); setHeld(false); }} />
    </div>
  ) : null;
}
