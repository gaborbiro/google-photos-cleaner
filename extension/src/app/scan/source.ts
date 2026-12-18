// How a scan reads Google Photos: one page of one listing at a time, as the page script's
// read-only operations return them. In the extension the background page asks the service
// worker, which runs the operation in a Photos tab signed in to the scanned account.

import type { AlbumDto, AlbumItemsPageDto, AlbumsPageDto, DocumentAlbumsDto, LibraryPageDto } from '../../page/normalize';
import type { ErrorKind, OpError, OpResult, ReadOp } from '../../shared/protocol';
import { requestDetails, type RequestDetails } from '../shared/problemLog';
import { isNoSiteAccess, NO_SITE_ACCESS_WAITING_TEXT } from '../shared/siteAccess';
import type { AlbumRecord, EntryRef, InventoryItem } from './model';
import type { MediaKey } from '../../shared/ids';

/**
 * Google Photos closed or signed out: a scan or analysis waits for it, and carries on by itself when
 * a Photos tab signed in to its account opens (the background hears of every Photos page that loads).
 */
export function waitsForPhotos(error: unknown): boolean {
  return error instanceof SourceError && (error.kind === 'SESSION' || error.kind === 'NO_PHOTOS_TAB');
}

/**
 * Google Photos' page has lost the session values Photo Cleaner reads, and nothing else on it says whether it is signed in:
 * a sign-out, or Google changed its page (page/rpc.ts). Both are said, with what to do for each.
 */
export const SIGNED_OUT_OR_CHANGED_TEXT =
  'Google Photos looks signed out, or Google changed something. If it is signed out, sign in again at photos.google.com; ' +
  'if not, check for a Photo Cleaner update.';

/**
 * The Google Photos tab is open but did not answer, even after it was reloaded (background/main.ts): the browser
 * froze it, or its page is stuck. Waited for like a closed tab, and said as what it is.
 */
export const TAB_NOT_RESPONDING: OpError = { kind: 'NO_PHOTOS_TAB', message: 'The Google Photos tab did not answer, even after it was reloaded' };

/** What the user reads while it waits. */
export function waitingForPhotosText(error: SourceError): string {
  if (error.kind === 'SESSION' && error.maybeGoogleChange) return `${SIGNED_OUT_OR_CHANGED_TEXT} The scan continues by itself once it can.`;
  if (isNoSiteAccess(error)) return NO_SITE_ACCESS_WAITING_TEXT;
  if (error.kind === 'NO_PHOTOS_TAB' && error.message === TAB_NOT_RESPONDING.message) {
    return 'The Google Photos tab is not responding. Reload it, or close it and open photos.google.com again; the scan continues by itself.';
  }
  return error.kind === 'SESSION'
    ? 'Google Photos is signed out. Sign in again at photos.google.com; the scan continues by itself.'
    : 'Google Photos was closed. Open photos.google.com, signed in to this account; the scan continues by itself.';
}

/** A failure reported by the page script, by kind (see shared/protocol.ts). */
export class SourceError extends Error {
  constructor(
    readonly kind: ErrorKind,
    message: string,
    readonly httpStatus: number | null = null,
    readonly rpcCode: number | null = null,
    /** Which operation failed, for diagnosing it. */
    readonly request: RequestDetails | null = null,
    /** What the page script saw of Google's answer, as it reported it (checked before it is kept). */
    readonly diagnostic: unknown = null,
    /** SESSION only: it may be Google's change rather than a sign-out (see OpError.maybeGoogleChange). */
    readonly maybeGoogleChange = false,
  ) {
    super(message);
  }
}

export interface Page<T> {
  entries: T[];
  nextPageToken: string | null;
  /** The account the page was read from; a scan never mixes accounts. */
  accountFingerprint: string;
}

export interface PhotosSource {
  status(): Promise<{ accountFingerprint: string }>;
  libraryPage(pageToken: string | null): Promise<Page<InventoryItem>>;
  favouritesPage(pageToken: string | null): Promise<Page<EntryRef>>;
  archivePage(pageToken: string | null): Promise<Page<EntryRef>>;
  albumsPage(pageToken: string | null): Promise<Page<AlbumRecord>>;
  albumItemsPage(albumKey: string, authKey: string | null, pageToken: string | null): Promise<Page<EntryRef>>;
  /** Google's automatic Documents albums, each with Google's number for its kind ([SCREENSHOTS_DOCUMENT_KIND]). */
  documentAlbums(): Promise<{ albums: DocumentAlbum[]; accountFingerprint: string }>;
  documentAlbumPage(albumKey: string, pageToken: string | null): Promise<Page<EntryRef>>;
}

export interface DocumentAlbum {
  albumKey: string;
  kind: number;
}

/** Google's number for its "Screenshots and recordings" album among the Documents albums, the same in every language. */
export const SCREENSHOTS_DOCUMENT_KIND = 14;

/**
 * What the analysis needs to know about a library photo: from the scan's list, or read again for a fresh preview
 * link when that one has expired.
 */
export interface LibraryPhoto {
  mediaKey: MediaKey;
  mediaType: 'PHOTO' | 'VIDEO' | null;
  /** Absent when the scan that listed it didn't keep upload times yet ([InventoryItem.uploadedAtMs]). */
  uploadedAtMs?: number | null;
  width: number | null;
  height: number | null;
  thumbUrl: string | null;
}

export interface Preview {
  contentType: string;
  bytes: Uint8Array;
  /**
   * Whether the Google Photos tab was out of sight while it downloaded this preview, where the browser may slow it
   * down (shown in Copy diagnostics); null when its page script did not say (one from before 0.6.17.7).
   */
  tabHidden: boolean | null;
}

/**
 * Google Photos as the analysis reads it: which account the tab is signed in to, previews, and the library again,
 * newest first, only when preview links have expired.
 */
export interface AnalysisSource {
  status(): Promise<{ accountFingerprint: string }>;
  libraryPhotos(pageToken: string | null): Promise<Page<LibraryPhoto>>;
  preview(thumbUrl: string, sizePx: number): Promise<Preview>;
}

export type RunOp = (op: ReadOp, params: Record<string, unknown>) => Promise<OpResult>;

type WithAccount<T> = T & { accountFingerprint: string };

/** A [PhotosSource] over the page script's operations. */
export class OpPhotosSource implements PhotosSource, AnalysisSource {
  constructor(private readonly run: RunOp) {}

  private async call<T>(op: ReadOp, params: Record<string, unknown>): Promise<T> {
    let result: OpResult | undefined;
    try {
      result = await this.run(op, params);
    } catch (error) {
      // Chrome restarted the extension's service worker mid-request, or the extension was reloaded:
      // a hiccup like a network blip, retried as one ("A listener indicated an asynchronous response…").
      console.warn('Photo Cleaner: a request to Google Photos was cut off; trying again', error);
      throw new SourceError('TRANSIENT', 'The request was cut off inside the browser');
    }
    // No answer at all: the service worker went away before replying.
    if (result === undefined) throw new SourceError('TRANSIENT', 'No answer from the extension');
    if (!result.ok) {
      const e = result.error;
      throw new SourceError(e.kind, e.message, e.httpStatus ?? null, e.rpcCode ?? null, requestDetails(op, params), e.diagnostic ?? null, e.maybeGoogleChange === true);
    }
    return result.data as T;
  }

  async status() {
    return this.call<{ accountFingerprint: string }>('status', {});
  }

  async libraryPage(pageToken: string | null): Promise<Page<InventoryItem>> {
    const dto = await this.call<WithAccount<LibraryPageDto>>('listLibraryPage', pageToken ? { pageToken } : {});
    return {
      entries: dto.items.map((i) => ({
        mediaKey: i.mediaKey,
        dedupKey: i.dedupKey,
        takenAtMs: i.takenAtMs,
        takenOffsetMs: i.takenOffsetMs,
        locationField: i.locationField,
        mediaType: i.mediaType,
        isFavourite: i.isFavourite,
        isArchived: i.isArchived,
        isOwned: i.isOwned,
        width: i.width,
        height: i.height,
        thumbUrl: i.thumbUrl,
        uploadedAtMs: i.uploadedAtMs,
      })),
      nextPageToken: dto.nextPageToken,
      accountFingerprint: dto.accountFingerprint,
    };
  }

  async libraryPhotos(pageToken: string | null): Promise<Page<LibraryPhoto>> {
    const dto = await this.call<WithAccount<LibraryPageDto>>('listLibraryPage', pageToken ? { pageToken } : {});
    return {
      entries: dto.items.map((i) => ({ mediaKey: i.mediaKey, mediaType: i.mediaType, uploadedAtMs: i.uploadedAtMs, width: i.width, height: i.height, thumbUrl: i.thumbUrl })),
      nextPageToken: dto.nextPageToken,
      accountFingerprint: dto.accountFingerprint,
    };
  }

  async preview(thumbUrl: string, sizePx: number): Promise<Preview> {
    const dto = await this.call<{ contentType: string; base64: string; tabHidden?: unknown }>('fetchPreview', { thumbUrl, sizePx });
    const binary = atob(dto.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return { contentType: dto.contentType, bytes, tabHidden: typeof dto.tabHidden === 'boolean' ? dto.tabHidden : null };
  }

  private async refs(op: ReadOp, pageToken: string | null): Promise<Page<EntryRef>> {
    const dto = await this.call<WithAccount<LibraryPageDto>>(op, pageToken ? { pageToken } : {});
    return { entries: dto.items.map((i) => ({ mediaKey: i.mediaKey, dedupKey: i.dedupKey })), nextPageToken: dto.nextPageToken, accountFingerprint: dto.accountFingerprint };
  }

  favouritesPage(pageToken: string | null) {
    return this.refs('listFavouritesPage', pageToken);
  }

  archivePage(pageToken: string | null) {
    return this.refs('listArchivePage', pageToken);
  }

  async albumsPage(pageToken: string | null): Promise<Page<AlbumRecord>> {
    const dto = await this.call<WithAccount<AlbumsPageDto>>('listAlbumsPage', pageToken ? { pageToken } : {});
    return {
      entries: dto.albums.map((a: AlbumDto) => ({
        albumKey: a.albumKey,
        title: a.title,
        ownerActorId: a.ownerActorId,
        isShared: a.isShared,
        kindCode: a.kindCode,
        reportedItemCount: a.reportedItemCount,
        modifiedAt: a.modifiedAt,
        authKey: a.authKey,
      })),
      nextPageToken: dto.nextPageToken,
      accountFingerprint: dto.accountFingerprint,
    };
  }

  async documentAlbums(): Promise<{ albums: DocumentAlbum[]; accountFingerprint: string }> {
    const dto = await this.call<WithAccount<DocumentAlbumsDto>>('listDocumentAlbums', {});
    return { albums: dto.albums.map((a) => ({ albumKey: a.albumKey, kind: a.kind })), accountFingerprint: dto.accountFingerprint };
  }

  async documentAlbumPage(albumKey: string, pageToken: string | null): Promise<Page<EntryRef>> {
    const params: Record<string, unknown> = { albumKey };
    if (pageToken) params['pageToken'] = pageToken;
    const dto = await this.call<WithAccount<LibraryPageDto>>('listDocumentAlbumPage', params);
    return { entries: dto.items.map((i) => ({ mediaKey: i.mediaKey, dedupKey: i.dedupKey })), nextPageToken: dto.nextPageToken, accountFingerprint: dto.accountFingerprint };
  }

  async albumItemsPage(albumKey: string, authKey: string | null, pageToken: string | null): Promise<Page<EntryRef>> {
    const params: Record<string, unknown> = { albumKey };
    if (authKey) params['authKey'] = authKey;
    if (pageToken) params['pageToken'] = pageToken;
    const dto = await this.call<WithAccount<AlbumItemsPageDto>>('listAlbumItemsPage', params);
    return { entries: dto.items.map((i) => ({ mediaKey: i.mediaKey, dedupKey: i.dedupKey })), nextPageToken: dto.nextPageToken, accountFingerprint: dto.accountFingerprint };
  }
}
