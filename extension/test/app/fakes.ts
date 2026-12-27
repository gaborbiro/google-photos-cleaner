// Test doubles for the library scan: an in-memory Google Photos with token paging (the twin of
// the desktop's FakePhotosConnector) and a fresh in-memory browser database per test.

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { DELETED_FOR_GOOD_TEXT, type TrashOutcome, type TrashService, type TrashTarget } from '../../src/app/duplicates/trash';
import { TrashPause } from '../../src/app/duplicates/trashPause';
import { IndexedDbInventoryStore } from '../../src/app/scan/inventoryStore';
import type { AlbumRecord, EntryRef, InventoryItem } from '../../src/app/scan/model';
import { classify, NONE_KEPT, type Classification } from '../../src/app/scan/report';
import { ALL_PROTECTED } from '../../src/app/shared/preferences';
import type { ScanStats } from '../../src/app/shared/runStats';
import { runScan, type ScanOutcome, type ScanPolicy, type ScanProgress } from '../../src/app/scan/session';
import { SCREENSHOTS_DOCUMENT_KIND, SourceError, type Page, type PhotosSource } from '../../src/app/scan/source';
import type { OpError, OpResult, PageOp } from '../../src/shared/protocol';
import { dedupKeyOf, mediaKeyOf, type DedupKey, type MediaKey } from '../../src/shared/ids';

/** A media key made up for a test (src/shared/ids.ts). */
export const mk = (key: string): MediaKey => mediaKeyOf(key);
/** A dedup key made up for a test. */
export const dk = (key: string): DedupKey => dedupKeyOf(key);

/**
 * The dedup key of fake item [index]: of the usual form (27 characters), as Google sends them, so
 * the shared rules judge the item like a real one.
 */
export function fakeDedupKey(index: number): DedupKey {
  return dk(`dedup-${index}`.padEnd(27, 'x'));
}

/** When fake item [index] was taken: newer first, a second apart, as Google's library lists them. */
export function fakeTakenAtMs(index: number): number {
  return 10_000_000 - index * 1_000;
}

/** Fake item [index] as a photo approved for the trash. */
export function fakeDecisionItem(index: number): { mediaKey: MediaKey; dedupKey: DedupKey; takenAtMs: number } {
  return { mediaKey: mk(`lib-${index}`), dedupKey: fakeDedupKey(index), takenAtMs: fakeTakenAtMs(index) };
}

/** Synthetic library item; keys are derived from [index] and never resemble real ones. */
export function fakeItem(index: number, opts: Partial<Pick<InventoryItem, 'isFavourite' | 'isArchived' | 'isOwned' | 'mediaType'>> = {}): InventoryItem {
  return {
    mediaKey: mk(`lib-${index}`),
    dedupKey: fakeDedupKey(index),
    takenAtMs: fakeTakenAtMs(index),
    takenOffsetMs: 3_600_000, locationField: 'EMPTY',
    mediaType: 'mediaType' in opts ? opts.mediaType! : 'PHOTO',
    isFavourite: 'isFavourite' in opts ? opts.isFavourite! : false,
    isArchived: 'isArchived' in opts ? opts.isArchived! : false,
    isOwned: 'isOwned' in opts ? opts.isOwned! : true,
    width: 100,
    height: 100,
    thumbUrl: `https://photos.fife.usercontent.google.com/pw/thumb-${index}`,
    uploadedAtMs: 10_000_000 - index * 1_000 + 60_000,
  };
}

export interface FakeAlbum {
  album: AlbumRecord;
  members: EntryRef[];
}

/** Album entries use album-scoped media keys but the item's dedup key, as Google does. */
export function fakeAlbum(key: string, memberIndexes: number[], opts: { reportedCount?: number | null; shared?: boolean; modifiedAt?: number | null } = {}): FakeAlbum {
  return {
    album: {
      albumKey: key,
      title: `Album ${key}`,
      ownerActorId: 'actor-me',
      isShared: opts.shared ?? null,
      kindCode: opts.shared ? 4 : 1,
      reportedItemCount: 'reportedCount' in opts ? opts.reportedCount! : memberIndexes.length,
      modifiedAt: 'modifiedAt' in opts ? opts.modifiedAt! : 1_000,
      authKey: null,
    },
    members: memberIndexes.map((i) => ({ mediaKey: mk(`${key}-entry-${i}`), dedupKey: fakeDedupKey(i) })),
  };
}

export class FakePhotos implements PhotosSource {
  accountFingerprint = 'account-a';
  favourites: InventoryItem[];
  archive: InventoryItem[];
  /** Operation names in call order: "session", "library", "favourites", "archive", "documents", "document:<key>", "albums", "album:<key>". */
  readonly calls: string[] = [];
  /** An error to throw for the n-th (0-based) call overall, or null to answer normally. */
  failure: (op: string, callIndex: number) => SourceError | null = () => null;
  /** Albums whose contents always fail, like a shared album that is no longer accessible. */
  inaccessibleAlbums = new Set<string>();
  private generation = 1;

  constructor(
    public library: InventoryItem[],
    public albums: FakeAlbum[] = [],
    opts: { favourites?: InventoryItem[]; archive?: InventoryItem[] } = {},
  ) {
    this.favourites = opts.favourites ?? library.filter((i) => i.isFavourite === true);
    this.archive = opts.archive ?? library.filter((i) => i.isArchived === true);
  }

  /** Saved page tokens stop working, as Google's do after a while. */
  expireTokens(): void {
    this.generation++;
  }

  private before(op: string): void {
    const index = this.calls.length;
    this.calls.push(op);
    const failure = this.failure(op, index);
    if (failure) throw failure;
  }

  private offsetOf(token: string | null, prefix: string): number {
    if (token === null) return 0;
    const [p, generation, offset] = token.split(':');
    if (p !== prefix) throw new SourceError('RPC_ERROR', 'unknown token', null, 3);
    if (Number(generation) !== this.generation) throw new SourceError('RPC_ERROR', 'expired token', null, 3);
    return Number(offset);
  }

  private page<T>(prefix: string, all: T[], token: string | null, size: number): Page<T> {
    const start = this.offsetOf(token, prefix);
    const next = start + size < all.length ? `${prefix}:${this.generation}:${start + size}` : null;
    return { entries: all.slice(start, start + size), nextPageToken: next, accountFingerprint: this.accountFingerprint };
  }

  async status() {
    this.before('session');
    return { accountFingerprint: this.accountFingerprint };
  }

  async libraryPage(token: string | null) {
    this.before('library');
    return this.page('lib', this.library, token, 3);
  }

  async favouritesPage(token: string | null) {
    this.before('favourites');
    const page = this.page('fav', this.favourites, token, 2);
    return { ...page, entries: page.entries.map(({ mediaKey, dedupKey }) => ({ mediaKey, dedupKey })) };
  }

  async archivePage(token: string | null) {
    this.before('archive');
    const page = this.page('arc', this.archive, token, 2);
    return { ...page, entries: page.entries.map(({ mediaKey, dedupKey }) => ({ mediaKey, dedupKey })) };
  }

  async albumsPage(token: string | null) {
    this.before('albums');
    return this.page('albums', this.albums.map((a) => a.album), token, 2);
  }

  /** Photos per library page (Google's are 500). */
  libraryPageSize = 3;

  /** Previews of these library indexes answer as unavailable. */
  unavailablePreviews = new Set<number>();
  /** Photos whose previews come while the Google Photos tab is out of sight. */
  hiddenTabPreviews = new Set<number>();

  /**
   * The scan's preview links have expired (a laptop slept, or the analysis resumed long after the scan): they are
   * refused, and only those the analysis reads again (`libraryPhotos`, which gives fresh ones) work.
   */
  scanLinksExpired = false;

  /** The library as the analysis reads it again: with new preview links each time, as Google gives. */
  async libraryPhotos(token: string | null) {
    this.before('library');
    const page = this.page('lib', this.library, token, this.libraryPageSize);
    return {
      ...page,
      entries: page.entries.map((i) => ({ mediaKey: i.mediaKey, mediaType: i.mediaType, uploadedAtMs: i.takenAtMs + 60_000, width: i.width, height: i.height, thumbUrl: `${i.thumbUrl}?fresh` })),
    };
  }

  /** A preview's bytes carry the photo's index, so the fake model can tell photos apart. */
  /** The size of each preview asked for, in order. */
  readonly previewSizes: number[] = [];

  async preview(thumbUrl: string, sizePx: number) {
    this.before('preview');
    this.previewSizes.push(sizePx);
    const index = Number.parseInt(thumbUrl.split('thumb-')[1]!, 10);
    if (this.scanLinksExpired && !thumbUrl.endsWith('?fresh')) throw new SourceError('PREVIEW_UNAVAILABLE', 'HTTP 403 fetching preview', 403);
    if (this.unavailablePreviews.has(index)) throw new SourceError('PREVIEW_UNAVAILABLE', 'HTTP 404 fetching preview', 404);
    return { contentType: 'image/jpeg', bytes: new Uint8Array([index, 7]), tabHidden: this.hiddenTabPreviews.has(index) };
  }

  /** Google's own screenshot album: its key among the Documents albums (null: the library has none), and its photos. */
  screenshotAlbumKey: string | null = 'doc-screenshots';
  googleScreenshots: EntryRef[] = [];

  async documentAlbums() {
    this.before('documents');
    // A Receipts album first, as Google lists others too; the scan picks screenshots by kind, not position.
    const albums = [{ albumKey: 'doc-receipts', kind: 5 }, ...(this.screenshotAlbumKey === null ? [] : [{ albumKey: this.screenshotAlbumKey, kind: SCREENSHOTS_DOCUMENT_KIND }])];
    return { albums, accountFingerprint: this.accountFingerprint };
  }

  async documentAlbumPage(albumKey: string, token: string | null) {
    this.before(`document:${albumKey}`);
    if (albumKey !== this.screenshotAlbumKey) throw new SourceError('RPC_ERROR', 'documents album not found', null, 5);
    return this.page('shots', this.googleScreenshots, token, 2);
  }

  async albumItemsPage(albumKey: string, _authKey: string | null, token: string | null) {
    this.before(`album:${albumKey}`);
    if (this.inaccessibleAlbums.has(albumKey)) throw new SourceError('RPC_ERROR', 'album not accessible', null, 5);
    const album = this.albums.find((a) => a.album.albumKey === albumKey);
    if (!album) throw new SourceError('RPC_ERROR', 'album not found', null, 5);
    return this.page(`m-${albumKey}`, album.members, token, 2);
  }
}

export const TEST_POLICY: ScanPolicy = { pacingMs: 0, parallelListings: false, albumLanes: 1, albumLanesMax: 1, albumLanesGrowEveryPages: 1, maxTransientRetries: 4, transientBaseDelayMs: 0, transientMaxDelayMs: 0, maxRateLimitRetries: 3, rateLimitBaseDelayMs: 0, maxRpcRetries: 2 };
export const NOW = 1_000_000_000;

export function newStore(): IndexedDbInventoryStore {
  return new IndexedDbInventoryStore(new IDBFactory());
}

export async function scan(
  source: FakePhotos,
  store: IndexedDbInventoryStore,
  opts: { shouldStop?: () => Promise<boolean>; account?: string; stats?: ScanStats; nowMs?: number; fullRead?: boolean } = {},
): Promise<{ outcome: ScanOutcome; progress: ScanProgress[] }> {
  const progress: ScanProgress[] = [];
  const outcome = await runScan({
    account: opts.account ?? 'account-a',
    source,
    store,
    stats: opts.stats,
    fullRead: opts.fullRead,
    policy: TEST_POLICY,
    now: () => opts.nowMs ?? NOW,
    sleep: async () => {},
    shouldStop: opts.shouldStop ?? (async () => false),
    onProgress: async (p) => void progress.push(p),
  });
  return { outcome, progress };
}

export async function classifyLatest(store: IndexedDbInventoryStore, nowMs = NOW, account = 'account-a'): Promise<Classification> {
  const run = await store.latestRun(account);
  if (!run) throw new Error('No scan run');
  return classify(await store.snapshot(run.id), nowMs, ALL_PROTECTED, NONE_KEPT);
}

export function eligibleIndexes(c: Classification): number[] {
  return c.items.filter((i) => i.eligibility === 'ELIGIBLE').map((i) => Number(i.mediaKey.replace('lib-', ''))).sort((a, b) => a - b);
}

export function eligibilityOf(c: Classification, index: number) {
  const item = c.items.find((i) => i.mediaKey === `lib-${index}`);
  if (!item) throw new Error(`No item ${index}`);
  return item;
}

/** 10 photos over 4 library pages; 1 and 2 are favourites; albums A = {2,3,4}, B = {4,5}. */
export function standardAccount(): FakePhotos {
  return new FakePhotos(
    Array.from({ length: 10 }, (_, i) => fakeItem(i, { isFavourite: i === 1 || i === 2 })),
    [fakeAlbum('A', [2, 3, 4]), fakeAlbum('B', [4, 5], { shared: true })],
  );
}

/** A trash in memory, standing in for Google Photos' (googleTrash.test tests the real one against FakeGoogle). */
export class FakeTrash implements TrashService {
  /** What it holds: `account/dedupKey`. */
  readonly held = new Set<string>();
  /** What was in it when the user emptied it ([emptyTrash]): in neither the library nor the trash. */
  readonly deletedForGood = new Set<string>();

  /** The user empties Google Photos' trash: what it held is deleted for good. */
  emptyTrash(): void {
    for (const key of this.held) this.deletedForGood.add(key);
    this.held.clear();
  }

  async moveToTrash(account: string, targets: TrashTarget[]): Promise<TrashOutcome[]> {
    for (const t of targets) this.held.add(`${account}/${t.dedupKey}`);
    return targets.map((t) => ({ dedupKey: t.dedupKey, succeeded: true, error: null }));
  }

  async restore(account: string, targets: TrashTarget[]): Promise<TrashOutcome[]> {
    return targets.map((t) => {
      if (this.deletedForGood.has(`${account}/${t.dedupKey}`)) return { dedupKey: t.dedupKey, succeeded: false, gone: true, error: DELETED_FOR_GOOD_TEXT };
      this.held.delete(`${account}/${t.dedupKey}`);
      return { dedupKey: t.dedupKey, succeeded: true, error: null };
    });
  }

  async inTrash(account: string, dedupKeys: DedupKey[]): Promise<Map<DedupKey, boolean>> {
    return new Map(dedupKeys.map((k) => [k, this.held.has(`${account}/${k}`)]));
  }

  async inLibrary(account: string, targets: TrashTarget[]): Promise<Map<DedupKey, boolean>> {
    const key = (t: TrashTarget) => `${account}/${t.dedupKey}`;
    return new Map(targets.filter((t) => t.takenAtMs !== null).map((t) => [t.dedupKey, !this.held.has(key(t)) && !this.deletedForGood.has(key(t))]));
  }
}

/** When the photo with dedup key [key] was taken, for a fake item's key (fakeDedupKey); 0 for any other. */
function fakeTakenAtOf(key: string): number {
  const index = /^dedup-(\d+)x*$/.exec(key)?.[1];
  return index === undefined ? 0 : fakeTakenAtMs(Number(index));
}

/**
 * Google Photos' trash and library as the real trash (GoogleTrash) reaches them: the trash read two keys a page, the
 * library newest first, [libraryPageSize] a page, from a taken time on. It can be told to fail.
 */
export class FakeGoogle {
  readonly trash = new Set<string>();
  /** The library's photos (archived ones too) by dedup key, with when each was taken. */
  readonly library = new Map<string, number>();
  readonly calls: { op: PageOp; params: Record<string, unknown> }[] = [];
  /** The next trash or restore request fails like this (after doing its work when [workDone]). */
  fail: { error: OpError; workDone: boolean } | null = null;
  /** Reading the trash fails. */
  unreadable = false;
  /** Reading the library fails like this. */
  libraryFails: OpError | null = null;
  libraryPageSize = 2;
  /** When the photos now in the trash were taken, to put them back where they were. */
  private readonly takenAt = new Map<string, number>();

  /** The user empties Google Photos' trash: what it held is deleted for good. */
  emptyTrash(): void {
    this.trash.clear();
  }

  run = async (account: string, op: PageOp, params: Record<string, unknown>): Promise<OpResult> => {
    this.calls.push({ op, params });
    if (op === 'listTrashPage') {
      if (this.unreadable) return { ok: false, error: { kind: 'TRANSIENT', message: 'network' } };
      const all = [...this.trash].sort();
      const start = typeof params['pageToken'] === 'string' ? Number(params['pageToken']) : 0;
      const next = start + 2 < all.length ? String(start + 2) : null;
      return { ok: true, data: { dedupKeys: all.slice(start, start + 2), nextPageToken: next, accountFingerprint: account } };
    }
    if (op === 'listLibraryPage') return this.libraryPage(account, params);
    if (op !== 'moveToTrash' && op !== 'restoreFromTrash') throw new Error(`FakeGoogle does not answer ${op}`);
    const keys = params['dedupKeys'] as string[];
    const failure = this.fail;
    this.fail = null;
    if (!failure || failure.workDone) for (const k of keys) (op === 'moveToTrash' ? this.toTrash(k) : this.fromTrash(k));
    return failure ? { ok: false, error: failure.error } : { ok: true, data: { sent: keys.length } };
  };

  private toTrash(key: string): void {
    if (this.trash.has(key)) return;
    this.takenAt.set(key, this.library.get(key) ?? fakeTakenAtOf(key));
    this.library.delete(key);
    this.trash.add(key);
  }

  /** Back to the library, if it is in the trash; a photo deleted for good stays gone, as Google's does. */
  private fromTrash(key: string): void {
    if (!this.trash.delete(key)) return;
    this.library.set(key, this.takenAt.get(key) ?? fakeTakenAtOf(key));
  }

  /** Newest first from `takenAtOrBeforeMs` (inclusive), or on from a page token. */
  private libraryPage(account: string, params: Record<string, unknown>): OpResult {
    if (this.libraryFails) return { ok: false, error: this.libraryFails };
    const token = typeof params['pageToken'] === 'string' ? params['pageToken'].split(':').map(Number) : null;
    const from = token ? token[0]! : params['takenAtOrBeforeMs'] as number;
    const start = token ? token[1]! : 0;
    const all = [...this.library].filter(([, at]) => at <= from).sort(([ka, a], [kb, b]) => b - a || ka.localeCompare(kb));
    const page = all.slice(start, start + this.libraryPageSize);
    const next = start + this.libraryPageSize < all.length ? `${from}:${start + this.libraryPageSize}` : null;
    return {
      ok: true,
      data: { items: page.map(([dedupKey, takenAtMs]) => ({ dedupKey, takenAtMs })), nextPageToken: next, lastItemTakenAtMs: page.at(-1)?.[1] ?? null, accountFingerprint: account },
    };
  }

  /** The trash and restore requests, oldest first: "moveToTrash: dedup-1,dedup-2". */
  changes(): string[] {
    return this.calls.filter((c) => c.op === 'moveToTrash' || c.op === 'restoreFromTrash').map((c) => `${c.op}: ${(c.params['dedupKeys'] as string[]).join(',')}`);
  }

  /** How many library pages were read. */
  libraryReads(): number {
    return this.calls.filter((c) => c.op === 'listLibraryPage').length;
  }
}

/**
 * Photo Cleaner's website, for the pause switch (duplicates/trashPause.ts): serves [status] as site/status.json,
 * 'unreachable' as a failed request, or a string as the file's text (to test a broken file). Keeps what was asked.
 */
export class FakeWebsite {
  status: unknown = { pauseTrashing: false, message: '' };
  requests: { url: string; init: RequestInit }[] = [];

  fetch = async (url: string, init: RequestInit): Promise<Response> => {
    this.requests.push({ url, init });
    if (this.status === 'unreachable') throw new TypeError('Failed to fetch');
    if (this.status === 'not found') return new Response('Not found', { status: 404 });
    return new Response(typeof this.status === 'string' ? this.status : JSON.stringify(this.status), { status: 200 });
  };

  /** A switch that reads this website, at [now], for [version]. */
  pause(now: () => number = () => NOW, version = '0.6.16.1'): TrashPause {
    return new TrashPause({ fetch: this.fetch, now, version, channel: null });
  }
}