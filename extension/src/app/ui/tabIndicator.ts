// The purple line under the selected tab slides to the next one instead of jumping (2026-12-28).

import { type RefObject, useEffect, useLayoutEffect } from 'react';

/**
 * Puts [indicator] (a line inside [nav], positioned from its top left) under the selected tab, `button.tab.selected`:
 * measured after every drawing, and again when the bar changes size (a window resized, tabs wrapping onto a second row).
 * It is placed without sliding the first time; after that its position and width are animated by the stylesheet.
 */
export function useTabIndicator(nav: RefObject<HTMLElement | null>, indicator: RefObject<HTMLElement | null>): void {
  const place = () => {
    const bar = indicator.current;
    const selected = nav.current?.querySelector<HTMLElement>('button.tab.selected');
    if (!bar || !selected) return;
    bar.style.setProperty('--ind-x', `${selected.offsetLeft}px`);
    bar.style.setProperty('--ind-y', `${selected.offsetTop + selected.offsetHeight - bar.offsetHeight}px`);
    bar.style.setProperty('--ind-w', `${selected.offsetWidth}px`);
  };
  // After every drawing: the selection or the tabs may have changed.
  useLayoutEffect(() => {
    place();
  });
  useEffect(() => {
    const bar = indicator.current;
    // Slides only from the second placement on, so the line does not fly in from the corner when the page opens.
    const frame = requestAnimationFrame(() => bar?.setAttribute('data-ready', ''));
    const observer = new ResizeObserver(() => place());
    if (nav.current) observer.observe(nav.current);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
}
