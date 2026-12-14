import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectedCounts, makePlan, SIZES } from '../plan.mjs';

test('the same seed gives the same plan', () => {
  assert.deepEqual(makePlan(), makePlan());
  assert.notDeepEqual(makePlan(1).items.slice(0, 5), makePlan(2).items.slice(0, 5));
});

test('the plan holds every case in the sizes asked', () => {
  const counts = expectedCounts(makePlan());
  assert.equal(counts.distinctPhotos, SIZES.distinct);
  assert.equal(counts.exactDuplicates, SIZES.exactDuplicates);
  assert.equal(counts.nearDuplicates, SIZES.nearDuplicates + SIZES.secondNearDuplicates);
  assert.equal(counts.similarFarApart, SIZES.farApart);
  assert.equal(counts.videos, SIZES.videos);
  assert.equal(counts.albums, SIZES.smallAlbums + SIZES.bigAlbums + SIZES.emptyAlbums);
  assert.equal(counts.emptyAlbums, SIZES.emptyAlbums);
  assert.ok(counts.itemsInNoAlbum >= counts.items * 0.3, `${counts.itemsInNoAlbum} of ${counts.items} in no album`);
  assert.ok(counts.itemsInAnAlbum >= counts.items * 0.5, `${counts.itemsInAnAlbum} of ${counts.items} in an album`);
});

test('ids, file names and album titles are unique, and every member is an item of the plan', () => {
  const plan = makePlan();
  const ids = new Set(plan.items.map((i) => i.id));
  assert.equal(ids.size, plan.items.length);
  assert.equal(new Set(plan.items.map((i) => i.fileName)).size, plan.items.length);
  assert.equal(new Set(plan.albums.map((a) => a.id)).size, plan.albums.length);
  assert.equal(new Set(plan.albums.map((a) => a.title)).size, plan.albums.length);
  for (const album of plan.albums) {
    assert.equal(new Set(album.members).size, album.members.length, `${album.id} holds an item twice`);
    for (const id of album.members) assert.ok(ids.has(id), `${album.id} holds ${id}, which isn't in the plan`);
  }
});

test('copies point at an original of the same scene, at the right distance in time', () => {
  const plan = makePlan();
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  for (const copy of plan.items.filter((i) => i.of)) {
    const of = byId.get(copy.of);
    assert.equal(of.variant, 'original');
    assert.equal(of.scene, copy.scene);
    const apartMs = copy.takenAtMs - of.takenAtMs;
    if (copy.variant === 'resaved') assert.equal(apartMs, 0);
    else if (copy.variant === 'shifted') assert.ok(apartMs >= 60 * 24 * 3600 * 1000, `${copy.id} is only ${apartMs} ms apart`);
    else assert.ok(apartMs > 0 && apartMs <= 20_000, `${copy.id} is ${apartMs} ms apart`);
  }
});

test('big albums are big and small ones are runs of items close in time', () => {
  const plan = makePlan();
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  for (const album of plan.albums) {
    if (album.size === 'big') assert.ok(album.members.length >= 300 && album.members.length <= 1200);
    if (album.size === 'small') {
      assert.ok(album.members.length >= 1 && album.members.length <= 12);
      const times = album.members.map((id) => byId.get(id).takenAtMs);
      assert.deepEqual(times, [...times].sort((a, b) => a - b));
    }
    if (album.size === 'empty') assert.equal(album.members.length, 0);
  }
});
