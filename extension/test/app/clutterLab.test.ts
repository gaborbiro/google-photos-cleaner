import { describe, expect, it } from 'vitest';
import { AXIS_LIST, STARTING_AXIS_TUNING, countAxes, kindOf, matchAxes, apart, PLAIN_AXIS_SETTINGS, STARTING_AXIS_SETTINGS, type AxisCategory, type ScoredAxis } from '../../src/app/search/clutterAxes';
import { labCategoryLines, labRefusal, labReviewIds, labTarget, readLabRequest, type LabRequest } from '../../src/app/search/clutterLab';
import { mk } from './fakes';

const v = (...xs: number[]) => Float32Array.from(xs);
const cat = (id: string, axis: 'subject' | 'setting', verdict: 'clutter' | 'keep' | 'neutral', descriptions: string[]): AxisCategory => ({ id, label: id[0]!.toUpperCase() + id.slice(1), kind: kindOf(verdict), axis, verdict, descriptions });

describe('the lab folder: requests an agent writes for the developer page', () => {
  it('reads a request, with what it leaves out kept as it is', () => {
    expect(readLabRequest('{"id":"r1"}')).toEqual({ request: { id: 'r1', list: null, scoring: null, settings: null, apply: false, review: [], labelSheets: false, blind: 0, relabel: null, zoom: null, exportList: false, exportPhotos: false, draw: null, agentLabel: null, holdout: false, open: null, faces: 0, faceLabels: 0, findFaces: false, moveKind: null, agentKind: null, qualityLabels: false, answerTimes: null, googleScreenshots: false, shotMeasures: null } });
    const full ={ id: 'r2', scoring: 'raw', settings: { margins: { screenshots: 0.03 } }, apply: true, review: 'all', labelSheets: true, blind: 40, relabel: { from: 'bl05', labels: [{ number: 3, verdict: 'unsure', kind: null }, { number: 82, verdict: 'clutter', kind: 'other' }] }, zoom: { from: 'bl05', numbers: [90, 7], size: 512 }, exportList: true, exportPhotos: true, draw: { kind: 'edge', size: 200 }, agentLabel: { from: 'ag01', labels: [{ number: 1, verdict: 'keep', kind: 'people' }] }, holdout: true, open: { from: 'tn05-labels', number: 2 }, faces: 60, faceLabels: 2000, findFaces: true, moveKind: { from: 'screens', to: 'screenshots' }, agentKind: { kind: 'screenshots' }, qualityLabels: true, googleScreenshots: true, shotMeasures: { form: 'accidental', window: 0.1 }, list: AXIS_LIST };
    expect(readLabRequest(JSON.stringify(full))).toEqual({ request: { ...full, answerTimes: null } });
    // A day, from its local midnight.
    expect((readLabRequest('{"id":"r3","answerTimes":"2026-11-30"}') as { request: { answerTimes: number } }).request.answerTimes).toBe(new Date(2026, 10, 30).getTime());
  });

  it('refuses what it can’t use, and says why', () => {
    const problem = (text: string) => (readLabRequest(text) as { problem: string }).problem;
    expect(problem('not json')).toMatch(/^request\.json isn't JSON/);
    expect(problem('[]')).toBe('request.json needs an "id" of letters, digits, ".", "-" or "_"');
    expect(problem('{"id":"../x"}')).toBe('request.json needs an "id" of letters, digits, ".", "-" or "_"');
    expect(problem('{"id":"r","scoring":"cooked"}')).toBe('"scoring" must be "raw" or "evened"');
    expect(problem('{"id":"r","settings":[1]}')).toBe('"settings" must be an object of settings fields');
    expect(problem('{"id":"r","apply":"yes"}')).toBe('"apply" must be true or false');
    expect(problem('{"id":"r","labelSheets":1}')).toBe('"labelSheets" must be true or false');
    expect(problem('{"id":"r","exportList":"yes"}')).toBe('"exportList" must be true or false');
    expect(problem('{"id":"r","holdout":1}')).toBe('"holdout" must be true or false');
    expect(problem('{"id":"r","faces":-1}')).toBe('"faces" must be a whole number from 0 to 500');
    expect(problem('{"id":"r","findFaces":1}')).toBe('"findFaces" must be true or false');
    expect(problem('{"id":"r","qualityLabels":"all"}')).toBe('"qualityLabels" must be true or false');
    expect(problem('{"id":"r","googleScreenshots":"yes"}')).toBe('"googleScreenshots" must be true or false');
    const shotsProblem = '"shotMeasures" must be { "form": a form\'s id, "window": how far behind its tag\'s best, above 0 and at most 1 }';
    expect(problem('{"id":"r","shotMeasures":{"form":"accidental","window":0}}')).toBe(shotsProblem);
    expect(problem('{"id":"r","shotMeasures":{"form":"","window":0.1}}')).toBe(shotsProblem);
    expect(problem('{"id":"r","shotMeasures":true}')).toBe(shotsProblem);
    expect(problem('{"id":"r","answerTimes":"30/11/2026"}')).toBe('"answerTimes" must be a day, "YYYY-MM-DD"');
    expect(problem('{"id":"r","answerTimes":20261130}')).toBe('"answerTimes" must be a day, "YYYY-MM-DD"');
    expect(problem('{"id":"r","moveKind":{"from":"screens","to":"screens"}}')).toBe('"moveKind" must be { "from": a kind, "to": another kind }');
    expect(problem('{"id":"r","moveKind":{"from":"screens"}}')).toBe('"moveKind" must be { "from": a kind, "to": another kind }');
    expect(problem('{"id":"r","agentKind":{"kind":""}}')).toBe('"agentKind" must be { "kind": a kind }');
    expect(problem('{"id":"r","faceLabels":5001}')).toBe('"faceLabels" must be a whole number from 0 to 5000');
    const open = '"open" must be { "from": the id of a draw, "number": its number on the sheet }';
    expect(problem('{"id":"r","open":{"from":"tn05-labels","number":0}}')).toBe(open);
    expect(problem('{"id":"r","open":{"from":"../x","number":1}}')).toBe(open);
    const draw = '"draw" must be { "kind": "random" or "edge", "size": 1 to 500 }';
    expect(problem('{"id":"r","draw":{"kind":"near","size":10}}')).toBe(draw);
    expect(problem('{"id":"r","draw":{"kind":"random","size":0}}')).toBe(draw);
    expect(problem('{"id":"r","draw":{"kind":"random","size":501}}')).toBe(draw);
    expect(problem('{"id":"r","agentLabel":{"from":"ag01","labels":[]}}')).toMatch(/^"agentLabel" must be/);
    expect(problem('{"id":"r","agentLabel":{"from":"ag01","labels":[{"number":1,"verdict":"keep"},{"number":1,"verdict":"keep"}]}}')).toBe('"agentLabel" names a number twice');
    expect(problem('{"id":"r","blind":2.5}')).toBe('"blind" must be a whole number from 0 to 500');
    expect(problem('{"id":"r","blind":501}')).toBe('"blind" must be a whole number from 0 to 500');
    const shape = '"relabel" must be { "from": the id of a blind request, "labels": [{ "number", "verdict": "keep", "clutter" or "unsure", "kind": an id or null }] }';
    expect(problem('{"id":"r","relabel":{"from":"../bl05","labels":[{"number":1,"verdict":"keep"}]}}')).toBe(shape);
    expect(problem('{"id":"r","relabel":{"from":"bl05","labels":[]}}')).toBe(shape);
    expect(problem('{"id":"r","relabel":{"from":"bl05","labels":[{"number":0,"verdict":"keep"}]}}')).toBe(shape);
    expect(problem('{"id":"r","relabel":{"from":"bl05","labels":[{"number":1,"verdict":"taste"}]}}')).toBe(shape);
    expect(problem('{"id":"r","relabel":{"from":"bl05","labels":[{"number":1,"verdict":"keep","kind":3}]}}')).toBe(shape);
    expect(problem('{"id":"r","relabel":{"from":"bl05","labels":[{"number":1,"verdict":"keep"},{"number":1,"verdict":"unsure"}]}}')).toBe('"relabel" names a number twice');
    // A kind left out is none.
    expect((readLabRequest('{"id":"r","relabel":{"from":"bl05","labels":[{"number":1,"verdict":"unsure"}]}}') as { request: LabRequest }).request.relabel).toEqual({ from: 'bl05', labels: [{ number: 1, verdict: 'unsure', kind: null }] });
    const zoom = '"zoom" must be { "from": the id of a blind request, "numbers": 1 to 24 different numbers, "size": 192 to 1024 }';
    expect(problem('{"id":"r","zoom":{"from":"bl05","numbers":[90],"size":100}}')).toBe(zoom);
    expect(problem('{"id":"r","zoom":{"from":"bl05","numbers":[90],"size":2048}}')).toBe(zoom);
    expect(problem('{"id":"r","zoom":{"from":"bl05","numbers":[],"size":512}}')).toBe(zoom);
    expect(problem('{"id":"r","zoom":{"from":"bl05","numbers":[90,90],"size":512}}')).toBe(zoom);
    expect(problem('{"id":"r","zoom":{"from":"bl05","numbers":[0],"size":512}}')).toBe(zoom);
    expect(problem(JSON.stringify({ id: 'r', zoom: { from: 'bl05', numbers: Array.from({ length: 25 }, (_, i) => i + 1), size: 512 } }))).toBe(zoom);
    expect(problem('{"id":"r","zoom":{"from":"../x","numbers":[1],"size":512}}')).toBe(zoom);
    expect(problem('{"id":"r","review":"some"}')).toBe('"review" must be "all" or a list of category ids');
    expect(problem('{"id":"r","list":[]}')).toBe('"list" must be a list like AXIS_LIST: { categories, exceptions }');
  });

  it('works out the list and tuning asked for, checked as the page checks what it keeps', () => {
    const r = (json: object) => (readLabRequest(JSON.stringify({ id: 'r', ...json })) as { request: Parameters<typeof labTarget>[0] }).request;
    // A setting of the scoring asked for, the others as they were.
    const target = labTarget(r({ scoring: 'evened', settings: { margins: { products: 0.1 }, pooling: 0.3 } }), AXIS_LIST, STARTING_AXIS_TUNING);
    expect(target).toMatchObject({ list: AXIS_LIST, notes: [], tuning: { scoring: 'evened', settings: { raw: STARTING_AXIS_SETTINGS.raw, evened: { ...STARTING_AXIS_SETTINGS.evened, margins: { products: 0.1 }, pooling: 0.3 } } } });
    // A list with a description gone: its weight is dropped, and named.
    const fewer = { categories: AXIS_LIST.categories.map((c) => (c.id === 'parcels' ? { ...c, descriptions: ['a cardboard delivery box'] } : c)), exceptions: [] };
    const tuned = { ...STARTING_AXIS_TUNING, settings: { ...STARTING_AXIS_TUNING.settings, raw: { ...STARTING_AXIS_SETTINGS.raw, descriptionWeights: { 'a shipping label on a parcel': 0.01 } } } };
    expect(labTarget(r({ list: fewer }), AXIS_LIST, tuned)).toMatchObject({ list: fewer, notes: ['Dropped the raw weight for “a shipping label on a parcel”, no longer in the list.'] });
    // A list the page couldn't keep, and settings that aren't numbers: refused.
    expect(labTarget(r({ list: { categories: [], exceptions: [] } }), AXIS_LIST, STARTING_AXIS_TUNING)).toEqual({ problem: expect.stringContaining('The list needs at least one subject.') });
    expect(labTarget(r({ settings: { pooling: 'lots' } }), AXIS_LIST, STARTING_AXIS_TUNING)).toEqual({ problem: 'The saved settings have no number for pooling' });
    // Writing taken out of every fingerprint (2026-11-28): raw scores only.
    const writing = { label: 'Writing', toward: ['a photo with writing on it'], away: ['a photo'], strength: 1 };
    expect(labTarget(r({ settings: { removed: [writing] } }), AXIS_LIST, STARTING_AXIS_TUNING)).toMatchObject({ tuning: { settings: { raw: { removed: [writing] } } } });
    expect(labTarget(r({ settings: { removed: [{ ...writing, toward: [] }] } }), AXIS_LIST, STARTING_AXIS_TUNING)).toEqual({ problem: 'The saved raw directions taken out can\'t be used: Writing needs descriptions in "toward" and in "away"' });
    expect(labTarget(r({ scoring: 'evened', settings: { removed: [writing] } }), AXIS_LIST, STARTING_AXIS_TUNING)).toEqual({ problem: 'Directions can only be taken out of raw scores' });
    // The face vote (2026-11-29): set by the lab like any setting, raw scores only.
    const faces = { weight: 1, fullAt: 0.05, minCertainty: 0.85, minSize: 0.01, maxCut: 0.3 };
    expect(labTarget(r({ settings: { faces } }), AXIS_LIST, STARTING_AXIS_TUNING)).toMatchObject({ tuning: { settings: { raw: { faces } } } });
    expect(labTarget(r({ settings: { faces: { ...faces, maxCut: 3 } } }), AXIS_LIST, STARTING_AXIS_TUNING)).toEqual({ problem: expect.stringContaining('most cut off must be from 0 to 1') });
    expect(labTarget(r({ scoring: 'evened', settings: { faces } }), AXIS_LIST, STARTING_AXIS_TUNING)).toEqual({ problem: 'The face vote works on raw scores only' });
  });

  it('counts every category before and after, and picks the categories to review', () => {
    const products = cat('products', 'subject', 'clutter', ['a product on a shelf']);
    const people = cat('people', 'subject', 'keep', ['a selfie']);
    const shops = cat('shops', 'setting', 'neutral', ['a supermarket aisle']);
    const list = [products, people, shops];
    const scored: ScoredAxis[] = list.map((category, i) => ({ category, vectors: [v(...list.map((_, j) => (i === j ? 1 : 0)))] }));
    const rows: [string, Float32Array][] = [['a', v(0.7, 0.4, 0.6)], ['b', v(0.62, 0.6, 0.6)]];
    const photos = new Map(rows.map(([k]) => [k, { eligible: true, approved: false }]));
    const count = (margin: number) => countAxes(rows.map(([k, row]) => matchAxes(mk(k), row, scored, apart(3), { ...PLAIN_AXIS_SETTINGS.raw, subject: { minScore: 0, margin } })), list, [], photos, PLAIN_AXIS_SETTINGS.raw);
    // b: Products 0.62, People 0.60. With a minimum lead of 0.05 People is heard and keeps it; with 0.01, Products counts.
    expect(labCategoryLines(count(0.05), count(0.01))).toEqual([
      { id: 'products', label: 'Products', axis: 'subject', verdict: 'clutter', before: 1, after: 2, closeCallsAfter: 0 },
      { id: 'people', label: 'People', axis: 'subject', verdict: 'keep', before: 1, after: 0, closeCallsAfter: 0 },
    ]);
    expect(labReviewIds('all', count(0.01))).toEqual(['products']);
    expect(labReviewIds(['products'], count(0.01))).toEqual(['products']);
    expect(() => labReviewIds(['people'], count(0.01))).toThrow('"review" names what isn\'t a clutter category or form: people');
    expect(labRefusal('r9', ['why'])).toMatchObject({ id: 'r9', state: 'refused', problems: ['why'], applied: false });
    // A selfie in a shop, made clutter by an exception: People by the exception is a line of its own beside People's (2026-12-04).
    const selfies: [string, Float32Array][] = [['selfie', v(0.3, 0.7, 0.6)], ['another', v(0.3, 0.7, 0.6)]];
    const selfiePhotos = new Map(selfies.map(([k]) => [k, { eligible: true, approved: false }]));
    const counted = (exceptions: { subject: string; setting: string; verdict: 'clutter' | 'keep' }[]) => countAxes(selfies.map(([k, row]) => matchAxes(mk(k), row, scored, apart(3), PLAIN_AXIS_SETTINGS.raw)), list, exceptions, selfiePhotos, PLAIN_AXIS_SETTINGS.raw);
    expect(labCategoryLines(counted([]), counted([{ subject: 'people', setting: 'shops', verdict: 'clutter' }]))).toEqual([
      // The clutter ones largest first, as the counts list them.
      { id: 'people', label: 'People (by an exception)', axis: 'subject', verdict: 'clutter', before: null, after: 2, closeCallsAfter: 0 },
      { id: 'products', label: 'Products', axis: 'subject', verdict: 'clutter', before: 0, after: 0, closeCallsAfter: 0 },
      { id: 'people', label: 'People', axis: 'subject', verdict: 'keep', before: 2, after: 0, closeCallsAfter: 0 },
    ]);
    expect(labReviewIds('all', counted([{ subject: 'people', setting: 'shops', verdict: 'clutter' }]))).toEqual(['people']);
  });
});
