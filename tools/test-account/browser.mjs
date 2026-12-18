// The test account's own Edge, with Photo Cleaner loaded from a copy of the build that nothing else writes to.
//
// Edge reads an unpacked extension's files as it goes (each page it opens, each restart of the background engine),
// so loading extension/dist-app itself mixes builds when something rebuilds it during a scan: on 2026-12-14 the
// test scan started on 0.6.19.5, its runs were 0.6.19.6, and an analysis run stopped. So each opening copies
// dist-app to the local folder first, and Edge loads that copy, which stays the same until the next opening.

import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
/** The build `npm run build` writes, in this checkout. */
export const BUILD_DIR = resolve(HERE, '..', '..', 'extension', 'dist-app');
/** The source manifest, whose version a fresh build carries. */
const SOURCE_MANIFEST = resolve(HERE, '..', '..', 'extension', 'static-app', 'manifest.json');

export const localDir = () => process.env.PHOTO_CLEANER_TEST_DIR ?? join(homedir(), 'PhotoCleaner-test');
export const browserDir = (account) => join(process.env.PHOTO_CLEANER_BROWSERS ?? join(homedir(), 'PhotoCleaner-browsers'), account);

const versionIn = (dir) => {
  const path = join(dir, 'manifest.json');
  if (!existsSync(path)) throw new Error(`No build at ${dir} (no manifest.json): run npm run build in extension/ first.`);
  return JSON.parse(readFileSync(path, 'utf8')).version;
};

/**
 * Copies the build in [from] to [to], replacing what was there; returns the copy's version. It copies to a folder
 * beside [to] first and swaps it in, so a copy that fails halfway never replaces a good one.
 */
export function copyBuild(from, to) {
  const version = versionIn(from);
  const fresh = `${to}.new`;
  rmSync(fresh, { recursive: true, force: true });
  cpSync(from, fresh, { recursive: true });
  if (versionIn(fresh) !== version) throw new Error(`The build changed while it was copied (${version} → ${versionIn(fresh)}); run again.`);
  rmSync(to, { recursive: true, force: true });
  renameSync(fresh, to);
  return version;
}

/**
 * Whether a process's [command] line runs a browser on [dataDir] exactly (as extension/scripts/tryInBrowser.mjs'
 * usesDataDir: quoted or not, and not a folder whose name only starts the same).
 */
export function usesDataDir(command, dataDir) {
  const flag = '--user-data-dir=';
  const lower = command.toLowerCase();
  const wanted = dataDir.toLowerCase().replace(/[\\/]+$/, '');
  for (let at = lower.indexOf(flag); at !== -1; at = lower.indexOf(flag, at + 1)) {
    let value = lower.slice(at + flag.length);
    if (value.startsWith('"')) value = value.slice(1, value.indexOf('"', 1) === -1 ? undefined : value.indexOf('"', 1));
    else value = value.split(/\s/, 1)[0];
    if (value.replace(/[\\/]+$/, '') === wanted) return true;
  }
  return false;
}

/** The main process of the Edge running on [dataDir], or null. */
function mainProcess(dataDir) {
  const script = "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }";
  const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`The running browsers couldn't be listed: ${result.stderr}`);
  const found = result.stdout.split(/\r?\n/).map((line) => line.split('\t'))
    .find(([pid, command]) => pid && command && usesDataDir(command, dataDir) && !command.includes('--type='));
  return found ? Number(found[0]) : null;
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Closes the Edge on [dataDir], asking first and ending it after 10 s; true if one was open. */
export async function closeBrowser(dataDir) {
  const pid = mainProcess(dataDir);
  if (pid == null) return false;
  spawnSync('taskkill', ['/PID', String(pid)], { stdio: 'ignore' });
  for (let i = 0; i < 20 && mainProcess(dataDir) != null; i++) await pause(500);
  if (mainProcess(dataDir) != null) {
    // Forced: Edge may then start next time as after a crash. Said, so a check's odd start can be traced to it.
    console.log(`The test browser on ${dataDir} didn't close within 10 s; ending it.`);
    spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' });
    for (let i = 0; i < 10 && mainProcess(dataDir) != null; i++) await pause(500);
    if (mainProcess(dataDir) != null) throw new Error(`The test browser on ${dataDir} didn't close; close it by hand and run again.`);
  }
  return true;
}

/** Microsoft Edge on this computer. */
export function edgePath() {
  const found = [
    join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].find((path) => existsSync(path));
  if (!found) throw new Error('Microsoft Edge was not found; the test accounts each have an Edge data folder of their own.');
  return found;
}

/**
 * Opens [account]'s Edge on Google Photos with a fresh copy of the build loaded, closing it first if it is open
 * (an open Edge keeps the extension it started with). Returns { version, sourceVersion, closed }.
 */
export async function openTestBrowser(account, url = 'https://photos.google.com/', extraArgs = []) {
  const dataDir = browserDir(account);
  if (!existsSync(dataDir)) throw new Error(`No test browser at ${dataDir}: open Edge there once and sign in to the test account.`);
  const closed = await closeBrowser(dataDir);
  const copyDir = join(localDir(), `extension-${account}`);
  const version = copyBuild(BUILD_DIR, copyDir);
  const sourceVersion = JSON.parse(readFileSync(SOURCE_MANIFEST, 'utf8')).version;
  spawn(edgePath(), [`--user-data-dir=${dataDir}`, `--load-extension=${copyDir}`, '--no-first-run', '--no-default-browser-check', ...extraArgs, url], { detached: true, stdio: 'ignore' }).unref();
  return { version, sourceVersion, closed, copyDir };
}
