import { expect, it } from 'vitest';
import { codeCommit, STATUS_CONTEXT, testAccountGate } from '../scripts/testAccountGate.mjs';

const status = (state: string, description = 'test1 on 0.6.19.7, 18 Dec 2026: passed', context = STATUS_CONTEXT) => ({ context, state, description });

it('releases a commit whose latest test account check passed', () => {
  const gate = testAccountGate([status('success'), status('failure', 'test1 on 0.6.19.6, 17 Dec 2026: differs: Archived: 22, expected 23')], false, '');
  expect(gate).toMatchObject({ release: true, skipped: false });
  expect(gate.message).toContain('passed');
});

it('refuses a commit whose latest check failed, even after an earlier pass, saying what it found', () => {
  const gate = testAccountGate([status('failure', 'test1 on 0.6.19.7, 18 Dec 2026: differs: Archived: 22, expected 23'), status('success')], false, '');
  expect(gate.release).toBe(false);
  expect(gate.message).toContain('Archived: 22, expected 23');
});

it('refuses a commit with no check, counting only the test account check', () => {
  expect(testAccountGate([], false, '').release).toBe(false);
  expect(testAccountGate([status('success', 'Build', 'ci/build')], false, '').release).toBe(false);
});

it('skips the check only with a reason, which it says', () => {
  expect(testAccountGate([], true, '  ').release).toBe(false);
  const gate = testAccountGate([status('failure')], true, 'Google changed the archive page; this release is the fix');
  expect(gate).toMatchObject({ release: true, skipped: true });
  expect(gate.message).toContain('this release is the fix');
});

it("checks the code commit before Submit's own release commit, which only sets the version", () => {
  const manifest = ['extension/static-app/manifest.json'];
  expect(codeCommit('head', 'parent', 'Release 0.6.20', manifest)).toBe('parent');
  // Anything else is checked as it is.
  expect(codeCommit('head', 'parent', 'Release 0.6.20', [...manifest, 'extension/src/app/x.ts'])).toBe('head');
  expect(codeCommit('head', 'parent', 'Version 0.6.19.8: something', manifest)).toBe('head');
  expect(codeCommit('head', 'parent', 'Release 0.6.20.1', manifest)).toBe('head');
});
