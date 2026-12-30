import { describe, expect, it } from 'vitest';
import { BROWSERS, chosenBrowsers, previousZip } from '../scripts/browserStartup.mjs';
import { zip } from '../scripts/package.mjs';
import { unzip } from '../scripts/unzip.mjs';

describe('the start-up test: which browsers', () => {
  it('tests every browser we release to unless told otherwise', () => {
    expect(chosenBrowsers(undefined)).toEqual(['chrome', 'edge', 'firefox']);
    expect(BROWSERS).toEqual(['chrome', 'edge', 'firefox']);
  });

  it('takes a choice, and refuses a name it does not know rather than testing less', () => {
    expect(chosenBrowsers('chrome, firefox')).toEqual(['chrome', 'firefox']);
    expect(() => chosenBrowsers('chrome,safari')).toThrow('Unknown browser: safari');
  });
});

describe("the start-up test: the last release's ZIPs", () => {
  const files = ['photo-cleaner-0.6.22.zip', 'photo-cleaner-firefox-0.6.22-source.zip', 'photo-cleaner-firefox-0.6.22.zip'];

  it("finds each browser's own, never the sources", () => {
    expect(previousZip(files, 'chrome')).toBe('photo-cleaner-0.6.22.zip');
    expect(previousZip(files, 'firefox')).toBe('photo-cleaner-firefox-0.6.22.zip');
  });

  it('refuses to guess when there is none, or more than one', () => {
    expect(() => previousZip([], 'chrome')).toThrow('found none');
    expect(() => previousZip([...files, 'photo-cleaner-0.6.21.zip'], 'chrome')).toThrow('found photo-cleaner-0.6.22.zip, photo-cleaner-0.6.21.zip');
  });
});

describe('unzip', () => {
  const packed = () => zip([['manifest.json', Buffer.from('{"version":"1.2.3"}')], ['ort/a.wasm', Buffer.from([0, 1, 2, 255])]]);

  it('gives back exactly what the release packaging put in', () => {
    const files = unzip(packed());
    expect([...files.keys()]).toEqual(['manifest.json', 'ort/a.wasm']);
    expect(files.get('manifest.json')?.toString()).toBe('{"version":"1.2.3"}');
    expect([...files.get('ort/a.wasm')!]).toEqual([0, 1, 2, 255]);
  });

  it('refuses a damaged, empty or other file', () => {
    const damaged = packed();
    const crcAt = damaged.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 16;
    damaged.writeUInt8(damaged.readUInt8(crcAt) ^ 1, crcAt);
    expect(() => unzip(damaged)).toThrow('manifest.json: damaged in the ZIP.');
    expect(() => unzip(zip([]))).toThrow('The ZIP has no files.');
    expect(() => unzip(Buffer.from('not a zip, but long enough to look for one'))).toThrow('Not a ZIP');
  });
});
