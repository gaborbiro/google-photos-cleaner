import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultProfilePath, processKind, START_URL, usesProfile, WEB_EXT, webExtArgs } from '../scripts/tryInFirefox.mjs';

const DIR = 'C:\\Users\\me\\AppData\\Roaming\\Mozilla\\Firefox';

describe('npm run try:firefox', () => {
  it('keeps the profile as it is, loads this checkout\'s Firefox build, and opens Google Photos', () => {
    const args = webExtArgs('C:\\p\\default-release', 'C:\\wt\\extension\\dist-firefox', 'C:\\ff\\firefox.exe');
    expect(args.slice(0, 3)).toEqual(['--yes', WEB_EXT, 'run']);
    expect(args).toEqual(expect.arrayContaining(['--source-dir', 'C:\\wt\\extension\\dist-firefox', '--firefox-profile', 'C:\\p\\default-release', '--start-url', START_URL]));
    // Without this web-ext works on a copy of the profile and throws it away: the sign-in and the add-on's data would not stay.
    expect(args).toContain('--keep-profile-changes');
    expect(START_URL).toBe('https://photos.google.com/');
  });

  it('finds the profile Firefox starts with: this installation\'s default, else the one marked default', () => {
    const withInstall = [
      '[General]', 'StartWithLastProfile=1', '',
      '[Profile0]', 'Name=default-release', 'IsRelative=1', 'Path=Profiles/4s5oe39a.default-release', '',
      '[Install308046B0AF4A39CB]', 'Default=Profiles/4s5oe39a.default-release', 'Locked=1', '',
      '[Profile1]', 'Name=default', 'IsRelative=1', 'Path=Profiles/byum3ce8.default', 'Default=1',
    ].join('\r\n');
    expect(defaultProfilePath(withInstall, DIR)).toBe(join(DIR, 'Profiles/4s5oe39a.default-release'));
    const marked = ['[Profile0]', 'Name=old', 'IsRelative=1', 'Path=Profiles/old', '', '[Profile1]', 'Name=default', 'IsRelative=1', 'Path=Profiles/byum3ce8.default', 'Default=1'].join('\n');
    expect(defaultProfilePath(marked, DIR)).toBe(join(DIR, 'Profiles/byum3ce8.default'));
    const absolute = ['[Profile0]', 'IsRelative=0', 'Path=D:\\\\ff\\\\mine', 'Default=1'].join('\n');
    expect(defaultProfilePath(absolute, DIR)).toBe('D:\\\\ff\\\\mine');
    expect(defaultProfilePath('[General]\nVersion=2', DIR)).toBeNull();
  });

  it('tells the Firefox and web-ext on a profile from another whose name only starts the same', () => {
    const profile = 'C:\\Users\\me\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\4s5oe39a.default-release';
    expect(usesProfile(`"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -profile "${profile}" -no-remote`, profile)).toBe(true);
    expect(usesProfile(`node npx-cli.js --yes web-ext run --firefox-profile ${profile.replaceAll('\\', '/')} --keep-profile-changes`, profile)).toBe(true);
    expect(usesProfile(`firefox.exe -profile "${profile}-old"`, profile)).toBe(false);
    expect(usesProfile('firefox.exe -contentproc -isForBrowser', profile)).toBe(false);
  });

  it('closes the Firefox that was started plainly, and the web-ext of an earlier run, and nothing else', () => {
    const profile = 'C:\\p\\default-release';
    // Started by hand, from the Start menu: no -profile, so it runs the default profile.
    expect(processKind('"C:\\Program Files\\Mozilla Firefox\\firefox.exe"', profile)).toBe('firefox');
    expect(processKind('"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -profile "C:\\p\\default-release"', profile)).toBe('firefox');
    // The web-ext of an earlier run (ended with its Firefox).
    expect(processKind('node C:\\n\\npx-cli.js --yes web-ext@10 run --firefox-profile C:\\p\\default-release --keep-profile-changes', profile)).toBe('web-ext');
    // Helpers of Firefox, Firefox on another profile, and unrelated programs are left alone.
    expect(processKind('"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -contentproc -isForBrowser', profile)).toBeNull();
    expect(processKind('"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -profile "C:\\other\\profile"', profile)).toBeNull();
    expect(processKind('node build.mjs --firefox', profile)).toBeNull();
    expect(processKind('node web-ext run --firefox-profile C:\\other\\profile', profile)).toBeNull();
  });
});
