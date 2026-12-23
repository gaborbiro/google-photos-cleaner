import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertReleaseVersion, BUILD_COMMANDS, SOURCE_PATHS } from '../scripts/firefoxPackage.mjs';

const root = resolve(import.meta.dirname, '..', '..');
const readme = readFileSync(join(root, 'extension', 'firefox-source-readme.md'), 'utf8').replaceAll('\r\n', '\n');

describe('the package for Firefox Add-ons', () => {
  it('is made only of a release version, unless the packaging itself is being tried', () => {
    expect(() => assertReleaseVersion('0.6.22', false)).not.toThrow();
    expect(() => assertReleaseVersion('0.6.21.18', false)).toThrow('Release x.y.z');
    expect(() => assertReleaseVersion('0.6.21.18', true)).not.toThrow();
  });

  it('is built with the very commands Mozilla\'s reviewers are given, so their build matches', () => {
    expect(readme).toContain(`\ncd extension\n${BUILD_COMMANDS.join('\n')}\n`);
  });

  it('has sources that exist, and leaves out what the add-on isn\'t made from', () => {
    for (const path of SOURCE_PATHS) expect(existsSync(join(root, path.replace(':(exclude)', ''))), path).toBe(true);
    for (const path of ['docs', 'site', 'lab', 'tools', 'spikes']) expect(SOURCE_PATHS).not.toContain(path);
  });
});
