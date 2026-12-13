// The request to rate Photo Cleaner, above the review tab's tabs: asked once, after a real clean-up (at least
// [RATING_AFTER_TRASHED] of the account's photos confirmed in Google Photos' trash) and only while nothing is still
// on its way there, so it comes as a batch finishes rather than in the middle of one. Rate Photo Cleaner opens the
// store's reviews (the card's link); either button saves the answer and the card never comes back
// (ratingStore.ts). The card only draws this.

import type { TrashJobState } from '../duplicates/reviewStore';
import { STORE_REVIEWS_URL } from './feedback';
import { n } from './format';
import type { RatingAnswer } from './ratingStore';

/** How many photos of the open account must be confirmed in the trash before the card asks. */
export const RATING_AFTER_TRASHED = 100;

/** Photos still on their way to or from the trash: the card waits for them. */
const UNDER_WAY: readonly TrashJobState[] = ['QUEUED', 'SENDING', 'UNCERTAIN', 'RESTORE_REQUESTED'];

export type RatingAction = 'shown' | 'rated' | 'declined';

export interface RatingCardDeps {
  read: () => Promise<RatingAnswer>;
  save: (answer: Exclude<RatingAnswer, 'unknown'>) => Promise<void>;
  /** Usage statistics: the card showed for the first time on this page, or was answered. */
  report: (action: RatingAction) => void;
}

export interface RatingCardView {
  shown: boolean;
  label: string;
  title: string;
  text: string;
  rateLabel: string;
  rateUrl: string;
  declineLabel: string;
}

export class RatingCardModel {
  private readonly listeners = new Set<() => void>();
  /** Null until read; one that can't be read keeps the card hidden. */
  private answer: RatingAnswer | null = null;
  private trashed = 0;
  private underWay = false;
  /** Counts reads, so an older read that answers late can't overwrite a newer one. */
  private reads = 0;
  private reportedShown = false;
  private current: RatingCardView;

  constructor(private readonly deps: RatingCardDeps) {
    this.current = this.view();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): RatingCardView => this.current;

  async load(): Promise<void> {
    const read = ++this.reads;
    let answer: RatingAnswer;
    try {
      answer = await this.deps.read();
    } catch (error) {
      console.warn('Photo Cleaner: could not read the rating answer for its card', error);
      return;
    }
    if (read !== this.reads) return;
    this.answer = answer;
    this.publish();
  }

  /** A message on the pages' changes channel: another page answered, or everything was erased. */
  changed(kind: unknown): void {
    if (kind === 'rating-changed' || kind === 'erased') void this.load();
  }

  /** The open account's trash queue, as its saved counts change. */
  queueChanged(counts: Partial<Record<TrashJobState, number>>): void {
    const trashed = counts.COMPLETED ?? 0;
    const underWay = UNDER_WAY.some((state) => (counts[state] ?? 0) > 0);
    if (trashed === this.trashed && underWay === this.underWay) return;
    this.trashed = trashed;
    this.underWay = underWay;
    this.publish();
  }

  rate(): Promise<void> {
    return this.answered('rated');
  }

  decline(): Promise<void> {
    return this.answered('declined');
  }

  /** Hides the card at once; a save that fails is logged, and the card may ask again on another page. */
  private async answered(answer: Exclude<RatingAnswer, 'unknown'>): Promise<void> {
    if (!this.current.shown) return;
    this.reads++; // a read that started before this answer would bring the card back
    this.answer = answer;
    this.publish();
    this.deps.report(answer);
    try {
      await this.deps.save(answer);
    } catch (error) {
      console.warn('Photo Cleaner: the rating answer was not saved', error);
    }
  }

  private publish(): void {
    this.current = this.view();
    if (this.current.shown && !this.reportedShown) {
      this.reportedShown = true;
      this.deps.report('shown');
    }
    for (const listener of this.listeners) listener();
  }

  private view(): RatingCardView {
    return {
      shown: this.answer === 'unknown' && this.trashed >= RATING_AFTER_TRASHED && !this.underWay,
      label: 'Rate Photo Cleaner',
      title: 'Did Photo Cleaner help?',
      text: `${n(this.trashed)} photos from this library are in Google Photos' trash. If Photo Cleaner helped, a rating on the Chrome Web Store helps other people with full storage find it.`,
      rateLabel: 'Rate Photo Cleaner',
      rateUrl: STORE_REVIEWS_URL,
      declineLabel: 'No thanks',
    };
  }
}
