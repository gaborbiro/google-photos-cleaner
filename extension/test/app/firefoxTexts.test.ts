import { afterEach, describe, expect, it, vi } from 'vitest';

describe("texts in Firefox's build name Firefox, not Chrome", () => {
  afterEach(() => {
    vi.doUnmock('../../src/app/shared/version');
    vi.restoreAllMocks();
  });

  it('on the graphics card, saved data that cannot be opened, and turning Photo Cleaner off', async () => {
    vi.resetModules();
    vi.doMock('../../src/app/shared/version', async (actual) => ({ ...(await actual<object>()), BROWSER: 'firefox', BROWSER_NAME: 'Firefox' }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { noGraphicsText } = await import('../../src/app/ai/graphics');
    const { storageProblemText } = await import('../../src/app/shared/db');
    const { ERASE_NOTE_TEXT } = await import('../../src/app/shared/eraseModel');
    const texts = [...['win', 'mac', 'linux', null].map((os) => noGraphicsText({ kind: 'no-card' }, os)), storageProblemText(new Error('boom')), ERASE_NOTE_TEXT];
    for (const text of texts) {
      expect(text).toContain('Firefox');
      expect(text).not.toMatch(/chrome/i);
    }
  });
});
