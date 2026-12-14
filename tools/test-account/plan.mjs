// What the test account holds: every photo, video and album, worked out from a seed, so the same plan comes out on
// every run and the filler can carry on where it stopped. Pure: no files, no network.
//
// The cases (docs/roadmap.md, M7): distinct photos taken in bursts on "days out", exact duplicates (the same
// picture saved again, so the bytes differ and Google keeps both), near-duplicates (cropped, brighter or smaller
// copies taken seconds later), similar pictures taken months apart, videos, and about 400 albums: most small,
// about 30 big enough to span several of Google's pages, some photos in several albums, some albums empty.
// Favourites, archive and sharing are done by hand (README.md): the Photos Library API can't.

/** The plan's seed. Changing it makes a different library: never change it once an account is filled. */
export const SEED = 20261214;

export const SIZES = {
  distinct: 1700,
  exactDuplicates: 100,
  nearDuplicates: 100,
  /** Of the near-duplicated photos, how many get a second near-duplicate (a burst of three). */
  secondNearDuplicates: 30,
  farApart: 50,
  videos: 30,
  smallAlbums: 365,
  bigAlbums: 30,
  emptyAlbums: 5,
  /** The share of items albums are made from; the rest are in no album. */
  shareInAlbums: 0.65,
};

/** A small seeded random generator (mulberry32): the same seed gives the same numbers on every machine. */
export function randomFrom(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min, max) => min + Math.floor(next() * (max - min + 1));
  const pick = (list) => {
    if (list.length === 0) throw new Error('pick from an empty list');
    return list[int(0, list.length - 1)];
  };
  const shuffled = (list) => {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = int(0, i);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };
  return { next, int, pick, shuffled };
}

const DAY_MS = 24 * 3600 * 1000;
/** The first and last day photos are taken, in UTC: the plan is the same in every time zone. */
const FIRST_DAY_MS = Date.UTC(2015, 0, 1);
const LAST_DAY_MS = Date.UTC(2026, 10, 30);

const pad = (n, width) => String(n).padStart(width, '0');

/**
 * The whole plan. Items: { id, kind: 'photo'|'video', scene, variant, takenAtMs, fileName, of? }; [scene] is the
 * seed of the picture, [variant] how it is changed ('original', 'resaved', 'cropped', 'brighter', 'smaller',
 * 'shifted'), [of] the item it copies. Albums: { id, title, size: 'small'|'big'|'empty', members: item ids }.
 */
export function makePlan(seed = SEED, sizes = SIZES) {
  const random = randomFrom(seed);
  const items = [];
  const photo = (fields) => {
    const item = { kind: 'photo', ...fields, fileName: `${fields.id}.jpg` };
    items.push(item);
    return item;
  };

  // Distinct photos, in bursts of 1 to 12 on days out spread over the years, a few seconds to minutes apart.
  const distinct = [];
  while (distinct.length < sizes.distinct) {
    const dayMs = FIRST_DAY_MS + random.int(0, Math.floor((LAST_DAY_MS - FIRST_DAY_MS) / DAY_MS)) * DAY_MS;
    let atMs = dayMs + random.int(8, 19) * 3600 * 1000;
    const burst = Math.min(random.int(1, 12), sizes.distinct - distinct.length);
    for (let i = 0; i < burst; i++) {
      atMs += random.int(5, 900) * 1000;
      const n = distinct.length + 1;
      distinct.push(photo({ id: `p${pad(n, 4)}`, scene: random.int(1, 2 ** 31 - 1), variant: 'original', takenAtMs: atMs }));
    }
  }

  const copiesOf = (count, from) => random.shuffled(from).slice(0, count);

  // Exact duplicates: the same picture and time, saved again (other quality and description, so other bytes).
  for (const [i, of] of copiesOf(sizes.exactDuplicates, distinct).entries()) {
    photo({ id: `d${pad(i + 1, 4)}`, scene: of.scene, variant: 'resaved', takenAtMs: of.takenAtMs, of: of.id });
  }
  // Near-duplicates: changed a little, taken a few seconds later; some get a second one.
  const nearOf = copiesOf(sizes.nearDuplicates, distinct.filter((p) => !items.some((d) => d.of === p.id)));
  const changes = ['cropped', 'brighter', 'smaller'];
  for (const [i, of] of nearOf.entries()) {
    photo({ id: `n${pad(i + 1, 4)}`, scene: of.scene, variant: random.pick(changes), takenAtMs: of.takenAtMs + random.int(1, 10) * 1000, of: of.id });
  }
  for (const [i, of] of nearOf.slice(0, sizes.secondNearDuplicates).entries()) {
    photo({ id: `m${pad(i + 1, 4)}`, scene: of.scene, variant: random.pick(changes), takenAtMs: of.takenAtMs + random.int(11, 20) * 1000, of: of.id });
  }
  // Similar pictures taken far apart: a shifted copy, 2 to 13 months later.
  const taken = new Set(items.filter((i) => i.of).map((i) => i.of));
  for (const [i, of] of copiesOf(sizes.farApart, distinct.filter((p) => !taken.has(p.id))).entries()) {
    photo({ id: `f${pad(i + 1, 4)}`, scene: of.scene, variant: 'shifted', takenAtMs: of.takenAtMs + random.int(60, 400) * DAY_MS, of: of.id });
  }
  // Videos, a few seconds each, at times of their own.
  for (let i = 0; i < sizes.videos; i++) {
    const atMs = FIRST_DAY_MS + random.int(0, Math.floor((LAST_DAY_MS - FIRST_DAY_MS) / 1000)) * 1000;
    items.push({ id: `v${pad(i + 1, 4)}`, kind: 'video', scene: random.int(1, 2 ** 31 - 1), variant: 'original', takenAtMs: atMs, fileName: `v${pad(i + 1, 4)}.mp4` });
  }

  // Albums, from about two thirds of the items: the rest are in no album, the photos a user's album protection
  // leaves trashable. Small albums hold a run of photos taken close together (a day out), as people make them; big
  // ones a wide mix, some members shared with other albums; a few stay empty.
  const inAlbums = random.shuffled(items).slice(0, Math.round(items.length * sizes.shareInAlbums));
  const byTime = [...inAlbums].sort((a, b) => a.takenAtMs - b.takenAtMs || a.id.localeCompare(b.id));
  const albums = [];
  const album = (size, members) => albums.push({ id: `a${pad(albums.length + 1, 3)}`, title: `Test album ${pad(albums.length + 1, 3)}`, size, members });
  for (let i = 0; i < sizes.smallAlbums; i++) {
    const length = random.int(1, 12);
    const start = random.int(0, byTime.length - length);
    album('small', byTime.slice(start, start + length).map((item) => item.id));
  }
  for (let i = 0; i < sizes.bigAlbums; i++) {
    album('big', random.shuffled(inAlbums).slice(0, random.int(300, 1200)).map((item) => item.id));
  }
  for (let i = 0; i < sizes.emptyAlbums; i++) album('empty', []);

  return { seed, items, albums: random.shuffled(albums).map((a, i) => ({ ...a, id: `a${pad(i + 1, 3)}`, title: `Test album ${pad(i + 1, 3)}` })) };
}

/**
 * What the filled account should hold, as counts only (the expected results the checks compare against). Albums
 * are counted as the plan makes them; Google may later report a photo in an album once however often it was added.
 */
export function expectedCounts(plan) {
  const photos = plan.items.filter((i) => i.kind === 'photo');
  const inAnAlbum = new Set(plan.albums.flatMap((a) => a.members));
  const count = (variant) => photos.filter((p) => p.variant === variant).length;
  return {
    seed: plan.seed,
    items: plan.items.length,
    photos: photos.length,
    videos: plan.items.length - photos.length,
    distinctPhotos: count('original'),
    exactDuplicates: count('resaved'),
    nearDuplicates: count('cropped') + count('brighter') + count('smaller'),
    similarFarApart: count('shifted'),
    albums: plan.albums.length,
    smallAlbums: plan.albums.filter((a) => a.size === 'small').length,
    bigAlbums: plan.albums.filter((a) => a.size === 'big').length,
    emptyAlbums: plan.albums.filter((a) => a.size === 'empty').length,
    albumMemberships: plan.albums.reduce((sum, a) => sum + a.members.length, 0),
    itemsInAnAlbum: inAnAlbum.size,
    itemsInNoAlbum: plan.items.length - inAnAlbum.size,
  };
}
