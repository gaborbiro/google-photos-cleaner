// Photo Cleaner works only on a computer: on a phone or tablet Google Photos' site sends people to its app, and there
// is no WebGPU for the AI in Firefox for Android. Firefox for Android can still install the add-on (a link, a synced
// account), so its pages say so there instead of offering an Open Google Photos that leads nowhere.

/** What Photo Cleaner's pages say on a phone or tablet, in place of everything else. */
export const PHONE_TEXT = 'Photo Cleaner doesn’t work on phones or tablets. Install it in your browser on a computer to clean up your Google Photos library.';

/**
 * Whether this is Android. Asked of the browser itself: Firefox for Android calls its platform "Linux aarch64", and
 * its user agent changes with "Desktop site". If the browser can't say, it is taken as a computer.
 */
export async function onPhone(): Promise<boolean> {
  try {
    return (await chrome.runtime.getPlatformInfo()).os === 'android';
  } catch (error) {
    console.warn('Photo Cleaner: could not ask which system this is', error);
    return false;
  }
}
