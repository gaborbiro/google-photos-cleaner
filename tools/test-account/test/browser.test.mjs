import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { copyBuild, usesDataDir } from '../browser.mjs';

const build = (dir, version, extra = 'a') => {
  mkdirSync(join(dir, 'app'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ version }));
  writeFileSync(join(dir, 'app', 'engine.js'), extra);
};

test('the copy replaces the old one whole and says its version', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-test-copy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const from = join(root, 'dist-app'), to = join(root, 'extension-test1');
  build(from, '0.6.19.5', 'old');
  assert.equal(copyBuild(from, to), '0.6.19.5');
  writeFileSync(join(to, 'stale.js'), 'left over');
  build(from, '0.6.19.6', 'new');
  assert.equal(copyBuild(from, to), '0.6.19.6');
  assert.equal(readFileSync(join(to, 'app', 'engine.js'), 'utf8'), 'new');
  assert.equal(existsSync(join(to, 'stale.js')), false, 'nothing of the old copy is left');
  assert.equal(existsSync(`${to}.new`), false);
});

test('rebuilding the source afterwards leaves the copy as it was', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-test-copy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const from = join(root, 'dist-app'), to = join(root, 'copy');
  build(from, '1.0.0.1', 'first');
  copyBuild(from, to);
  build(from, '1.0.0.2', 'second');
  assert.equal(JSON.parse(readFileSync(join(to, 'manifest.json'), 'utf8')).version, '1.0.0.1');
  assert.equal(readFileSync(join(to, 'app', 'engine.js'), 'utf8'), 'first');
});

test('no build, no copy: the old copy stays', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-test-copy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const to = join(root, 'copy');
  build(to, '1.0.0.1');
  assert.throws(() => copyBuild(join(root, 'missing'), to), /No build/);
  assert.equal(JSON.parse(readFileSync(join(to, 'manifest.json'), 'utf8')).version, '1.0.0.1');
});

test('a browser is matched by its data folder exactly', () => {
  const dir = 'C:\\Users\\Me\\PhotoCleaner-browsers\\test1';
  assert.ok(usesDataDir(`msedge.exe --user-data-dir="${dir}" --load-extension=x`, dir));
  assert.ok(usesDataDir(`msedge.exe --user-data-dir=${dir.toLowerCase()} https://photos.google.com/`, dir));
  assert.ok(!usesDataDir(`msedge.exe --user-data-dir="${dir}0"`, dir), 'test10 is not test1');
  assert.ok(!usesDataDir('msedge.exe --profile-directory=Default', dir));
});
