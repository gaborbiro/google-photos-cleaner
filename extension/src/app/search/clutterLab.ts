// The lab folder of the developer page (dev-clutter.html): a folder in the project (lab/, git-ignored)
// that the page watches, so a coding agent can tune the subjects and settings on its own. The agent
// writes request.json; the page applies it to the library with the real AI model, and writes back
// result-<id>.json, numbered contact sheets of the photos the change moves, and review files. Nothing
// is trashed from here, and no photo keys or addresses are written: photos are only numbered.

import { countKey, readAxisTuning, type AxisCategory, type AxisCounts, type AxisList, type AxisSettings, type AxisTuning } from './clutterAxes';
import { readAxisList } from './clutterEdits';
import type { CategoryCount, Scoring } from './clutter';
import type { BlindEdit, EdgeScore, LabelScores } from './clutterLabels';

/**
 * What the agent asks for. [list]: the whole list of subjects, settings and forms to use (as
 * clutterAxes.ts's AXIS_LIST), or null to keep the page's. [scoring]: the scoring to switch to, or null
 * to keep it. [settings]: fields of that scoring's settings to replace (a field replaces the whole of
 * it, e.g. all of `margins`). [apply]: keep the change on the page afterwards, as Apply does; otherwise
 * it is only measured. [review]: the categories (ids) to save review files for, with the change.
 * [labelSheets]: contact sheets of the labelled photos offered wrongly and missed, by kind, with the change.
 * [blind]: how many labelled photos to draw as numbered contact sheets (blind-NN.png) for the agent to label
 * without seeing the user's answers, which go apart into blind-answers.json (clutterLabels.ts blindSample); 0 for none.
 * [relabel]: new answers for photos of an earlier blind request ([from], its id), by their numbers there, which the page
 * saves as the user's labels; for when the user asks the agent to relabel them (2026-11-26). Null for none.
 * [zoom]: photos of an earlier blind request by number, drawn larger ([size] px a side) as zoom-NN.png, for a closer look
 * at what a 192 px sheet hides (a cat in a dark window). Null for none.
 * [exportList]: write the page's list (list.json, as AXIS_LIST) and tuning (tuning.json, as STARTING_AXIS_TUNING) as
 * they are in this browser, to ship them; only descriptions and numbers, nothing about photos.
 * [draw]: photos for the agent to label (clutterLabels.ts agentSample), none it labelled yet: [kind] "random" from the
 * whole library or "edge" from each category's edge, as numbered sheets draw-NN.png; no answers, no keys. Null for none.
 * [agentLabel]: the agent's answers for a draw ([from]) by number, kept apart from the user's labels. Null for none.
 * [open]: open photo [number] of a draw (blind, the agent's, or a label sheet's "<id>-labels") in Google Photos, for the
 * user to find it there; the key goes only to the browser. Null for none.
 * [faces]: a trial of the face model (2026-11-28): that many photos drawn at random, with the faces it finds drawn
 * on numbered sheets, largest face first, and those it finds none in; nothing is stored or used. 0 for none.
 * [faceLabels]: the face model on that many labelled photos (both labellers', keep or clutter; 2026-11-28), each one's
 * answer, kind and the categories that offer it beside the faces found (face-labels.json, by number, no keys), to see
 * whether face size tells keepers apart; nothing is stored or used. 0 for none.
 * [findFaces]: look for faces in every photo not looked at yet before measuring (kept in the page's cache), so the face vote
 * ([AxisSettings.faces]) counts them all; refused if stopped before the end.
 * [exportPhotos]: write every photo's numbers as photos.json (newest first: fingerprint, taken time, quality, faces found or
 * null), no keys, links or images, to test the sorting on a real library (test/app/sortingStability.test.ts).
 * [holdout]: leave the user's random labels out of everything the result says, so tuning can't be fitted to them.
 */
export interface LabRequest {
  id: string;
  list: AxisList | null;
  scoring: Scoring | null;
  settings: Partial<AxisSettings> | null;
  apply: boolean;
  review: string[] | 'all';
  labelSheets: boolean;
  blind: number;
  relabel: { from: string; labels: BlindEdit[] } | null;
  zoom: { from: string; numbers: number[]; size: number } | null;
  exportList: boolean;
  exportPhotos: boolean;
  draw: { kind: 'random' | 'edge'; size: number } | null;
  agentLabel: { from: string; labels: BlindEdit[] } | null;
  holdout: boolean;
  open: { from: string; number: number } | null;
  faces: number;
  faceLabels: number;
  findFaces: boolean;
  /**
   * [moveKind]: every labeller's labels of kind [from] given kind [to], a category in the list, their verdict, date and
   * source kept: for a category merged into another (2026-12-02: Screen photos into Screenshots). Null for none.
   */
  moveKind: { from: string; to: string } | null;
  /**
   * [agentKind]: the photos the agent labelled with [kind], as numbered sheets (draw-NN.png), remembered as a draw under
   * the request's id, so [agentLabel] can relabel them by number (2026-12-02: photos of screens it labelled Screenshots).
   * Null for none.
   */
  agentKind: { kind: string } | null;
  /**
   * [qualityLabels]: every labelled photo that may be trashed (both labellers', keep or clutter) beside the quality the
   * scan measured of it (sharpness, brightness, near-black and near-white shares) and what each tag's best form leads by
   * (quality-labels.json, by number, no keys; 2026-12-04), to see whether the numbers tell accidental shots from intended
   * photos where the AI model alone can't. Kept as a draw "<id>-quality", to open or zoom on one. Nothing is changed.
   */
  qualityLabels: boolean;
  /**
   * [answerTimes]: your answers given in a photo opened large since that day (local midnight, ms), oldest first, with the
   * seconds between them (answers.json, by number, no keys; 2026-12-04, to find those ← and → saved by mistake). Kept
   * as a draw "<id>-answers", to open or zoom on one. Null for none; nothing is changed.
   */
  answerTimes: number | null;
  /**
   * [googleScreenshots]: Google's own screenshot album (read by the scan) beside the Screenshots tag (2026-12-07):
   * google-screenshots.json with the counts, and numbered sheets of Google's screenshots the tag misses
   * (google-missed-NN.png, captioned with what the tag came to) and of what only the tag offers in Google's period
   * (tag-only-NN.png). Kept as draws "<id>-google-missed" and "<id>-tag-only", to open or zoom on one. Nothing is changed.
   */
  googleScreenshots: boolean;
  /**
   * [shotMeasures]: every labelled photo that may be trashed (both labellers', keep or clutter) where [form] leads its
   * tag or is behind its best by less than [window], with its preview measured (ai/shotMeasures.ts: whether the edges
   * run one way, how much is in it) beside the quality the scan measured (shot-measures.json, by number, no keys;
   * 2026-12-09, to see what tells the accidental shots the AI model misses). Kept as a draw "<id>-shots", to open or
   * zoom on one. Null for none; nothing is changed.
   */
  shotMeasures: { form: string; window: number } | null;
}

/** The most labelled photos one [LabRequest.faceLabels] looks for faces in. */
export const FACE_LABELS_MAX = 5000;

/** [text] (request.json) as a request, or why it can't be one, as the result file says it. */
export function readLabRequest(text: string): { request: LabRequest } | { problem: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { problem: `request.json isn't JSON (${error instanceof Error ? error.message : String(error)})` };
  }
  const r = raw as Record<string, unknown> | null;
  if (typeof r !== 'object' || r === null) return { problem: 'request.json must be an object' };
  if (typeof r.id !== 'string' || r.id.trim() === '' || !/^[\w.-]+$/.test(r.id)) return { problem: 'request.json needs an "id" of letters, digits, ".", "-" or "_"' };
  if (r.scoring !== undefined && r.scoring !== null && r.scoring !== 'raw' && r.scoring !== 'evened') return { problem: '"scoring" must be "raw" or "evened"' };
  if (r.settings !== undefined && r.settings !== null && (typeof r.settings !== 'object' || Array.isArray(r.settings))) return { problem: '"settings" must be an object of settings fields' };
  if (r.apply !== undefined && typeof r.apply !== 'boolean') return { problem: '"apply" must be true or false' };
  if (r.labelSheets !== undefined && typeof r.labelSheets !== 'boolean') return { problem: '"labelSheets" must be true or false' };
  if (r.exportList !== undefined && typeof r.exportList !== 'boolean') return { problem: '"exportList" must be true or false' };
  if (r.exportPhotos !== undefined && typeof r.exportPhotos !== 'boolean') return { problem: '"exportPhotos" must be true or false' };
  if (r.holdout !== undefined && typeof r.holdout !== 'boolean') return { problem: '"holdout" must be true or false' };
  if (r.findFaces !== undefined && typeof r.findFaces !== 'boolean') return { problem: '"findFaces" must be true or false' };
  if (r.qualityLabels !== undefined && typeof r.qualityLabels !== 'boolean') return { problem: '"qualityLabels" must be true or false' };
  if (r.googleScreenshots !== undefined && typeof r.googleScreenshots !== 'boolean') return { problem: '"googleScreenshots" must be true or false' };
  const answerTimesDay = r.answerTimes ?? null;
  const answerTimes = typeof answerTimesDay === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(answerTimesDay) : null;
  if (answerTimesDay !== null && answerTimes === null) return { problem: '"answerTimes" must be a day, "YYYY-MM-DD"' };
  if (r.faces !== undefined && !(Number.isInteger(r.faces) && (r.faces as number) >= 0 && (r.faces as number) <= BLIND_MAX)) return { problem: `"faces" must be a whole number from 0 to ${BLIND_MAX}` };
  if (r.faceLabels !== undefined && !(Number.isInteger(r.faceLabels) && (r.faceLabels as number) >= 0 && (r.faceLabels as number) <= FACE_LABELS_MAX)) return { problem: `"faceLabels" must be a whole number from 0 to ${FACE_LABELS_MAX}` };
  const draw = r.draw as Record<string, unknown> | null | undefined;
  if (draw !== undefined && draw !== null && (typeof draw !== 'object' || (draw.kind !== 'random' && draw.kind !== 'edge') || !Number.isInteger(draw.size) || (draw.size as number) < 1 || (draw.size as number) > BLIND_MAX)) {
    return { problem: `"draw" must be { "kind": "random" or "edge", "size": 1 to ${BLIND_MAX} }` };
  }
  const open = r.open as Record<string, unknown> | null | undefined;
  if (open !== undefined && open !== null && (typeof open !== 'object' || typeof open.from !== 'string' || !/^[\w.-]+$/.test(open.from) || !Number.isInteger(open.number) || (open.number as number) < 1)) {
    return { problem: '"open" must be { "from": the id of a draw, "number": its number on the sheet }' };
  }
  const agentLabel = r.agentLabel === undefined || r.agentLabel === null ? null : readRelabel(r.agentLabel, 'agentLabel');
  if (typeof agentLabel === 'string') return { problem: agentLabel };
  if (r.blind !== undefined && !(Number.isInteger(r.blind) && (r.blind as number) >= 0 && (r.blind as number) <= BLIND_MAX)) return { problem: `"blind" must be a whole number from 0 to ${BLIND_MAX}` };
  const relabel = r.relabel === undefined || r.relabel === null ? null : readRelabel(r.relabel);
  if (typeof relabel === 'string') return { problem: relabel };
  const zoom = r.zoom === undefined || r.zoom === null ? null : readZoom(r.zoom);
  if (typeof zoom === 'string') return { problem: zoom };
  const moveKind = r.moveKind as Record<string, unknown> | null | undefined;
  if (moveKind !== undefined && moveKind !== null && (typeof moveKind !== 'object' || typeof moveKind.from !== 'string' || typeof moveKind.to !== 'string' || moveKind.from === '' || moveKind.from === moveKind.to)) {
    return { problem: '"moveKind" must be { "from": a kind, "to": another kind }' };
  }
  const agentKind = r.agentKind as Record<string, unknown> | null | undefined;
  if (agentKind !== undefined && agentKind !== null && (typeof agentKind !== 'object' || typeof agentKind.kind !== 'string' || agentKind.kind === '')) {
    return { problem: '"agentKind" must be { "kind": a kind }' };
  }
  const shots = r.shotMeasures as Record<string, unknown> | null | undefined;
  if (shots !== undefined && shots !== null && (typeof shots !== 'object' || typeof shots.form !== 'string' || shots.form === '' || typeof shots.window !== 'number' || !(shots.window > 0 && shots.window <= 1))) {
    return { problem: '"shotMeasures" must be { "form": a form\'s id, "window": how far behind its tag\'s best, above 0 and at most 1 }' };
  }
  const review = r.review === undefined ? [] : r.review;
  if (review !== 'all' && !(Array.isArray(review) && review.every((x) => typeof x === 'string'))) return { problem: '"review" must be "all" or a list of category ids' };
  if (r.list !== undefined && r.list !== null && (typeof r.list !== 'object' || Array.isArray(r.list))) return { problem: '"list" must be a list like AXIS_LIST: { categories, exceptions }' };
  return {
    request: {
      id: r.id,
      list: (r.list as AxisList | undefined) ?? null,
      scoring: (r.scoring as Scoring | undefined) ?? null,
      settings: (r.settings as Partial<AxisSettings> | undefined) ?? null,
      apply: r.apply === true,
      review: review as string[] | 'all',
      labelSheets: r.labelSheets === true,
      blind: (r.blind as number | undefined) ?? 0,
      relabel,
      zoom,
      exportList: r.exportList === true,
      exportPhotos: r.exportPhotos === true,
      draw: draw ? { kind: draw.kind as 'random' | 'edge', size: draw.size as number } : null,
      agentLabel,
      holdout: r.holdout === true,
      open: open ? { from: open.from as string, number: open.number as number } : null,
      faces: (r.faces as number | undefined) ?? 0,
      faceLabels: (r.faceLabels as number | undefined) ?? 0,
      findFaces: r.findFaces === true,
      moveKind: moveKind ? { from: moveKind.from as string, to: moveKind.to as string } : null,
      agentKind: agentKind ? { kind: agentKind.kind as string } : null,
      qualityLabels: r.qualityLabels === true,
      googleScreenshots: r.googleScreenshots === true,
      shotMeasures: shots ? { form: shots.form as string, window: shots.window as number } : null,
      answerTimes: answerTimes ? new Date(+answerTimes[1]!, +answerTimes[2]! - 1, +answerTimes[3]!).getTime() : null,
    },
  };
}

/** The most photos one zoom draws, and the sizes it draws them at (px a side). */
export const ZOOM_MAX = 24;
export const ZOOM_SIZES = { min: 192, max: 1024 };

/** [raw] as a request's zoom, or why it can't be one. */
function readZoom(raw: unknown): LabRequest['zoom'] | string {
  const shape = `"zoom" must be { "from": the id of a blind request, "numbers": 1 to ${ZOOM_MAX} different numbers, "size": ${ZOOM_SIZES.min} to ${ZOOM_SIZES.max} }`;
  const r = raw as Record<string, unknown> | null;
  if (typeof r !== 'object' || r === null || Array.isArray(r) || typeof r.from !== 'string' || !/^[\w.-]+$/.test(r.from)) return shape;
  const numbers = r.numbers;
  if (!Array.isArray(numbers) || numbers.length === 0 || numbers.length > ZOOM_MAX || !numbers.every((n) => Number.isInteger(n) && n >= 1) || new Set(numbers).size !== numbers.length) return shape;
  if (!Number.isInteger(r.size) || (r.size as number) < ZOOM_SIZES.min || (r.size as number) > ZOOM_SIZES.max) return shape;
  return { from: r.from, numbers: numbers as number[], size: r.size as number };
}

/** [raw] as a request's relabel, or why it can't be one. */
function readRelabel(raw: unknown, field = 'relabel'): LabRequest['relabel'] | string {
  const shape = `"${field}" must be { "from": the id of a blind request, "labels": [{ "number", "verdict": "keep", "clutter" or "unsure", "kind": an id or null }] }`;
  const r = raw as Record<string, unknown>;
  if (typeof r !== 'object' || r === null || Array.isArray(r) || typeof r.from !== 'string' || !/^[\w.-]+$/.test(r.from) || !Array.isArray(r.labels) || r.labels.length === 0) return shape;
  const labels: BlindEdit[] = [];
  for (const raw of r.labels as unknown[]) {
    const e = raw as Record<string, unknown> | null;
    if (typeof e !== 'object' || e === null || !Number.isInteger(e.number) || (e.number as number) < 1) return shape;
    if (e.verdict !== 'keep' && e.verdict !== 'clutter' && e.verdict !== 'unsure') return shape;
    if (e.kind !== undefined && e.kind !== null && typeof e.kind !== 'string') return shape;
    labels.push({ number: e.number as number, verdict: e.verdict, kind: (e.kind as string | undefined) ?? null });
  }
  if (new Set(labels.map((l) => l.number)).size !== labels.length) return `"${field}" names a number twice`;
  return { from: r.from, labels };
}

/**
 * The list and tuning [request] asks for, from the page's [list] and [tuning], checked as the page
 * checks what it keeps (readAxisList, readAxisTuning): refused with the reasons when the list can't be
 * used; [notes] name weights dropped for what the list no longer has.
 */
export function labTarget(request: LabRequest, list: AxisList, tuning: AxisTuning): { list: AxisList; tuning: AxisTuning; notes: string[] } | { problem: string } {
  let target = list;
  if (request.list) {
    const read = readAxisList(JSON.stringify(request.list), list);
    if (read.notes.length > 0) return { problem: read.notes.join(' ') };
    target = read.list;
  }
  const scoring = request.scoring ?? tuning.scoring;
  const merged = { scoring, settings: { ...tuning.settings, [scoring]: { ...tuning.settings[scoring], ...(request.settings ?? {}) } } };
  try {
    const read = readAxisTuning(JSON.stringify(merged), target.categories);
    return { list: target, tuning: read.tuning, notes: read.notes };
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
}

/** The ids of the categories to review: every clutter category and form with photos, or those asked for, which must be in the list. */
export function labReviewIds(review: LabRequest['review'], counts: AxisCounts): string[] {
  const all = [...counts.forms, ...counts.clutter].filter((c) => c.trashable.length > 0 || c.justMissed.length > 0).map((c) => c.category.id);
  if (review === 'all') return all;
  const known = new Set([...counts.forms, ...counts.clutter].map((c) => c.category.id));
  const unknown = review.filter((id) => !known.has(id));
  if (unknown.length > 0) throw new Error(`"review" names what isn't a clutter category or form: ${unknown.join(', ')}`);
  return review;
}

/** One category's line in a result: its photos before the change and after (those Search would offer), and its close calls. */
export interface LabCategoryLine {
  id: string;
  label: string;
  axis: AxisCategory['axis'];
  verdict: AxisCategory['verdict'];
  before: number | null;
  after: number | null;
  closeCallsAfter: number | null;
}

/**
 * Every clutter, form and keep category before and after, by id and verdict ([countKey]: People keeps, and People by an
 * exception, are two lines); null where it isn't in that list.
 */
export function labCategoryLines(before: AxisCounts, after: AxisCounts): LabCategoryLine[] {
  const all = (c: AxisCounts) => [...c.forms, ...c.clutter, ...c.keepers];
  const was = new Map(all(before).map((c) => [countKey(c), c]));
  const now = new Map(all(after).map((c) => [countKey(c), c]));
  const keys = [...new Set([...all(after), ...all(before)].map(countKey))];
  return keys.map((key) => {
    const c = (now.get(key) ?? was.get(key))!.category as AxisCategory;
    const size = (x: CategoryCount | undefined) => (x ? x.trashable.length : null);
    return { id: c.id, label: c.label, axis: c.axis, verdict: c.verdict, before: size(was.get(key)), after: size(now.get(key)), closeCallsAfter: now.get(key)?.closeCalls ?? null };
  });
}

/** A group of photos the change moves, numbered as on its contact sheet. */
export interface LabMoveGroup {
  /** "leave products", "join memes", "move". */
  key: string;
  title: string;
  /** The contact sheet's file name, or null when there are no photos. */
  sheet: string | null;
  photos: { number: number; caption: string }[];
  /** How many there are in all; only the first [LAB_SHEET_MAX] are on the sheet. */
  total: number;
}

/** The most photos of a moved group on its contact sheet: enough to judge a change, few enough to read cheaply. */
export const LAB_SHEET_MAX = 24;

/** The most photos a blind request draws ([LabRequest.blind]). */
export const BLIND_MAX = 500;

/** What the result file says: the request, what it did, and where its files are. */
export interface LabResult {
  id: string;
  /** "done", or "refused" with [problems]. */
  state: 'done' | 'refused';
  problems: string[];
  notes: string[];
  applied: boolean;
  scoring: Scoring | null;
  totals: { before: string; after: string } | null;
  categories: LabCategoryLine[];
  moves: LabMoveGroup[];
  /** The review files written, by category id. */
  reviews: string[];
  /** The suggestions scored against the user's labels (clutterLabels.ts), before and after; null with no labels yet. */
  labels: { before: LabelScores; after: LabelScores } | null;
  /** With [LabRequest.labelSheets]: the labelled photos offered wrongly, and missed by kind, after the change. */
  labelGroups: LabMoveGroup[];
  /**
   * The same scores for parts of the labels (clutterLabels.ts labelParts): [random], those drawn at random from
   * the library, for its precision and recall; [a] and [b], every label in two fixed halves, so a change tuned
   * looking at one half can be checked on the other. Null with no labels yet.
   */
  labelParts: { random: LabelPart; a: LabelPart; b: LabelPart } | null;
  /** Each clutter category and form at its edge after the change (clutterLabels.ts edgeScores); null with no labels yet. */
  edge: EdgeScore[] | null;
  /** Whether the user's random labels were left out of [labels], [labelParts], [edge] and [both] ([LabRequest.holdout]). */
  holdout: boolean;
  /** The same scores against the agent's labels, all and random; null with none. */
  agent: { all: LabelPart; random: LabelPart } | null;
  /** Against both labellers' together (the user's answer where both labelled a photo), and the edges by them. */
  both: LabelPart | null;
  edgeBoth: EdgeScore[] | null;
}

/** A part of the labels scored before and after a change. */
export interface LabelPart {
  before: LabelScores;
  after: LabelScores;
}

/** A refused request's result. */
export function labRefusal(id: string, problems: string[]): LabResult {
  return { id, state: 'refused', problems, notes: [], applied: false, scoring: null, totals: null, categories: [], moves: [], reviews: [], labels: null, labelGroups: [], labelParts: null, edge: null, holdout: false, agent: null, both: null, edgeBoth: null };
}
