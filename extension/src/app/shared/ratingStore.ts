// Whether the person answered the request to rate Photo Cleaner on the Chrome Web Store (ratingCardModel.ts). One
// answer for this computer, not per Google account. Kept as a record of its own in the usage store, beside the usage
// choice: like that choice it is about Photo Cleaner itself, survives "Erase the AI data", and goes with a full erase.

import { CHANGES_CHANNEL } from './constants';
import { committed, openDatabase, request, STORES } from './db';

/** rated: pressed Rate Photo Cleaner; declined: No thanks. Either way it is not asked again. */
export type RatingAnswer = 'unknown' | 'rated' | 'declined';

const RATING_ID = 'rating';

interface SavedRating {
  id: typeof RATING_ID;
  answer: RatingAnswer;
  answeredAt: number;
}

export class IndexedDbRatingStore {
  private db: Promise<IDBDatabase> | null = null;
  private changes: BroadcastChannel | null = null;

  constructor(private readonly factory: IDBFactory = indexedDB) {}

  private database(): Promise<IDBDatabase> {
    this.db ??= openDatabase(this.factory, () => { this.db = null; }).catch((error: unknown) => { this.db = null; throw error; });
    return this.db;
  }

  async answer(): Promise<RatingAnswer> {
    const tx = (await this.database()).transaction(STORES.usage, 'readonly');
    const saved = await request(tx.objectStore(STORES.usage).get(RATING_ID) as IDBRequest<SavedRating | undefined>);
    return saved?.answer ?? 'unknown';
  }

  /** Saves the answer and tells every open page, so a second review tab hides its card too. */
  async save(answer: Exclude<RatingAnswer, 'unknown'>, atMs: number): Promise<void> {
    const tx = (await this.database()).transaction(STORES.usage, 'readwrite');
    tx.objectStore(STORES.usage).put({ id: RATING_ID, answer, answeredAt: atMs } satisfies SavedRating);
    await committed(tx);
    this.changes ??= new BroadcastChannel(CHANGES_CHANNEL);
    this.changes.postMessage({ kind: 'rating-changed' });
  }
}
