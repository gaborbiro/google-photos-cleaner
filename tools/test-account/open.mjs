// `npm run open [account]`: opens a test account's Edge (test1 unless named) on Google Photos, with a fresh copy of
// this checkout's build of Photo Cleaner (browser.mjs says why a copy). Closes that Edge first if it is open.

import { openTestBrowser } from './browser.mjs';

const account = process.argv[2] ?? 'test1';
if (!/^test\d+$/.test(account)) throw new Error(`Name a test account like test1, not "${account}".`);
const { version, sourceVersion, closed } = await openTestBrowser(account);
console.log(`${closed ? 'Closed and reopened' : 'Opened'} ${account}'s Edge with Photo Cleaner ${version}.`);
if (version !== sourceVersion) console.log(`The build is ${version} but the source says ${sourceVersion}: run npm run build in extension/ for the latest.`);
