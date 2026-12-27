// The browser library scan, scenario by scenario: the same cases as the desktop app's
// ScanInventoryUseCaseTest, against the real IndexedDB store (in memory) and the shared
// Kotlin protection rules.

import { NO_SITE_ACCESS, NO_SITE_ACCESS_WAITING_TEXT } from '../../src/app/shared/siteAccess';
import { ALL_PROTECTED } from '../../src/app/shared/preferences';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as usage from '../../src/app/shared/usageClient';
import { latestReport, reportKey, reportView } from '../../src/app/scan/report';
import { endJob, startScanJob } from '../../src/app/shared/job';
import { OpPhotosSource, SourceError } from '../../src/app/scan/source';
import { INCOMPATIBLE_TEXT, refusedText } from '../../src/app/shared/googleProblems';
import { ScanStats } from '../../src/app/shared/runStats';
import { DEFAULT_POLICY, runScan } from '../../src/app/scan/session';
import type { InventoryItem } from '../../src/app/scan/model';
import { classifyLatest, eligibilityOf, eligibleIndexes, fakeAlbum, fakeDedupKey, fakeItem, FakePhotos, newStore, NOW, scan, standardAccount, TEST_POLICY, mk, dk } from './fakes';

const photos = (c: Awaited<ReturnType<typeof classifyLatest>>) => c.report.counts.find((t) => t.mediaType === 'PHOTO')!;

describe('time zones in the scan', () => {
  it('keeps each photo time zone; photos saved before it was read have none (unknown)', async () => {
    const store = newStore();
    const run = await store.createRun('account-a', NOW);
    const { takenOffsetMs: _, ...older } = fakeItem(1);
    await store.savePage(run.id, { phase: 'LIBRARY', entries: [{ ...fakeItem(0), takenOffsetMs: -28_800_000 }, older as unknown as InventoryItem] }, null);
    const items = (await store.snapshot(run.id)).items;
    expect(Object.fromEntries(items.map((i) => [i.mediaKey, i.takenOffsetMs]))).toEqual({ 'lib-0': -28_800_000, 'lib-1': null });
  });

  it('keeps whether each photo came with a location; photos saved before it was read are unknown', async () => {
    const store = newStore();
    const run = await store.createRun('account-a', NOW);
    const { locationField: _, ...older } = fakeItem(1);
    await store.savePage(run.id, { phase: 'LIBRARY', entries: [{ ...fakeItem(0), locationField: 'COORDINATES' }, older as unknown as InventoryItem] }, null);
    const items = (await store.snapshot(run.id)).items;
    expect(Object.fromEntries(items.map((i) => [i.mediaKey, i.locationField]))).toEqual({ 'lib-0': 'COORDINATES', 'lib-1': null });
  });
});

describe('the scan’s patience with the network', () => {
  it('waits about half an hour for the network before pausing: a laptop opened after sleeping is offline for a while', () => {
    const p = DEFAULT_POLICY;
    const waits = Array.from({ length: p.maxTransientRetries }, (_, i) => Math.min(p.transientBaseDelayMs * 2 ** i, p.transientMaxDelayMs));
    const total = waits.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(30 * 60_000);
    expect(total).toBeLessThan(35 * 60_000);
    expect(Math.max(...waits)).toBe(60_000);
  });
});

describe("Google's own screenshots in the scan", () => {
  const shots = (...indexes: number[]) => indexes.map((i) => ({ mediaKey: mk(`lib-${i}`), dedupKey: fakeDedupKey(i) }));

  it('reads Google’s screenshot album page by page, after the archive, found by its kind', async () => {
    const store = newStore();
    const source = standardAccount();
    source.googleScreenshots = shots(0, 6, 7);
    const { outcome, progress } = await scan(source, store);
    expect(outcome).toEqual({ kind: 'completed' });
    expect(source.calls.filter((c) => c === 'documents' || c.startsWith('document:'))).toEqual(['documents', 'document:doc-screenshots', 'document:doc-screenshots']);
    expect(source.calls.indexOf('documents')).toBeGreaterThan(source.calls.lastIndexOf('archive'));
    expect(source.calls.indexOf('documents')).toBeLessThan(source.calls.indexOf('albums'));
    expect(progress.at(-1)).toMatchObject({ googleScreenshotEntries: 3 });
    const snapshot = await store.snapshot((await store.latestRun('account-a'))!.id);
    expect(snapshot.googleScreenshotMediaKeys.sort()).toEqual(['lib-0', 'lib-6', 'lib-7']);
    expect(snapshot.cursors.find((c) => c.phase === 'SCREENSHOTS')).toMatchObject({ completed: true });
  });

  it('a library without Google’s screenshot album has none, and the scan completes', async () => {
    const store = newStore();
    const source = standardAccount();
    source.screenshotAlbumKey = null;
    expect((await scan(source, store)).outcome).toEqual({ kind: 'completed' });
    const snapshot = await store.snapshot((await store.latestRun('account-a'))!.id);
    expect(snapshot.googleScreenshotMediaKeys).toEqual([]);
    expect(snapshot.cursors.find((c) => c.phase === 'SCREENSHOTS')).toMatchObject({ completed: true, entriesSeen: 0 });
    expect(source.calls.some((c) => c.startsWith('document:'))).toBe(false);
  });

  it('changes nothing about what is protected', async () => {
    const withShots = standardAccount();
    withShots.googleScreenshots = shots(0, 3, 6);
    const [a, b] = [newStore(), newStore()];
    await scan(withShots, a);
    await scan(standardAccount(), b);
    expect(eligibleIndexes(await classifyLatest(a))).toEqual(eligibleIndexes(await classifyLatest(b)));
  });

  it('a paused scan resumes the album where it stopped, looking it up again', async () => {
    const store = newStore();
    const source = standardAccount();
    source.googleScreenshots = shots(0, 6, 7, 8, 9);
    // Pause once the album's first page is saved.
    let pause = true;
    const first = await scan(source, store, { shouldStop: async () => pause && source.calls.filter((c) => c.startsWith('document:')).length === 1 });
    expect(first.outcome).toEqual({ kind: 'stopped' });
    pause = false;
    source.calls.length = 0;
    expect((await scan(source, store)).outcome).toEqual({ kind: 'completed' });
    expect(source.calls.filter((c) => c === 'documents' || c.startsWith('document:'))).toEqual(['documents', 'document:doc-screenshots', 'document:doc-screenshots']);
    const snapshot = await store.snapshot((await store.latestRun('account-a'))!.id);
    expect(snapshot.googleScreenshotMediaKeys.sort()).toEqual(['lib-0', 'lib-6', 'lib-7', 'lib-8', 'lib-9']);
  });

  // Until 2026-12-21 a changed answer here stopped the scan for good, as Google's other listings do: two users' scans
  // never got past it. The album only adds photos to the Screenshots tag, so the scan logs the problem and goes on.
  describe('when Google answers in a way Photo Cleaner can’t use, the scan logs it and goes on without them', () => {
    const watchUsage = () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const sent: { name: string; params: Record<string, unknown> }[] = [];
      vi.spyOn(usage, 'emitUsage').mockImplementation((event) => void sent.push(event as (typeof sent)[number]));
      return sent;
    };
    afterEach(() => { vi.restoreAllMocks(); });

    it.each([
      ['the Documents albums don’t fit', (op: string) => (op === 'documents' ? new SourceError('PROTOCOL', 'Documents album has 13 fields, expected 14') : null), 'changed'],
      ['a page of the album doesn’t fit', (op: string, i: number) => (op === 'document:doc-screenshots' && i > 0 ? new SourceError('PROTOCOL', 'Parser item count differs from raw item count') : null), 'changed'],
      ['the album keeps answering with an error code', (op: string) => (op === 'document:doc-screenshots' ? new SourceError('RPC_ERROR', 'RPC EzkLib returned error code 3', null, 3) : null), 'error_code'],
      ['the request no longer fits', (op: string) => (op === 'documents' ? new SourceError('BAD_REQUEST', 'HTTP 400', 400) : null), 'refused'],
    ])('%s', async (_, failure, problemKind) => {
      const sent = watchUsage();
      const store = newStore();
      const source = standardAccount();
      source.googleScreenshots = shots(0, 6, 7);
      // The album's second page fails ([a page]); the others fail at once.
      let albumPages = 0;
      source.failure = (op) => failure(op, op === 'document:doc-screenshots' ? albumPages++ : 0);
      const { outcome, progress } = await scan(source, store);

      expect(outcome).toEqual({ kind: 'completed' });
      // The albums after it were read.
      expect(source.calls).toContain('albums');
      const snapshot = await store.snapshot((await store.latestRun('account-a'))!.id);
      expect(snapshot.albums.length).toBeGreaterThan(0);
      // All of Google's screenshots or none: a first page read before the failure is dropped, and no cursor says they were read.
      expect(snapshot.googleScreenshotMediaKeys).toEqual([]);
      expect(snapshot.cursors.find((c) => c.phase === 'SCREENSHOTS')).toBeUndefined();
      expect(progress.at(-1)).toMatchObject({ googleProblem: null, notice: null, googleScreenshotEntries: 0 });
      // Logged for us, not reported as a failed scan.
      expect(sent).toContainEqual({ name: 'google_problem', params: expect.objectContaining({ stage: 'scan_screenshots', problem_kind: problemKind }) });
      expect(sent.filter((e) => e.name === 'feature_failed')).toEqual([]);
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('scan: Google’s screenshots'), expect.anything());
    });

    it('changes nothing about what is protected', async () => {
      watchUsage();
      const failing = standardAccount();
      failing.googleScreenshots = shots(0, 3, 6);
      failing.failure = (op) => (op === 'documents' ? new SourceError('PROTOCOL', 'Documents album has 13 fields, expected 14') : null);
      const [a, b] = [newStore(), newStore()];
      await scan(failing, a);
      await scan(standardAccount(), b);
      expect(eligibleIndexes(await classifyLatest(a))).toEqual(eligibleIndexes(await classifyLatest(b)));
    });

    it('the next scan reads them again', async () => {
      watchUsage();
      const store = newStore();
      const source = standardAccount();
      source.googleScreenshots = shots(0, 6);
      source.failure = (op) => (op === 'documents' ? new SourceError('PROTOCOL', 'Documents album has 13 fields, expected 14') : null);
      await scan(source, store);
      source.failure = () => null;
      expect((await scan(source, store, { fullRead: true })).outcome).toEqual({ kind: 'completed' });
      const snapshot = await store.snapshot((await store.latestRun('account-a'))!.id);
      expect(snapshot.googleScreenshotMediaKeys.sort()).toEqual(['lib-0', 'lib-6']);
    });

    it('a sign-out there still pauses the scan, as everywhere', async () => {
      const store = newStore();
      const source = standardAccount();
      source.failure = (op) => (op === 'documents' ? new SourceError('TRANSIENT', 'offline') : null);
      expect((await scan(source, store)).outcome).toMatchObject({ kind: 'paused' });
      expect(source.calls).not.toContain('albums');
    });
  });

  it('an answer that doesn’t fit in Google’s other listings still stops the scan', async () => {
    const store = newStore();
    const source = standardAccount();
    source.failure = (op) => (op === 'albums' ? new SourceError('PROTOCOL', 'Album row 3 has no key') : null);
    const { outcome, progress } = await scan(source, store);
    expect(outcome).toEqual({ kind: 'failed', reason: INCOMPATIBLE_TEXT, why: 'google_changed' });
    expect(progress.at(-1)!.googleProblem).toMatchObject({ where: 'scan: album list', kind: 'PROTOCOL' });
  });

  it('an older completed run has no screenshots and no cursor for them; a new run drops it with what it read', async () => {
    const store = newStore();
    const old = await store.createRun('account-a', NOW);
    await store.savePage(old.id, { phase: 'SCREENSHOTS', entries: shots(1) }, null);
    await store.updateRunStatus(old.id, 'COMPLETED', null, NOW);
    const source = standardAccount();
    source.googleScreenshots = shots(2);
    await scan(source, store);
    const latest = (await store.latestRun('account-a'))!;
    expect(latest.id).not.toBe(old.id);
    expect((await store.snapshot(latest.id)).googleScreenshotMediaKeys).toEqual(['lib-2']);
    await expect(store.snapshot(old.id)).rejects.toThrow('does not exist');
  });
});

describe('library scan', () => {
  it('enumerates every page and classifies by favourites and albums', async () => {
    const store = newStore();
    const { outcome, progress } = await scan(standardAccount(), store);
    expect(outcome).toEqual({ kind: 'completed' });
    const last = progress.at(-1)!;
    expect(last).toMatchObject({ libraryEntries: 10, albumsListed: 2, albumsRead: 2, albumsFailed: 0, phase: null });
    const result = await classifyLatest(store);
    expect(result.report.coverage.isComplete).toBe(true);
    expect(eligibleIndexes(result)).toEqual([0, 6, 7, 8, 9]);
    // Item 4 is in two albums and item 2 is a favourite in an album; each counts once.
    expect(photos(result)).toMatchObject({ total: 10, protectedTotal: 5, protectedByFavouriteAndAlbum: 1, eligible: 5, unknown: 0 });
  });

  it('continues after an empty album-list page that has another page token', async () => {
    const store = newStore();
    const source = standardAccount();
    source.albumsPage = async (token) => {
      source.calls.push('albums');
      if (token === null) return { entries: [source.albums[0]!.album], nextPageToken: 'empty-page', accountFingerprint: source.accountFingerprint };
      if (token === 'empty-page') return { entries: [], nextPageToken: 'last-page', accountFingerprint: source.accountFingerprint };
      return { entries: [source.albums[1]!.album], nextPageToken: null, accountFingerprint: source.accountFingerprint };
    };

    const { outcome, progress } = await scan(source, store);
    expect(outcome).toEqual({ kind: 'completed' });
    expect(progress.at(-1)).toMatchObject({ albumsListed: 2, albumsRead: 2, albumsFailed: 0 });
    expect(eligibleIndexes(await classifyLatest(store))).toEqual([0, 6, 7, 8, 9]);
  });

  it('fails safely when a listing repeats a page token instead of looping forever', async () => {
    const store = newStore();
    const source = standardAccount();
    source.albumsPage = async (token) => {
      source.calls.push('albums');
      return {
        entries: token === null ? source.albums.map((a) => a.album) : [],
        nextPageToken: 'repeated-page',
        accountFingerprint: source.accountFingerprint,
      };
    };
    let stopChecks = 0;

    const { outcome, progress } = await scan(source, store, { shouldStop: async () => ++stopChecks > 25 });
    expect(outcome).toEqual({ kind: 'failed', reason: INCOMPATIBLE_TEXT, why: 'google_changed' });
    expect(progress.at(-1)!.googleProblem).toMatchObject({
      where: 'scan: album list',
      kind: 'PROTOCOL',
      message: 'album list repeated a page token',
    });
  });

  it('album entries protect through the dedup key, not the album-scoped media key', async () => {
    const store = newStore();
    await scan(standardAccount(), store);
    expect(eligibilityOf(await classifyLatest(store), 3)).toMatchObject({ eligibility: 'PROTECTED', protectionReasons: ['IN_ALBUM'] });
  });

  it('missing proof makes items unknown, never eligible', async () => {
    const store = newStore();
    const source = new FakePhotos(
      [
        fakeItem(0),
        fakeItem(1, { isFavourite: null }),
        fakeItem(2, { isArchived: null }),
        fakeItem(3, { mediaType: null }),
        fakeItem(4, { isFavourite: null }),
        fakeItem(5, { isArchived: true }),
      ],
      [],
      { favourites: [fakeItem(4, { isFavourite: null })] },
    );
    await scan(source, store);
    const result = await classifyLatest(store);
    expect(eligibleIndexes(result)).toEqual([0]);
    expect(eligibilityOf(result, 1).unknownReasons).toEqual(['FAVOURITE_FLAG_MISSING']);
    expect(eligibilityOf(result, 2).unknownReasons).toEqual(['ARCHIVE_FLAG_MISSING']);
    expect(eligibilityOf(result, 3).unknownReasons).toEqual(['MEDIA_TYPE_UNKNOWN']);
    expect(eligibilityOf(result, 4).eligibility).toBe('PROTECTED'); // the favourites listing protects without the flag
    expect(eligibilityOf(result, 5).eligibility).toBe('PROTECTED'); // archived photos are protected
  });

  it('an item whose dedup key has an unusual form is read but never eligible; an album still protects it', async () => {
    const store = newStore();
    const source = new FakePhotos(
      [fakeItem(0), { ...fakeItem(1), dedupKey: dk('abcdefgh:ijklmnopq') }, { ...fakeItem(2), dedupKey: dk('abcdefgh+ijklmnop2') }],
      [{ ...fakeAlbum('A', [], { reportedCount: 1 }), members: [{ mediaKey: mk('A-entry-2'), dedupKey: dk('abcdefgh+ijklmnop2') }] }],
    );
    expect((await scan(source, store)).outcome).toEqual({ kind: 'completed' });
    const result = await classifyLatest(store);
    expect(result.report.coverage.isComplete).toBe(true);
    expect(eligibleIndexes(result)).toEqual([0]);
    expect(eligibilityOf(result, 1)).toMatchObject({ eligibility: 'UNKNOWN', unknownReasons: ['DEDUP_KEY_UNUSUAL'] });
    expect(eligibilityOf(result, 2)).toMatchObject({ eligibility: 'PROTECTED', protectionReasons: ['IN_ALBUM'] });
    const view = reportView(result, ALL_PROTECTED);
    expect(view.warningText).toBeNull();
    expect(view.diagnosticLines).toContain('Photos: 1 unknown for unusual Google ID');
  });

  it('an album entry with an unusual dedup key that no library item has blocks trashing, saying so', async () => {
    const store = newStore();
    const source = new FakePhotos(
      [fakeItem(0)],
      [{ ...fakeAlbum('A', [], { reportedCount: 1 }), members: [{ mediaKey: mk('A-entry-9'), dedupKey: dk('abcdefgh:ijklmnopq') }] }],
    );
    await scan(source, store);
    const result = await classifyLatest(store);
    expect(eligibleIndexes(result)).toEqual([]);
    const view = reportView(result, ALL_PROTECTED);
    expect(view.warningText).toBe("No photo can be trashed: 1 album has a photo Photo Cleaner can't match to your library");
    expect(view.diagnosticLines.slice(0, 2)).toEqual([
      "Blocking trashing: 1 album has a photo Photo Cleaner can't match to your library",
      'Album issue 1 (blocks): unusual Google ID · shared unknown · kind 1 · Google reports 1, 1 read · not read a second time',
    ]);
  });

  it('photos saved from someone else are judged like the user’s own: protected in an album, else eligible', async () => {
    const store = newStore();
    const source = new FakePhotos(
      [fakeItem(0, { isOwned: false }), fakeItem(1, { isOwned: null }), fakeItem(2, { isOwned: false })],
      [fakeAlbum('Shared trip', [2])],
    );
    await scan(source, store);
    const result = await classifyLatest(store);
    expect(eligibleIndexes(result)).toEqual([0, 1]);
    expect(eligibilityOf(result, 2)).toMatchObject({ eligibility: 'PROTECTED', protectionReasons: ['IN_ALBUM'] });
  });

  it('the archive listing protects items whose archived flag is false', async () => {
    const store = newStore();
    const library = Array.from({ length: 10 }, (_, i) => fakeItem(i, { isFavourite: i === 1 || i === 2 }));
    const source = new FakePhotos(library, [fakeAlbum('A', [2, 3, 4]), fakeAlbum('B', [4, 5])], { archive: [library[7]!, library[8]!] });
    await scan(source, store);
    const result = await classifyLatest(store);
    expect(eligibleIndexes(result)).toEqual([0, 6, 9]);
    expect(eligibilityOf(result, 7).protectionReasons).toEqual(['ARCHIVED']);
    expect(result.report.coverage.archive).toMatchObject({ listed: 2, flagged: 0, listedButNotFlagged: 2 });
    expect(photos(result).protectedByArchive).toBe(2);
  });

  it('progress reports how far back in time the library has been read', async () => {
    const source = standardAccount();
    const { progress } = await scan(source, newStore());
    const libraryPages = progress.filter((p) => p.phase === 'LIBRARY' && p.libraryEntries > 0);
    expect(libraryPages[0]!.libraryReachedMs).toBe(source.library[2]!.takenAtMs);
    expect(libraryPages.at(-1)!.libraryReachedMs).toBe(source.library.at(-1)!.takenAtMs);
  });

  it('an inaccessible shared album makes every unprotected item unknown', async () => {
    const store = newStore();
    const source = standardAccount();
    source.inaccessibleAlbums.add('B');
    const { outcome, progress } = await scan(source, store);
    expect(outcome.kind).toBe('completed');
    expect(progress.at(-1)!.albumsFailed).toBe(1);
    const result = await classifyLatest(store);
    expect(result.report.coverage.isComplete).toBe(false);
    expect(result.report.coverage.albumIssues.map((i) => i.kind)).toEqual(['FAILED']);
    expect(eligibleIndexes(result)).toEqual([]);
    expect(eligibilityOf(result, 1).eligibility).toBe('PROTECTED'); // positive evidence still protects
    expect(eligibilityOf(result, 5).eligibility).toBe('UNKNOWN'); // only in the unreadable album
    expect(eligibilityOf(result, 0).unknownReasons).toContain('INVENTORY_INCOMPLETE');
  });

  it('a permission-denied album with a healthy session is recorded as failed', async () => {
    const store = newStore();
    const source = standardAccount();
    source.failure = (op) => (op === 'album:B' ? new SourceError('SESSION', 'denied', 403) : null);
    const { outcome, progress } = await scan(source, store);
    expect(outcome.kind).toBe('completed');
    expect(progress.at(-1)!.albumsFailed).toBe(1);
    expect(eligibleIndexes(await classifyLatest(store))).toEqual([]);
  });

  describe("an album whose entries don't add up to Google's count", () => {
    const shortAlbum = () => new FakePhotos(Array.from({ length: 10 }, (_, i) => fakeItem(i)), [fakeAlbum('A', [2, 3], { reportedCount: 5 })]);
    const albumReads = (source: FakePhotos) => source.calls.filter((c) => c === 'album:A').length;

    it('is read a second time; the same entries both times is a note, not a block', async () => {
      const store = newStore();
      const source = shortAlbum();
      expect((await scan(source, store)).outcome.kind).toBe('completed');
      expect(albumReads(source)).toBe(2);
      const result = await classifyLatest(store);
      expect(result.report.coverage.isComplete).toBe(true);
      expect(result.report.coverage.albumIssues).toEqual([]);
      expect(result.report.coverage.albumWarnings.map((i) => i.kind)).toEqual(['COUNT_MISMATCH_READ_TWICE']);
      expect(eligibleIndexes(result)).toEqual([0, 1, 4, 5, 6, 7, 8, 9]);
      expect(eligibilityOf(result, 2).eligibility).toBe('PROTECTED'); // what the album lists stays protected
      const view = reportView(result, ALL_PROTECTED);
      expect(view.warningText).toBeNull();
      expect(view.issueLines).toEqual([]);
      expect(view.noteLines).toEqual(['Album “Album A” count mismatch, not blocking: Google reports 5 entries; 2 read, the same ones on a second read']);
    });

    it('fails safely when the second read repeats a page token instead of looping forever', async () => {
      const store = newStore();
      const source = shortAlbum();
      let reads = 0;
      source.albumItemsPage = async (albumKey, _authKey, token) => {
        source.calls.push(`album:${albumKey}`);
        reads++;
        return {
          entries: token === null ? source.albums[0]!.members : [],
          nextPageToken: reads === 1 ? null : 'repeated-reread-page',
          accountFingerprint: source.accountFingerprint,
        };
      };
      let stopChecks = 0;

      const { outcome, progress } = await scan(source, store, { shouldStop: async () => ++stopChecks > 30 });

      expect(outcome).toEqual({ kind: 'failed', reason: INCOMPATIBLE_TEXT, why: 'google_changed' });
      expect(albumReads(source)).toBe(3);
      expect(progress.at(-1)!.googleProblem).toMatchObject({
        where: 'scan: album contents',
        kind: 'PROTOCOL',
        message: 'album contents repeated a page token',
      });
    });

    it('blocks every unprotected photo when the second read finds different entries', async () => {
      const store = newStore();
      const source = shortAlbum();
      let reads = 0;
      source.failure = (op) => {
        if (op === 'album:A' && ++reads === 2) source.albums[0]!.members.push({ mediaKey: mk('A-entry-4'), dedupKey: fakeDedupKey(4) });
        return null;
      };
      expect((await scan(source, store)).outcome.kind).toBe('completed');
      const result = await classifyLatest(store);
      expect(result.report.coverage.isComplete).toBe(false);
      expect(result.report.coverage.albumIssues.map((i) => [i.kind, i.detail])).toEqual([
        ['COUNT_MISMATCH', 'Google reports 5 entries; 2 read, and a second read found different ones'],
      ]);
      expect(eligibleIndexes(result)).toEqual([]);
      expect(eligibilityOf(result, 4).unknownReasons).toContain('INVENTORY_INCOMPLETE');
    });

    it('blocks every unprotected photo when the same keys come back for different photos', async () => {
      const store = newStore();
      const source = shortAlbum();
      let reads = 0;
      source.failure = (op) => {
        if (op === 'album:A' && ++reads === 2) source.albums[0]!.members[1] = { mediaKey: mk('A-entry-3'), dedupKey: fakeDedupKey(9) };
        return null;
      };
      await scan(source, store);
      expect(eligibleIndexes(await classifyLatest(store))).toEqual([]);
    });

    it('blocks every unprotected photo when Google refuses the second read', async () => {
      const store = newStore();
      const source = shortAlbum();
      let reads = 0;
      source.failure = (op) => (op === 'album:A' && ++reads > 1 ? new SourceError('RPC_ERROR', 'refused', null, 5) : null);
      expect((await scan(source, store)).outcome.kind).toBe('completed');
      const result = await classifyLatest(store);
      expect(result.report.coverage.albumIssues.map((i) => [i.kind, i.detail])).toEqual([['COUNT_MISMATCH', 'Google reports 5 entries; 2 read']]);
      expect(eligibleIndexes(result)).toEqual([]);
    });

    it('a scan paused during the second read reads the album again on resume', async () => {
      const store = newStore();
      const source = shortAlbum();
      let reads = 0;
      source.failure = (op) => (op === 'album:A' && ++reads === 2 ? new SourceError('NO_PHOTOS_TAB', 'no tab') : null);
      expect((await scan(source, store)).outcome.kind).toBe('paused');
      expect(eligibleIndexes(await classifyLatest(store))).toEqual([]);

      source.failure = () => null;
      source.calls.length = 0;
      expect((await scan(source, store)).outcome.kind).toBe('completed');
      expect(albumReads(source)).toBe(1); // only the second read; the first one was saved
      expect(eligibleIndexes(await classifyLatest(store))).toEqual([0, 1, 4, 5, 6, 7, 8, 9]);
    });

    it('an album that matches its count is read once', async () => {
      const source = new FakePhotos(Array.from({ length: 10 }, (_, i) => fakeItem(i)), [fakeAlbum('A', [2, 3])]);
      await scan(source, newStore());
      expect(albumReads(source)).toBe(1);
    });

    it('an album read again from the start forgets its earlier second read', async () => {
      const store = newStore();
      await scan(shortAlbum(), store);
      const run = (await store.latestRun('account-a'))!;
      await store.resetPhase(run.id, 'ALBUM_MEMBERS', 'A');
      expect((await store.albums(run.id))[0]!.reread).toBeNull();
    });
  });

  it('transient failures are retried and the result is unchanged', async () => {
    const store = newStore();
    const source = standardAccount();
    source.failure = (_, call) => ([2, 3, 7].includes(call) ? new SourceError('TRANSIENT', 'network') : null);
    expect((await scan(source, store)).outcome.kind).toBe('completed');
    expect(eligibleIndexes(await classifyLatest(store))).toEqual([0, 6, 7, 8, 9]);
  });

  it('persistent rate limiting pauses, and resuming completes without duplicates', async () => {
    const store = newStore();
    const source = standardAccount();
    source.failure = (op, call) => (op === 'favourites' && call < 12 ? new SourceError('RATE_LIMIT', '429', 429) : null);
    const paused = await scan(source, store);
    expect(paused.outcome).toEqual({ kind: 'paused', reason: 'Google is limiting requests. Resume the scan later.', untilPhotosOpen: false, why: 'rate_limit' });
    expect((await store.latestRun('account-a'))!.status).toBe('PAUSED');
    expect(eligibleIndexes(await classifyLatest(store))).toEqual([]); // a paused scan proves nothing

    source.failure = () => null;
    const resumed = await scan(source, store);
    expect(resumed.outcome.kind).toBe('completed');
    expect(resumed.progress.at(-1)!.libraryEntries).toBe(10);
    const run = (await store.latestRun('account-a'))!;
    expect((await store.cursor(run.id, 'LIBRARY'))!.duplicateEntries).toBe(0);
    expect(eligibleIndexes(await classifyLatest(store))).toEqual([0, 6, 7, 8, 9]);
  });

  it('a closed Photos tab pauses until Google Photos is open again', async () => {
    const store = newStore();
    const source = standardAccount();
    source.failure = (op, call) => (op === 'library' && call === 3 ? new SourceError('NO_PHOTOS_TAB', 'no tab') : null);
    const paused = await scan(source, store);
    expect(paused.outcome).toEqual({
      kind: 'paused', reason: 'Google Photos was closed. Open photos.google.com, signed in to this account; the scan continues by itself.', untilPhotosOpen: true, why: 'photos_closed',
    });
  });

  it('access to photos.google.com taken away pauses until it is allowed again, saying so', async () => {
    const store = newStore();
    const source = standardAccount();
    source.failure = (op, call) => (op === 'library' && call === 3 ? new SourceError(NO_SITE_ACCESS.kind, NO_SITE_ACCESS.message) : null);
    const paused = await scan(source, store);
    expect(paused.outcome).toEqual({ kind: 'paused', reason: NO_SITE_ACCESS_WAITING_TEXT, untilPhotosOpen: true, why: 'no_site_access' });
  });

  it('after a lost session a new scan resumes from the saved page', async () => {
    const store = newStore();
    const source = standardAccount();
    source.failure = (op, call) => (op === 'library' && call === 3 ? new SourceError('SESSION', 'signed out', 401) : null);
    const paused = await scan(source, store);
    // It waits for Google Photos: signed in again, the scan carries on by itself.
    expect(paused.outcome).toEqual({ kind: 'paused', reason: 'Google Photos is signed out. Sign in again at photos.google.com; the scan continues by itself.', untilPhotosOpen: true, why: 'signed_out' });
    expect(paused.progress.at(-1)!.libraryEntries).toBe(6);

    source.failure = () => null;
    source.calls.length = 0;
    const resumed = await scan(source, store);
    expect(resumed.outcome.kind).toBe('completed');
    expect(source.calls.filter((c) => c === 'library')).toHaveLength(2); // only the two remaining pages
    expect(resumed.progress.at(-1)!.libraryEntries).toBe(10);
    expect(eligibleIndexes(await classifyLatest(store))).toEqual([0, 6, 7, 8, 9]);
  });

  it("the user's pause stops the run, and it resumes later", async () => {
    const store = newStore();
    const source = standardAccount();
    let progressSeen = 0;
    const stopped = await scan(source, store, { shouldStop: async () => ++progressSeen > 4 });
    expect(stopped.outcome).toEqual({ kind: 'stopped' });
    expect((await store.latestRun('account-a'))!.status).toBe('PAUSED');
    expect((await scan(source, store)).outcome.kind).toBe('completed');
    expect(eligibleIndexes(await classifyLatest(store))).toEqual([0, 6, 7, 8, 9]);
  });

  it('an expired saved page token restarts that phase from the beginning', async () => {
    const store = newStore();
    const source = standardAccount();
    source.failure = (op, call) => (op === 'library' && call === 3 ? new SourceError('SESSION', 'signed out', 401) : null);
    await scan(source, store);
    source.failure = () => null;
    source.expireTokens();
    const resumed = await scan(source, store);
    expect(resumed.outcome.kind).toBe('completed');
    expect(resumed.progress.at(-1)!.libraryEntries).toBe(10);
    const run = (await store.latestRun('account-a'))!;
    expect((await store.cursor(run.id, 'LIBRARY'))!.duplicateEntries).toBe(0);
    expect(eligibleIndexes(await classifyLatest(store))).toEqual([0, 6, 7, 8, 9]);
  });

  it('switching Google account mid-scan pauses and refuses to mix accounts', async () => {
    const store = newStore();
    const source = standardAccount();
    source.failure = (op, call) => {
      if (op === 'library' && call === 3) source.accountFingerprint = 'account-b';
      return null;
    };
    const paused = await scan(source, store);
    expect(paused.outcome.kind).toBe('paused');
    expect(paused.progress.at(-1)!.libraryEntries).toBe(6); // the other account's page is not saved

    source.failure = () => null;
    const refused = await scan(source, store);
    expect(refused.outcome.kind).toBe('not-started');
    expect((refused.outcome as { reason: string }).reason).toContain('different account');

    source.accountFingerprint = 'account-a';
    expect((await scan(source, store)).outcome.kind).toBe('completed');
  });

  it('keeps each account separate: one account never sees the other one\'s scan', async () => {
    const store = newStore();
    await scan(standardAccount(), store);
    const other = standardAccount();
    other.accountFingerprint = 'account-b';
    other.library = other.library.slice(0, 4);
    await scan(other, store, { account: 'account-b' });
    expect(photos(await classifyLatest(store, NOW, 'account-a')).total).toBe(10);
    expect(photos(await classifyLatest(store, NOW, 'account-b')).total).toBe(4);
  });

  it('an unreadable response fails the scan and nothing becomes eligible', async () => {
    const store = newStore();
    const source = standardAccount();
    source.failure = (op) => (op === 'albums' ? new SourceError('PROTOCOL', 'shape changed') : null);
    const { outcome, progress } = await scan(source, store);
    expect(outcome).toEqual({ kind: 'failed', reason: INCOMPATIBLE_TEXT, why: 'google_changed' });
    expect((await store.latestRun('account-a'))!.status).toBe('FAILED');
    expect(eligibleIndexes(await classifyLatest(store))).toEqual([]);
    // Saved with the job, for a support request.
    expect(progress.at(-1)!.googleProblem).toEqual({ where: 'scan: album list', kind: 'PROTOCOL', message: 'shape changed', rpcCode: null, httpStatus: null });
  });

  it('an error code Google keeps returning pauses the scan, saying nothing was changed', async () => {
    const store = newStore();
    const source = standardAccount();
    source.failure = (op) => (op === 'library' ? new SourceError('RPC_ERROR', 'RPC lcxiM returned error code 3', null, 3) : null);
    const { outcome, progress } = await scan(source, store);
    expect(outcome).toEqual({ kind: 'paused', reason: refusedText('library', 3), untilPhotosOpen: false, why: 'google_error' });
    expect(progress.at(-1)!.googleProblem).toMatchObject({ where: 'scan: library', kind: 'RPC_ERROR', rpcCode: 3 });
    expect(refusedText('library', 3)).toBe('Google Photos keeps refusing to send your library (code 3). Nothing in your library was changed. Try again later; if it keeps happening, check for a Photo Cleaner update.');
    expect(eligibleIndexes(await classifyLatest(store))).toEqual([]);
  });

  it('an old inventory no longer proves anything is unprotected', async () => {
    const store = newStore();
    await scan(standardAccount(), store);
    const dayLater = await classifyLatest(store, NOW + 25 * 60 * 60 * 1000);
    expect(dayLater.report.coverage.isStale).toBe(true);
    expect(eligibleIndexes(dayLater)).toEqual([]);
    expect(eligibilityOf(dayLater, 0).unknownReasons).toContain('INVENTORY_STALE');
  });

  it('an unfinished scan is said as a warning outside the folded details; a complete one is not', async () => {
    const store = newStore();
    await scan(standardAccount(), store);
    expect(reportView(await classifyLatest(store), ALL_PROTECTED).warningText).toBeNull();
    let checks = 0;
    await scan(standardAccount(), store, { shouldStop: async () => ++checks > 2 });
    // It names what blocks (it said "Protection coverage incomplete" until 0.4.38).
    expect(reportView(await classifyLatest(store), ALL_PROTECTED).warningText).toBe("No photo can be trashed: the last scan didn't finish");
  });

  it('what blocks trashing is named, and the diagnostic lines say it as numbers, without album titles or keys', async () => {
    const store = newStore();
    const source = new FakePhotos(
      Array.from({ length: 6 }, (_, i) => fakeItem(i)),
      [fakeAlbum('wedding-in-rome', [1, 2], { reportedCount: 5, shared: true }), fakeAlbum('holiday-with-anna', [3]), fakeAlbum('family-secret', [4])],
    );
    source.inaccessibleAlbums.add('family-secret');
    await scan(source, store);
    const view = reportView(await classifyLatest(store, NOW + 3 * 24 * 60 * 60 * 1000), ALL_PROTECTED);
    expect(view.warningText).toBe("No photo can be trashed: 1 album couldn't be read");
    expect(view.diagnosticLines).toEqual([
      "Blocking trashing: 1 album couldn't be read; the scan is also out of date",
      'Album issue 1 (blocks): could not be read · shared unknown · kind 1 · Google reports 1, 0 read (1 short) · not read a second time',
      'Album note 1 (doesn\'t block): count mismatch, not blocking · shared · kind 4 · Google reports 5, 2 read (3 short) · read twice, the same entries both times',
      'Photos: 3 unknown for scan incomplete + scan out of date',
    ]);
    const shared = [view.copyText, ...view.diagnosticLines].join('\n');
    for (const secret of ['wedding', 'rome', 'holiday', 'anna', 'family', 'secret', 'Album wedding']) expect(shared.toLowerCase(), secret).not.toContain(secret);
  });

  it('the report is worked out again when a scan settles or the choices change, not while it runs', async () => {
    const running = startScanJob('account-a', NOW);
    const done = endJob(running, 'completed', null, NOW + 1);
    expect(reportKey('account-a', running, ALL_PROTECTED)).toBeNull();
    expect(reportKey('account-a', undefined, ALL_PROTECTED)).toBeNull();
    expect(reportKey('account-a', done, undefined)).toBeNull();
    expect(reportKey(null, done, ALL_PROTECTED)).toBeNull();
    const key = reportKey('account-a', done, ALL_PROTECTED);
    expect(reportKey('account-a', null, ALL_PROTECTED)).not.toBe(key);
    expect(reportKey('account-a', done, { ...ALL_PROTECTED, albums: false })).not.toBe(key);

    const store = newStore();
    expect(await latestReport(store, 'account-a', ALL_PROTECTED, NOW)).toBeNull();
    await scan(standardAccount(), store);
    expect((await latestReport(store, 'account-a', ALL_PROTECTED, NOW))!.title).toBe('Protection coverage complete');
  });

  it('the copied report says which protections are on, so a count of 0 in an album reads as a choice (2026-12-18)', async () => {
    const store = newStore();
    await scan(standardAccount(), store);
    const lines = (await latestReport(store, 'account-a', { ...ALL_PROTECTED, albums: false }, NOW))!.copyText.split('\n');
    expect(lines).toContain('Protection choices: favourites protected · photos in an album not protected · archived photos protected');
    expect(lines.indexOf('Protection choices: favourites protected · photos in an album not protected · archived photos protected')).toBe(lines.indexOf('Photos') - 1);
    expect(lines).toContain('    in an album: 0');
  });

  // 2026-12-12: an old scan's report said every photo was unknown, beside a Scan card that now says it is complete.
  it('the report of a scan out of date counts photos as they were when it finished, and its title says it is out of date', async () => {
    const store = newStore();
    await scan(standardAccount(), store);
    const fresh = (await latestReport(store, 'account-a', ALL_PROTECTED, NOW))!;
    const old = (await latestReport(store, 'account-a', ALL_PROTECTED, NOW + 3 * 24 * 60 * 60 * 1000))!;
    expect(old.summary).toBe(fresh.summary);
    expect(old.summary).toMatch(/ 0 unknown$/);
    expect(old.tone).toBe('warn');
    expect(old.title).toMatch(/^The scan is out of date: /);
    expect(old.diagnosticLines[0]).toBe('Blocking trashing: nothing; the scan is also out of date');
  });

  it('a failure for an album the scan never listed is refused, not dropped', async () => {
    const store = newStore();
    await scan(standardAccount(), store);
    const run = (await store.latestRun('account-a'))!;
    await expect(store.markAlbumFailed(run.id, 'no-such-album', 'Access denied')).rejects.toThrow(/no-such-album/);
  });

  it('a scan that finished "in the future" (the clock moved back) proves nothing', async () => {
    const store = newStore();
    await scan(standardAccount(), store);
    const clockBack = await classifyLatest(store, NOW - 60_000);
    expect(clockBack.report.coverage.isStale).toBe(true);
    expect(eligibleIndexes(clockBack)).toEqual([]);
  });

  it('a broken clock is refused, not read as zero', async () => {
    const store = newStore();
    await scan(standardAccount(), store);
    await expect(classifyLatest(store, Number.NaN)).rejects.toThrow(/nowMs/);
    await expect(classifyLatest(store, NOW + 0.5)).rejects.toThrow(/whole number/);
    await expect(classifyLatest(store, -1)).rejects.toThrow(/negative/);
  });

  it('a completed scan replaces the previous one; until it completes nothing is eligible', async () => {
    const store = newStore();
    const source = standardAccount();
    await scan(source, store);
    const first = (await store.latestRun('account-a'))!.id;
    source.failure = (op) => (op === 'favourites' ? new SourceError('SESSION', 'signed out', 401) : null);
    // A finished scan starts a new run; it pauses part-way.
    await scan(source, store);
    expect(eligibleIndexes(await classifyLatest(store))).toEqual([]);
    source.failure = () => null;
    await scan(source, store);
    const latest = (await store.latestRun('account-a'))!;
    expect(latest.id).not.toBe(first);
    expect(latest.status).toBe('COMPLETED');
    expect(eligibleIndexes(await classifyLatest(store))).toEqual([0, 6, 7, 8, 9]);
  });

  it('videos are classified but reported separately', async () => {
    const store = newStore();
    const source = new FakePhotos([fakeItem(0), fakeItem(1, { mediaType: 'VIDEO' }), fakeItem(2)]);
    await scan(source, store);
    const result = await classifyLatest(store);
    expect(result.report.counts.find((t) => t.mediaType === 'PHOTO')!.total).toBe(2);
    expect(result.report.counts.find((t) => t.mediaType === 'VIDEO')!.total).toBe(1);
  });
});

describe('the shared protection rules from JavaScript', () => {
  it('refuses a snapshot with a missing field instead of guessing', async () => {
    const { classify, NONE_KEPT } = await import('../../src/app/scan/report');
    expect(() => classify({ run: { id: 1 } } as never, NOW, ALL_PROTECTED, NONE_KEPT)).toThrow();
  });

  it('a request cut off inside the browser (the service worker restarted) is a hiccup to retry, not a crash', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cutOff = new OpPhotosSource(async () => {
      throw new Error('A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received');
    });
    await expect(cutOff.status()).rejects.toMatchObject({ kind: 'TRANSIENT' });
    const noAnswer = new OpPhotosSource(async () => undefined as never);
    await expect(noAnswer.status()).rejects.toMatchObject({ kind: 'TRANSIENT' });
    warn.mockRestore();
  });
});

describe("the library read's numbers (for Copy diagnostics)", () => {
  it('counts pages, time in requests, retries and waits per listing', async () => {
    const store = newStore();
    const source = standardAccount();
    let failedOnce = false;
    source.failure = (op) => (op === 'favourites' && !failedOnce && (failedOnce = true) ? new SourceError('TRANSIENT', 'blip') : null);
    let clock = NOW;
    const stats = new ScanStats();
    const outcome = await runScan({
      account: 'account-a', source, store, stats,
      policy: { ...TEST_POLICY, pacingMs: 300 },
      now: () => (clock += 10), sleep: async () => {}, shouldStop: async () => false, onProgress: async () => {},
    });
    expect(outcome).toEqual({ kind: 'completed' });
    const l = stats.stats.listings;
    expect(Object.keys(l).sort()).toEqual(['album contents', 'album list', 'archive', 'favourites', 'Google’s screenshots', 'library', 'session check'].sort());
    expect(l['library']).toMatchObject({ pages: 4, networkRetries: 0, rateLimits: 0, refusals: 0 });
    expect(l['favourites']).toMatchObject({ pages: 1, networkRetries: 1 });
    // Each request and each wait reads the clock twice here, 10 ms apart.
    expect(l['library']!.requestMs).toBe(40);
    expect(l['library']!.slowestMs).toBe(10);
    expect(l['favourites']!.waitedMs).toBe(30); // two pacing waits and one before the retry
  });
});

describe('reading albums in lanes', () => {
  const manyAlbums = () => new FakePhotos(
    Array.from({ length: 10 }, (_, i) => fakeItem(i)),
    Array.from({ length: 7 }, (_, n) => fakeAlbum(`L${n}`, [n % 10, (n + 1) % 10, (n + 2) % 10, (n + 3) % 10, (n + 4) % 10])),
  );

  /** Makes each album page take a few milliseconds (the store's own steps take a turn of the event loop each), and records the most albums open at once. */
  const watchOverlap = (source: FakePhotos) => {
    const open = new Set<string>();
    const seen = { most: 0 };
    const original = source.albumItemsPage.bind(source);
    source.albumItemsPage = async (albumKey, authKey, token) => {
      open.add(albumKey);
      seen.most = Math.max(seen.most, open.size);
      await new Promise((resolve) => setTimeout(resolve, 5));
      try {
        return await original(albumKey, authKey, token);
      } finally {
        open.delete(albumKey);
      }
    };
    return seen;
  };

  const lanesScan = (source: FakePhotos, store = newStore(), albumLanes = 3, shouldStop: () => Promise<boolean> = async () => false) =>
    runScan({
      account: 'account-a', source, store, policy: { ...TEST_POLICY, albumLanes, albumLanesMax: albumLanes }, now: () => NOW, sleep: async () => {},
      shouldStop, onProgress: async () => {},
    });

  const albumContents = async (store: ReturnType<typeof newStore>) => {
    const run = (await store.latestRun('account-a'))!;
    const perAlbum = await Promise.all((await store.albums(run.id)).map(async (a) => (await store.albumEntries(run.id, a.album.albumKey)).map((m) => `${a.album.albumKey}:${m.mediaKey}`)));
    return perAlbum.flat().sort();
  };

  it('reads up to the policy’s number of albums at once, and saves the same contents as reading them in turn', async () => {
    const [serialStore, laneStore] = [newStore(), newStore()];
    const serialSource = manyAlbums();
    const overlapSerial = watchOverlap(serialSource);
    expect(await lanesScan(serialSource, serialStore, 1)).toEqual({ kind: 'completed' });
    const laneSource = manyAlbums();
    const overlap = watchOverlap(laneSource);
    expect(await lanesScan(laneSource, laneStore, 3)).toEqual({ kind: 'completed' });
    expect(overlapSerial.most).toBe(1);
    expect(overlap.most).toBe(3);
    expect(await albumContents(laneStore)).toEqual(await albumContents(serialStore));
    expect((await albumContents(laneStore)).length).toBe(35);
  });

  it('a failure in one lane stops the others and is the scan’s outcome; the albums left resume later', async () => {
    const store = newStore();
    const source = manyAlbums();
    watchOverlap(source);
    source.failure = (op) => (op === 'album:L1' ? new SourceError('TRANSIENT', 'offline') : null);
    const outcome = await lanesScan(source, store, 3);
    expect(outcome.kind).toBe('paused');
    const run = (await store.latestRun('account-a'))!;
    expect(run.status).toBe('PAUSED');
    const read = (await store.albums(run.id)).filter((a) => a.membersComplete).length;
    expect(read).toBeLessThan(7);
    source.failure = () => null;
    expect(await lanesScan(source, store, 3)).toEqual({ kind: 'completed' });
    expect((await albumContents(store)).length).toBe(35);
  });

  it('pausing stops every lane, and resuming finishes each album once', async () => {
    const store = newStore();
    const source = manyAlbums();
    watchOverlap(source);
    let pause = true;
    const first = await lanesScan(source, store, 3, async () => pause && source.calls.filter((c) => c.startsWith('album:')).length >= 4);
    expect(first).toEqual({ kind: 'stopped' });
    pause = false;
    expect(await lanesScan(source, store, 3)).toEqual({ kind: 'completed' });
    expect((await albumContents(store)).length).toBe(35);
  });

  it('an album Google refuses is marked failed while the other lanes carry on', async () => {
    const store = newStore();
    const source = manyAlbums();
    source.inaccessibleAlbums.add('L2');
    expect(await lanesScan(source, store, 3)).toEqual({ kind: 'completed' });
    const run = (await store.latestRun('account-a'))!;
    const albums = await store.albums(run.id);
    expect(albums.filter((a) => a.failureReason !== null).map((a) => a.album.albumKey)).toEqual(['L2']);
    expect(albums.filter((a) => a.membersComplete).length).toBe(6);
  });

  it('a rate limit in one lane holds the others until it has passed', async () => {
    const store = newStore();
    const source = manyAlbums();
    let limited = false;
    source.failure = (op) => (op === 'album:L0' && !limited && (limited = true) ? new SourceError('RATE_LIMIT', 'slow down') : null);
    let clock = NOW;
    const slept: number[] = [];
    const outcome = await runScan({
      account: 'account-a', source, store, policy: { ...TEST_POLICY, albumLanes: 3, albumLanesMax: 3, rateLimitBaseDelayMs: 30_000 },
      now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms; }, shouldStop: async () => false, onProgress: async () => {},
    });
    expect(outcome).toEqual({ kind: 'completed' });
    // The limited lane waits its 30 s; the other lanes' next requests wait too, instead of sending on.
    expect(slept.filter((ms) => ms > 0).length).toBeGreaterThanOrEqual(1);
    expect(Math.max(...slept)).toBe(30_000);
  });

  it('refuses a lane count that is not a whole number of at least 1', async () => {
    await expect(lanesScan(manyAlbums(), newStore(), 0)).rejects.toThrow(/albumLanes/);
  });
});

describe('album lanes that adapt, and pages saved while the next is read', () => {
  const library = () => Array.from({ length: 10 }, (_, i) => fakeItem(i));
  /** [count] albums of 5 photos each: 3 pages of 2. */
  const albumsOf = (count: number) => Array.from({ length: count }, (_, n) => fakeAlbum(`G${n}`, [0, 1, 2, 3, 4].map((k) => (n + k) % 10)));

  const watch = (source: FakePhotos) => {
    const open = new Set<string>();
    const seen = { most: 0 };
    const original = source.albumItemsPage.bind(source);
    source.albumItemsPage = async (albumKey, authKey, token) => {
      open.add(albumKey);
      seen.most = Math.max(seen.most, open.size);
      await new Promise((resolve) => setTimeout(resolve, 2));
      try {
        return await original(albumKey, authKey, token);
      } finally {
        open.delete(albumKey);
      }
    };
    return seen;
  };

  const go = (source: FakePhotos, store: ReturnType<typeof newStore>, policy: Partial<typeof TEST_POLICY>, stats = new ScanStats(), shouldStop: () => Promise<boolean> = async () => false) =>
    runScan({ account: 'account-a', source, store, stats, policy: { ...TEST_POLICY, ...policy }, now: () => NOW, sleep: async () => {}, shouldStop, onProgress: async () => {} }).then((outcome) => ({ outcome, stats }));

  it('adds lanes while pages come back clean, up to the most, and says so in the run’s numbers', async () => {
    const source = new FakePhotos(library(), albumsOf(24));
    const seen = watch(source);
    const { outcome, stats } = await go(source, newStore(), { albumLanes: 1, albumLanesMax: 4, albumLanesGrowEveryPages: 4 });
    expect(outcome).toEqual({ kind: 'completed' });
    expect(seen.most).toBeGreaterThan(1);
    expect(seen.most).toBeLessThanOrEqual(4);
    expect(stats.stats.albumLanes).toMatchObject({ albumsRead: 24, startLanes: 1, peakLanes: 4, lanesAdded: 3, backoffs: 0 });
  });

  it('after a rate limit it halves the lanes and does not add any again', async () => {
    const source = new FakePhotos(library(), albumsOf(24));
    watch(source);
    let limited = false;
    source.failure = (op) => (op.startsWith('album:') && !limited && (limited = true) ? new SourceError('RATE_LIMIT', 'slow down') : null);
    const { outcome, stats } = await go(source, newStore(), { albumLanes: 2, albumLanesMax: 6, albumLanesGrowEveryPages: 3 });
    expect(outcome).toEqual({ kind: 'completed' });
    expect(stats.stats.albumLanes).toMatchObject({ albumsRead: 24, startLanes: 2, peakLanes: 2, lanesAdded: 0, backoffs: 1 });
  });

  it('reads every album once, whatever the lanes do', async () => {
    const [serial, adaptive] = [newStore(), newStore()];
    await go(new FakePhotos(library(), albumsOf(24)), serial, {});
    const source = new FakePhotos(library(), albumsOf(24));
    watch(source);
    await go(source, adaptive, { albumLanes: 1, albumLanesMax: 5, albumLanesGrowEveryPages: 2 });
    const contents = async (store: ReturnType<typeof newStore>) => {
      const run = (await store.latestRun('account-a'))!;
      return (await Promise.all((await store.albums(run.id)).map(async (a) => (await store.albumEntries(run.id, a.album.albumKey)).map((m) => `${a.album.albumKey}:${m.mediaKey}`)))).flat().sort();
    };
    expect(await contents(adaptive)).toEqual(await contents(serial));
    expect((await contents(adaptive)).length).toBe(120);
  });

  describe('saving a page while the next is requested', () => {
    const oneAlbum = () => new FakePhotos(library(), [fakeAlbum('Z', [0, 1, 2, 3, 4, 5])]); // 3 pages

    /** Slows saving of album pages, and notes the order of fetches and saves. */
    const instrument = (source: FakePhotos, store: ReturnType<typeof newStore>, failOnSave?: number) => {
      const events: string[] = [];
      const inFlight = { now: 0, most: 0 };
      let saves = 0;
      const fetch = source.albumItemsPage.bind(source);
      source.albumItemsPage = async (...args) => {
        events.push('fetch');
        return fetch(...args);
      };
      const save = store.savePage.bind(store);
      store.savePage = async (runId, page, next) => {
        if (page.phase !== 'ALBUM_MEMBERS') return save(runId, page, next);
        saves++;
        events.push('save-start');
        inFlight.most = Math.max(inFlight.most, ++inFlight.now);
        await new Promise((resolve) => setTimeout(resolve, 10));
        try {
          if (saves === failOnSave) throw new Error('disk full');
          return await save(runId, page, next);
        } finally {
          inFlight.now--;
          events.push('save-end');
        }
      };
      return { events, inFlight };
    };

    it('requests the next page before the last one is saved, but saves the pages one at a time, in order', async () => {
      const [source, store] = [oneAlbum(), newStore()];
      const { events, inFlight } = instrument(source, store);
      expect((await go(source, store, {})).outcome).toEqual({ kind: 'completed' });
      const album = events.slice(events.indexOf('fetch'));
      expect(album.indexOf('fetch', 1)).toBeLessThan(album.indexOf('save-end'));
      expect(inFlight.most).toBe(1);
      expect(events.filter((e) => e === 'save-end').length).toBe(3);
      const run = (await store.latestRun('account-a'))!;
      expect((await store.albumEntries(run.id, 'Z')).length).toBe(6);
      expect(await store.cursor(run.id, 'ALBUM_MEMBERS', 'Z')).toMatchObject({ pagesDone: 3, completed: true });
    });

    it('a page that can’t be saved stops the scan with that error, and the resume point stays before it', async () => {
      const [source, store] = [oneAlbum(), newStore()];
      instrument(source, store, 2);
      await expect(go(source, store, {})).rejects.toThrow('disk full');
      const run = (await store.latestRun('account-a'))!;
      expect(await store.cursor(run.id, 'ALBUM_MEMBERS', 'Z')).toMatchObject({ pagesDone: 1, completed: false });
    });

    it('pausing lets the page being saved finish, and resuming completes the album', async () => {
      const [source, store] = [oneAlbum(), newStore()];
      const { events } = instrument(source, store);
      const pause = { on: true };
      const first = await go(source, store, {}, new ScanStats(), async () => pause.on && events.includes('save-start'));
      expect(first.outcome).toEqual({ kind: 'stopped' });
      expect(events.filter((e) => e === 'save-start').length).toBe(events.filter((e) => e === 'save-end').length);
      const run = (await store.latestRun('account-a'))!;
      expect(await store.cursor(run.id, 'ALBUM_MEMBERS', 'Z')).toMatchObject({ pagesDone: 1, completed: false });
      pause.on = false;
      expect((await go(source, store, {})).outcome).toEqual({ kind: 'completed' });
      expect((await store.albumEntries(run.id, 'Z')).length).toBe(6);
    });
  });
});

describe('the pause between requests', () => {
  /** Every request takes [requestMs] on a clock that only requests and sleeps move. */
  const timed = async (requestMs: number, pacingMs: number) => {
    const source = standardAccount();
    let clock = NOW;
    const sleeps: number[] = [];
    for (const name of ['status', 'libraryPage', 'favouritesPage', 'archivePage', 'albumsPage', 'albumItemsPage', 'documentAlbums', 'documentAlbumPage'] as const) {
      const original = (source as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]!.bind(source);
      (source as unknown as Record<string, unknown>)[name] = async (...a: unknown[]) => {
        clock += requestMs;
        return original(...a);
      };
    }
    const outcome = await runScan({
      account: 'account-a', source, store: newStore(), policy: { ...TEST_POLICY, pacingMs },
      now: () => clock, sleep: async (ms) => { sleeps.push(ms); clock += ms; }, shouldStop: async () => false, onProgress: async () => {},
    });
    expect(outcome).toEqual({ kind: 'completed' });
    return sleeps.filter((ms) => ms > 0);
  };

  it('waits for nothing when the request itself took longer than the pause', async () => {
    expect(await timed(800, 300)).toEqual([]);
  });

  it('waits only for what is left of the pause after a quicker request', async () => {
    const sleeps = await timed(100, 300);
    expect(sleeps.length).toBeGreaterThan(0);
    // 200 after a request of 100 ms; 100 after the screenshots read's first request, which looks the album up first (two calls).
    expect(Math.max(...sleeps)).toBe(200);
    expect(sleeps.every((ms) => ms === 200 || ms === 100)).toBe(true);
  });
});

describe('reading the listings side by side', () => {
  const side = (source: FakePhotos, store: ReturnType<typeof newStore>, shouldStop: () => Promise<boolean> = async () => false) =>
    runScan({
      account: 'account-a', source, store, policy: { ...TEST_POLICY, parallelListings: true, albumLanes: 2, albumLanesMax: 2 },
      now: () => NOW, sleep: async () => {}, shouldStop, onProgress: async () => {},
    });

  const account = () => {
    const source = standardAccount();
    source.googleScreenshots = [0, 6, 7].map((i) => ({ mediaKey: mk(`lib-${i}`), dedupKey: fakeDedupKey(i) }));
    return source;
  };

  /** Each listing request takes a few milliseconds; notes which kinds were in flight together. */
  const slow = (source: FakePhotos) => {
    const open = new Map<string, number>();
    const seen = { kinds: 0 };
    for (const [name, kind] of [['libraryPage', 'library'], ['favouritesPage', 'favourites'], ['archivePage', 'archive'], ['albumsPage', 'albums'], ['albumItemsPage', 'album'], ['documentAlbumPage', 'screenshots']] as const) {
      const original = (source as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]!.bind(source);
      (source as unknown as Record<string, unknown>)[name] = async (...a: unknown[]) => {
        open.set(kind, (open.get(kind) ?? 0) + 1);
        seen.kinds = Math.max(seen.kinds, [...open.values()].filter((n) => n > 0).length);
        await new Promise((resolve) => setTimeout(resolve, 3));
        try {
          return await original(...a);
        } finally {
          open.set(kind, open.get(kind)! - 1);
        }
      };
    }
    return seen;
  };

  const everything = async (store: ReturnType<typeof newStore>) => {
    const run = (await store.latestRun('account-a'))!;
    const snapshot = await store.snapshot(run.id);
    const albums = await Promise.all(snapshot.albums.map(async (a) => [a.album.albumKey, (await store.albumEntries(run.id, a.album.albumKey)).map((m) => m.mediaKey).sort()]));
    return {
      items: snapshot.items.map((i) => i.mediaKey).sort(),
      favourites: [...snapshot.favouriteDedupKeys].sort(),
      archived: [...snapshot.archivedDedupKeys].sort(),
      screenshots: [...snapshot.googleScreenshotMediaKeys].sort(),
      albums,
      cursors: snapshot.cursors.map((c) => `${c.phase}/${c.scope}:${c.entriesSeen}:${c.completed}`).sort(),
    };
  };

  it('reads the library, the favourites with the archive and screenshots, and the albums at the same time, and saves what a one-by-one read saves', async () => {
    const [serialStore, sideStore] = [newStore(), newStore()];
    expect((await scan(account(), serialStore)).outcome).toEqual({ kind: 'completed' });
    const source = account();
    const seen = slow(source);
    expect(await side(source, sideStore)).toEqual({ kind: 'completed' });
    expect(seen.kinds).toBeGreaterThanOrEqual(3);
    expect(await everything(sideStore)).toEqual(await everything(serialStore));
  });

  it('a changed answer in one listing fails the scan, and the others stop', async () => {
    const [source, store] = [account(), newStore()];
    slow(source);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    source.failure = (op) => (op === 'library' ? new SourceError('PROTOCOL', 'not an array') : null);
    expect(await side(source, store)).toMatchObject({ kind: 'failed' });
    expect((await store.latestRun('account-a'))!.status).toBe('FAILED');
  });

  it('the network failing in one listing pauses the scan; resuming reads what is left, each listing once', async () => {
    const [source, store] = [account(), newStore()];
    slow(source);
    source.failure = (op) => (op === 'archive' ? new SourceError('TRANSIENT', 'offline') : null);
    expect(await side(source, store)).toMatchObject({ kind: 'paused' });
    source.failure = () => null;
    expect(await side(source, store)).toEqual({ kind: 'completed' });
    const serialStore = newStore();
    await scan(account(), serialStore);
    expect(await everything(store)).toEqual(await everything(serialStore));
  });

  it('pausing stops every listing, and resuming completes them', async () => {
    const [source, store] = [account(), newStore()];
    slow(source);
    expect(await side(source, store, async () => source.calls.length >= 5)).toEqual({ kind: 'stopped' });
    expect(await side(source, store)).toEqual({ kind: 'completed' });
    const serialStore = newStore();
    await scan(account(), serialStore);
    expect(await everything(store)).toEqual(await everything(serialStore));
  });

  it('Google’s screenshots answering badly still does not stop the other listings', async () => {
    const [source, store] = [account(), newStore()];
    slow(source);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    source.failure = (op) => (op.startsWith('document:') ? new SourceError('PROTOCOL', 'changed') : null);
    expect(await side(source, store)).toEqual({ kind: 'completed' });
    const done = await everything(store);
    expect(done.screenshots).toEqual([]);
    expect(done.items.length).toBe(10);
    expect(done.albums.length).toBe(2);
  });
});
