// Turns raw positional RPC payloads into the page script's wire DTOs.
//
// The vendored GPTK parser supplies keys, timestamps and URLs. Tri-state flags
// (favourite, archived, owned, media type) are read here directly so that a
// missing field becomes `null` (unknown) rather than GPTK's `false`/`undefined`.
// Any page with an item that lacks a stable key fails as a whole: a page that
// cannot be fully understood must never count as enumerated.
//
// Every value a scan depends on is checked against the shapes seen in real
// answers (a capture of a whole scan, October 2026): its type, length and
// characters, and where each listing says it has ended. Anything else is a
// PROTOCOL failure, never read as "nothing" or "the last page": a listing
// silently cut short would leave photos looking unprotected.

import parser from '../../vendor/gptk/src/api/parser';
import type { AlbumItemsPage, AlbumsPage, LibraryGenericPage, LibraryTimelinePage } from '../../vendor/gptk/src/types';
import { scrubbed } from '../shared/scrub';
import { OpFailure } from './rpc';
import { dedupKeyOf, mediaKeyOf, type DedupKey, type MediaKey } from '../shared/ids';

export type MediaType = 'PHOTO' | 'VIDEO';

export interface LibraryItemDto {
  mediaKey: MediaKey;
  dedupKey: DedupKey;
  takenAtMs: number;
  /** The time zone the photo was taken in, as an offset from UTC in milliseconds; null when unknown ([offsetOrNull]). */
  takenOffsetMs: number | null;
  /** Whether the photo comes with a location, and where in the field ([locationFieldOf]); never the location itself. */
  locationField: LocationField | null;
  uploadedAtMs: number | null;
  mediaType: MediaType | null;
  isFavourite: boolean | null;
  isArchived: boolean | null;
  isOwned: boolean | null;
  uploaderActorId: string | null;
  width: number | null;
  height: number | null;
  thumbUrl: string | null;
}

/**
 * What a library row's location field holds, without its values: COORDINATES where GPTK reads them
 * ([1][0] holds a number), ELSEWHERE (numbers only in another part of the field), EMPTY (no numbers).
 */
export type LocationField = 'COORDINATES' | 'ELSEWHERE' | 'EMPTY';

export interface LibraryPageDto {
  items: LibraryItemDto[];
  nextPageToken: string | null;
  lastItemTakenAtMs: number | null;
}

export interface AlbumDto {
  albumKey: string;
  title: string | null;
  ownerActorId: string | null;
  reportedItemCount: number | null;
  /**
   * When Google says the album last changed, as it sends it (where GPTK reads modifiedTimestamp); null when
   * it sends none. Only compared with the same album's at the previous scan (scan/refreshAudit.ts).
   */
  modifiedAt: number | null;
  isShared: boolean | null;
  kindCode: number | null;
  authKey: string | null;
}

export interface AlbumsPageDto {
  albums: AlbumDto[];
  nextPageToken: string | null;
}

export interface AlbumMemberDto {
  mediaKey: MediaKey;
  dedupKey: DedupKey;
  takenAtMs: number;
  mediaType: MediaType | null;
  uploaderActorId: string | null;
}

export interface AlbumItemsPageDto {
  albumKey: string;
  items: AlbumMemberDto[];
  nextPageToken: string | null;
  reportedItemCount: number | null;
  ownerActorId: string | null;
}

const FAVOURITE_EXT = 163238866;
const DURATION_EXT = 76647426;
const ALBUM_EXT = 72930366;
const NOT_OWNED_FLAG = 27;
/** The details field GPTK reads a photo's location from (geoLocation: coordinates at [1][0], place name at [1][4]). */
const LOCATION_EXT = 129168200;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A path into an answer: list positions and field numbers from the top. */
type Path = (number | string)[];

function protocol(message: string, at?: Path): OpFailure {
  return new OpFailure({ kind: 'PROTOCOL', message }, at === undefined ? {} : { at });
}

/**
 * [read] of the part of the answer at [path]: a failure inside says it happened there, unless it
 * already says where more exactly.
 */
function within<T>(path: Path, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof OpFailure && error.details.at === undefined) throw new OpFailure(error.error, { ...error.details, at: path });
    throw error;
  }
}

function asArray(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw protocol(`${what} is not an array`);
  return value;
}

/** A next-page marker: one long string of letters, digits, - and _ (seen: 140 to 354 characters). */
const MARKER = /^[A-Za-z0-9_-]{64,}$/;
/** A photo's own ID: AF1Qip and 37 or 38 more characters (43 only seen inside albums). */
const MEDIA_KEY = /^AF1Qip[A-Za-z0-9_-]{37,38}$/;
/**
 * The ID every copy of a photo shares: usually 27 characters, rarely followed by ":" and 11 to 16
 * more, but other forms come too (18 characters with others among them, on an item from 2012). Any
 * ID without spaces is read; the shared rules never let an item with an unusual one be trashed, and
 * stop all trashing when an album has one that no library item has.
 */
const DEDUP_KEY = /^\S{1,512}$/;
/** An album's ID: AF1Qip and 38 more characters, or 64 more for newer shared albums. */
const ALBUM_KEY = /^AF1Qip(?:[A-Za-z0-9_-]{38}|[A-Za-z0-9_-]{64})$/;

/**
 * How a listing says it has no more pages, as seen in real answers: the album list, the library
 * and the trash leave the marker out (the answer simply ends before it), album contents and
 * favourites send an empty string. The album list has also been seen sending null in the marker's
 * place, followed by fields of its own ([albums, null, [1], [1]], November 2026): Google's answers
 * drop empty fields only at the end, so an empty marker before other fields is written as null.
 * 'absent-or-null' accepts both; it is used for the album list and the trash, the same request style.
 */
type ListEnd = 'absent' | 'absent-or-null' | 'empty-string';

/**
 * The marker at [index], or null when the listing has ended. Most pages without items can only be
 * the last one; the album list has also been seen returning an empty intermediate page with a real
 * marker. A page with anything but a real marker or the listing's own end is refused.
 */
function nextMarker(raw: unknown[], index: number, end: ListEnd, itemCount: number, what: string, emptyCanContinue = false): string | null {
  const value = raw[index];
  if (typeof value === 'string' && MARKER.test(value)) {
    if (itemCount === 0 && !emptyCanContinue) throw protocol(`${what}: a page with no items says more follow`, [index]);
    return value;
  }
  const ended = itemCount === 0
    ? value === undefined || value === null || value === ''
    : end === 'empty-string' ? value === '' : index >= raw.length || (end === 'absent-or-null' && value === null);
  if (ended) return null;
  throw protocol(`${what}: unexpected next-page marker`, [index]);
}

/** Item list at `index`: an array, or nothing at all (absent or null) for a page without items. */
function itemList(raw: unknown[], index: number, what: string): unknown[] {
  const value = raw[index];
  if (value === null || value === undefined) return [];
  return within([index], () => asArray(value, what));
}

/** GPTK's reading of a payload; it assumes the shapes it knows, so anything it trips over is a protocol failure. */
function parse(payload: unknown, rpcid: string): unknown {
  try {
    return parser(payload, rpcid);
  } catch (error) {
    throw new OpFailure({ kind: 'PROTOCOL', message: `${rpcid} answer could not be read` }, error instanceof Error ? { cause: scrubbed(error.message) } : {});
  }
}

/** The item list at `index`, every row checked by [row] before anything reads it. */
function rows(raw: unknown[], index: number, lengths: number[], what: string, endsWithDetails = true): unknown[][] {
  return itemList(raw, index, `${what}s`).map((value, i) => within([index, i], () => row(value, lengths, what, endsWithDetails)));
}

/** A row of a listing: an array whose length is one of [lengths], ending in its details object unless told otherwise. */
function row(value: unknown, lengths: number[], what: string, endsWithDetails = true): unknown[] {
  const raw = asArray(value, what);
  if (!lengths.includes(raw.length)) throw protocol(`${what} has ${raw.length} fields, expected ${lengths.join(' or ')}`);
  if (endsWithDetails && !isPlainObject(raw.at(-1))) throw protocol(`${what} does not end with its details`);
  return raw;
}

function count(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw protocol(`${what} is not a count`);
  return value;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function booleanOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function requireKey(value: unknown, pattern: RegExp, what: string): string {
  if (typeof value !== 'string' || value === '') throw protocol(`Item without ${what}`);
  if (!pattern.test(value)) throw protocol(`Item with an unexpected ${what}`);
  return value;
}

// Where the keys Google sends become typed keys (shared/ids.ts): only after they were checked.
const requireMediaKey = (value: unknown): MediaKey => mediaKeyOf(requireKey(value, MEDIA_KEY, 'mediaKey'));
const requireDedupKey = (value: unknown): DedupKey => dedupKeyOf(requireKey(value, DEDUP_KEY, 'dedupKey'));

/** The widest offset a time zone can have: UTC±18 hours, as JavaScript's own dates allow. */
const MAX_OFFSET_MS = 18 * 3_600_000;

/**
 * A photo's time zone offset (field 4 of a library row, in milliseconds; GPTK's timezoneOffset). Only
 * trip detection reads it, and only to keep more photos, so a value of another form is read as
 * unknown rather than failing the scan, which protection depends on.
 */
function offsetOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= MAX_OFFSET_MS ? value : null;
}

/** Whether [value] is, or holds within a few levels, a finite number. */
function holdsNumber(value: unknown, depth = 0): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  return Array.isArray(value) && depth < 6 && value.some((v) => holdsNumber(v, depth + 1));
}

/**
 * Whether a photo comes with a location ([LocationField]), from its details' location field; null when
 * the field is missing or of another form. Only whether: no value is kept, so nothing says where the
 * photo was taken. Read to count how many photos have one (2026-11-27), before trips might use it; like
 * the time zone, it never fails the scan.
 */
function locationFieldOf(ext: Record<string, unknown>): LocationField | null {
  const field = ext[LOCATION_EXT];
  if (!Array.isArray(field)) return null;
  const where = field[1];
  if (Array.isArray(where) && holdsNumber(where[0])) return 'COORDINATES';
  return holdsNumber(field) ? 'ELSEWHERE' : 'EMPTY';
}

function requireTimestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw protocol('Item without a taken timestamp');
  return value;
}

/** The details object a [row] ends with. */
function detailsOf(checkedRow: unknown[]): Record<string, unknown> {
  return checkedRow.at(-1) as Record<string, unknown>;
}

/**
 * Videos carry their duration in the details; the rest are photos. Video details without a
 * duration (seen on an item from 2012 with a 320×240 placeholder preview) leave the type unknown.
 */
function mediaTypeOf(ext: Record<string, unknown>): MediaType | null {
  const video = ext[DURATION_EXT];
  if (video === undefined) return 'PHOTO';
  return Array.isArray(video) && typeof video[0] === 'number' ? 'VIDEO' : null;
}

function favouriteOf(ext: Record<string, unknown>): boolean | null {
  const field = ext[FAVOURITE_EXT];
  return Array.isArray(field) ? booleanOrNull(field[0]) : null;
}

function ownedOf(rawItem: unknown[]): boolean | null {
  const flags = rawItem[7];
  if (!Array.isArray(flags)) return null;
  return !flags.some((entry) => Array.isArray(entry) && entry.includes(NOT_OWNED_FLAG));
}

function actorOf(rawItem: unknown[]): string | null {
  const actor = rawItem[6];
  return Array.isArray(actor) ? stringOrNull(actor[0]) : null;
}

/** Library and favourites rows: 16 fields, sometimes 17 (one more list before the details). */
const LIBRARY_ROW_LENGTHS = [16, 17];
/**
 * Archive rows (lcxiM asked for the archive only): 10 fields, the short form album entries have,
 * with no archive flag (seen October 2026, in an archive of 20 photos).
 */
const ARCHIVE_ROW_LENGTHS = [10];
/**
 * Album entry rows: 10 fields, sometimes 11 (one more number before the details), or 16, as long
 * as library rows (null, null, null, [20], null and a number before the details; seen October 2026
 * in a shared album, among rows of 10).
 */
const ALBUM_ENTRY_ROW_LENGTHS = [10, 11, 16];
/** Album list rows: 9 fields for regular albums, 12 for newer shared ones. */
const ALBUM_ROW_LENGTHS = [9, 12];
/** Trash rows: 15 fields in the October capture; Google also returned a shortened 10-field form in November 2026. */
const TRASH_ROW_LENGTHS = [10, 15];

function libraryItem(raw: unknown[], parsed: { mediaKey?: unknown; dedupKey?: unknown; timestamp?: unknown; creationTimestamp?: unknown; resWidth?: unknown; resHeight?: unknown; thumb?: unknown }): LibraryItemDto {
  const ext = detailsOf(raw);
  return {
    mediaKey: requireMediaKey(parsed.mediaKey),
    dedupKey: requireDedupKey(parsed.dedupKey),
    takenAtMs: requireTimestamp(parsed.timestamp),
    takenOffsetMs: within([4], () => offsetOrNull(raw[4])),
    locationField: within([raw.length - 1, String(LOCATION_EXT)], () => locationFieldOf(ext)),
    uploadedAtMs: numberOrNull(parsed.creationTimestamp),
    mediaType: mediaTypeOf(ext),
    isFavourite: favouriteOf(ext),
    isArchived: booleanOrNull(raw[13]),
    isOwned: ownedOf(raw),
    uploaderActorId: actorOf(raw),
    width: numberOrNull(parsed.resWidth),
    height: numberOrNull(parsed.resHeight),
    thumbUrl: stringOrNull(parsed.thumb),
  };
}

/** lcxiM: library by taken date. */
export function normalizeTimelinePage(payload: unknown): LibraryPageDto {
  return timelinePage(payload, LIBRARY_ROW_LENGTHS, 'Library');
}

/** lcxiM asked for the archive only. Its rows carry no archive flag: being listed here is what archived means. */
export function normalizeArchivePage(payload: unknown): LibraryPageDto {
  const page = timelinePage(payload, ARCHIVE_ROW_LENGTHS, 'Archive');
  return { ...page, items: page.items.map((item) => ({ ...item, isArchived: true })) };
}

function timelinePage(payload: unknown, lengths: number[], what: string): LibraryPageDto {
  const raw = asArray(payload, `${what} page`);
  const rawItems = rows(raw, 0, lengths, `${what} item`);
  const parsed = rawItems.length > 0 ? (parse(payload, 'lcxiM') as LibraryTimelinePage | null) : null;
  const parsedItems = parsed?.items ?? [];
  if (parsedItems.length !== rawItems.length) throw protocol('Parser item count differs from raw item count', [0]);
  return {
    items: rawItems.map((rawItem, i) => within([0, i], () => libraryItem(rawItem, parsedItems[i]))),
    // The last page is just [items]; an empty listing (an empty archive) is [].
    nextPageToken: nextMarker(raw, 1, 'absent', rawItems.length, `${what} page`),
    lastItemTakenAtMs: numberOrNull(typeof raw[2] === 'string' ? Number(raw[2]) : raw[2]),
  };
}

/** EzkLib: generic library listing (favourites, upload date). */
export function normalizeGenericPage(payload: unknown): LibraryPageDto {
  const raw = asArray(payload, 'Library page');
  const rawItems = rows(raw, 0, LIBRARY_ROW_LENGTHS, 'Library item');
  const parsed = rawItems.length > 0 ? (parse(payload, 'EzkLib') as LibraryGenericPage | null) : null;
  const parsedItems = parsed?.items ?? [];
  if (parsedItems.length !== rawItems.length) throw protocol('Parser item count differs from raw item count', [0]);
  return {
    items: rawItems.map((rawItem, i) => within([0, i], () => libraryItem(rawItem, parsedItems[i]))),
    // Its last page ends with "" (seen on favourites, and on 42 pages of "Recently added", the same
    // request, whose markers had the usual form and whose last page was [null, ""], with no items).
    nextPageToken: nextMarker(raw, 1, 'empty-string', rawItems.length, 'Library page'),
    lastItemTakenAtMs: null,
  };
}

/** Z5xsfc: album list. */
export function normalizeAlbumsPage(payload: unknown): AlbumsPageDto {
  const raw = asArray(payload, 'Albums page');
  const rawAlbums = rows(raw, 0, ALBUM_ROW_LENGTHS, 'Album');
  const parsed = rawAlbums.length > 0 ? (parse(payload, 'Z5xsfc') as AlbumsPage | null) : null;
  const parsedAlbums = parsed?.items ?? [];
  if (parsedAlbums.length !== rawAlbums.length) throw protocol('Parser album count differs from raw album count', [0]);
  return {
    albums: rawAlbums.map((rawAlbum, i) => within([0, i], () => {
      const metaPath = [0, i, rawAlbum.length - 1, String(ALBUM_EXT)];
      const meta = within(metaPath, () => asArray(detailsOf(rawAlbum)[ALBUM_EXT], 'Album details'));
      const album = parsedAlbums[i];
      return {
        albumKey: within([0, i, 0], () => requireKey(album.mediaKey, ALBUM_KEY, 'album key')),
        title: stringOrNull(meta[1]),
        ownerActorId: stringOrNull(album.ownerActorId),
        reportedItemCount: within([...metaPath, 3], () => count(meta[3], 'Album item count')),
        // Read leniently: without a time the quick refresh reads the album again in full (quickRefresh.ts).
        modifiedAt: Array.isArray(meta[2]) ? numberOrNull(meta[2][9]) : null,
        isShared: booleanOrNull(meta[4]),
        kindCode: numberOrNull(meta[0]),
        authKey: stringOrNull(meta[5]),
      };
    })),
    // The last page is [albums], or [albums, null, …] when Google sends fields after the marker.
    nextPageToken: nextMarker(raw, 1, 'absent-or-null', rawAlbums.length, 'Albums page', true),
  };
}

/** snAcKc: album contents. */
export function normalizeAlbumItemsPage(payload: unknown): AlbumItemsPageDto {
  const raw = asArray(payload, 'Album page');
  const rawItems = rows(raw, 1, ALBUM_ENTRY_ROW_LENGTHS, 'Album item');
  const details = within([3], () => asArray(raw[3], 'Album page details'));
  const itemCount = within([3, 21], () => count(details[21], 'Album page item count'));
  // Only an empty album sends no list of entries.
  if (rawItems.length === 0 && itemCount !== 0) throw protocol('Album page without entries for an album that has some', [1]);
  const parsed = parse(payload, 'snAcKc') as AlbumItemsPage | null;
  const parsedItems = parsed?.items ?? [];
  if (parsedItems.length !== rawItems.length) throw protocol('Parser item count differs from raw item count', [1]);
  return {
    albumKey: within([3, 0], () => requireKey(details[0], ALBUM_KEY, 'album key')),
    items: rawItems.map((rawArray, i) => within([1, i], () => {
      const item = parsedItems[i];
      return {
        mediaKey: requireMediaKey(item.mediaKey),
        dedupKey: requireDedupKey(item.dedupKey),
        takenAtMs: requireTimestamp(item.timestamp),
        mediaType: mediaTypeOf(detailsOf(rawArray)),
        uploaderActorId: actorOf(rawArray),
      };
    })),
    // The last page ends with "".
    nextPageToken: nextMarker(raw, 2, 'empty-string', rawItems.length, 'Album page'),
    reportedItemCount: itemCount,
    ownerActorId: stringOrNull(parsed?.owner?.actorId),
  };
}

export interface DocumentAlbumDto {
  albumKey: string;
  /** Which of Google's Documents albums it is, by Google's number (14: Screenshots and recordings), whatever the language. */
  kind: number;
}

export interface DocumentAlbumsDto {
  albums: DocumentAlbumDto[];
}

/** A Documents album's ID: AF1Qip and 40 more characters (seen December 2026); a little either side is read too. */
const DOCUMENT_ALBUM_KEY = /^AF1Qip[A-Za-z0-9_-]{36,64}$/;
/** The group of Google's automatic albums the Documents page lists (asked for as [[5]]). */
export const DOCUMENTS_GROUP = 5;
/** A Documents album's row: 14 fields, its key at [0][0] and its kind at the end ([kind, null, [flag]]); seen December 2026. */
const DOCUMENT_ALBUM_ROW_LENGTHS = [14];

/**
 * yQelMe asked for the Documents albums: [null, [[5, [album rows]]]] (December 2026, nine albums). A library
 * whose Documents page has no albums was not seen. Google leaves empty fields out, so an answer without groups,
 * or with group 5 and no rows, is read as none. Groups without group 5, or with it twice, are not an empty
 * answer but one that changed: refused, like any other answer that doesn't fit. Other groups are passed over.
 */
export function normalizeDocumentAlbums(payload: unknown): DocumentAlbumsDto {
  const raw = asArray(payload, 'Documents albums');
  const groups = raw[1] === null || raw[1] === undefined ? [] : within([1], () => asArray(raw[1], 'Documents album groups'));
  if (groups.length === 0) return { albums: [] };
  const asked = groups.flatMap((value, g) => (within([1, g], () => asArray(value, 'Documents album group'))[0] === DOCUMENTS_GROUP ? [g] : []));
  if (asked.length === 0) throw protocol(`Documents albums: no group ${DOCUMENTS_GROUP} among the groups`, [1]);
  if (asked.length > 1) throw protocol(`Documents albums: group ${DOCUMENTS_GROUP} more than once`, [1]);
  const g = asked[0]!;
  const group = groups[g] as unknown[];
  const list = group[1] === null || group[1] === undefined ? [] : within([1, g, 1], () => asArray(group[1], 'Documents albums'));
  return {
    albums: list.map((value, i) => {
      const at = [1, g, 1, i];
      const albumRow = within(at, () => row(value, DOCUMENT_ALBUM_ROW_LENGTHS, 'Documents album', false));
      const last = albumRow.length - 1;
      const keyHolder = within([...at, 0], () => asArray(albumRow[0], 'Documents album key'));
      const kindHolder = within([...at, last], () => asArray(albumRow[last], 'Documents album kind'));
      return {
        albumKey: within([...at, 0, 0], () => requireKey(keyHolder[0], DOCUMENT_ALBUM_KEY, 'album key')),
        kind: within([...at, last, 0], () => count(kindHolder[0], 'Documents album kind')),
      };
    }),
  };
}

export interface TrashPageDto {
  /** The dedup keys of the photos in the trash, as the trash and restore requests name them. */
  dedupKeys: DedupKey[];
  nextPageToken: string | null;
}

/** zy0IHe: the trash, as GPTK's parser reads it (trashPage: items at 0, next page at 1; trashItemParse: dedup key at 3). */
export function normalizeTrashPage(payload: unknown): TrashPageDto {
  const raw = asArray(payload, 'Trash page');
  // Trash rows have 10 or 15 fields and, unlike the others, no details object at the end.
  const items = rows(raw, 0, TRASH_ROW_LENGTHS, 'Trash item', false);
  return {
    dedupKeys: items.map((item, i) => within([0, i, 3], () => requireDedupKey(item[3]))),
    // The last page is just [items] (one real page seen, of a bin with a few photos). Null is read
    // as the end too, as on the album list, in case the trash gains fields after the marker.
    nextPageToken: nextMarker(raw, 1, 'absent-or-null', items.length, 'Trash page', true),
  };
}
