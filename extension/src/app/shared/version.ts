// The extension's version, built in by build.mjs from static-app/manifest.json (vitest.config.mjs
// sets one for the tests). The background page is an offscreen document, which Chrome gives only
// runtime messaging: it can't ask for the manifest.

declare const __PHOTO_CLEANER_VERSION__: string;
declare const __PHOTO_CLEANER_LOCAL_BUILD__: boolean;
declare const __PHOTO_CLEANER_WORKTREE__: string | null;

export const BUILT_VERSION: string = __PHOTO_CLEANER_VERSION__;
/**
 * Built with `npm run build`, for loading unpacked, not by `npm run package` for the store: it marks
 * itself (red icons, see scripts/localBuild.mjs; "local build" beside its version) so that it can't be mistaken
 * for the store version installed beside it.
 */
export const LOCAL_BUILD: boolean = __PHOTO_CLEANER_LOCAL_BUILD__;
/**
 * The coding agent's worktree a local build comes from (scripts/worktree.mjs), so builds of several branches open
 * side by side (`npm run try`) can be told apart; null for the main checkout's build and for a release.
 */
export const WORKTREE: string | null = __PHOTO_CLEANER_WORKTREE__;

declare const __PHOTO_CLEANER_BROWSER__: 'chrome' | 'firefox';
/**
 * The browser this build is for: `npm run build` builds for Chrome (and Edge, Brave), `npm run build:firefox` for
 * Firefox (scripts/firefoxManifest.mjs). Only what Firefox lacks is decided by it (background/engineHost.ts).
 */
export const BROWSER: 'chrome' | 'firefox' = __PHOTO_CLEANER_BROWSER__;
/** The browser's name, for texts. */
export const BROWSER_NAME = BROWSER === 'firefox' ? 'Firefox' : 'Chrome';
