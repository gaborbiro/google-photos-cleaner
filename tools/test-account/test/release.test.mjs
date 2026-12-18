import assert from 'node:assert/strict';
import { test } from 'node:test';
import { statusFor, testedCommit } from '../release.mjs';

const state = (more = {}) => ({ commit: 'abc1234def', changed: 0, newestSourceMs: 1000, builtMs: 2000, version: '0.6.19.7', ...more });

test('a check of a clean checkout with a build newer than its sources counts for its commit', () => {
  assert.deepEqual(testedCommit(state(), state()), { commit: 'abc1234def', why: null });
});

test('uncommitted changes, or a build older than the sources, count for no commit', () => {
  assert.match(testedCommit(state({ changed: 2 }), state({ changed: 2 })).why, /2 uncommitted change/);
  // Built, then a file checked out, restored or edited: the build isn't of these sources.
  assert.match(testedCommit(state({ builtMs: 900 }), state({ builtMs: 900 })).why, /build is older than the sources/);
});

test('a checkout, an edit or a rebuild during the check counts for no commit', () => {
  assert.match(testedCommit(state(), state({ commit: 'other' })).why, /another commit/);
  assert.match(testedCommit(state(), state({ changed: 1 })).why, /sources changed/);
  assert.match(testedCommit(state(), state({ newestSourceMs: 1500 })).why, /sources changed/);
  assert.match(testedCommit(state(), state({ builtMs: 3000 })).why, /remade/);
});

const result = (more = {}) => ({ account: 'test1', version: '0.6.19.7', commit: 'abc1234def', startedAt: new Date(2026, 11, 18, 11, 41).toISOString(), ok: true, differences: [], ...more });

test("a passed check marks its commit as passed, saying the account, version and day", () => {
  assert.deepEqual(statusFor(result()), { state: 'success', description: 'test1 on 0.6.19.7, 18 Dec 2026: passed' });
});

test('a failed check marks its commit as failed, saying what it found', () => {
  assert.equal(statusFor(result({ ok: false, differences: ['Archived: 22, expected 23'] })).description, 'test1 on 0.6.19.7, 18 Dec 2026: differs: Archived: 22, expected 23');
  assert.equal(statusFor(result({ ok: false, speed: { slower: true } })).description, 'test1 on 0.6.19.7, 18 Dec 2026: slower than usual');
  const stalled = statusFor(result({ ok: false, error: 'Photo Cleaner says "Scan not responding"' }));
  assert.equal(stalled.state, 'failure');
  assert.match(stalled.description, /Scan not responding/);
  assert.ok(statusFor(result({ ok: false, error: 'x'.repeat(300) })).description.length <= 140);
});

test("a check that couldn't run, or counts for no commit, marks nothing", () => {
  assert.equal(statusFor(result({ ok: false, couldNotRun: true, error: 'sign in' })), null);
  assert.equal(statusFor(result({ commit: null })), null);
});
