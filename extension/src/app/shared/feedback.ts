// Where people write with questions, ideas and problems: the same addresses as the Chrome Web Store
// listing (docs/chrome-web-store.md).

import { BROWSER } from './version';

export const FEEDBACK_EMAIL = 'nomadworkz@gmail.com';
export const ISSUES_URL = 'https://github.com/gaborbiro/google-photos-cleaner/issues';
/**
 * Where people rate Photo Cleaner: the listing's reviews in the store of the browser this build is for, by the store's
 * ID (not the unpacked one). Firefox's is found by the add-on id (scripts/firefoxManifest.mjs), whatever address name
 * the listing gets.
 */
const STORES = {
  chrome: { name: 'the Chrome Web Store', reviewsUrl: 'https://chromewebstore.google.com/detail/photo-cleaner-duplicates/aifhbfggponjmfgcmphpdpdmckkelbpj/reviews' },
  firefox: { name: 'Firefox Add-ons', reviewsUrl: 'https://addons.mozilla.org/firefox/addon/photo-cleaner@photocleaner.org/reviews/' },
};
export const STORE = STORES[BROWSER];

export interface FeedbackView {
  email: string;
  /** Opens the user's email app with the subject filled in, naming the version so a reply can tell what ran. */
  mailto: string;
  issuesUrl: string;
  ratingUrl: string;
  /** The store the rating is on, as a sentence names it. */
  storeName: string;
}

export function feedbackView(version: string): FeedbackView {
  const subject = `Photo Cleaner feedback (v${version})`;
  return { email: FEEDBACK_EMAIL, mailto: `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}`, issuesUrl: ISSUES_URL, ratingUrl: STORE.reviewsUrl, storeName: STORE.name };
}
