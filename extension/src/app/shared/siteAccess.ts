// Photo Cleaner's access to photos.google.com, which the person can take away at any time (the extension's Details
// page in the browser, Site access: "On click", or off). Without it Chrome puts neither the page script nor the
// relay into Google Photos, and doesn't even show the extension which tabs are on photos.google.com, so nothing can
// be read or trashed. That is said as what it is, with a button that asks for the access again
// (chrome.permissions.request, which must come from a click), rather than as a closed or frozen tab.

import type { OpError } from '../../shared/protocol';

/** The sites Photo Cleaner needs, as the manifest's host_permissions and content scripts name them. */
export const PHOTOS_ORIGINS = ['https://photos.google.com/*'];

/**
 * A request that found no access. Waited for like a closed Photos tab (scan, analysis and trash queue carry on by
 * themselves once the access is back), and told from one by its message, as TAB_NOT_RESPONDING is.
 */
export const NO_SITE_ACCESS: OpError = { kind: 'NO_PHOTOS_TAB', message: 'Photo Cleaner is not allowed to use photos.google.com' };

/** Whether [error] is [NO_SITE_ACCESS]. */
export function isNoSiteAccess(error: { kind: string; message: string }): boolean {
  return error.kind === NO_SITE_ACCESS.kind && error.message === NO_SITE_ACCESS.message;
}

/** What the popup and panel say without the access. */
export const NO_SITE_ACCESS_TEXT = 'Photo Cleaner isn’t allowed to use photos.google.com, so it can’t read your library. Allow it to carry on.';

/** What a scan or analysis waiting for the access says. */
export const NO_SITE_ACCESS_WAITING_TEXT = 'Photo Cleaner isn’t allowed to use photos.google.com. Allow access; the scan continues by itself.';

/** What the trash queue says while it waits for the access. */
export const NO_SITE_ACCESS_TRASH_TEXT = 'Waiting: Photo Cleaner isn’t allowed to use photos.google.com. Allow access from Photo Cleaner’s button in the toolbar.';

/** The button that asks for the access again. */
export const ALLOW_ACCESS_LABEL = 'Allow access to Google Photos';

/**
 * Whether Photo Cleaner may use photos.google.com. A temporary grant ("On click", after clicking the toolbar button)
 * doesn't count: the scan and analysis work in the background, long after the click. If the browser can't say, it
 * is taken as allowed, so the requests themselves find out, as they did before this check.
 */
export async function hasSiteAccess(): Promise<boolean> {
  try {
    return await chrome.permissions.contains({ origins: PHOTOS_ORIGINS });
  } catch (error) {
    console.warn('Photo Cleaner: could not check its access to photos.google.com', error);
    return true;
  }
}

/** Asks the person for the access (the browser's own dialog). Only from a click. Whether it was given. */
export async function requestSiteAccess(): Promise<boolean> {
  try {
    return await chrome.permissions.request({ origins: PHOTOS_ORIGINS });
  } catch (error) {
    console.warn('Photo Cleaner: could not ask for access to photos.google.com', error);
    return false;
  }
}

/** Whether [origins], from chrome.permissions.onAdded or onRemoved, include photos.google.com. */
export function aboutPhotos(origins: readonly string[] | undefined): boolean {
  return (origins ?? []).some((origin) => PHOTOS_ORIGINS.includes(origin));
}
