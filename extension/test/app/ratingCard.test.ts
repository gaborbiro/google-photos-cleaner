import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { RATING_AFTER_TRASHED, RatingCardModel, type RatingCardDeps } from '../../src/app/shared/ratingCardModel';
import { IndexedDbRatingStore, type RatingAnswer } from '../../src/app/shared/ratingStore';
import { IndexedDbUsageStore } from '../../src/app/shared/usageStore';

function card(overrides: Partial<RatingCardDeps> = {}) {
  let saved: RatingAnswer = 'unknown';
  const deps: RatingCardDeps = {
    read: vi.fn(async () => saved),
    save: vi.fn(async (answer: Exclude<RatingAnswer, 'unknown'>) => { saved = answer; }),
    report: vi.fn(),
    ...overrides,
  };
  const model = new RatingCardModel(deps);
  return { model, deps, view: () => model.getView(), setSaved: (answer: RatingAnswer) => { saved = answer; } };
}

describe('the request to rate Photo Cleaner', () => {
  it('asks once the account has enough photos confirmed in the trash, linking to the store reviews', async () => {
    const { model, view, deps } = card();
    await model.load();
    model.queueChanged({ COMPLETED: RATING_AFTER_TRASHED - 1 });
    expect(view().shown).toBe(false);
    model.queueChanged({ COMPLETED: 1_240, FAILED: 3, RESTORED: 2 });
    expect(view()).toMatchObject({
      shown: true,
      title: 'Did Photo Cleaner help?',
      text: "1,240 photos from this library are in Google Photos' trash. If Photo Cleaner helped, a rating on the Chrome Web Store helps other people with full storage find it.",
      rateLabel: 'Rate Photo Cleaner',
      declineLabel: 'No thanks',
      rateUrl: 'https://chromewebstore.google.com/detail/photo-cleaner-duplicates/aifhbfggponjmfgcmphpdpdmckkelbpj/reviews',
    });
    expect(deps.report).toHaveBeenCalledWith('shown');
  });

  it('waits while photos are still on their way to or from the trash', async () => {
    const { model, view } = card();
    await model.load();
    for (const state of ['QUEUED', 'SENDING', 'UNCERTAIN', 'RESTORE_REQUESTED'] as const) {
      model.queueChanged({ COMPLETED: 500, [state]: 1 });
      expect(view().shown).toBe(false);
    }
    model.queueChanged({ COMPLETED: 500 });
    expect(view().shown).toBe(true);
  });

  it('stays hidden until the saved answer is read, and when it can\'t be read', async () => {
    const { model, view } = card({ read: vi.fn(async () => { throw new Error('closed'); }) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    model.queueChanged({ COMPLETED: 500 });
    expect(view().shown).toBe(false);
    await model.load();
    expect(view().shown).toBe(false);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('never asks again once rated or declined, and reports each once', async () => {
    for (const answer of ['rated', 'declined'] as const) {
      const { model, view, deps } = card();
      await model.load();
      model.queueChanged({ COMPLETED: 500 });
      await (answer === 'rated' ? model.rate() : model.decline());
      expect(view().shown).toBe(false);
      expect(deps.save).toHaveBeenCalledWith(answer);
      expect(vi.mocked(deps.report).mock.calls).toEqual([['shown'], [answer]]);
      await model.load();
      model.queueChanged({ COMPLETED: 900 });
      expect(view().shown).toBe(false);
      // A second press does nothing more.
      await model.decline();
      expect(deps.save).toHaveBeenCalledTimes(1);
    }
  });

  it('hides when another page answers, and asks again after everything was erased', async () => {
    const { model, view, setSaved } = card();
    await model.load();
    model.queueChanged({ COMPLETED: 500 });
    setSaved('declined');
    model.changed('rating-changed');
    await vi.waitFor(() => expect(view().shown).toBe(false));
    setSaved('unknown');
    model.changed('erased');
    await vi.waitFor(() => expect(view().shown).toBe(true));
  });

  it('an answer that can\'t be saved still hides the card here, and is logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { model, view } = card({ save: vi.fn(async () => { throw new Error('full'); }) });
    await model.load();
    model.queueChanged({ COMPLETED: 500 });
    await model.rate();
    expect(view().shown).toBe(false);
    expect(warn).toHaveBeenCalledWith('Photo Cleaner: the rating answer was not saved', expect.any(Error));
    warn.mockRestore();
  });
});

describe('the saved rating answer', () => {
  it('is unknown until answered, then kept beside the usage choice without changing it', async () => {
    const factory = new IDBFactory();
    const store = new IndexedDbRatingStore(factory);
    const usage = new IndexedDbUsageStore(factory);
    await usage.change((state) => ({ ...state, answer: 'yes' }));
    expect(await store.answer()).toBe('unknown');
    await store.save('declined', 1_000);
    expect(await new IndexedDbRatingStore(factory).answer()).toBe('declined');
    expect((await usage.get()).answer).toBe('yes');
  });
});
