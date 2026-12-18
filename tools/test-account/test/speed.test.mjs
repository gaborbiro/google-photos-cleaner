import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareSpeed, readTimes } from '../speed.mjs';

/** A full read like test1's on 2026-12-18: 349 s, 172 s of it waiting for Google, the rest Photo Cleaner's own. */
function fullRead(seconds = 349, albumRequests = 165) {
  return {
    full: true,
    seconds,
    status: 'completed',
    parts: {
      library: { pages: 5, requestSeconds: 7, waitedSeconds: 1.6 },
      'album contents': { pages: 462, requestSeconds: albumRequests, waitedSeconds: 142 },
    },
  };
}
const earlierCheck = (read, more = {}) => ({ ok: true, plugged: true, read, ...more });
const threeUsual = () => [earlierCheck(fullRead()), earlierCheck(fullRead(355)), earlierCheck(fullRead(345))];

test("Photo Cleaner's own time is the read's time not spent waiting for Google", () => {
  assert.deepEqual(readTimes(fullRead()), { total: 349, google: 172, ours: 177 });
});

test('a read as fast as usual is compared and not slower', () => {
  const speed = compareSpeed({ read: fullRead(352), plugged: true }, threeUsual());
  assert.equal(speed.compared, true);
  assert.equal(speed.slower, false);
  assert.deepEqual(speed.usual, { ours: 177, google: 172 });
  assert.equal(speed.runs, 3);
});

test("a read where Photo Cleaner's own time grew by half is slower", () => {
  const speed = compareSpeed({ read: fullRead(172 + 280), plugged: true }, threeUsual());
  assert.equal(speed.slower, true);
});

test("Google being slow doesn't count as Photo Cleaner being slower", () => {
  // Google's answers took three times as long; Photo Cleaner's own share stayed the same.
  const speed = compareSpeed({ read: fullRead(349 + 330, 495), plugged: true }, threeUsual());
  assert.equal(speed.compared, true);
  assert.equal(speed.slower, false);
});

test("a small difference on a short read isn't an alarm", () => {
  const quick = (seconds) => ({ full: false, seconds, status: 'completed', parts: { 'session check': { pages: 1, requestSeconds: 4, waitedSeconds: 0.3 } } });
  const earlier = [earlierCheck(quick(21)), earlierCheck(quick(22)), earlierCheck(quick(20))];
  // Twice as long, but only 20 s more.
  assert.equal(compareSpeed({ read: quick(42), plugged: true }, earlier).slower, false);
});

test('on battery the counts are checked but the speed is not compared', () => {
  const speed = compareSpeed({ read: fullRead(900), plugged: false }, threeUsual());
  assert.equal(speed.compared, false);
  assert.match(speed.reason, /battery/);
});

test('only passed, plugged-in, completed checks of the same kind are compared with', () => {
  const quick = { full: false, seconds: 20, status: 'completed', parts: {} };
  const earlier = [
    ...threeUsual().slice(0, 2),
    earlierCheck(fullRead(2000), { plugged: false }),
    earlierCheck(fullRead(2000), { ok: false }),
    earlierCheck({ ...fullRead(2000), status: 'stopped' }),
    earlierCheck(quick),
    { ok: false, couldNotRun: true, error: 'sign in' },
    { ok: true, read: fullRead(2000) }, // from before power was recorded
  ];
  const speed = compareSpeed({ read: fullRead(), plugged: true }, earlier);
  assert.equal(speed.compared, false);
  assert.match(speed.reason, /2 earlier plugged-in full reads/);
});

test('only the latest five comparable checks count', () => {
  const earlier = [...Array(5)].map(() => earlierCheck(fullRead(172 + 600))).concat([...Array(5)].map(() => earlierCheck(fullRead())));
  const speed = compareSpeed({ read: fullRead(172 + 280), plugged: true }, earlier);
  assert.equal(speed.runs, 5);
  assert.equal(speed.usual.ours, 177);
  assert.equal(speed.slower, true);
});
