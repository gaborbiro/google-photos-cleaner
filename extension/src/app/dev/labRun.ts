// A lab request carried out on the developer clutter page: request.json, written by a coding agent into the lab
// folder, applied to the library as the page has it; result.json and its sheets and review files written back.
// (The request and the result are read and written by search/clutterLab.ts.)

import { packFingerprints } from '../categories/fingerprints';
import { axisBreakdown, axisCaption, axisEffects, axisGroups, countAxes, reviewText, type AxisCategory, type AxisLists, type AxisMatch, type AxisTuning, type ReviewPhoto, tagOf, type AxisCounts } from '../search/clutterAxes';
import { compareScreenshots, otherDocumentAlbums, screenshotComparisonSummary } from '../search/googleScreenshots';
import { IndexedDbInventoryStore } from '../scan/inventoryStore';
import { OpPhotosSource, SCREENSHOTS_DOCUMENT_KIND } from '../scan/source';
import { runPageOp } from '../shared/pageOps';
import { shippedDifferences } from '../search/clutterEdits';
import { offeredIn, edgeScores, labelExamples, labelParts, OTHER_KIND, isLabelKind, blindSample, blindDrawOf, relabelBlind, rememberBlindDraw, sameBlindDraw, agentSample, faceLabelPhotos, qualityLabelRows, shotCandidates, shotMeasureRows, bothLabels, isRandomDraw, withoutRandom, scoreLabels, type BlindAnswer, type Labels } from '../search/clutterLabels';
import { AGENT, answered, drawnAtRandom, labelsOf, movedKind, viewerAnswerRows, YOU, type LabelBook } from '../search/labelBook';
import { agentLabelledAs } from '../search/labelReview';
import { LAB_SHEET_MAX, labCategoryLines, labRefusal, labReviewIds, labTarget, type LabMoveGroup, type LabRequest, type LabResult } from '../search/clutterLab';
import { matchLibrary } from '../search/clutterTrips';
import { FACE_INPUT, largestFace, type Face } from '../ai/faces';
import { findFaces } from '../ai/faceModel';
import { measureShot, pixelsOf, type ShotMeasures } from '../ai/shotMeasures';
import { PREVIEW_SIZE_PX } from '../ai/model';
import type { Preview } from './clutterUi';
import { byMediaKey } from './devKeys';
import type { MediaKey } from '../../shared/ids';
import { BLIND_DRAWS_KEY, SIDE_ROWS, type Deps, type AxisWorked, described, describe, describeWords, describeRemoved, facesFound, facesOf, facedBy, scoresOf, work, type AxisList } from './axesWork';
import { SHEET_CELL, GOOGLE_SHEETS_MAX, ZOOM_COLUMNS, FACE_CELL, FACE_COLUMNS, FACE_PER_SHEET, ZOOM_PER_SHEET, contactSheet, reviewFiles, type WritableFolder, writeFile, type LabConnection } from './labFiles';
import { settingsSummary } from './axesModel';
import type { Dispatch, SetStateAction } from 'react';

/** What a lab request reads of the page, and changes on it when it is applied ([AxesPage]'s state). */
export interface LabPage {
  worked: AxisWorked | null;
  deps: Deps | null;
  matches: AxisMatch[] | null;
  counts: AxisCounts | null;
  list: AxisList;
  tuning: AxisTuning;
  setLab: Dispatch<SetStateAction<LabConnection>>;
  /** Looks for faces in [keys] not looked at yet; how many were gone through. */
  lookForFaces: (keys: readonly string[], say: (done: number, of: number) => void) => Promise<number>;
  /** The categories the matches name descriptions of: People with the face's vote when it is on. */
  matchedCategories: readonly AxisCategory[];
  /** Your labels and the agent's, with near-duplicates' copied in. */
  seen: Labels;
  agentSeen: Labels;
  preview: Preview;
  /** The categories the photos were scored against. */
  inUse: readonly AxisCategory[];
  account: string | null;
  /** The label book as kept, null when it can't be read; [book]: the same, or an empty one. */
  labelBook: LabelBook | null;
  book: LabelBook;
  changeBook: (change: (book: LabelBook) => LabelBook) => void;
  setList: Dispatch<SetStateAction<AxisList>>;
  setWorked: Dispatch<SetStateAction<AxisWorked | null>>;
  setTuning: Dispatch<SetStateAction<AxisTuning>>;
}

/** Carries out [request] against the library as it is now; writes <id>/result.json and its contact sheets and review files. */
export async function runLabRequest(page: LabPage, folder: WritableFolder, request: LabRequest): Promise<string> {
  const { worked, deps, matches, counts, list, tuning, setLab, lookForFaces, matchedCategories, seen, agentSeen, preview, inUse, account, labelBook, book, changeBook, setList, setWorked, setTuning } = page;
  const out = await folder.getDirectoryHandle(request.id, { create: true });
  const refuse = async (problems: string[]) => {
    await writeFile(out, 'result.json', JSON.stringify(labRefusal(request.id, problems), null, 2));
    return `${request.id}: refused (${problems.join(' ')})`;
  };
  // Only run when ready ([labReady], checked before): this guards the types, and a page that became busy since.
  if (!worked || !deps || !matches || !counts) throw new Error('The suggestions aren’t worked out');
  const target = labTarget(request, list, tuning);
  if ('problem' in target) return refuse([target.problem]);
  let afterWorked = worked;
  if (request.list) {
    const scored = await describe(deps, target.list.categories, (t) => setLab((l) => ({ ...l, message: `${request.id}: ${t}` })));
    afterWorked = await work(worked.photos, [...worked.rows.raw.keys()].map((key) => worked.photos.get(key)!), scored, (t) => setLab((l) => ({ ...l, message: `${request.id}: ${t}` })));
  }
  const afterScoring = target.tuning.scoring;
  const afterSettings = target.tuning.settings[afterScoring];
  // Faces for every photo first, when asked: the face vote counts a photo not looked at as without a face.
  if (request.findFaces) {
    const looked = await lookForFaces([...worked.photos.keys()], (done, of) => setLab((l) => ({ ...l, message: `${request.id}: looking for faces, ${done} of ${of}…` })));
    if (looked < worked.photos.size) return refuse([`Looking for faces was stopped after ${looked} of ${worked.photos.size} photos.`]);
  }
  await describeRemoved(deps, target.tuning, (t) => setLab((l) => ({ ...l, message: `${request.id}: ${t}` })));
  const afterScores = scoresOf(afterWorked, afterScoring, afterSettings);
  const afterRows = afterScores.rows;
  const photos = new Map([...worked.photos].map(([k, p]) => [k, { eligible: p.eligible, approved: p.approved }]));
  const afterMatches = matchLibrary(byMediaKey(afterRows), afterScores.scored, afterScores.overlap, afterSettings, byMediaKey(worked.photos), facedBy(afterSettings.faces)).matches;
  // The categories the matches name descriptions of: People with the face's vote when it is on.
  const afterCategories = afterScores.scored.map((s) => s.category);
  const afterCounts = countAxes(afterMatches, afterCategories, target.list.exceptions, photos, afterSettings);
  const lists: AxisLists = { before: matchedCategories, after: afterCategories, exceptions: { before: list.exceptions, after: target.list.exceptions } };
  const effects = axisEffects(matches, afterMatches, lists, photos);
  // The user's labels the result may speak of: without the random ones while they are held back (holdout), so the
  // tuning can't be fitted to them; they check it afterwards.
  const reported = request.holdout ? withoutRandom(seen) : seen;
  // The photos it moves: a numbered contact sheet per group, and their scores after the change as text.
  const afterLine = settingsSummary(afterScoring, afterSettings, target.list.categories, false);
  const groups = [
    ...axisGroups(effects.leaves, lists.before, (c) => c.before.category!).map((g) => ({ key: `leave-${g.key}`, title: `Leave ${g.title}`, changes: g.changes })),
    ...axisGroups(effects.joins, lists.after, (c) => c.after.category!).map((g) => ({ key: `join-${g.key}`, title: `Join ${g.title}`, changes: g.changes })),
    ...(effects.moves.length > 0 ? [{ key: 'move', title: `Moved between suggestions · ${effects.moves.length}`, changes: effects.moves }] : []),
  ];
  let number = 0;
  const moved: ReviewPhoto[] = [];
  const moves: LabMoveGroup[] = [];
  for (const g of groups) {
    setLab((l) => ({ ...l, message: `${request.id}: drawing ${g.title}…` }));
    const shown = g.changes.slice(0, LAB_SHEET_MAX).map((change) => ({ change, number: ++number }));
    const sheet = [];
    for (const { change, number: n } of shown) {
      const thumbUrl = worked.photos.get(change.mediaKey)?.thumbUrl ?? null;
      sheet.push({ number: n, url: thumbUrl ? await preview(thumbUrl, SHEET_CELL) : null });
      const caption = axisCaption(change, lists).map((p) => p.text).join('');
      moved.push({ number: n, sample: g.title, caption, breakdown: axisBreakdown(afterRows.get(change.mediaKey)!, afterScores.scored, afterScores.overlap, afterSettings, target.list.exceptions, SIDE_ROWS, facesOf(change.mediaKey)) });
    }
    const name = sheet.length > 0 ? `${g.key}.png` : null;
    if (name) await writeFile(out, name, await contactSheet(sheet));
    const numbers = new Set(shown.map((s) => s.number));
    moves.push({ key: g.key, title: g.title, sheet: name, photos: moved.filter((p) => numbers.has(p.number)).map((p) => ({ number: p.number, caption: p.caption })), total: g.changes.length });
  }
  if (moved.length > 0) await writeFile(out, 'moves.txt', reviewText(`What ${request.id} moves`, afterLine, moved));
  // The labelled photos behind the scores, with the change: offered though kept, and clutter missed, by kind (most first).
  const labelGroups: LabMoveGroup[] = [];
  // Both labellers' (the user's answer where both labelled a photo), as tuning is measured against both (2026-11-27).
  const sheetLabels = bothLabels(agentSeen, reported);
  if (request.labelSheets && Object.keys(sheetLabels).length > 0) {
    const examples = labelExamples(afterMatches, target.list.categories, target.list.exceptions, photos, sheetLabels);
    const kindName = (kind: string) => target.list.categories.find((c) => c.id === kind)?.label ?? (kind === OTHER_KIND ? 'kind missing' : 'kind unspecified');
    const numbered: string[] = [];
    const sheets = [
      { key: 'label-wrong', title: 'Offered, labelled keep', keys: examples.wrong },
      ...Object.entries(examples.missed).sort((a, b) => b[1].length - a[1].length).map(([kind, keys]) => ({ key: `label-missed-${kind}`, title: `Missed: ${kindName(kind)}`, keys })),
      ...examples.misfiled.map((g) => ({ key: `label-misfiled-${g.key}`, title: `Offered by ${kindName(g.offeredBy)}, labelled ${kindName(g.labelled)}`, keys: g.keys })),
    ].filter((s) => s.keys.length > 0);
    let n = 0;
    const looked: ReviewPhoto[] = [];
    for (const s of sheets) {
      setLab((l) => ({ ...l, message: `${request.id}: drawing ${s.title}…` }));
      const shown = s.keys.slice(0, LAB_SHEET_MAX).map((k) => ({ key: k, number: ++n }));
      const sheet = [];
      for (const { key: k, number: num } of shown) {
        const thumbUrl = worked.photos.get(k)?.thumbUrl ?? null;
        sheet.push({ number: num, url: thumbUrl ? await preview(thumbUrl, SHEET_CELL) : null });
        looked.push({ number: num, sample: s.title, caption: '', breakdown: axisBreakdown(afterRows.get(k)!, afterScores.scored, afterScores.overlap, afterSettings, target.list.exceptions, SIDE_ROWS, facesOf(k)) });
      }
      await writeFile(out, `${s.key}.png`, await contactSheet(sheet));
      numbered.push(...shown.map((x) => x.key));
      labelGroups.push({ key: s.key, title: s.title, sheet: `${s.key}.png`, photos: shown.map((x) => ({ number: x.number, caption: '' })), total: s.keys.length });
    }
    if (looked.length > 0) await writeFile(out, 'labels.txt', reviewText(`Labelled photos ${request.id} gets wrong or misses`, afterLine, looked));
    // Kept like a blind draw, as "<id>-labels": its numbers can then be relabelled or opened (2026-11-27).
    localStorage.setItem(BLIND_DRAWS_KEY, rememberBlindDraw(localStorage.getItem(BLIND_DRAWS_KEY), `${request.id}-labels`, numbered));
  }
  // New answers for an earlier blind draw's photos, by number, which the user asked the agent to give: by the draw
  // kept in this browser, or drawn again when it is exactly as recorded (drawn before draws were kept).
  const notes = [...target.notes];
  if (afterScores.looked !== null) notes.push(`The face vote counted faces in ${afterScores.looked} of ${worked.photos.size} photos looked at; the others count as without a face.`);
  // The photos of an earlier blind draw, in their numbered order: as kept in this browser, or drawn again when it is
  // exactly as recorded (drawn before draws were kept); why not, when neither.
  const drawnKeys = async (from: string): Promise<string[] | string> => {
    const kept = blindDrawOf(localStorage.getItem(BLIND_DRAWS_KEY), from);
    if (kept !== null) return kept;
    let recorded: unknown;
    try {
      recorded = JSON.parse(await (await (await (await folder.getDirectoryHandle(from, { create: false })).getFileHandle('blind-answers.json', { create: false })).getFile()).text());
    } catch (error) {
      return `${from}/blind-answers.json couldn’t be read (${error instanceof Error ? error.message : String(error)}).`;
    }
    if (!Array.isArray(recorded)) return `${from}/blind-answers.json isn’t a list.`;
    const again = blindSample(matches, inUse, list.exceptions, photos, seen, recorded.length, from);
    if (!sameBlindDraw(recorded as BlindAnswer[], again.answers)) {
      return `${from} isn’t kept in this browser, and drawing it again gives other photos (labels were added or removed since), so its numbers no longer name the same photos.`;
    }
    localStorage.setItem(BLIND_DRAWS_KEY, rememberBlindDraw(localStorage.getItem(BLIND_DRAWS_KEY), from, again.keys));
    return again.keys;
  };
  // Every photo's numbers, to test the sorting on this library (2026-12-27): no keys, links or images.
  if (request.exportPhotos) {
    const ordered = [...worked.photos.values()].sort((a, b) => b.takenAtMs - a.takenAtMs);
    const vectors = packFingerprints(new Map(ordered.map((p, i) => [String(i).padStart(7, '0'), p.vector])));
    const photos = ordered.map((p, i) => ({ i, takenAtMs: p.takenAtMs, takenOffsetMs: p.takenOffsetMs, quality: p.quality, faces: facesOf(p.mediaKey) }));
    await writeFile(out, 'photos.json', JSON.stringify({ model: vectors.model, vectors: vectors.descriptions, photos }));
    notes.push(`Wrote ${ordered.length} photos' numbers (photos.json), newest first; ${photos.filter((p) => p.faces === null).length} have no faces looked for yet (send findFaces first to look).`);
  }
  // The list and tuning as this browser has them, to ship (2026-11-26).
  if (request.exportList) {
    await writeFile(out, 'list.json', JSON.stringify(list, null, 2));
    await writeFile(out, 'tuning.json', JSON.stringify(tuning, null, 2));
    // Its descriptions' fingerprints, shipped as static-app/category-fingerprints.json for the Categories tab
    // (2026-12-04), so users never load the text model for categories.
    const texts = list.categories.flatMap((c) => c.descriptions);
    await describeWords(deps, texts, (t) => setLab((l) => ({ ...l, message: `${request.id}: ${t}` })));
    await writeFile(out, 'fingerprints.json', JSON.stringify(packFingerprints(new Map(texts.map((t) => [t, described.get(t)!])))));
    notes.push('Wrote the list in use (list.json), its tuning (tuning.json) and its descriptions’ fingerprints (fingerprints.json).');
    // What shipping them would change for every user (2026-12-05): read before anything ships, so nothing
    // changes unseen (lab ship01 nearly merged the two checks into one that nobody had chosen).
    const differences = shippedDifferences(list, tuning);
    await writeFile(out, 'differences.txt', differences.length === 0 ? 'The same as what ships.\n' : `${differences.join('\n')}\n`);
    notes.push(differences.length === 0 ? 'The list and settings are what ships already (differences.txt).' : `They differ from what ships in ${differences.length} ways (differences.txt): ship only those the user chose.`);
  }
  if (request.zoom) {
    const keys = await drawnKeys(request.zoom.from);
    if (typeof keys === 'string') return refuse([`"zoom": ${keys}`]);
    const missing = request.zoom.numbers.filter((n) => keys[n - 1] === undefined);
    if (missing.length > 0) return refuse([`"zoom": ${missing.map((n) => `#${n}`).join(', ')} isn’t in the draw of ${keys.length}.`]);
    const { numbers, size } = request.zoom;
    for (let start = 0; start < numbers.length; start += ZOOM_PER_SHEET) {
      const page = start / ZOOM_PER_SHEET + 1;
      setLab((l) => ({ ...l, message: `${request.id}: drawing zoom sheet ${page}…` }));
      const sheet = [];
      for (const n of numbers.slice(start, start + ZOOM_PER_SHEET)) {
        const thumbUrl = worked.photos.get(keys[n - 1]!)?.thumbUrl ?? null;
        sheet.push({ number: n, url: thumbUrl ? await preview(thumbUrl, size) : null });
      }
      await writeFile(out, `zoom-${String(page).padStart(2, '0')}.png`, await contactSheet(sheet, size, ZOOM_COLUMNS));
    }
    notes.push(`Drew ${numbers.length} photos of ${request.zoom.from} at ${size} px.`);
  }
  // One photo of a draw opened in Google Photos, in a new tab, for the user to find it (2026-11-27).
  if (request.open) {
    const keys = await drawnKeys(request.open.from);
    if (typeof keys === 'string') return refuse([`"open": ${keys}`]);
    const key = keys[request.open.number - 1];
    if (key === undefined) return refuse([`"open": #${request.open.number} isn’t in the draw of ${keys.length}.`]);
    await chrome.tabs.create({ url: `https://photos.google.com/photo/${key}` });
    notes.push(`Opened #${request.open.number} of ${request.open.from} in Google Photos.`);
  }
  // The face model's trial (2026-11-28): random photos, the faces it finds drawn on them, largest first; nothing kept.
  if (request.faces > 0) {
    const keys = agentSample(afterMatches, afterCounts, photos, {}, 'random', request.faces, request.id);
    const found: { key: string; url: string | null; faces: Face[] }[] = [];
    for (const [i, key] of keys.entries()) {
      setLab((l) => ({ ...l, message: `${request.id}: looking for faces, ${i + 1} of ${keys.length}…` }));
      const thumbUrl = worked.photos.get(key)?.thumbUrl ?? null;
      const url = thumbUrl ? await preview(thumbUrl, FACE_INPUT) : null;
      found.push({ key, url, faces: url ? await findFaces(url) : [] });
    }
    const withFaces = found.filter((p) => p.faces.length > 0).sort((a, b) => largestFace(b.faces) - largestFace(a.faces));
    const without = found.filter((p) => p.faces.length === 0);
    // Numbered across both: those with faces first, then those without; kept as a draw, to open one by its number.
    const ordered = [...withFaces, ...without];
    localStorage.setItem(BLIND_DRAWS_KEY, rememberBlindDraw(localStorage.getItem(BLIND_DRAWS_KEY), `${request.id}-faces`, ordered.map((p) => p.key)));
    const pct = (share: number) => `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`;
    const sheets = async (prefix: string, part: typeof ordered, first: number) => {
      for (let start = 0; start < part.length; start += FACE_PER_SHEET) {
        const page = start / FACE_PER_SHEET + 1;
        setLab((l) => ({ ...l, message: `${request.id}: drawing ${prefix} sheet ${page}…` }));
        const sheet = part.slice(start, start + FACE_PER_SHEET).map((p, i) => ({ number: first + start + i, url: p.url, boxes: p.faces, note: p.faces.length > 0 ? `${p.faces.length} · ${pct(largestFace(p.faces))}` : undefined }));
        await writeFile(out, `${prefix}-${String(page).padStart(2, '0')}.png`, await contactSheet(sheet, FACE_CELL, FACE_COLUMNS));
      }
    };
    await sheets('faces', withFaces, 1);
    await sheets('nofaces', without.slice(0, FACE_PER_SHEET), withFaces.length + 1);
    await writeFile(out, 'faces.json', JSON.stringify(ordered.map((p, i) => ({ number: i + 1, faces: p.faces.map((f) => ({ x: +f.x.toFixed(3), y: +f.y.toFixed(3), w: +f.w.toFixed(3), h: +f.h.toFixed(3), score: +f.score.toFixed(3) })), largest: +largestFace(p.faces).toFixed(4) })), null, 2));
    notes.push(`Looked for faces in ${keys.length} photos at random: found some in ${withFaces.length}.`);
  }
  // The face model on labelled photos (2026-11-28): their answers beside the faces found, to see whether face size
  // tells keepers apart. By number, no keys; kept as a draw "<id>-facelabels", to open or zoom on one.
  if (request.faceLabels > 0) {
    const chosen = faceLabelPhotos(afterMatches, target.list.categories, target.list.exceptions, photos, sheetLabels, request.faceLabels, request.id);
    await lookForFaces(chosen.map((p) => p.key), (done, of) => setLab((l) => ({ ...l, message: `${request.id}: looking for faces in labelled photos, ${done} of ${of}…` })));
    const rows = [];
    for (const p of chosen) {
      const faces = facesFound.get(p.key);
      if (faces === undefined) throw new Error('Looking for faces stopped before every labelled photo was looked at');
      rows.push({ number: rows.length + 1, verdict: p.verdict, kind: p.kind, random: p.random, offered: p.offered, subject: p.subject, lead: +p.lead.toFixed(4), faces: faces.length, largest: +largestFace(faces).toFixed(4), surest: +Math.max(0, ...faces.map((f) => f.score)).toFixed(3) });
    }
    localStorage.setItem(BLIND_DRAWS_KEY, rememberBlindDraw(localStorage.getItem(BLIND_DRAWS_KEY), `${request.id}-facelabels`, chosen.map((p) => p.key)));
    await writeFile(out, 'face-labels.json', JSON.stringify(rows));
    notes.push(`Looked for faces in ${chosen.length} labelled photos: found some in ${rows.filter((r) => r.faces > 0).length}.`);
  }
  // The scan's quality numbers beside the labels (2026-12-04): whether they tell accidental shots from intended photos.
  // By number, no keys; kept as a draw "<id>-quality", to open or zoom on one.
  if (request.qualityLabels) {
    const quality = new Map([...worked.photos].map(([k, p]) => [k, p.quality]));
    const listed = qualityLabelRows(afterMatches, target.list.categories, target.list.exceptions, photos, sheetLabels, quality, request.id);
    localStorage.setItem(BLIND_DRAWS_KEY, rememberBlindDraw(localStorage.getItem(BLIND_DRAWS_KEY), `${request.id}-quality`, listed.keys));
    await writeFile(out, 'quality-labels.json', JSON.stringify(listed.rows));
    notes.push(`Listed ${listed.rows.length} labelled photos with their quality numbers (quality-labels.json).`);
  }
  // Two more measures of the labelled close calls of a form (2026-12-09): what tells the accidental shots the AI
  // model misses. By number, no keys; kept as a draw "<id>-shots", to open or zoom on one.
  if (request.shotMeasures !== null) {
    const { form, window } = request.shotMeasures;
    if (!target.list.categories.some((c) => c.id === form && c.axis === 'form')) return refuse([`"shotMeasures": “${form}” isn't a form in the list`]);
    const chosen = shotCandidates(afterMatches, target.list.categories, target.list.exceptions, photos, sheetLabels, form, window, request.id);
    const measures = new Map<string, ShotMeasures>();
    for (const [i, c] of chosen.entries()) {
      setLab((l) => ({ ...l, message: `${request.id}: measuring close calls, ${i + 1} of ${chosen.length}…` }));
      const thumbUrl = worked.photos.get(c.key)?.thumbUrl;
      if (!thumbUrl) return refuse([`"shotMeasures": a labelled photo has no preview to measure`]);
      measures.set(c.key, measureShot(await pixelsOf(await preview(thumbUrl, PREVIEW_SIZE_PX))));
    }
    const quality = new Map([...worked.photos].map(([k, p]) => [k, p.quality]));
    localStorage.setItem(BLIND_DRAWS_KEY, rememberBlindDraw(localStorage.getItem(BLIND_DRAWS_KEY), `${request.id}-shots`, chosen.map((c) => c.key)));
    await writeFile(out, 'shot-measures.json', JSON.stringify(shotMeasureRows(chosen, quality, measures)));
    notes.push(`Measured ${chosen.length} labelled close calls of ${form} (shot-measures.json).`);
  }
  // Google's own screenshot album beside the Screenshots tag (2026-12-07): counts, and numbered sheets of what each
  // side has that the other hasn't. By number, no keys; kept as draws, to open or zoom on one.
  if (request.googleScreenshots) {
    const shots = target.list.categories.find((c) => c.id === 'screenshots' && c.axis === 'form');
    if (!shots) return refuse(['"googleScreenshots": the list has no Screenshots form to compare with']);
    if (account === null) return refuse(['"googleScreenshots": no account is signed in']);
    const inventory = new IndexedDbInventoryStore();
    const run = await inventory.latestRun(account);
    if (!run) return refuse(['"googleScreenshots": this account has no scan']);
    const snapshot = await inventory.snapshot(run.id);
    if (!snapshot.cursors.some((c) => c.phase === 'SCREENSHOTS' && c.scope === '' && c.completed)) {
      return refuse(['"googleScreenshots": the latest scan didn’t read Google’s screenshots (it is older than 0.6.7, unfinished, or Google’s answer couldn’t be read): scan again']);
    }
    const comparison = compareScreenshots(new Set(snapshot.googleScreenshotMediaKeys), afterMatches, target.list.categories, tagOf(shots), snapshot.items);
    const sheets = async (prefix: string, part: { key: string; note: string }[]) => {
      localStorage.setItem(BLIND_DRAWS_KEY, rememberBlindDraw(localStorage.getItem(BLIND_DRAWS_KEY), `${request.id}-${prefix}`, part.map((p) => p.key)));
      for (let start = 0; start < part.length; start += LAB_SHEET_MAX) {
        const page = start / LAB_SHEET_MAX + 1;
        setLab((l) => ({ ...l, message: `${request.id}: drawing ${prefix} sheet ${page}…` }));
        const sheet = [];
        for (const [i, p] of part.slice(start, start + LAB_SHEET_MAX).entries()) {
          const thumbUrl = worked.photos.get(p.key)?.thumbUrl ?? null;
          sheet.push({ number: start + i + 1, url: thumbUrl ? await preview(thumbUrl, SHEET_CELL) : null, note: p.note });
        }
        await writeFile(out, `${prefix}-${String(page).padStart(2, '0')}.png`, await contactSheet(sheet));
      }
    };
    const itemByKey = new Map(snapshot.items.map((i) => [i.mediaKey, i]));
    const monthOf = (key: MediaKey) => { const t = itemByKey.get(key)?.takenAtMs; return t === undefined ? '' : new Date(t).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }); };
    await sheets('google-missed', comparison.missed.slice(0, GOOGLE_SHEETS_MAX).map((m) => ({ key: m.mediaKey, note: m.reason })));
    // Google's other Documents albums, read now from the Google Photos tab (not kept): the tag's screenshots Google
    // left out of its screenshot album may sit in one of them instead.
    const source = new OpPhotosSource((op, params) => runPageOp(account, op, params));
    const albums = new Map<number, Set<MediaKey>>();
    for (const album of (await source.documentAlbums()).albums) {
      if (album.kind === SCREENSHOTS_DOCUMENT_KIND) continue;
      setLab((l) => ({ ...l, message: `${request.id}: reading Google’s Documents album of kind ${album.kind}…` }));
      const keys = albums.get(album.kind) ?? new Set<MediaKey>();
      let token: string | null = null;
      do {
        const page = await source.documentAlbumPage(album.albumKey, token);
        for (const e of page.entries) keys.add(e.mediaKey);
        token = page.nextPageToken;
      } while (token !== null);
      albums.set(album.kind, keys);
    }
    const filed = otherDocumentAlbums(comparison.tagOnlyInPeriod, albums);
    await sheets('tag-only', comparison.tagOnlyInPeriod.slice(0, GOOGLE_SHEETS_MAX).map((key) => ({ key, note: filed.albumsOf.get(key)!.join(', ') || `${monthOf(key)}, no album` })));
    await writeFile(out, 'google-screenshots.json', JSON.stringify({ ...screenshotComparisonSummary(comparison), tagOnlyInPeriodByAlbum: filed.byAlbum, tagOnlyInPeriodInNoAlbum: filed.inNone }, null, 2));
    notes.push(`Google’s screenshots: the tag finds ${comparison.found.length} of the ${comparison.googleAnalysed} analysed, and offers ${comparison.tagOnlyInPeriod.length} more in Google’s period (google-screenshots.json).`);
  }
  // Your answers given in a photo opened large, with the time between them (2026-12-04): ← and → also stepped a
  // focused category box and saved it. By number, no keys; kept as a draw "<id>-answers", to open or zoom on one.
  if (request.answerTimes !== null) {
    if (!labelBook) return refuse(['"answerTimes": the labels kept can’t be read']);
    const byKey: ReadonlyMap<string, AxisMatch> = new Map(afterMatches.map((m) => [m.mediaKey, m]));
    const listed = viewerAnswerRows(labelBook, YOU, request.answerTimes, (key) => {
      const m = byKey.get(key);
      return m ? offeredIn(m, target.list.categories, target.list.exceptions) : [];
    });
    localStorage.setItem(BLIND_DRAWS_KEY, rememberBlindDraw(localStorage.getItem(BLIND_DRAWS_KEY), `${request.id}-answers`, listed.keys));
    await writeFile(out, 'answers.json', JSON.stringify(listed.rows));
    notes.push(`Listed ${listed.rows.length} of your answers given in a photo opened large (answers.json).`);
  }
  if (request.moveKind) {
    const { from, to } = request.moveKind;
    const target = inUse.find((c) => c.id === to);
    if (!target || !isLabelKind(target)) return refuse([`"moveKind": ${to} isn't a category in the list to label with`]);
    if (!labelBook) return refuse(['"moveKind": the labels kept can’t be read, so none are moved']);
    const done = movedKind(labelBook, from, to);
    changeBook(() => done.book);
    const counts = Object.entries(done.moved).map(([who, n]) => `${n} ${who === YOU ? 'of yours' : who === AGENT ? 'of the agent’s' : `of ${who}`}`);
    notes.push(counts.length === 0 ? `No labels of ${from} to move.` : `Moved labels of ${from} to ${target.label}: ${counts.join(', ')}; the scores here are from before.`);
  }
  if (request.relabel) {
    const from = request.relabel.from;
    const keys = await drawnKeys(from);
    if (typeof keys === 'string') return refuse([`"relabel": ${keys}`]);
    const done = relabelBlind(keys, request.relabel.labels, inUse);
    if ('problem' in done) return refuse([`"relabel": ${done.problem}`]);
    const at = Date.now();
    changeBook((b) => done.answers.reduce((next, a) => answered(next, YOU, a.key, a, 'lab', at), b));
    notes.push(`Relabelled ${request.relabel.labels.length} photos of ${from}; the scores here are from before.`);
  }
  // Labelled photos for the agent to label blind: numbered sheets, and the user's answers in a file apart.
  if (request.blind > 0 && Object.keys(reported).length > 0) {
    const blind = blindSample(afterMatches, target.list.categories, target.list.exceptions, photos, reported, request.blind, request.id);
    localStorage.setItem(BLIND_DRAWS_KEY, rememberBlindDraw(localStorage.getItem(BLIND_DRAWS_KEY), request.id, blind.keys));
    for (let start = 0; start < blind.keys.length; start += LAB_SHEET_MAX) {
      const page = start / LAB_SHEET_MAX + 1;
      setLab((l) => ({ ...l, message: `${request.id}: drawing blind sheet ${page}…` }));
      const sheet = [];
      for (const [i, k] of blind.keys.slice(start, start + LAB_SHEET_MAX).entries()) {
        const thumbUrl = worked.photos.get(k)?.thumbUrl ?? null;
        sheet.push({ number: start + i + 1, url: thumbUrl ? await preview(thumbUrl, SHEET_CELL) : null });
      }
      await writeFile(out, `blind-${String(page).padStart(2, '0')}.png`, await contactSheet(sheet));
    }
    await writeFile(out, 'blind-answers.json', JSON.stringify(blind.answers, null, 2));
  }
  // The agent's answers for one of its draws, by number, into its own labels.
  if (request.agentLabel) {
    const from = request.agentLabel.from;
    const keys = await drawnKeys(from);
    if (typeof keys === 'string') return refuse([`"agentLabel": ${keys}`]);
    const random = isRandomDraw(localStorage.getItem(BLIND_DRAWS_KEY), from);
    const done = relabelBlind(keys, request.agentLabel.labels, inUse);
    if ('problem' in done) return refuse([`"agentLabel": ${done.problem}`]);
    const at = Date.now();
    changeBook((b) => {
      const next = done.answers.reduce((n, a) => answered(n, AGENT, a.key, a, 'lab', at), b);
      return random ? drawnAtRandom(next, AGENT, done.answers.map((a) => a.key)) : next;
    });
    notes.push(`The agent labelled ${request.agentLabel.labels.length} photos of ${from}${random ? ', drawn at random' : ''}; the scores here are from before.`);
  }
  // Photos for the agent to label: numbered sheets, and nothing else (no answers, no categories, no keys).
  if (request.agentKind) {
    const kind = request.agentKind.kind;
    const keys = agentLabelledAs(labelsOf(book, AGENT), kind);
    localStorage.setItem(BLIND_DRAWS_KEY, rememberBlindDraw(localStorage.getItem(BLIND_DRAWS_KEY), request.id, keys, false));
    for (let start = 0; start < keys.length; start += LAB_SHEET_MAX) {
      const page = start / LAB_SHEET_MAX + 1;
      setLab((l) => ({ ...l, message: `${request.id}: drawing sheet ${page}…` }));
      const sheet = [];
      for (const [i, k] of keys.slice(start, start + LAB_SHEET_MAX).entries()) {
        const thumbUrl = worked.photos.get(k)?.thumbUrl ?? null;
        sheet.push({ number: start + i + 1, url: thumbUrl ? await preview(thumbUrl, SHEET_CELL) : null });
      }
      await writeFile(out, `draw-${String(page).padStart(2, '0')}.png`, await contactSheet(sheet));
    }
    notes.push(`Drew the ${keys.length} photos the agent labelled ${kind}, to relabel by number.`);
  }
  if (request.draw) {
    const keys = agentSample(afterMatches, afterCounts, photos, agentSeen, request.draw.kind, request.draw.size, request.id);
    localStorage.setItem(BLIND_DRAWS_KEY, rememberBlindDraw(localStorage.getItem(BLIND_DRAWS_KEY), request.id, keys, request.draw.kind === 'random'));
    for (let start = 0; start < keys.length; start += LAB_SHEET_MAX) {
      const page = start / LAB_SHEET_MAX + 1;
      setLab((l) => ({ ...l, message: `${request.id}: drawing sheet ${page}…` }));
      const sheet = [];
      for (const [i, k] of keys.slice(start, start + LAB_SHEET_MAX).entries()) {
        const thumbUrl = worked.photos.get(k)?.thumbUrl ?? null;
        sheet.push({ number: start + i + 1, url: thumbUrl ? await preview(thumbUrl, SHEET_CELL) : null });
      }
      await writeFile(out, `draw-${String(page).padStart(2, '0')}.png`, await contactSheet(sheet));
    }
    notes.push(`Drew ${keys.length} photos (${request.draw.kind}) for the agent to label.`);
  }
  // Review files of the categories asked for, with the change.
  let reviews: string[] = [];
  try {
    reviews = labReviewIds(request.review, afterCounts);
  } catch (error) {
    return refuse([error instanceof Error ? error.message : String(error)]);
  }
  for (const id of reviews) {
    setLab((l) => ({ ...l, message: `${request.id}: reviewing ${id}…` }));
    const count = [...afterCounts.forms, ...afterCounts.clutter].find((c) => c.category.id === id)!;
    for (const file of await reviewFiles(count, afterWorked, afterScores, afterSettings, afterLine, target.list.exceptions, preview)) await writeFile(out, file.name, file.blob);
  }
  // Labels scored before the change and after it.
  const pair = (part: Labels) => ({ before: scoreLabels(matches, inUse, list.exceptions, photos, part), after: scoreLabels(afterMatches, target.list.categories, target.list.exceptions, photos, part) });
  const result: LabResult = {
    id: request.id,
    state: 'done',
    problems: [],
    notes,
    applied: request.apply,
    scoring: afterScoring,
    totals: { before: counts.totals, after: afterCounts.totals },
    categories: labCategoryLines(counts, afterCounts),
    moves,
    reviews,
    labels: Object.keys(reported).length === 0 ? null : pair(reported),
    labelGroups,
    labelParts: Object.keys(reported).length === 0 ? null : (() => {
      const parts = labelParts(reported);
      return { random: pair(parts.random), a: pair(parts.a), b: pair(parts.b) };
    })(),
    edge: Object.keys(reported).length === 0 ? null : edgeScores(afterCounts, reported),
    holdout: request.holdout,
    agent: Object.keys(agentSeen).length === 0 ? null : { all: pair(agentSeen), random: pair(labelParts(agentSeen).random) },
    both: Object.keys(agentSeen).length + Object.keys(reported).length === 0 ? null : pair(bothLabels(agentSeen, reported)),
    edgeBoth: Object.keys(agentSeen).length + Object.keys(reported).length === 0 ? null : edgeScores(afterCounts, bothLabels(agentSeen, reported)),
  };
  await writeFile(out, 'result.json', JSON.stringify(result, null, 2));
  if (request.apply) {
    setList(target.list);
    setWorked(afterWorked);
    setTuning(target.tuning);
  }
  return `${request.id}: done${request.apply ? ', applied' : ''}.`;
}
