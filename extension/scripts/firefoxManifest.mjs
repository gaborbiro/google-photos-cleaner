// The Firefox build (`npm run build:firefox`, into dist-firefox/) has the same pages and code as Chrome's, with a
// manifest for Firefox made from Chrome's here. What differs, and why:
// - The background is an event page (`background.scripts`): Firefox runs no extension service workers.
// - No offscreen documents and no keeping the computer awake (chrome.power): the background page is a pinned tab
//   there (background/engineHost.ts), and the computer sleeps as it is set to (background/main.ts,
//   keepComputerAwake). Their permissions would only be warned about.
// - A shorter name: addons.mozilla.org allows 45 characters (Chrome 75), so only "Photo Cleaner", marked as a local
//   build like Chrome's. The store listing's own title can say more.
// - No Chrome-only keys (`key`, `minimum_chrome_version`, `version_name`); instead Firefox's add-on id, its oldest
//   version (142: the first that knows the data an add-on declares; WebGPU came in 141, on Windows; the page script
//   in Google Photos needs 128), and the data it may send: none required, and the optional usage statistics
//   (shared/usage.ts) as technical and interaction data.
// This is a first trial of Firefox, not yet released (docs/firefox.md).

import { isLocal, LOCAL_MARK } from './localBuild.mjs';

/** Firefox's add-on id. It names the add-on for good once published on addons.mozilla.org. */
export const FIREFOX_ID = 'photo-cleaner@photocleaner.org';
/** The oldest Firefox the build runs in. */
export const FIREFOX_MIN_VERSION = '142.0';
/** The name, within addons.mozilla.org's limit of 45 characters. */
export const FIREFOX_NAME = 'Photo Cleaner';
/** Chrome's permissions that Firefox doesn't have. */
const CHROME_ONLY_PERMISSIONS = ['offscreen', 'power'];

/** [manifest] (Chrome's, as built: local or release) for Firefox. */
export function firefoxManifest(manifest) {
  const { key: _key, minimum_chrome_version: _minimum, version_name: _versionName, background, ...rest } = manifest;
  return {
    ...rest,
    name: FIREFOX_NAME + (isLocal(manifest) ? LOCAL_MARK : ''),
    permissions: manifest.permissions.filter((permission) => !CHROME_ONLY_PERMISSIONS.includes(permission)),
    background: { scripts: [background.service_worker], type: background.type },
    browser_specific_settings: {
      gecko: {
        id: FIREFOX_ID,
        strict_min_version: FIREFOX_MIN_VERSION,
        data_collection_permissions: { required: ['none'], optional: ['technicalAndInteraction'] },
      },
    },
  };
}
