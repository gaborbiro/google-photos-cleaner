import { beforeEach, describe, expect, it } from 'vitest';
import type { Face } from '../../src/app/ai/faces';
import { facesFound, facesOf, loadFaces, type FaceSources } from '../../src/app/dev/axesWork';
import { mk } from './fakes';

const face = (score: number): Face => ({ x: 0.2, y: 0.2, w: 0.2, h: 0.2, score, cut: 0, marks: [0.3, 0.3, 0.4, 0.3, 0.35, 0.35, 0.31, 0.4, 0.39, 0.4] });

describe('the developer page’s faces (2026-12-21)', () => {
  beforeEach(() => facesFound.clear());

  const sources = (cached: Map<string, Face[]>, analysed: Record<string, Map<string, Face[]>>, asked: string[] = []): FaceSources => ({
    cached: () => Promise.resolve(cached),
    analysed: (account) => {
      asked.push(account);
      return Promise.resolve([...(analysed[account] ?? new Map<string, Face[]>())].map(([key, faces]) => ({ account, model: 'm', mediaKey: mk(key), faces })));
    },
  });

  it('reads the faces the Scan found for the account, which win over the page’s own, and keeps the page’s for the rest', async () => {
    const asked: string[] = [];
    const got = await loadFaces(sources(new Map([['a', [face(0.9)]], ['b', []]]), { me: new Map([['a', [face(0.5)]], ['c', []]]), other: new Map([['d', []]]) }, asked), 'me', () => {
      throw new Error('no problem expected');
    });
    expect(got).toEqual({ cached: 2, analysed: 2 });
    expect(asked).toEqual(['me']);
    expect(facesOf('a')![0]!.score).toBe(0.5);
    expect(facesOf('b')).toEqual([]);
    expect(facesOf('c')).toEqual([]);
    // Another account's photos aren't read, and a photo nobody looked at is still not looked at.
    expect(facesOf('d')).toBeNull();
    expect(facesOf('e')).toBeNull();
  });

  it('reads only the page’s own before the account is known', async () => {
    const asked: string[] = [];
    expect(await loadFaces(sources(new Map([['a', []]]), { me: new Map([['c', []]]) }, asked), null, () => {})).toEqual({ cached: 1, analysed: 0 });
    expect(asked).toEqual([]);
    expect(facesOf('c')).toBeNull();
  });

  it('still counts one source when the other can’t be read, and says which failed', async () => {
    const problems: string[] = [];
    const broken: FaceSources = { cached: () => Promise.reject(new Error('cache gone')), analysed: sources(new Map(), { me: new Map([['c', [face(0.9)]]]) }).analysed };
    expect(await loadFaces(broken, 'me', (what) => problems.push(what))).toEqual({ cached: 0, analysed: 1 });
    expect(facesOf('c')).toHaveLength(1);
    const noScan: FaceSources = { cached: () => Promise.resolve(new Map([['a', []]])), analysed: () => Promise.reject(new Error('blocked')) };
    expect(await loadFaces(noScan, 'me', (what) => problems.push(what))).toEqual({ cached: 1, analysed: 0 });
    expect(problems).toEqual(['be read for faces', 'read the faces the Scan found']);
  });
});
