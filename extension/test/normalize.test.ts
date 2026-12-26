import { describe, expect, it } from 'vitest';
import {
  normalizeAlbumItemsPage,
  normalizeAlbumsPage,
  normalizeArchivePage,
  normalizeDocumentAlbums,
  normalizeGenericPage,
  normalizeTimelinePage,
  normalizeTrashPage,
} from '../src/page/normalize';
import { OpFailure } from '../src/page/rpc';
import {
  albumItemsPayload,
  albumKey,
  albumsPayload,
  dedupKey,
  documentAlbumKey,
  documentAlbumsPayload,
  genericPayload,
  marker,
  mediaKey,
  rawAlbum,
  rawAlbumMember,
  rawArchiveItem,
  rawDocumentAlbum,
  rawLibraryItem,
  rawTrashItem,
  timelinePayload,
} from './fixtures';

function protocolFailure(fn: () => unknown): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(OpFailure);
    expect((error as OpFailure).error.kind).toBe('PROTOCOL');
    return;
  }
  throw new Error('expected a PROTOCOL failure');
}

/** Values that are not a next-page marker, though something sits where the marker belongs. */
const NOT_MARKERS: unknown[] = [null, 0, 42, true, ['AKFEYq'], {}, 'short', `${marker()} x`, marker().replace('x', '.')];

describe('time zones', () => {
  it('reads the time zone offset of each library photo, in milliseconds', () => {
    const offsets = [3_600_000, 0, -28_800_000, 20_700_000, 18 * 3_600_000, -18 * 3_600_000];
    const page = normalizeTimelinePage(timelinePayload(offsets.map((o, i) => rawLibraryItem({ mediaKey: mediaKey(`tz${i}`), takenOffsetMs: o })), null));
    expect(page.items.map((i) => i.takenOffsetMs)).toEqual(offsets);
    const favourites = normalizeGenericPage(genericPayload([rawLibraryItem({ takenOffsetMs: -18_000_000 })], null));
    expect(favourites.items[0]!.takenOffsetMs).toBe(-18_000_000);
  });

  it('reads an offset of another form as unknown, without failing the page: only trip detection reads it', () => {
    const odd: unknown[] = [null, undefined, '3600000', 1.5, 18 * 3_600_000 + 1, -19 * 3_600_000, Number.NaN, [3_600_000], {}];
    const page = normalizeTimelinePage(timelinePayload(odd.map((o, i) => rawLibraryItem({ mediaKey: mediaKey(`odd${i}`), takenOffsetMs: o })), null));
    expect(page.items.map((i) => i.takenOffsetMs)).toEqual(odd.map(() => null));
  });
});

describe('locations', () => {
  it('reads only whether a photo comes with a location, and where in the field: never the values', () => {
    const fields: unknown[] = [
      [[], [[515_000_000, -1_000_000], null, null, false, [[null, ['A place']]]]],
      [[[515_000_000, -1_000_000]], [null, null, null, false]],
      [[], [null, null, null, false]],
      [[]],
      undefined,
      'odd',
    ];
    const page = normalizeTimelinePage(timelinePayload(fields.map((f, i) => rawLibraryItem({ mediaKey: mediaKey(`loc${i}`), location: f })), null));
    expect(page.items.map((i) => i.locationField)).toEqual(['COORDINATES', 'ELSEWHERE', 'EMPTY', 'EMPTY', null, null]);
    expect(JSON.stringify(page.items)).not.toContain('515000000');
    expect(JSON.stringify(page.items)).not.toContain('A place');
  });

  it('reads the archive rows’ empty field as no location', () => {
    expect(normalizeArchivePage(timelinePayload([rawArchiveItem()], null)).items[0]!.locationField).toBe('EMPTY');
  });
});

describe('library pages', () => {
  it('keeps favourite status tri-state', () => {
    const page = normalizeTimelinePage(timelinePayload([
      rawLibraryItem({ mediaKey: mediaKey('a'), favourite: true }),
      rawLibraryItem({ mediaKey: mediaKey('b'), favourite: false }),
      rawLibraryItem({ mediaKey: mediaKey('c'), favourite: 'missing-field' }),
    ], marker()));
    expect(page.items.map((i) => i.isFavourite)).toEqual([true, false, null]);
  });

  it('reads the media type from the details every row ends with, and refuses a row without them', () => {
    const page = normalizeTimelinePage(timelinePayload([
      rawLibraryItem({ mediaKey: mediaKey('p') }),
      rawLibraryItem({ mediaKey: mediaKey('v'), videoDurationMs: 5000 }),
    ], null));
    expect(page.items.map((i) => i.mediaType)).toEqual(['PHOTO', 'VIDEO']);
    protocolFailure(() => normalizeTimelinePage(timelinePayload([rawLibraryItem({ favourite: 'missing-ext' })], null)));
  });

  it('refuses a row with a field more or less than Google sends', () => {
    const row = rawLibraryItem();
    protocolFailure(() => normalizeTimelinePage(timelinePayload([[...row.slice(0, 3), ...row.slice(4)]], null)));
    protocolFailure(() => normalizeTimelinePage(timelinePayload([[...row.slice(0, 3), null, null, ...row.slice(3)]], null)));
    // One more list before the details is a shape Google does send.
    expect(normalizeTimelinePage(timelinePayload([[...row.slice(0, -1), [1], row.at(-1)]], null)).items).toHaveLength(1);
  });

  it('reads ownership and archive flags without defaulting', () => {
    const page = normalizeTimelinePage(timelinePayload([
      rawLibraryItem({ mediaKey: mediaKey('mine') }),
      rawLibraryItem({ mediaKey: mediaKey('theirs'), notOwned: true }),
      rawLibraryItem({ mediaKey: mediaKey('noflags'), flags: null, archived: null }),
      rawLibraryItem({ mediaKey: mediaKey('archived'), archived: true }),
    ], null));
    expect(page.items.map((i) => i.isOwned)).toEqual([true, false, null, true]);
    expect(page.items.map((i) => i.isArchived)).toEqual([false, false, null, true]);
  });

  it('parses the next-page marker and the timestamp cursor', () => {
    const page = normalizeTimelinePage(timelinePayload([rawLibraryItem()], marker('p2'), '1690000000000'));
    expect(page.nextPageToken).toBe(marker('p2'));
    expect(page.lastItemTakenAtMs).toBe(1_690_000_000_000);
  });

  it('the last page is just [items]; anything else where the marker belongs is refused', () => {
    expect(normalizeTimelinePage(timelinePayload([rawLibraryItem()], null)).nextPageToken).toBeNull();
    for (const value of [...NOT_MARKERS, '']) {
      protocolFailure(() => normalizeTimelinePage([[rawLibraryItem()], value, '1700000000000']));
    }
  });

  it('an empty listing (an empty archive answers []) is a last page with nothing on it', () => {
    expect(normalizeTimelinePage([])).toEqual({ items: [], nextPageToken: null, lastItemTakenAtMs: null });
    expect(normalizeGenericPage([null, null]).items).toEqual([]);
    // A long listing of this kind can end with a page of nothing after the last photos.
    expect(normalizeGenericPage([null, ''])).toEqual({ items: [], nextPageToken: null, lastItemTakenAtMs: null });
  });

  it('a page with no items cannot say more follow', () => {
    protocolFailure(() => normalizeTimelinePage([[], marker(), '1700000000000']));
    protocolFailure(() => normalizeGenericPage([null, marker()]));
  });

  it('fails the whole page when an item has no stable key, or a key of the wrong form', () => {
    for (const bad of [
      { dedupKey: null },
      { dedupKey: '' },
      { mediaKey: '' },
      { takenAtMs: null },
      { mediaKey: 'AF1QipSHORT' },
      { mediaKey: mediaKey('a').replace('AF1Qip', 'AF1Qix') },
      { mediaKey: `${mediaKey('a').slice(0, -1)}.` },
      // Text, not an ID.
      { dedupKey: dedupKey('a b') },
      { dedupKey: 'x'.repeat(513) },
    ] as const) {
      protocolFailure(() => normalizeTimelinePage(timelinePayload([rawLibraryItem(), rawLibraryItem(bad)], null)));
    }
  });

  it('reads dedup keys of every form; the shared rules keep items with an unusual one from the trash', () => {
    const keys = [
      `${dedupKey('a')}:${'b'.repeat(11)}`,
      `${dedupKey('c')}:${'d'.repeat(16)}`,
      'abc+def/ghi:jkl=mn',
      'DEDUP',
      `${dedupKey('e')}:short`,
    ];
    const page = normalizeTimelinePage(timelinePayload(keys.map((k) => rawLibraryItem({ dedupKey: k })), null));
    expect(page.items.map((i) => i.dedupKey)).toEqual(keys);
  });

  it('reads the item from 2012 that stopped a scan in October 2026', () => {
    // Its shape as the problem report described it: 17 fields, a 320×240 preview without a size,
    // a caption, video details without a duration, and an 18-character dedup key with a ":".
    const row = [
      mediaKey('old'),
      ['https://photos.fife.usercontent.google.com/pw/OLD', 320, 240, null, null, null, null, null, [null, null, 1]],
      1_337_400_000_000,
      'abcdefgh:ijklmnopq',
      0,
      1_337_500_000_000,
      null,
      [[1], [2], [3], [14], [15], [19], [22], [27, false, true], [28, false, true], [29, false, true], [35, false, true]],
      2,
      null, null, null, null,
      false,
      1_337_600_000_000,
      [[1]],
      {
        '76647426': [null, null, null, null, null, 1, null, null, null, null, null, null, null, ['https://video-downloads.googleusercontent.com/OLD']],
        '129168200': [[], [null, null, null, false]],
        '163238866': [false],
        '396644657': ['MVI_01.AVI'],
      },
    ];
    const page = normalizeTimelinePage(timelinePayload([rawLibraryItem(), row], marker()));
    expect(page.items[1]).toMatchObject({ mediaKey: mediaKey('old'), dedupKey: 'abcdefgh:ijklmnopq', mediaType: null, isFavourite: false, isArchived: false });
  });

  it('video details without a duration leave the media type unknown', () => {
    const row = rawLibraryItem({ videoDurationMs: 5000 });
    (row.at(-1) as Record<string, unknown>)['76647426'] = [null, null, null, null, null, 1];
    const page = normalizeTimelinePage(timelinePayload([rawLibraryItem(), rawLibraryItem({ videoDurationMs: 5000 }), row], null));
    expect(page.items.map((i) => i.mediaType)).toEqual(['PHOTO', 'VIDEO', null]);
  });

  it('rejects a payload that is not a page', () => {
    protocolFailure(() => normalizeTimelinePage({ unexpected: true }));
    protocolFailure(() => normalizeGenericPage(['not-a-list', null]));
  });

  it('exposes the uploader actor from the generic listing, whose last page ends with ""', () => {
    const page = normalizeGenericPage(genericPayload([rawLibraryItem({ actorId: 'ACTOR_ME', favourite: true })], null));
    expect(page.items[0].uploaderActorId).toBe('ACTOR_ME');
    expect(page.items[0].isFavourite).toBe(true);
    expect(page.nextPageToken).toBeNull();
    expect(normalizeGenericPage(genericPayload([rawLibraryItem()], marker())).nextPageToken).toBe(marker());
    for (const value of NOT_MARKERS) protocolFailure(() => normalizeGenericPage([[rawLibraryItem()], value]));
    protocolFailure(() => normalizeGenericPage([[rawLibraryItem()]]));
  });
});

describe('archive pages', () => {
  it('reads the short rows the archive-only listing sends, every one archived', () => {
    const page = normalizeArchivePage(timelinePayload([
      rawArchiveItem(mediaKey('a'), dedupKey('a')),
      rawArchiveItem(mediaKey('b'), dedupKey('b'), true),
    ], null));
    expect(page.items.map((i) => [i.mediaKey, i.dedupKey, i.isArchived])).toEqual([
      [mediaKey('a'), dedupKey('a'), true],
      [mediaKey('b'), dedupKey('b'), true],
    ]);
    expect(page.nextPageToken).toBeNull();
    expect(normalizeArchivePage(timelinePayload([rawArchiveItem()], marker('p2'))).nextPageToken).toBe(marker('p2'));
    expect(normalizeArchivePage([])).toEqual({ items: [], nextPageToken: null, lastItemTakenAtMs: null });
  });

  it('refuses rows of another length, keys of the wrong form, and anything else where the marker belongs', () => {
    const row = rawArchiveItem();
    protocolFailure(() => normalizeArchivePage(timelinePayload([rawLibraryItem()], null)));
    protocolFailure(() => normalizeArchivePage(timelinePayload([[...row.slice(0, -1), null, row.at(-1)]], null)));
    protocolFailure(() => normalizeArchivePage(timelinePayload([[...row.slice(0, -1), null]], null)));
    protocolFailure(() => normalizeArchivePage(timelinePayload([rawArchiveItem(mediaKey('a'), 'DE DUP')], null)));
    for (const value of [...NOT_MARKERS, '']) protocolFailure(() => normalizeArchivePage([[rawArchiveItem()], value, '1700000000000']));
  });

  it('the library listing still refuses the archive’s short rows', () => {
    protocolFailure(() => normalizeTimelinePage(timelinePayload([rawArchiveItem()], null)));
  });
});

describe('the album list', () => {
  it('continues past an empty intermediate page when Google supplies another page token', () => {
    const next = marker('after-empty-page');
    expect(normalizeAlbumsPage([null, next])).toEqual({ albums: [], nextPageToken: next });
  });

  it('keeps kind, shared flag and reported count raw', () => {
    const regular = albumKey('regular');
    const shared = albumKey('shared', true);
    const page = normalizeAlbumsPage(albumsPayload([
      rawAlbum({ albumKey: regular }),
      rawAlbum({ albumKey: shared, kind: 4, shared: true, authKey: 'AUTH', ownerActorId: 'ACTOR_OTHER' }),
      rawAlbum({ albumKey: albumKey('empty'), count: 0 }),
    ], marker()));
    expect(page.albums.map((a) => [a.albumKey, a.kindCode, a.isShared, a.reportedItemCount, a.ownerActorId])).toEqual([
      [regular, 1, null, 12, 'ACTOR_ME'],
      [shared, 4, true, 12, 'ACTOR_OTHER'],
      [albumKey('empty'), 1, null, 0, 'ACTOR_ME'],
    ]);
    expect(page.albums[1].authKey).toBe('AUTH');
    expect(page.nextPageToken).toBe(marker());
  });

  it('reads when the album last changed where GPTK does, and null when Google sends no such time', () => {
    const modified = (times: unknown) => normalizeAlbumsPage(albumsPayload([rawAlbum({ times })], null)).albums[0].modifiedAt;
    expect(normalizeAlbumsPage(albumsPayload([rawAlbum()], null)).albums[0].modifiedAt).toBe(1_650_000_000_000);
    expect(modified([1, 2, null, null, 3])).toBeNull();
    expect(modified([1, 2, null, null, 3, null, null, null, null, '1650000000000'])).toBeNull();
    expect(modified(null)).toBeNull();
  });

  it('the last page is [albums], or null where the marker belongs; anything else there is refused', () => {
    expect(normalizeAlbumsPage(albumsPayload([rawAlbum()], null)).nextPageToken).toBeNull();
    for (const value of [...NOT_MARKERS.filter((v) => v !== null), '']) protocolFailure(() => normalizeAlbumsPage([[rawAlbum()], value]));
  });

  it('reads a last page with null for the marker and new fields after it (seen November 2026)', () => {
    const page = normalizeAlbumsPage([[rawAlbum({ albumKey: albumKey('a') }), rawAlbum({ albumKey: albumKey('b') })], null, [1], [1]]);
    expect(page.albums.map((a) => a.albumKey)).toEqual([albumKey('a'), albumKey('b')]);
    expect(page.nextPageToken).toBeNull();
    expect(normalizeAlbumsPage([[rawAlbum()], null]).nextPageToken).toBeNull();
  });

  it('still reads a real marker when new fields follow it', () => {
    expect(normalizeAlbumsPage([[rawAlbum()], marker('p2'), [1], [1]]).nextPageToken).toBe(marker('p2'));
  });

  it('refuses an album without a count, or with one that is not a whole number', () => {
    for (const count of [null, -1, 1.5]) protocolFailure(() => normalizeAlbumsPage(albumsPayload([rawAlbum({ count })], null)));
    protocolFailure(() => normalizeAlbumsPage(albumsPayload([rawAlbum({ count: '12' as never })], null)));
  });

  it('refuses an album without a key, or with a key of the wrong form', () => {
    for (const key of [null, 'AF1QipALBUM', albumKey('a').slice(0, -1), `${albumKey('a')}x`, albumKey('a').replace('A', '#')]) {
      protocolFailure(() => normalizeAlbumsPage(albumsPayload([rawAlbum({ albumKey: key })], null)));
    }
  });

  it('refuses an album row of another length, or without its details', () => {
    const row = rawAlbum();
    protocolFailure(() => normalizeAlbumsPage(albumsPayload([[...row.slice(0, -1), null, row.at(-1)]], null)));
    protocolFailure(() => normalizeAlbumsPage(albumsPayload([[...row.slice(0, -1), null]], null)));
    protocolFailure(() => normalizeAlbumsPage(albumsPayload([[...row.slice(0, -1), { other: [] }]], null)));
  });
});

describe('album contents', () => {
  it('parses album entries with their own key and the shared dedup key', () => {
    const page = normalizeAlbumItemsPage(albumItemsPayload([
      rawAlbumMember(mediaKey('scoped'), dedupKey('DEDUP')),
      rawAlbumMember(mediaKey('short', true), dedupKey('OTHER')),
    ], marker('p2'), 7));
    expect(page.items.map((i) => [i.mediaKey, i.dedupKey])).toEqual([[mediaKey('scoped'), dedupKey('DEDUP')], [mediaKey('short', true), dedupKey('OTHER')]]);
    expect(page.albumKey).toBe(albumKey('ALBUM'));
    expect(page.reportedItemCount).toBe(7);
    expect(page.ownerActorId).toBe('ACTOR_OWNER');
    expect(page.nextPageToken).toBe(marker('p2'));
  });

  it('the last page ends with ""; anything else where the marker belongs is refused', () => {
    const entries = [rawAlbumMember(mediaKey('a'), dedupKey('a'))];
    expect(normalizeAlbumItemsPage(albumItemsPayload(entries, null)).nextPageToken).toBeNull();
    for (const value of NOT_MARKERS) {
      const payload = albumItemsPayload(entries, null);
      payload[2] = value;
      protocolFailure(() => normalizeAlbumItemsPage(payload));
    }
    protocolFailure(() => normalizeAlbumItemsPage(albumItemsPayload(entries, null).slice(0, 2)));
  });

  it('only an empty album sends no list of entries', () => {
    expect(normalizeAlbumItemsPage(albumItemsPayload(null, null, 0)).items).toEqual([]);
    protocolFailure(() => normalizeAlbumItemsPage(albumItemsPayload(null, null, 5)));
    protocolFailure(() => normalizeAlbumItemsPage(albumItemsPayload(null, marker(), 0)));
  });

  it("refuses a page without the album's details, its count, or a proper album key", () => {
    const entries = [rawAlbumMember(mediaKey('a'), dedupKey('a'))];
    const noDetails = albumItemsPayload(entries, null);
    noDetails[3] = null;
    protocolFailure(() => normalizeAlbumItemsPage(noDetails));
    for (const count of [null, -1, 2.5]) protocolFailure(() => normalizeAlbumItemsPage(albumItemsPayload(entries, null, count as number)));
    protocolFailure(() => normalizeAlbumItemsPage(albumItemsPayload(entries, null, 1, 'AF1QipALBUM')));
  });

  it('fails an album page with an entry lacking a dedup key, or of another shape', () => {
    protocolFailure(() => normalizeAlbumItemsPage(albumItemsPayload([rawAlbumMember(mediaKey('k'), '')], null)));
    protocolFailure(() => normalizeAlbumItemsPage(albumItemsPayload([rawAlbumMember(mediaKey('k'), 'DE DUP')], null)));
    expect(normalizeAlbumItemsPage(albumItemsPayload([rawAlbumMember(mediaKey('k'), 'abcdefgh:ijklmnopq')], null)).items[0].dedupKey).toBe('abcdefgh:ijklmnopq');
    protocolFailure(() => normalizeAlbumItemsPage(albumItemsPayload([rawAlbumMember('k', dedupKey('k'))], null)));
    const entry = rawAlbumMember(mediaKey('k'), dedupKey('k'));
    protocolFailure(() => normalizeAlbumItemsPage(albumItemsPayload([[...entry.slice(0, -1)]], null)));
    protocolFailure(() => normalizeAlbumItemsPage(albumItemsPayload([[...entry.slice(0, -1), null, null, entry.at(-1)]], null)));
    expect(normalizeAlbumItemsPage(albumItemsPayload([[...entry.slice(0, -1), 1, entry.at(-1)]], null)).items).toHaveLength(1);
    // As long as a library row: seen in a shared album, among rows of 10 (October 2026).
    const long = [...entry.slice(0, -1), null, null, null, [20], null, 1_700_000_300_000, entry.at(-1)];
    expect(long).toHaveLength(16);
    expect(normalizeAlbumItemsPage(albumItemsPayload([entry, long], null)).items.map((i) => [i.mediaKey, i.dedupKey])).toEqual([
      [mediaKey('k'), dedupKey('k')],
      [mediaKey('k'), dedupKey('k')],
    ]);
    for (const length of [12, 15, 17]) {
      const other = [...entry.slice(0, -1), ...new Array(length - entry.length).fill(null), entry.at(-1)];
      protocolFailure(() => normalizeAlbumItemsPage(albumItemsPayload([other], null)));
    }
  });
});

describe("Google's Documents albums", () => {
  it('reads each album’s key and kind, whatever its title', () => {
    const page = normalizeDocumentAlbums(documentAlbumsPayload([
      rawDocumentAlbum(documentAlbumKey('shots'), 14, 'Captures d’écran et enregistrements'),
      rawDocumentAlbum(documentAlbumKey('receipts'), 5),
    ]));
    expect(page).toEqual({ albums: [{ albumKey: documentAlbumKey('shots'), kind: 14 }, { albumKey: documentAlbumKey('receipts'), kind: 5 }] });
  });

  it('a library without Documents albums has none: an answer without groups, or group 5 without rows', () => {
    expect(normalizeDocumentAlbums([]).albums).toEqual([]);
    expect(normalizeDocumentAlbums([null]).albums).toEqual([]);
    expect(normalizeDocumentAlbums([null, []]).albums).toEqual([]);
    expect(normalizeDocumentAlbums([null, [[5]]]).albums).toEqual([]);
    expect(normalizeDocumentAlbums([null, [[5, null]]]).albums).toEqual([]);
  });

  it('another group, not asked for, is passed over beside group 5', () => {
    const shots = rawDocumentAlbum(documentAlbumKey('shots'), 14);
    expect(normalizeDocumentAlbums([null, [[6, [rawDocumentAlbum(documentAlbumKey('x'), 14)]], [5, [shots]]]]).albums)
      .toEqual([{ albumKey: documentAlbumKey('shots'), kind: 14 }]);
  });

  it('groups without group 5, or with it twice, are a changed answer, not an empty one', () => {
    const shots = rawDocumentAlbum(documentAlbumKey('shots'), 14);
    for (const payload of [
      [null, [[6, [shots]]]], // only a group that was not asked for (this used to be read as no albums)
      [null, [[6]]],
      [null, [['5', [shots]]]], // the group's number in a new form
      [null, [[null, [shots]]]],
      [null, [[5, [shots]], [5, []]]],
    ]) {
      try {
        normalizeDocumentAlbums(payload);
      } catch (error) {
        expect(error, JSON.stringify(payload)).toBeInstanceOf(OpFailure);
        expect((error as OpFailure).error.kind).toBe('PROTOCOL');
        expect((error as OpFailure).details.at).toEqual([1]);
        continue;
      }
      throw new Error(`expected a PROTOCOL failure for ${JSON.stringify(payload)}`);
    }
  });

  it('refuses rows of another length, keys of the wrong form and kinds that are not numbers, saying where', () => {
    const row = rawDocumentAlbum(documentAlbumKey('shots'), 14);
    const failsAt = (payload: unknown, at: (number | string)[]) => {
      try {
        normalizeDocumentAlbums(payload);
      } catch (error) {
        expect(error).toBeInstanceOf(OpFailure);
        expect((error as OpFailure).error.kind).toBe('PROTOCOL');
        expect((error as OpFailure).details.at).toEqual(at);
        return;
      }
      throw new Error('expected a PROTOCOL failure');
    };
    failsAt(documentAlbumsPayload([row.slice(0, 13)]), [1, 0, 1, 0]);
    failsAt(documentAlbumsPayload([[...row, null]]), [1, 0, 1, 0]);
    failsAt(documentAlbumsPayload([[['not a key'], ...row.slice(1)]]), [1, 0, 1, 0, 0, 0]);
    failsAt(documentAlbumsPayload([[mediaKey('a'), ...row.slice(1)]]), [1, 0, 1, 0, 0]);
    failsAt(documentAlbumsPayload([[...row.slice(0, 13), ['14', null, [true]]]]), [1, 0, 1, 0, 13, 0]);
    failsAt(documentAlbumsPayload([[...row.slice(0, 13), null]]), [1, 0, 1, 0, 13]);
    failsAt([null, [[5, 'albums']]], [1, 0, 1]);
    failsAt([null, 'groups'], [1]);
    protocolFailure(() => normalizeDocumentAlbums('nothing'));
  });
});

describe('the trash', () => {
  it('reads dedup keys page by page; the last page is just [items]', () => {
    expect(normalizeTrashPage([[rawTrashItem(dedupKey('a'))], marker()])).toEqual({ dedupKeys: [dedupKey('a')], nextPageToken: marker() });
    expect(normalizeTrashPage([[rawTrashItem(dedupKey('short')).slice(0, 10)]])).toEqual({ dedupKeys: [dedupKey('short')], nextPageToken: null });
    expect(normalizeTrashPage([[rawTrashItem(dedupKey('a')), rawTrashItem(dedupKey('b'))]])).toEqual({ dedupKeys: [dedupKey('a'), dedupKey('b')], nextPageToken: null });
    expect(normalizeTrashPage([]).dedupKeys).toEqual([]);
  });

  it('follows the marker of an empty page: [null, marker] (the 23 Dec 2026 answer) and [[], marker]', () => {
    const next = marker('after-empty-trash-page');
    expect(normalizeTrashPage([null, next])).toEqual({ dedupKeys: [], nextPageToken: next });
    expect(normalizeTrashPage([[], next])).toEqual({ dedupKeys: [], nextPageToken: next });
    for (const value of [...NOT_MARKERS.filter((v) => v !== null && v !== undefined && v !== '')]) protocolFailure(() => normalizeTrashPage([null, value]));
  });

  it('refuses anything else where the marker belongs, keys of the wrong form, and rows of another length', () => {
    for (const value of [...NOT_MARKERS.filter((v) => v !== null), '']) protocolFailure(() => normalizeTrashPage([[rawTrashItem(dedupKey('a'))], value]));
    expect(normalizeTrashPage([[rawTrashItem(dedupKey('a'))], null, [1]])).toEqual({ dedupKeys: [dedupKey('a')], nextPageToken: null });
    protocolFailure(() => normalizeTrashPage([[rawTrashItem('dk 1')]]));
    expect(normalizeTrashPage([[rawTrashItem('abcdefgh:ijklmnopq')]]).dedupKeys).toEqual(['abcdefgh:ijklmnopq']);
    for (const length of [6, 9, 11, 14]) protocolFailure(() => normalizeTrashPage([[rawTrashItem(dedupKey('a')).slice(0, length)]]));
    protocolFailure(() => normalizeTrashPage([[[...rawTrashItem(dedupKey('a')), null]]]));
    protocolFailure(() => normalizeTrashPage([[[...rawTrashItem(dedupKey('a')), {}]]]));
  });
});
