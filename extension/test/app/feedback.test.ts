import { describe, expect, it, vi } from 'vitest';
import { FIREFOX_ID } from '../../scripts/firefoxManifest.mjs';
import { feedbackView } from '../../src/app/shared/feedback';

describe('feedback', () => {
  it('writes to the store listing’s address, with the version in the subject', () => {
    expect(feedbackView('0.4.71')).toEqual({
      email: 'nomadworkz@gmail.com',
      mailto: 'mailto:nomadworkz@gmail.com?subject=Photo%20Cleaner%20feedback%20(v0.4.71)',
      issuesUrl: 'https://github.com/gaborbiro/google-photos-cleaner/issues',
      ratingUrl: 'https://chromewebstore.google.com/detail/photo-cleaner-duplicates/aifhbfggponjmfgcmphpdpdmckkelbpj/reviews',
      storeName: 'the Chrome Web Store',
    });
  });

  it('in Firefox, sends people who rate to Firefox’s own store, by the add-on id the build has', async () => {
    vi.resetModules();
    vi.doMock('../../src/app/shared/version', async (actual) => ({ ...(await actual<object>()), BROWSER: 'firefox' }));
    const firefox = await import('../../src/app/shared/feedback');
    const { RatingCardModel } = await import('../../src/app/shared/ratingCardModel');
    vi.doUnmock('../../src/app/shared/version');
    const url = `https://addons.mozilla.org/firefox/addon/${FIREFOX_ID}/reviews/`;
    expect(firefox.feedbackView('0.4.71')).toMatchObject({ ratingUrl: url, storeName: 'Firefox Add-ons' });
    const card = new RatingCardModel({ read: async () => 'unknown', save: async () => {}, report: () => {} }).getView();
    expect(card.rateUrl).toBe(url);
    expect(card.text).toContain('a rating on Firefox Add-ons helps');
  });
});
