// The kept photos ("Kept by you", shared/kept.ts): worked out from Duplicates' decisions and the choices store, the
// records saved before Keep existed included.

import { describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { keptPhotos, loadKept } from '../../src/app/shared/kept';
import { IndexedDbChoicesStore, type Choice, type NewChoice } from '../../src/app/categories/choices';
import { IndexedDbReviewStore } from '../../src/app/duplicates/reviewStore';
import type { ActiveDecision } from '../../src/app/duplicates/rules';
import { mk, dk } from './fakes';

let nextId = 1;
const choice = (c: NewChoice): Choice => ({ ...c, id: nextId++, account: 'a' }) as Choice;
const place = (p: string) => ({ place: p, list: 'v1', where: 'review' as const });
const clutter = { tab: 'clutter' as const, place: 'receipts', list: 'v1', where: 'review' as const };
const decision = (d: Partial<ActiveDecision> & Pick<ActiveDecision, 'kind' | 'members' | 'createdAtMs'>): ActiveDecision => ({ id: nextId++, groupId: 'aaaaaaaaaaaaaaaaaaaaaaaa', items: [], ...d });

describe('the kept photos', () => {
  it('carries over Keep all in Duplicates: every photo of the group', () => {
    expect(keptPhotos([decision({ kind: 'KEPT', members: [mk('x'), mk('y')], createdAtMs: 10 })], [])).toEqual(new Map([['x', 'duplicatesKeep'], ['y', 'duplicatesKeep']]));
  });

  it('carries over a Duplicates approval: the photos left behind, never the trashed ones', () => {
    const approved = decision({ kind: 'APPROVED', members: [mk('keeper'), mk('b'), mk('c')], items: [{ mediaKey: mk('b'), dedupKey: dk('db') }, { mediaKey: mk('c'), dedupKey: dk('dc') }], createdAtMs: 10 });
    expect(keptPhotos([approved], [])).toEqual(new Map([['keeper', 'leftBehind']]));
  });

  it('keeps nothing for a skip, or for a sweep or a Clutter trashing (every photo of those is trashed)', () => {
    const skipped = decision({ kind: 'DEFERRED', members: [mk('x'), mk('y')], createdAtMs: 10 });
    const sweep = decision({ kind: 'APPROVED', groupId: 'sweep:1', members: [mk('s')], items: [{ mediaKey: mk('s'), dedupKey: dk('ds') }], createdAtMs: 10 });
    expect(keptPhotos([skipped, sweep], [])).toEqual(new Map());
  });

  it('carries over Doesn’t belong: a photo set aside in any category is kept, one put back is not', () => {
    const choices = [
      choice({ mediaKey: mk('p'), kind: 'setAside', atMs: 1, context: place('receipts') }),
      choice({ mediaKey: mk('q'), kind: 'setAside', atMs: 2, context: place('receipts') }),
      choice({ mediaKey: mk('q'), kind: 'putBack', atMs: 3, context: place('receipts') }),
      // Set aside in two places, put back in one: still set aside in the other.
      choice({ mediaKey: mk('r'), kind: 'setAside', atMs: 4, context: place('receipts') }),
      choice({ mediaKey: mk('r'), kind: 'setAside', atMs: 5, context: place('screenshots') }),
      choice({ mediaKey: mk('r'), kind: 'putBack', atMs: 6, context: place('screenshots') }),
    ];
    expect(keptPhotos([], choices)).toEqual(new Map([['p', 'clutter'], ['r', 'clutter']]));
  });

  it('Keep and Stop keeping: the latest counts, across the decisions and the choices', () => {
    const keptInDuplicates = decision({ kind: 'KEPT', members: [mk('x'), mk('y')], createdAtMs: 10 });
    const choices = [
      choice({ mediaKey: mk('x'), kind: 'unkeep', atMs: 20, context: { tab: 'duplicates', groupId: keptInDuplicates.groupId } }),
      choice({ mediaKey: mk('z'), kind: 'keep', atMs: 5, context: clutter }),
      choice({ mediaKey: mk('z'), kind: 'unkeep', atMs: 6, context: clutter }),
      choice({ mediaKey: mk('z'), kind: 'keep', atMs: 7, context: clutter }),
      choice({ mediaKey: mk('w'), kind: 'unkeep', atMs: 1, context: clutter }),
    ];
    expect(keptPhotos([keptInDuplicates], choices)).toEqual(new Map([['y', 'duplicatesKeep'], ['z', 'clutter']]));
    // A decision after a Stop keeping keeps again.
    const later = decision({ kind: 'APPROVED', members: [mk('w'), mk('v')], items: [{ mediaKey: mk('v'), dedupKey: dk('dv') }], createdAtMs: 30 });
    expect(keptPhotos([later], choices).get(mk('w'))).toBe('leftBehind');
    // At the same moment, a keep wins.
    expect(keptPhotos([decision({ kind: 'KEPT', members: [mk('x')], createdAtMs: 20 })], choices).has(mk('x'))).toBe(true);
  });

  it('an undone decision takes away only its own keeps', () => {
    const before = choice({ mediaKey: mk('x'), kind: 'keep', atMs: 1, context: clutter });
    const keptGroup = decision({ kind: 'KEPT', members: [mk('x'), mk('y')], createdAtMs: 10 });
    expect(keptPhotos([keptGroup], [before])).toEqual(new Map([['x', 'duplicatesKeep'], ['y', 'duplicatesKeep']]));
    // Undone: no longer among the active decisions. x was kept in Clutter before, so it stays kept.
    expect(keptPhotos([], [before])).toEqual(new Map([['x', 'clutter']]));
  });

  it('is read from the saved decisions and choices of one account, undone decisions left out', async () => {
    const factory = new IDBFactory();
    const review = new IndexedDbReviewStore(factory);
    const choices = new IndexedDbChoicesStore(factory);
    await review.recordDecision('a', 'aaaaaaaaaaaaaaaaaaaaaaaa', 'APPROVED', [{ mediaKey: mk('b'), dedupKey: dk('db'), takenAtMs: 5 }], [mk('keeper'), mk('b')], 10);
    await review.recordDecision('a', 'bbbbbbbbbbbbbbbbbbbbbbbb', 'KEPT', [], [mk('k1'), mk('k2')], 20);
    await review.recordDecision('other', 'cccccccccccccccccccccccc', 'KEPT', [], [mk('elsewhere')], 20);
    await choices.record('a', [{ mediaKey: mk('old'), kind: 'setAside', atMs: 5, context: place('receipts') }, { mediaKey: mk('new'), kind: 'keep', atMs: 30, context: clutter }]);
    expect(await loadKept({ review, choices }, 'a')).toEqual(new Map([['keeper', 'leftBehind'], ['k1', 'duplicatesKeep'], ['k2', 'duplicatesKeep'], ['old', 'clutter'], ['new', 'clutter']]));
    await review.undoLast('a', 40);
    expect([...(await loadKept({ review, choices }, 'a')).keys()].sort()).toEqual(['keeper', 'new', 'old']);
  });
});
