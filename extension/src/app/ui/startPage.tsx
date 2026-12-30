// Starts one of Photo Cleaner's pages, or on a phone says that it needs a computer (shared/phone.ts).

import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { onPhone, PHONE_TEXT } from '../shared/phone';

/** Draws [page] into the document; on a phone, only the notice: nothing of [page] starts. [className]: the page's own frame. */
export async function startPage(page: ReactNode, className: 'popup' | 'review'): Promise<void> {
  const phone = await onPhone();
  createRoot(document.getElementById('root')!).render(phone ? (
    <main className={className}>
      <h1>Photo Cleaner</h1>
      <p>{PHONE_TEXT}</p>
    </main>
  ) : page);
}
