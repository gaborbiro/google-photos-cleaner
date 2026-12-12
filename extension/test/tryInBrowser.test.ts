import { describe, expect, it } from 'vitest';
import { browserArgs, copied, MAIN, parseTryArgs, START_URL, usesDataDir } from '../scripts/tryInBrowser.mjs';

describe('npm run try', () => {
  it('opens the browser on its own data, with this checkout\'s build loaded, at Google Photos', () => {
    expect(browserArgs('C:\\b\\b13', 'C:\\wt\\extension\\dist-app')).toEqual([
      '--user-data-dir=C:\\b\\b13',
      '--load-extension=C:\\wt\\extension\\dist-app',
      '--no-first-run',
      '--no-default-browser-check',
      START_URL,
    ]);
    expect(START_URL).toBe('https://photos.google.com/');
  });

  it('copies main\'s browser by default, another when asked, or none', () => {
    expect(parseTryArgs([])).toEqual({ from: MAIN, empty: false, forget: false, daysAhead: 0 });
    expect(parseTryArgs(['--from', 'b7'])).toEqual({ from: 'b7', empty: false, forget: false, daysAhead: 0 });
    expect(parseTryArgs(['--empty'])).toEqual({ from: MAIN, empty: true, forget: false, daysAhead: 0 });
    expect(parseTryArgs(['--forget'])).toEqual({ from: MAIN, empty: false, forget: true, daysAhead: 0 });
  });

  it('refuses what it wasn\'t made for, rather than guessing', () => {
    expect(() => parseTryArgs(['--from'])).toThrow('--from needs the name');
    expect(() => parseTryArgs(['--from', '--empty'])).toThrow('--from needs the name');
    expect(() => parseTryArgs(['--restart'])).toThrow('Unknown option --restart');
    expect(() => parseTryArgs(['--empty', '--from', 'b7'])).toThrow('either --empty or --from');
    expect(() => parseTryArgs(['--days-ahead'])).toThrow('--days-ahead needs a whole number');
    expect(() => parseTryArgs(['--days-ahead', '0'])).toThrow('--days-ahead needs a whole number');
    expect(() => parseTryArgs(['--days-ahead', '1.5'])).toThrow('--days-ahead needs a whole number');
    expect(() => parseTryArgs(['--forget', '--days-ahead', '1'])).toThrow('either --forget or --days-ahead');
  });

  it('builds a pretend clock when asked how many days ahead', () => {
    expect(parseTryArgs(['--days-ahead', '2'])).toEqual({ from: MAIN, empty: false, forget: false, daysAhead: 2 });
    expect(parseTryArgs(['--empty', '--days-ahead', '7'])).toEqual({ from: MAIN, empty: true, forget: false, daysAhead: 7 });
  });

  it('copies a browser\'s data without its caches and lock files', () => {
    for (const kept of ['C:\\b\\main\\Default\\IndexedDB', 'C:\\b\\main\\Local State', 'C:\\b\\main\\Default\\Network', 'C:\\b\\main\\Default\\Service Worker']) expect(copied(kept), kept).toBe(true);
    for (const left of ['C:\\b\\main\\Default\\Cache', 'C:\\b\\main\\Default\\Code Cache', 'C:\\b\\main\\GrShaderCache', 'C:\\b\\main\\lockfile', '/b/main/SingletonLock']) expect(copied(left), left).toBe(false);
  });

  it('finds the browser on its data folder, quoted or not, and only that folder', () => {
    const dir = 'C:\\Users\\me\\PhotoCleaner-browsers\\main';
    expect(usesDataDir('"C:\\Edge\\msedge.exe" --user-data-dir="C:\\Users\\me\\PhotoCleaner-browsers\\main" --load-extension="C:\\x"', dir)).toBe(true);
    expect(usesDataDir('"C:\\Edge\\msedge.exe" --type=crashpad-handler --user-data-dir=C:\\Users\\me\\PhotoCleaner-browsers\\main /prefetch:4', dir)).toBe(true);
    expect(usesDataDir('"C:\\Edge\\msedge.exe" --user-data-dir="c:\\users\\me\\photocleaner-browsers\\main\\"', dir)).toBe(true);
    expect(usesDataDir('"C:\\Edge\\msedge.exe" --user-data-dir="C:\\Users\\me\\PhotoCleaner-browsers\\main-old"', dir)).toBe(false);
    expect(usesDataDir('"C:\\Edge\\msedge.exe" --user-data-dir=C:\\Users\\me\\PhotoCleaner-browsers\\main2 --type=renderer', dir)).toBe(false);
    expect(usesDataDir('"C:\\Edge\\msedge.exe" https://photos.google.com/', dir)).toBe(false);
  });
});
