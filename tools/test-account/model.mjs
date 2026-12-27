// The AI model kept in a local folder, so a test never downloads it (316 MB).
//
// The extension keeps the model's files in the browser's Cache Storage ("transformers-cache", embedder.ts), under the
// address each was fetched from. A full erase deletes that cache (shared/erase.ts), so a test of the erase would
// download the model again, and a fresh test profile has none. This copies the files from a profile that has them
// (test1's, where the analysis has run) into ~/PhotoCleaner-test/model/ once, and puts them back into any profile's
// cache from there:
//
//   exportModel(page)   page: any Photo Cleaner page of a profile that has the model. Saves the files.
//   seedModel(page)     page: any Photo Cleaner page of the profile to give it the model. Does nothing if it has it.
//   modelFolderReady()  whether the folder holds the model of the revision this checkout asks for.
//
// The addresses carry the model's pinned revision (ai/model.ts): after a change of revision the folder is of the old
// one, and has to be made again from a profile that analysed with the new one (a test1 analysis).

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDir } from './browser.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = 'transformers-cache';
/** Bytes per message to the page (base64 makes it a third more). */
const CHUNK = 4 * 1024 * 1024;

const folder = () => join(localDir(), 'model');
const manifestPath = () => join(folder(), 'manifest.json');

/** The revision the extension asks for, read from its source (ai/model.ts). */
export function wantedRevision() {
  const source = readFileSync(join(HERE, '..', '..', 'extension', 'src', 'app', 'ai', 'model.ts'), 'utf8');
  const match = /MODEL_REVISION\s*=\s*'([0-9a-f]{40})'/.exec(source);
  if (!match) throw new Error("Couldn't read MODEL_REVISION from extension/src/app/ai/model.ts.");
  return match[1];
}

export function modelFolderReady() {
  if (!existsSync(manifestPath())) return false;
  const manifest = JSON.parse(readFileSync(manifestPath(), 'utf8'));
  return manifest.revision === wantedRevision() && manifest.files.length > 0 && manifest.files.every((f) => existsSync(join(folder(), f.file)));
}

/** Saves the model's cached files from the page's profile. Prints counts and sizes only. */
export async function exportModel(page) {
  const revision = wantedRevision();
  const list = await page.evaluate(`(async () => {
    if (!(await caches.has('${CACHE}'))) return null;
    const cache = await caches.open('${CACHE}');
    const out = [];
    for (const request of await cache.keys()) {
      const response = await cache.match(request);
      out.push({ url: request.url, status: response.status, headers: [...response.headers.entries()], size: (await response.clone().arrayBuffer()).byteLength });
    }
    return out;
  })()`);
  if (!list || list.length === 0) throw new Error("This profile has no AI model to copy: run an analysis in it first.");
  if (!list.every((f) => f.url.includes(revision))) throw new Error('This profile has the AI model of another revision than the source asks for (ai/model.ts).');
  mkdirSync(folder(), { recursive: true });
  const files = [];
  for (const [index, entry] of list.entries()) {
    const file = `file-${index}.bin`;
    const parts = [];
    for (let at = 0; at < entry.size; at += CHUNK) {
      const base64 = await page.evaluate(`(async () => {
        const response = await (await caches.open('${CACHE}')).match(${JSON.stringify(entry.url)});
        const bytes = new Uint8Array(await response.arrayBuffer()).subarray(${at}, ${at + CHUNK});
        let text = '';
        for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
        return btoa(text);
      })()`);
      parts.push(Buffer.from(base64, 'base64'));
    }
    writeFileSync(join(folder(), file), Buffer.concat(parts));
    files.push({ url: entry.url, file, status: entry.status, headers: entry.headers, size: entry.size });
  }
  writeFileSync(manifestPath(), JSON.stringify({ revision, files }, null, 2));
  return { files: files.length, bytes: files.reduce((n, f) => n + f.size, 0) };
}

/** Puts the saved files into the page's profile's cache, unless it already has the model. Returns what it did. */
export async function seedModel(page) {
  if (await page.evaluate(`caches.has('${CACHE}')`)) return { seeded: false };
  if (!modelFolderReady()) throw new Error(`No AI model saved for revision ${wantedRevision().slice(0, 7)} in ${folder()}: run npm run model once (test1 must have analysed with it).`);
  const manifest = JSON.parse(readFileSync(manifestPath(), 'utf8'));
  // Written under a temporary name, then every file at once at the end, so a cache never holds half a model.
  await page.evaluate(`window.__modelFiles = new Map(); true`);
  for (const f of manifest.files) {
    await page.evaluate(`window.__modelFiles.set(${JSON.stringify(f.url)}, []); true`);
    const data = readFileSync(join(folder(), f.file));
    for (let at = 0; at < data.length; at += CHUNK) {
      const base64 = data.subarray(at, at + CHUNK).toString('base64');
      await page.evaluate(`window.__modelFiles.get(${JSON.stringify(f.url)}).push(Uint8Array.from(atob('${base64}'), (c) => c.charCodeAt(0))); true`);
    }
  }
  await page.evaluate(`(async () => {
    const cache = await caches.open('${CACHE}');
    const meta = ${JSON.stringify(manifest.files.map((f) => ({ url: f.url, status: f.status, headers: f.headers })))};
    for (const f of meta) await cache.put(f.url, new Response(new Blob(window.__modelFiles.get(f.url)), { status: f.status, headers: f.headers }));
    delete window.__modelFiles;
    return true;
  })()`);
  return { seeded: true };
}
