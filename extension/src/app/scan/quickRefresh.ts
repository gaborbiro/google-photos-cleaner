// A quick refresh: a library read that reads album contents again only where an album changed.
//
// Everything else is read in full as always (library, favourites, archive, Google's screenshots, the album
// list). An album's contents are carried over from the previous completed read when Google reports the same
// item count and the same modified time for it, and that read had it complete and matching its count. Tried
// on a real library (2026-12-07, refreshAudit.ts): photos added, a photo swapped with the count unchanged, a
// photo added to a friend's shared album; the modified time changed every time. Again on 2026-12-08: a photo
// added to an album from the phone app was noticed (82 albums listed, 81 carried over, 1 album page read).
//
// What it rests on is Google's modified time, and the evidence for it is still thin. So nothing is trashed on
// album contents from a full read that started more than a day ago: the shared rules date a scan's album
// contents from the full read behind them ([ScanRun.fullReadStartedAtMs]) and call the scan out of date with
// the same freshness limit as its finish. A quick refresh builds only on a full read less than
// [FULL_READ_EVERY_MS] old, that same limit, so a scan too old to trash from is always followed by a full read.
// (A quick refresh late in the day can leave a scan that goes out of date soon after; the owner accepted that.)
// Every full read checks what a quick refresh would have missed (refreshAudit.ts, in Copy diagnostics). Decided
// on 2026-12-08 (docs/roadmap.md).

import type { AlbumRecord, AlbumStatus, ScanRun } from './model';
import { fullReadStartedAtMs, SCAN_MAX_AGE_MS } from './report';

/**
 * How old the last full read may be before a refresh reads everything again: the shared rules' freshness limit,
 * so a quick refresh never builds on album contents already too old to trash from.
 */
export const FULL_READ_EVERY_MS = SCAN_MAX_AGE_MS;

/** What a quick refresh carries albums over from. */
export interface RefreshBasis {
  /** The completed read whose album contents are carried over. */
  runId: number;
  /** When the full read the carried contents go back to started. */
  fullReadStartedAtMs: number;
}

/**
 * What a new read can build on: the [previous] completed read, unless there is none or its full read is
 * [FULL_READ_EVERY_MS] old (or "in the future": the clock moved back, so its age is unknown). Null: read everything.
 */
export function refreshBasis(previous: ScanRun | null, nowMs: number): RefreshBasis | null {
  if (previous === null || previous.status !== 'COMPLETED') return null;
  const fullAt = fullReadStartedAtMs(previous);
  if (fullAt > nowMs || nowMs - fullAt >= FULL_READ_EVERY_MS) return null;
  return { runId: previous.id, fullReadStartedAtMs: fullAt };
}

/**
 * Whether the contents of album [now] (as just listed) can be carried over from [then] (the same album in
 * the read built on): read completely then, with as many entries as Google counted, and the same count and
 * modified time now. An album without a modified time is always read.
 */
export function canCarryAlbum(then: AlbumStatus | undefined, now: AlbumRecord): boolean {
  if (then === undefined || !then.membersComplete || then.failureReason !== null) return false;
  const counted = then.album.reportedItemCount;
  if (counted === null || counted !== then.membersSeen || now.reportedItemCount !== counted) return false;
  return now.modifiedAt != null && then.album.modifiedAt != null && now.modifiedAt === then.album.modifiedAt;
}
