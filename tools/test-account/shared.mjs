// Fills test2, the second test account, and shares an album from it with test1 (README.md, "By hand, afterwards").
//
//   node shared.mjs        draw 8 made-up photos, upload them to test2, put them in one album (sharing is by hand)
//
// Its own tokens (token-test2.json), its own Edge (~/PhotoCleaner-browsers/test2).
// Carries on where it stopped (state-test2.json). Prints no IDs or titles; the join link is written to
// Sharing the album with test1 and joining it are by hand: Google discontinued the API's sharing.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { browserDir as browserDirOf, localDir as testDir } from './browser.mjs';
import { photosApi, signIn } from './google.mjs';
import { photoJpeg } from './media.mjs';

const ACCOUNT = 'test2';
const COUNT = 8;
const localDir = testDir();
const statePath = join(localDir, `state-${ACCOUNT}.json`);
mkdirSync(localDir, { recursive: true });

// Whole, different days (2023), so each is a distinct photo for the AI too. The scenes are fixed numbers.
const items = Array.from({ length: COUNT }, (_, i) => ({
  id: `s${String(i + 1).padStart(3, '0')}`, kind: 'photo', variant: 'original', scene: 7_000_001 + i * 7919,
  takenAtMs: Date.UTC(2023, 4, 3 + i * 11, 12, 0, 0), fileName: `shared-s${String(i + 1).padStart(3, '0')}.jpg`,
}));

const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { items: {}, album: null, link: null };
const save = () => writeFileSync(statePath, JSON.stringify(state));
const api = photosApi(signIn(localDir, browserDirOf(ACCOUNT), { tokenName: `token-${ACCOUNT}.json`}));

const pending = items.filter((item) => !state.items[item.id]);
if (pending.length > 0) {
  const uploads = [];
  for (const item of pending) {
    uploads.push({ item, fileName: item.fileName, description: `Photo Cleaner test ${item.id}`, token: await api.upload(await photoJpeg(item), 'image/jpeg') });
  }
  const results = await api.createItems(uploads);
  const byToken = new Map(results.map((r) => [r.uploadToken, r]));
  for (const u of uploads) {
    const id = byToken.get(u.token)?.mediaItem?.id;
    if (!id) throw new Error(`Google did not make ${u.item.id}: ${byToken.get(u.token)?.status?.message ?? 'no answer for it'}`);
    state.items[u.item.id] = id;
  }
  save();
}
console.log(`Uploaded: ${Object.keys(state.items).length} of ${COUNT}.`);
if (!state.album) { state.album = await api.createAlbum('Photo Cleaner shared test'); save(); }
if (!state.added) { await api.addToAlbum(state.album, items.map((i) => state.items[i.id])); state.added = true; save(); }
console.log('Album made and filled. Sharing it with test1 is by hand: Google discontinued the API\'s sharing in 2025 (README.md).');
