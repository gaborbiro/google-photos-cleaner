// Fills the test Google Photos account with the plan (plan.mjs): draws the photos and videos, uploads them, makes
// the albums and puts their photos in. It notes every step in the local folder, so running it again carries on
// where it stopped instead of uploading twice.
//
//   node fill.mjs              fill (or carry on filling) test1
//   node fill.mjs --expected   only write expected.json, the counts the filled account should show
//   node fill.mjs --media      only draw the photos and videos (no Google)
//
// Local folder: PHOTO_CLEANER_TEST_DIR, else ~/PhotoCleaner-test (oauth-client.json, token.json, state.json, media/).
// Test browser: <PHOTO_CLEANER_BROWSERS, else ~/PhotoCleaner-browsers>/test1, where the one-time consent opens.
// Only the test account can sign in: the Cloud project's app is in testing, with only that account on its list.
// Nothing here prints IDs, tokens or titles.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { photoJpeg, writeVideo, ffmpegPath } from './media.mjs';
import { expectedCounts, makePlan, SEED } from './plan.mjs';
import { photosApi, signIn } from './google.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ACCOUNT = 'test1';
const localDir = process.env.PHOTO_CLEANER_TEST_DIR ?? join(homedir(), 'PhotoCleaner-test');
const browserDir = join(process.env.PHOTO_CLEANER_BROWSERS ?? join(homedir(), 'PhotoCleaner-browsers'), ACCOUNT);
const mediaDir = join(localDir, 'media');
const statePath = join(localDir, `state-${ACCOUNT}.json`);

const plan = makePlan();
const args = process.argv.slice(2);
for (const arg of args) if (!['--expected', '--media'].includes(arg)) throw new Error(`Unknown option ${arg}. Use --expected or --media, or nothing to fill.`);

function writeExpected() {
  writeFileSync(join(HERE, 'expected.json'), `${JSON.stringify(expectedCounts(plan), null, 2)}\n`);
  console.log('Wrote expected.json.');
}

async function drawMedia() {
  mkdirSync(mediaDir, { recursive: true });
  const ffmpeg = ffmpegPath();
  let drawn = 0;
  for (const item of plan.items) {
    const path = join(mediaDir, item.fileName);
    if (existsSync(path)) continue;
    if (item.kind === 'photo') writeFileSync(path, await photoJpeg(item));
    else await writeVideo(item, path, ffmpeg);
    if (++drawn % 100 === 0) console.log(`  drawn ${drawn}`);
  }
  console.log(`Media: ${plan.items.length} files in place (${drawn} drawn now).`);
}

function readState() {
  if (!existsSync(statePath)) return { seed: SEED, items: {}, albums: {}, added: {} };
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  if (state.seed !== SEED) throw new Error(`${statePath} was made with another plan (seed ${state.seed}, now ${SEED}); the account can't follow two plans.`);
  return state;
}
const saveState = (state) => writeFileSync(statePath, JSON.stringify(state));

/** Runs [work] on every entry of [list], [width] at a time; the results in order. */
async function pool(list, width, work) {
  const results = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, list.length) }, async () => {
    while (next < list.length) {
      const i = next++;
      results[i] = await work(list[i]);
    }
  }));
  return results;
}

async function upload(api, state) {
  const pending = plan.items.filter((item) => !state.items[item.id]);
  console.log(`Upload: ${plan.items.length - pending.length} of ${plan.items.length} done before, ${pending.length} to go.`);
  for (let i = 0; i < pending.length; i += 50) {
    const batch = pending.slice(i, i + 50);
    const uploads = await pool(batch, 4, async (item) => ({
      item,
      fileName: item.fileName,
      description: `Photo Cleaner test ${item.id}`,
      token: await api.upload(readFileSync(join(mediaDir, item.fileName)), item.kind === 'photo' ? 'image/jpeg' : 'video/mp4'),
    }));
    const results = await api.createItems(uploads);
    const byToken = new Map(results.map((r) => [r.uploadToken, r]));
    const failed = [];
    for (const u of uploads) {
      const result = byToken.get(u.token);
      if (result?.mediaItem?.id) state.items[u.item.id] = result.mediaItem.id;
      else failed.push(`${u.item.id}: ${result?.status?.message ?? 'no answer for it'}`);
    }
    saveState(state);
    if (failed.length > 0) throw new Error(`Google did not make ${failed.length} of ${uploads.length} items (the rest are noted; run again to retry): ${failed.slice(0, 3).join('; ')}`);
    console.log(`  ${Object.keys(state.items).length} of ${plan.items.length}`);
  }
}

async function makeAlbums(api, state) {
  const pending = plan.albums.filter((album) => !state.albums[album.id]);
  console.log(`Albums: ${plan.albums.length - pending.length} of ${plan.albums.length} made before, ${pending.length} to go.`);
  for (const [n, album] of pending.entries()) {
    state.albums[album.id] = await api.createAlbum(album.title);
    saveState(state);
    if ((n + 1) % 50 === 0) console.log(`  ${plan.albums.length - pending.length + n + 1} of ${plan.albums.length}`);
  }
}

async function fillAlbums(api, state) {
  const total = plan.albums.reduce((sum, a) => sum + a.members.length, 0);
  let added = plan.albums.reduce((sum, a) => sum + (state.added[a.id] ?? 0), 0);
  console.log(`Album contents: ${added} of ${total} added before.`);
  for (const album of plan.albums) {
    for (let from = state.added[album.id] ?? 0; from < album.members.length; from += 50) {
      const ids = album.members.slice(from, from + 50).map((id) => {
        const mediaItemId = state.items[id];
        if (!mediaItemId) throw new Error(`${id} isn't uploaded, but ${album.id} needs it`);
        return mediaItemId;
      });
      try {
        await api.addToAlbum(state.albums[album.id], ids);
      } catch (e) {
        // Google has refused a whole request with "invalid media item id" while every item in it was fine and went in
        // one at a time (2026-12-14, while it was also answering 429s): try them singly, and stop on one it refuses.
        if (!/INVALID_ARGUMENT/.test(e.message)) throw e;
        console.log(`  Google refused ${ids.length} items for ${album.id} together; adding them one at a time.`);
        for (const [i, one] of ids.entries()) {
          try {
            await api.addToAlbum(state.albums[album.id], [one]);
          } catch (single) {
            throw new Error(`Google won't add ${album.members[from + i]} to ${album.id}: ${single.message}`);
          }
        }
      }
      state.added[album.id] = from + ids.length;
      added += ids.length;
      saveState(state);
    }
    if (album.size === 'big') console.log(`  ${added} of ${total}`);
  }
}

writeExpected();
if (args.includes('--expected')) process.exit(0);
await drawMedia();
if (args.includes('--media')) process.exit(0);
mkdirSync(localDir, { recursive: true });
const api = photosApi(signIn(localDir, browserDir));
const state = readState();
await upload(api, state);
await makeAlbums(api, state);
await fillAlbums(api, state);
const counts = expectedCounts(plan);
console.log(`Done: ${counts.photos} photos, ${counts.videos} videos, ${counts.albums} albums, ${counts.albumMemberships} album memberships.`);
console.log('Next, by hand: favourites, archive and a shared album (README.md, "By hand").');
