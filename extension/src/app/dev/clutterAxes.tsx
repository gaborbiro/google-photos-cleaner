// Developer tool: clutter by subject and setting (search/clutterAxes.ts), on dev-clutter.html. Each
// photo gets its best subject (what it is of) and its best setting (where it is); their verdicts decide
// whether it is clutter. Scores raw or evened out, each scoring with its own settings. Nothing is
// trashed from here; the list, the exceptions and the settings are kept in this browser.
//
// This file is the page itself ([AxesPage]): its state and what it draws. Beside it: axesWork.ts (what it keeps,
// and the AI work), axesModel.ts (lines and edits worked out apart from the screens, tested), axesCards.ts (hover
// cards and tiles), labFiles.ts (contact sheets, review files, the lab folder), labRun.ts (a lab request carried
// out), axesPanels.tsx, LabelScreen.tsx and AxisEditor.tsx (parts of the page), and AxesFindsPage.tsx (a tab of finds).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { countLine, MAX_BUFFS, photoCaption, weightChanges, type CaptionPart, type CategoryCount, type ClutterPhoto, type Scoring } from '../search/clutter';
import { AXIS_LIST, STARTING_POOLING, POOLED_MAX, axisCaption, axisEffects, axisDescriptionCount, sideOf, axisStayRaise, axisSummary, countAxes, countKey, groupPairs, pairRows, withAxisBuff, withAxisChanges, type ContentAxis, type AxisCategory, type AxisChange, type AxisLists, type AxisMatch, type AxisSettings, type AxisTuning, type PairException, type PairRow, type SideAxis } from '../search/clutterAxes';
import { draftOf, draftProblems, draftWeights, exceptionChanges, exceptionProblems, listChanges, shippedDifferences, listOf, saveAxisList, settingsForList, tuningEdits, weightEdits, withCardSettings } from '../search/clutterEdits';
import { offeredIn, edgeLines, edgeScores, kindGuesses, labelLine, labelParts, labelSample, RANDOM_SAMPLE_SIZE, randomSample, isLabelKind, agentLine, withDuplicates, oneOfEachMoment, copiedLine, SAMPLE_SIZES, scoreLabels, scoresChange, scoresLine, scoresReport, type LabelScorePair, type LabelMode } from '../search/clutterLabels';
import { AGENT, answered, answerOf, buttonAnswer, cleared, drawnAtRandom, labelsOf, YOU, type LabelBook, type LabelSource } from '../search/labelBook';
import { anyFilter, answerCaption, ANSWER_OPTIONS, copiedGroups, copyCaption, dayOptions, DRAWN_OPTIONS, kindNamer, kindOptions, OFFERED_OPTIONS, readRun, reviewKeys, reviewLine, runButtons, saveRun, stillToReview, topOptions, VIA_OPTIONS, whoOptions, kindPicker, withKind, zoomLabel, heldReview, labelBadge, labelledOtherwise, stampTarget, stampOf, NEITHER_STAMP, type StampTarget, type OtherwiseFilter, type ReviewFilter, type ReviewRun } from '../search/labelReview';
import { labRefusal, readLabRequest, type LabRequest } from '../search/clutterLab';
import { matchLibrary, tripRuleRows, withTripRule, type TripRuleRow } from '../search/clutterTrips';
import { locationCoverage, locationLines, tripReasoning, tripSettingsProblem, tripsLine, type TripSettings } from '../search/trips';
import { searchDeps } from '../search/session';
import { FACE_INPUT, type Face } from '../ai/faces';
import { facesLine, facesMissing, faceVoteProblem, type FaceVote } from '../search/clutterFaces';
import { findFaces } from '../ai/faceModel';
import { accountLabel } from '../shared/jobView';
import { extensionVersion, openPhotos, useAccount } from '../ui/hooks';
import { useLabelBook } from './useLabelBook';
import { duplicateMoments } from '../duplicates/session';
import { ANSWER, APPLIED, APPLY, ASK, ChangePopup, Info, SettingsCheck, SettingsField, SettingsGroup, SettingsWide, PhotoGrid, plain, TripReasoningContext, ZoomLabellingContext, type ZoomLabelling, type Nudge, type Preview, type Tile } from './clutterUi';
import { byMediaKey } from './devKeys';
import { LIST_KEY, SAVED_KEY, LABEL_MODE_KEY, REVIEW_RUN_KEY, REVIEW_SHOWN, EMPTY_BOOK, SIDE_ROWS, PAIR_ROWS, type AxisWorked, loadSaved, cache, cacheProblem, describe, describeRemoved, facesFound, noteFacesAdded, loadFaces, browserFaceSources, facesOf, factsOf, facedBy, scoresOf, work, FACES_KEPT_AT_ONCE, FACES_AT_ONCE } from './axesWork';
import { captionOf, axisCards, comparedCards, changeGrids } from './axesCards';
import { reviewFiles, type WritableFolder, pickFolder, writeFile, keepLabFolder, findLabFolder, LAB_POLL_MS, type LabConnection } from './labFiles';
import { UndecidedCard, AxisCategoryCard, OtherwiseChoice, ReviewSelect, ShippedView, AxisListView, PairTable } from './axesPanels';
import { LabelScreen } from './LabelScreen';
import { type AxisEditing, AxisEditor } from './AxisEditor';
import type { AxisFinds, AppliedChanges } from './AxesFindsPage';
import { runLabRequest } from './labRun';
import { scoringName, settingsSummary, withWeightOrNone } from './axesModel';

/** The developer page: clutter by subject and setting. */
export function AxesPage() {
  const { answer } = useAccount();
  const asked = new URLSearchParams(location.search).get('account') ?? answer?.account?.fingerprint ?? null;
  // The first account found stays: the answer is asked again every so often, and comes back with none while the
  // Google Photos tab is closed or the extension restarts, which left the photos read with no way to load their
  // previews (2026-12-01). Another account needs the page reloaded.
  const [account, setAccount] = useState(asked);
  if (account === null && asked !== null) setAccount(asked);
  const deps = useMemo(() => (account === null ? null : searchDeps(account)), [account]);
  const [loaded] = useState(loadSaved);
  const [list, setList] = useState(loaded.list);
  const [tuning, setTuning] = useState<AxisTuning>(loaded.tuning);
  const { scoring } = tuning;
  const settings = tuning.settings[scoring];
  // The Settings card edits a draft: nothing counts (and the lab measures against what is applied) until
  // Save shows what it changes and Apply puts it in place.
  const [cardDraft, setCardDraft] = useState<AxisTuning | null>(null);
  const [cardSaving, setCardSaving] = useState(false);
  // Kept from one redraw to the next, so what Save shows isn't worked out again (and its photos redrawn) each time.
  const card = useMemo(() => (cardDraft ? withCardSettings(tuning, cardDraft) : tuning), [tuning, cardDraft]);
  const cardScoring = card.scoring;
  const cardSettings = card.settings[cardScoring];
  const cardEdits = useMemo(() => (cardDraft ? tuningEdits(tuning, withCardSettings(tuning, cardDraft), (id) => list.categories.find((c) => c.id === id)?.label ?? id) : []), [tuning, cardDraft, list]);
  const setCard = (change: (t: AxisTuning) => AxisTuning) => setCardDraft((d) => change(d ? withCardSettings(tuning, d) : tuning));
  const setSettings = (change: (s: AxisSettings) => AxisSettings) => setCard((t) => ({ ...t, settings: { ...t.settings, [t.scoring]: change(t.settings[t.scoring]) } }));
  const [worked, setWorked] = useState<AxisWorked | null>(null);
  // Bumped as the face model finds more faces ([facesFound]), so the face vote counts them.
  const [facesVersion, setFacesVersion] = useState(0);
  // The library's moments of near-duplicates (the Duplicates review's groups), for copying labels.
  const [moments, setMoments] = useState<string[][]>([]);
  const [momentsProblem, setMomentsProblem] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  const [minPhotos, setMinPhotos] = useState(20);
  // The pairs of subject and setting all in one list, or grouped by their subject or their setting.
  const [pairsBy, setPairsBy] = useState<ContentAxis | null>(null);
  // Pooling turned off, per scoring, to bring back when it is turned on again.
  const [lastOn, setLastOn] = useState<Partial<Record<`${Scoring} pooling`, number>>>({});
  useEffect(() => {
    try {
      localStorage.setItem(SAVED_KEY, JSON.stringify(tuning));
      const text = saveAxisList(list, AXIS_LIST);
      if (text === null) localStorage.removeItem(LIST_KEY);
      else localStorage.setItem(LIST_KEY, text);
      setSaveProblem(null);
    } catch (error) {
      setSaveProblem(`These settings couldn't be kept in this browser (${String(error)}); use Copy changes before closing the page.`);
    }
  }, [tuning, list]);

  // No Google Photos tab yet, so no account: the page says so with a link, and reads the library once one is open.
  const [needsPhotos, setNeedsPhotos] = useState(false);
  const workOut = async () => {
    setWorked(null);
    setProblem(null);
    setNeedsPhotos(deps === null);
    if (!deps) return;
    try {
      setProgress('Reading the library…');
      const library = await deps.loadLibrary();
      if (library.blocked) throw new Error(`The library scan can't be used (${library.blocked}): check for new photos on the Scan tab first.`);
      const scored = await describe(deps, list.categories, setProgress);
      await describeRemoved(deps, tuning, setProgress);
      setWorked(await work(library.photos, [...library.photos.values()], scored, setProgress));
      // Near-duplicates take a label given to one of them (withDuplicates); without them, labels are only not copied.
      if (account !== null) duplicateMoments(account).then((m) => { setMoments(m); setMomentsProblem(null); }, (error: unknown) => setMomentsProblem(`The near-duplicates couldn't be read (${error instanceof Error ? error.message : String(error)}); labels aren't copied to them.`));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setProgress(null);
    }
  };
  // The faces found before, the Scan's and the page's own: at the start, and again once the account is known.
  useEffect(() => {
    void loadFaces(browserFaceSources(), account, (what, error) => cacheProblem(what)(error)).then(() => setFacesVersion((v) => v + 1));
  }, [account]);
  // Looking for faces in photos (the face model, dev/faceModel.ts): those not looked at yet, kept as it goes.
  const [findingFaces, setFindingFaces] = useState<{ done: number; of: number } | null>(null);
  const stopFaces = useRef(false);
  const lookForFaces = async (keys: readonly string[], say: (done: number, of: number) => void): Promise<number> => {
    if (!worked || !deps) throw new Error('Faces can only be looked for once the library is read');
    const fresh = new Map<string, Face[]>();
    const keep = async () => {
      if (fresh.size === 0) return;
      const batch = new Map(fresh);
      fresh.clear();
      await cache().keepFaces(batch).catch(cacheProblem('keep the faces'));
      noteFacesAdded();
      setFacesVersion((v) => v + 1);
    };
    let [next, done] = [0, 0];
    stopFaces.current = false;
    // [FACES_AT_ONCE] previews on their way at a time (fetching them is most of the time); the model takes one
    // photo at a time (dev/faceModel.ts). A failure stops the others too.
    const worker = async () => {
      try {
        while (next < keys.length && !stopFaces.current) {
          const key = keys[next++]!;
          if (!facesFound.has(key)) {
            const thumbUrl = worked.photos.get(key)?.thumbUrl ?? null;
            if (thumbUrl === null) throw new Error('A photo has no preview to look for faces in');
            const faces = await findFaces(await deps.preview(thumbUrl, FACE_INPUT));
            facesFound.set(key, faces);
            fresh.set(key, faces);
            if (fresh.size >= FACES_KEPT_AT_ONCE) await keep();
          }
          // Every few photos: each tells the page to draw again.
          if (++done % 25 === 0 || done === keys.length) say(done, keys.length);
        }
      } catch (error) {
        stopFaces.current = true;
        throw error;
      }
    };
    try {
      await Promise.all(Array.from({ length: FACES_AT_ONCE }, worker));
    } finally {
      await keep();
    }
    return done;
  };
  const findEveryFace = async () => {
    if (!worked) throw new Error('Faces can only be looked for once the library is read');
    setFindingFaces({ done: 0, of: worked.photos.size });
    try {
      await lookForFaces([...worked.photos.keys()], (done, of) => setFindingFaces({ done, of }));
    } catch (error) {
      setProblem(`Looking for faces stopped: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setFindingFaces(null);
    }
  };
  const facesText = useMemo(() => (worked ? facesLine(worked.photos.keys(), facesFound, findingFaces) : ''), [worked, facesVersion, findingFaces]);
  // 2026-11-29: with every photo looked at, the button did nothing, as if broken.
  const facesLeft = useMemo(() => (worked ? facesMissing(worked.photos.keys(), facesFound) : 0), [worked, facesVersion]);
  const started = useRef(false);
  useEffect(() => {
    if (started.current || (deps === null && answer === undefined)) return;
    started.current = true;
    void workOut();
  });
  useEffect(() => {
    if (needsPhotos && deps) void workOut();
  }, [needsPhotos, deps]);

  // The categories the photos were scored against: the list when worked out, or since applied.
  const inUse = useMemo(() => (worked ? worked.scored.map((s) => s.category) : list.categories), [worked, list]);
  // The labels, and the names of their kinds: here, before the popups of a change, which stamp their photos too.
  const { book: labelBook, problem: bookProblem, change: changeBook } = useLabelBook();
  const book: LabelBook = labelBook ?? EMPTY_BOOK;
  const kindName = useMemo(() => kindNamer(inUse), [inUse]);
  const kindIds = useMemo(() => new Set(inUse.map((c) => c.id)), [inUse]);
  // A photo in a change's popup, stamped against where the change leaves it ([stampTarget]): 2026-12-02.
  const changeStamp = useCallback((c: AxisChange, after: readonly AxisCategory[]) => labelBadge(book, c.mediaKey, stampTarget(c.after, after), new Set(after.map((x) => x.id)), c.offered.after, kindName), [book, kindName]);
  // With the face vote, again as faces are found ([facesVersion]).
  const scores = useMemo(() => (worked ? scoresOf(worked, scoring, settings) : null), [worked, scoring, settings, facesVersion]);
  const rows = scores?.rows ?? null;
  // Matched with trips found and applied (search/clutterTrips.ts): with trips off, the plain matches.
  const matched = useMemo(() => (worked && scores ? matchLibrary(byMediaKey(scores.rows), scores.scored, scores.overlap, settings, byMediaKey(worked.photos), facedBy(settings.faces)) : null), [worked, scores, settings, facesVersion]);
  const matches = matched?.matches ?? null;
  const tripsText = matched ? tripsLine(matched.trips, settings.trips) : null;
  // Why each photo is, or isn't, on a trip, for its card (2026-12-01).
  const tripOf = useCallback((key: string) => {
    const photo = worked?.photos.get(key);
    return matched && photo ? tripReasoning(factsOf(photo), matched.trips, settings.trips) : null;
  }, [matched, worked, settings.trips]);
  // How many photos come with a location (only whether, never where): the check before trips might use them.
  const locationText = useMemo(() => (worked ? locationLines(locationCoverage(worked.photos.values())) : null), [worked]);
  // The categories the matches name descriptions of: [inUse], People with the face's vote when it is on.
  const matchedCategories = useMemo(() => (scores ? scores.scored.map((s) => s.category) : inUse), [scores, inUse]);
  const counts = useMemo(() => (worked && matches ? countAxes(matches, matchedCategories, list.exceptions, worked.photos, settings) : null), [worked, matches, matchedCategories, list.exceptions, settings]);
  const pairs = useMemo(() => (matches ? pairRows(matches, inUse, list.exceptions) : []), [matches, inUse, list.exceptions]);
  const preview: Preview = useCallback((thumbUrl: string, sizePx: number) => deps!.preview(thumbUrl, sizePx), [deps]);

  // Tabs of finds ask for them, and send back buffs applied there.
  const handovers = useRef(new Map<string, AxisFinds>());
  const inUseNow = useRef(inUse);
  inUseNow.current = inUse;
  useEffect(() => {
    const answerTab = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.source === null) return;
      if (e.data?.type === ASK) {
        (e.source as Window).postMessage({ type: ANSWER, id: e.data.id, finds: handovers.current.get(e.data.id) ?? null }, location.origin);
      } else if (e.data?.type === APPLY) {
        const { id, scoring: to, changes } = e.data as AppliedChanges;
        const known = new Set(inUseNow.current.flatMap((c) => c.descriptions));
        const gone = changes.filter((c) => !known.has(c.description)).map((c) => `“${c.description}”`);
        if (gone.length > 0) {
          (e.source as Window).postMessage({ type: APPLIED, id, problem: `The list was edited since this tab opened: ${gone.join(', ')} ${gone.length === 1 ? 'is' : 'are'} no longer in it. Nothing was changed; open the finds again from the clutter page.` }, location.origin);
          return;
        }
        setTuning((t) => ({ ...t, settings: { ...t.settings, [to]: withAxisChanges(t.settings[to], changes) } }));
        (e.source as Window).postMessage({ type: APPLIED, id, problem: null }, location.origin);
      }
    };
    window.addEventListener('message', answerTab);
    return () => {
      window.removeEventListener('message', answerTab);
    };
  }, []);
  const hand = (finds: Omit<AxisFinds, 'account' | 'offered' | 'trips' | 'tripFacts'>) => {
    if (account === null) throw new Error('Finds can only be opened for an account');
    const id = crypto.randomUUID();
    handovers.current.set(id, { account, ...finds, offered: new Map(finds.photos.map((p) => [p.mediaKey, offeredOf(p.mediaKey)])), trips: matched?.trips ?? null, tripFacts: new Map(finds.photos.flatMap((p) => { const photo = worked?.photos.get(p.mediaKey); return photo ? [[p.mediaKey, factsOf(photo)] as const] : []; })) });
    window.open(`dev-clutter.html?all=${id}`, '_blank');
  };
  const settingsLine = settingsSummary(scoring, settings, inUse, true);
  const photoOf = (mediaKey: string, caption: CaptionPart[]) => {
    const row = rows?.get(mediaKey);
    if (!worked || !row) throw new Error('A photo is missing from the scores');
    return { mediaKey, thumbUrl: worked.photos.get(mediaKey)?.thumbUrl ?? null, caption, row };
  };
  const forBuffs = (w: AxisWorked) => ({ rows: scoresOf(w, scoring, settings).rows, photos: new Map([...w.photos].map(([k, p]) => [k, { eligible: p.eligible, approved: p.approved, quality: p.quality }])), thumbUrls: new Map([...w.photos].map(([k, p]) => [k, p.thumbUrl])) });
  const openAll = (count: CategoryCount) => {
    if (!worked) throw new Error('Finds can only be opened once they are worked out');
    const clutter = (count.category as AxisCategory).verdict === 'clutter';
    hand({ side: sideOf(count.category as AxisCategory), title: countLine(count), settingsLine, photos: count.trashable.map((p) => photoOf(p.mediaKey, captionOf(photoCaption(p), worked.scored))), scored: scoresOf(worked, scoring, settings).scored, overlap: scoresOf(worked, scoring, settings).overlap, scoring, settings, exceptions: list.exceptions, buffing: clutter ? forBuffs(worked) : null, onTrip: matched?.trips.byPhoto ?? new Map(), faces: new Map(facesFound), confirmKind: clutter ? count.category.id : null, category: { id: count.category.id, verdict: (count.category as AxisCategory).verdict } });
  };
  const openPair = (row: PairRow) => {
    if (!worked) throw new Error('Pairs can only be opened once they are worked out');
    hand({ side: 'content', title: `${row.subject} in ${row.setting}: ${row.count.toLocaleString()} photos (${row.verdict === 'none' ? 'neither' : row.verdict})`, settingsLine, photos: row.mediaKeys.map((k) => photoOf(k, captionOf(`${row.subject} · ${row.setting}`, worked.scored))), scored: scoresOf(worked, scoring, settings).scored, overlap: scoresOf(worked, scoring, settings).overlap, scoring, settings, exceptions: list.exceptions, buffing: null, onTrip: matched?.trips.byPhoto ?? new Map(), faces: new Map(facesFound), confirmKind: null, category: null });
  };

  // Editing, Save (what it does), Stay under photos leaving, Apply.
  const [editing, setEditing] = useState<AxisEditing | null>(null);
  // Whether the list of subjects and settings is open, kept here so it stays open when the editor closes.
  const [listOpen, setListOpen] = useState(false);
  const [editProblems, setEditProblems] = useState<string[]>([]);
  const [editWorking, setEditWorking] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  // Saved edits waiting on Apply: the categories' and, with them, the Settings panel's (2026-11-28: either Save takes both).
  const [pendingEdit, setPendingEdit] = useState<{ categories: AxisCategory[]; exceptions: PairException[]; edits: string[]; worked: AxisWorked; scoring: Scoring; settings: Record<Scoring, AxisSettings>; balance: Record<string, number> } | null>(null);
  const changesFromShipped = useMemo(() => [...listChanges(AXIS_LIST.categories, list.categories), ...exceptionChanges(AXIS_LIST.exceptions, list.exceptions, list.categories)], [list]);
  // The list and the saved settings against what ships (2026-12-05): what an export would change for every user.
  const fromShipped = useMemo(() => shippedDifferences(list, tuning), [list, tuning]);
  const [shippedCopied, setShippedCopied] = useState<string | null>(null);
  // The editor shows what is applied until something is changed; the edits ([editing]) count once saved and applied.
  const applied = useMemo<AxisEditing>(() => ({ draft: draftOf(inUse), weights: draftWeights(settings), exceptions: list.exceptions }), [inUse, settings, list.exceptions]);
  const axisLead = (s: AxisSettings) => (c: AxisCategory) => s[c.axis].margin;
  // The categories' edits and the Settings panel's unsaved ones together, whichever Save was pressed (2026-11-28): what
  // Apply would leave, worked out once. The weights and leads are the editor's; the rest of the settings the panel's.
  const saveEdits = async (edits = editing) => {
    if (!edits) throw new Error('No edits to save');
    const problems = [...draftProblems(edits.draft), ...exceptionProblems(edits.draft, edits.exceptions)];
    const { list: edited, renames } = listOf(edits.draft);
    // The editor's weights are the applied scoring's: with the panel switching scoring as well, they'd land on the other one.
    if (cardScoring !== scoring) problems.push('The Settings panel switches the scoring: save that on its own first, then the categories.');
    const other: Scoring = cardScoring === 'raw' ? 'evened' : 'raw';
    const afterSettings = { [cardScoring]: settingsForList({ ...cardSettings, ...edits.weights }, edited, {}), [other]: settingsForList(card.settings[other], edited, renames) } as Record<Scoring, AxisSettings>;
    setEditProblems(problems);
    if (problems.length > 0) return;
    if (!worked || !deps) throw new Error('Edits can only be saved once suggestions are worked out');
    try {
      const scored = await describe(deps, edited, setEditWorking);
      // The same photos in the same order as the matches now, so before and after line up.
      const order = [...worked.rows.raw.keys()].map((key) => worked.photos.get(key)!);
      const after = await work(worked.photos, order, scored, setEditWorking);
      const lines = [...listChanges(inUse, edited), ...exceptionChanges(list.exceptions, edits.exceptions, edited), ...weightEdits(settings, afterSettings[cardScoring], edited, axisLead(settings)), ...cardEdits];
      setPendingEdit({ categories: edited, exceptions: edits.exceptions, edits: lines, worked: after, scoring: cardScoring, settings: afterSettings, balance: afterSettings[cardScoring].descriptionWeights });
    } catch (error) {
      setEditProblems([error instanceof Error ? error.message : String(error)]);
    } finally {
      setEditWorking(null);
    }
  };
  const editWeighed = useMemo(() => {
    if (!pendingEdit || !matches || !worked) return null;
    const after: AxisSettings = { ...pendingEdit.settings[pendingEdit.scoring], descriptionWeights: pendingEdit.balance };
    const s = scoresOf(pendingEdit.worked, pendingEdit.scoring, after);
    const afterMatches = matchLibrary(byMediaKey(s.rows), s.scored, s.overlap, after, byMediaKey(worked.photos), facedBy(after.faces)).matches;
    const lists: AxisLists = { before: matchedCategories, after: s.scored.map((x) => x.category), exceptions: { before: list.exceptions, after: pendingEdit.exceptions } };
    const effects = axisEffects(matches, afterMatches, lists, new Map([...worked.photos].map(([k, p]) => [k, p as ClutterPhoto])));
    const raised = weightChanges(pendingEdit.settings[pendingEdit.scoring], after, pendingEdit.categories).map((c) => `${c.by > 0 ? '+' : '−'}${Math.abs(c.by).toFixed(4)} to “${c.description}”`);
    const what = [...pendingEdit.edits, ...raised];
    return { after, afterMatches, lists, effects, summary: axisSummary(what.length === 0 ? 'No changes' : what.join(' · '), effects, lists) };
  }, [pendingEdit, matches, worked, matchedCategories, list.exceptions, facesVersion]);
  const applyEdits = () => {
    if (!pendingEdit || !editWeighed) throw new Error('No edits to apply');
    setList({ categories: pendingEdit.categories, exceptions: pendingEdit.exceptions });
    setWorked(pendingEdit.worked);
    setTuning({ scoring: pendingEdit.scoring, settings: { ...pendingEdit.settings, [pendingEdit.scoring]: editWeighed.after } });
    setPendingEdit(null);
    setEditing(null);
    // The Settings panel's edits were saved with them.
    setCardDraft(null);
    setCardSaving(false);
    setCopied(null);
  };
  const resetToShipped = () => {
    const edits = { draft: draftOf(AXIS_LIST.categories), weights: draftWeights(settings), exceptions: AXIS_LIST.exceptions };
    setEditProblems([]);
    setEditing(edits);
    void saveEdits(edits);
  };
  const copyFromShipped = () => {
    const text = fromShipped.length === 0 ? 'The developer page has what ships.' : ['How the developer page differs from what ships (dev-clutter.html):', ...fromShipped.map((l) => `- ${l}`)].join('\n');
    navigator.clipboard.writeText(text).then(() => setShippedCopied('Copied.'), (error: unknown) => setShippedCopied(`Couldn't copy (${String(error)}).`));
  };
  const copyChanges = () => {
    const text = changesFromShipped.length === 0 ? 'No changes from the shipped list.' : ['Changes to the subjects and settings (dev-clutter.html):', ...changesFromShipped.map((l) => `- ${l}`)].join('\n');
    navigator.clipboard.writeText(text).then(() => setCopied('Copied.'), (error: unknown) => setCopied(`Couldn't copy (${String(error)}).`));
  };
  const editGrids = useMemo(() => {
    if (!worked || !pendingEdit || !editWeighed) return [];
    const { lists } = editWeighed;
    const [now, edited] = [scoresOf(worked, scoring, settings), scoresOf(pendingEdit.worked, pendingEdit.scoring, editWeighed.after)];
    const tile = (c: AxisChange): Tile => {
      const [before, after] = [now.rows.get(c.mediaKey), edited.rows.get(c.mediaKey)];
      if (!before || !after) throw new Error('A photo the edits change is missing from the scores');
      let nudge: Nudge | undefined;
      if (c.before.verdict === 'clutter' && c.after.verdict !== 'clutter' && c.fromDescription) {
        const id = lists.before[c.before.category!]!.id;
        const at = lists.after.findIndex((x) => x.id === id);
        const description = c.fromDescription;
        if (at >= 0 && lists.after[at]!.descriptions.includes(description)) {
          const raise = axisStayRaise(after, edited.scored, edited.overlap, editWeighed.after, pendingEdit.exceptions, at, description, MAX_BUFFS[pendingEdit.scoring]);
          nudge = {
            description,
            category: lists.after[at]!.label,
            value: pendingEdit.balance[description],
            onChange: (value) => setPendingEdit((p) => (p ? { ...p, balance: withWeightOrNone(p.balance, description, value) } : p)),
            raise,
            max: MAX_BUFFS[pendingEdit.scoring],
            onRaise: () => setPendingEdit((p) => (p && raise !== null ? { ...p, balance: withAxisBuff({ ...p.settings[p.scoring], descriptionWeights: p.balance }, description, raise).descriptionWeights } : p)),
          };
        }
      }
      return {
        mediaKey: c.mediaKey,
        thumbUrl: worked.photos.get(c.mediaKey)?.thumbUrl ?? null,
        caption: axisCaption(c, lists),
        breakdowns: () => comparedCards({ row: before, scored: now.scored, overlap: now.overlap, settings, exceptions: list.exceptions, faces: facesOf(c.mediaKey) }, { row: after, scored: edited.scored, overlap: edited.overlap, settings: editWeighed.after, exceptions: pendingEdit.exceptions, faces: facesOf(c.mediaKey) }, ['Now', 'With the edits']),
        nudge,
        badge: changeStamp(c, lists.after),
      };
    };
    return changeGrids(editWeighed.effects, lists, tile);
  }, [worked, pendingEdit, editWeighed, settings, list.exceptions, scoring, facesVersion, changeStamp]);

  // Save on the Settings card: what the card's edits do to the suggestions, before Apply.
  const cardWeighed = useMemo(() => {
    if (!cardSaving || !matches || !worked || cardEdits.length === 0) return null;
    const [now, carded] = [scoresOf(worked, scoring, settings), scoresOf(worked, cardScoring, cardSettings)];
    const afterMatches = matchLibrary(byMediaKey(carded.rows), carded.scored, carded.overlap, cardSettings, byMediaKey(worked.photos), facedBy(cardSettings.faces)).matches;
    const lists: AxisLists = { before: now.scored.map((x) => x.category), after: carded.scored.map((x) => x.category), exceptions: { before: list.exceptions, after: list.exceptions } };
    const effects = axisEffects(matches, afterMatches, lists, new Map([...worked.photos].map(([k, p]) => [k, p as ClutterPhoto])));
    const tile = (c: AxisChange): Tile => {
      const [before, after] = [now.rows.get(c.mediaKey), carded.rows.get(c.mediaKey)];
      if (!before || !after) throw new Error('A photo the settings change is missing from the scores');
      return {
        mediaKey: c.mediaKey,
        thumbUrl: worked.photos.get(c.mediaKey)?.thumbUrl ?? null,
        caption: axisCaption(c, lists),
        breakdowns: () => comparedCards({ row: before, scored: now.scored, overlap: now.overlap, settings, exceptions: list.exceptions, faces: facesOf(c.mediaKey) }, { row: after, scored: carded.scored, overlap: carded.overlap, settings: cardSettings, exceptions: list.exceptions, faces: facesOf(c.mediaKey) }, ['Now', 'With the settings']),
        badge: changeStamp(c, lists.after),
      };
    };
    return { afterMatches, summary: axisSummary(cardEdits.join(' · '), effects, lists), grids: changeGrids(effects, lists, tile) };
  }, [cardSaving, matches, worked, cardEdits, cardScoring, cardSettings, inUse, list.exceptions, scoring, settings, facesVersion, changeStamp]);
  const applyCard = () => {
    if (!cardDraft) throw new Error('No settings to apply');
    setTuning((t) => withCardSettings(t, cardDraft));
    setCardDraft(null);
    setCardSaving(false);
  };

  // [whole]: a whole number from its min to its max (the votes a pool counts); otherwise any number from 0.
  const number = (value: number, set: (n: number) => void, step: number, label: string, whole?: { min: number; max: number }) => (
    <input
      type="number"
      aria-label={label}
      value={value}
      step={step}
      min={whole?.min ?? 0}
      max={whole?.max}
      onChange={(e) => {
        const x = e.target.valueAsNumber;
        if (whole ? Number.isInteger(x) && x >= whole.min && x <= whole.max : Number.isFinite(x) && x >= 0) set(x);
      }}
    />
  );
  const leadField = (axis: SideAxis, key: 'minScore' | 'margin', label: string) => (
    <SettingsField label={label}>
      {number(cardSettings[axis][key], (x) => setSettings((s) => ({ ...s, [axis]: { ...s[axis], [key]: x } })), cardScoring === 'raw' ? (key === 'margin' ? 0.002 : 0.005) : 0.05, `${axis} ${label}`)}
    </SettingsField>
  );
  // Pooling turned off is remembered, to bring back.
  const toggle = (key: 'pooling', on: boolean) => {
    const now = cardSettings[key];
    if (!on && now > 0) setLastOn((l) => ({ ...l, [`${cardScoring} ${key}`]: now }));
    const back = lastOn[`${cardScoring} ${key}`] ?? STARTING_POOLING[cardScoring];
    setSettings((s) => ({ ...s, [key]: on ? back : 0 }));
  };
  // Trips (search/trips.ts, search/clutterTrips.ts): their settings and each clutter category's rule, on the card like the rest.
  const setTrips = (change: (t: TripSettings) => TripSettings) => setSettings((s) => ({ ...s, trips: change(s.trips) }));
  type TripNumber = 'dayStartHour' | 'awayPhotos' | 'awayShare' | 'usualFactor' | 'usualWindowDays' | 'bridgeDays' | 'homeZoneShare';
  const tripField = (key: TripNumber, label: string, step: number) => (
    <SettingsField label={label}>
      {number(cardSettings.trips[key], (x) => setTrips((t) => ({ ...t, [key]: x })), step, `Trips: ${label}`)}
    </SettingsField>
  );
  const tripProblem = tripSettingsProblem(cardSettings.trips);
  // The face vote: its fields on the card like the rest.
  const setFaces = (change: (v: FaceVote) => FaceVote) => setSettings((s) => ({ ...s, faces: change(s.faces) }));
  const faceField = (key: Exclude<keyof FaceVote, 'notAgainst'>, label: string, step: number) => (
    <SettingsField label={label}>
      {number(cardSettings.faces[key], (x) => setFaces((v) => ({ ...v, [key]: x })), step, `Face vote: ${label}`)}
    </SettingsField>
  );
  const faceProblem = faceVoteProblem(cardSettings.faces);
  const tripRows = tripRuleRows(inUse, cardSettings.tripRules);
  const tripStartLead = cardScoring === 'raw' ? 0.02 : 0.3;
  const setTripRule = (row: TripRuleRow, choice: TripRuleRow['choice'], lead?: number) => setSettings((s) => ({ ...s, tripRules: withTripRule(s.tripRules, row.id, choice, tripStartLead, lead) }));
  // Export summary to folder: one folder picked, then every clutter category's files written into it.
  const [reviewing, setReviewing] = useState<string | null>(null);
  // Set by Cancel; the saving stops before the next category, keeping the files already written.
  const cancelReview = useRef(false);
  const saveAllForReview = async () => {
    cancelReview.current = false;
    if (!worked || !rows || !counts) throw new Error('Review files need suggestions worked out');
    let folder: WritableFolder;
    try {
      folder = await pickFolder();
    } catch (error) {
      // Cancelled: nothing to save.
      if (error instanceof DOMException && error.name === 'AbortError') return;
      throw error;
    }
    const all = [...counts.forms, ...counts.clutter].filter((c) => c.trashable.length > 0 || c.justMissed.length > 0);
    try {
      for (const [i, count] of all.entries()) {
        if (cancelReview.current) {
          setReviewing(`Cancelled after ${i} of ${all.length} categories; their files are saved.`);
          return;
        }
        setReviewing(`Saving ${count.category.label} (${i + 1} of ${all.length})…`);
        for (const file of await reviewFiles(count, worked, scoresOf(worked, scoring, settings), settings, settingsLine, list.exceptions, preview)) await writeFile(folder, file.name, file.blob);
      }
      setReviewing(`Saved ${all.length} categories.`);
    } catch (error) {
      setReviewing(`Couldn’t save (${error instanceof Error ? error.message : String(error)})`);
    }
  };
  // The lab folder: request.json written by a coding agent, applied here, the results written back.
  const [lab, setLab] = useState<LabConnection>({ folder: null, state: 'none', message: 'Not connected.' });
  useEffect(() => {
    void findLabFolder().then(
      async (folder) => {
        if (!folder) return;
        const granted = (await folder.queryPermission({ mode: 'readwrite' })) === 'granted';
        setLab({ folder, state: granted ? 'watching' : 'reconnect', message: granted ? 'Watching for request.json.' : 'Chrome needs permission again after a reload.' });
      },
      (error: unknown) => setLab((l) => ({ ...l, message: `The lab folder couldn’t be found again (${String(error)}).` })),
    );
  }, []);
  const connectLab = async () => {
    try {
      const folder = lab.state === 'reconnect' && lab.folder ? lab.folder : await pickFolder();
      if ((await folder.requestPermission({ mode: 'readwrite' })) !== 'granted') {
        setLab({ folder, state: 'reconnect', message: 'Chrome wasn’t given permission to the folder.' });
        return;
      }
      await keepLabFolder(folder);
      setLab({ folder, state: 'watching', message: 'Watching for request.json.' });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setLab((l) => ({ ...l, message: `Couldn’t connect (${error instanceof Error ? error.message : String(error)})` }));
    }
  };
  const runLab = (folder: WritableFolder, request: LabRequest) => runLabRequest({ worked, deps, matches, counts, list, tuning, setLab, lookForFaces, matchedCategories, seen, agentSeen, preview, inUse, account, labelBook, book, changeBook, setList, setWorked, setTuning }, folder, request);
  // Looks for a new request every few seconds; one whose folder already has a result is done.
  const runLabNow = useRef(runLab);
  runLabNow.current = runLab;
  // Whether the page can take a request now: suggestions worked out, nothing being worked out, no popup of
  // what a change does open. Edits not yet applied don't stop it: it measures against what is applied.
  const labReady = useRef(false);
  labReady.current = worked !== null && matches !== null && counts !== null && progress === null && pendingEdit === null && !cardSaving;
  const labBusy = useRef(false);
  useEffect(() => {
    const folder = lab.folder;
    if (lab.state !== 'watching' || !folder) return;
    const look = async () => {
      if (labBusy.current) return;
      labBusy.current = true;
      try {
        const notFound = (error: unknown) => error instanceof DOMException && error.name === 'NotFoundError';
        let text: string;
        try {
          text = await (await (await folder.getFileHandle('request.json', { create: false })).getFile()).text();
        } catch (error) {
          // No request yet; anything else (a lost permission) is said.
          if (!notFound(error)) setLab((l) => ({ ...l, message: `request.json couldn’t be read (${String(error)})` }));
          return;
        }
        const read = readLabRequest(text);
        if ('problem' in read) {
          setLab((l) => ({ ...l, message: `request.json: ${read.problem}` }));
          return;
        }
        try {
          await (await folder.getDirectoryHandle(read.request.id, { create: false })).getFileHandle('result.json', { create: false });
          return;
        } catch (error) {
          // Not done yet.
          if (!notFound(error)) throw error;
        }
        if (!labReady.current) {
          // The same message each time it looks: kept as it is, so the page isn't redrawn every few seconds.
          const waiting = `${read.request.id}: waiting until the page is ready (suggestions worked out, no Save popup open).`;
          setLab((l) => (l.message === waiting ? l : { ...l, message: waiting }));
          return;
        }
        setLab((l) => ({ ...l, message: `${read.request.id}: working…` }));
        await writeFile(folder, 'status.json', JSON.stringify({ state: 'working', request: read.request.id }));
        let message: string;
        try {
          message = await runLabNow.current(folder, read.request);
        } catch (error) {
          message = `${read.request.id}: failed (${error instanceof Error ? error.message : String(error)})`;
          const out = await folder.getDirectoryHandle(read.request.id, { create: true });
          await writeFile(out, 'result.json', JSON.stringify(labRefusal(read.request.id, [message]), null, 2));
        }
        await writeFile(folder, 'status.json', JSON.stringify({ state: 'idle', last: read.request.id, message }));
        setLab((l) => ({ ...l, message }));
      } finally {
        labBusy.current = false;
      }
    };
    const timer = setInterval(() => void look(), LAB_POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [lab.folder, lab.state]);
  // The label book (2026-11-28): every labeller's latest answers, kept in this browser and shared with the tabs this
  // page opens; the lab scores every change against them.
  // Yours, as the scores read them (random where drawn so).
  const labels = useMemo(() => labelsOf(book, YOU), [book]);
  // The labels with near-duplicates' copied in (withDuplicates): what the scores, the edges and the samples count; the
  // labelling screen and Review labels use the labeller's own.
  const seen = useMemo(() => withDuplicates(labels, moments), [labels, moments]);
  // The agent's labels (2026-11-27), given through the lab: compared with yours, never merged.
  const agentLabels = useMemo(() => labelsOf(book, AGENT), [book]);
  const agentSeen = useMemo(() => withDuplicates(agentLabels, moments), [agentLabels, moments]);
  const agentText = useMemo(() => agentLine(agentLabels), [agentLabels]);
  const copiedText = useMemo(() => copiedLine(seen), [seen]);
  // The labels scored against suggestions [m] from a list: all of them and the random ones; null with no labels yet.
  const scored = useCallback((m: AxisMatch[] | null, categories: readonly AxisCategory[], exceptions: readonly PairException[]): LabelScorePair | null => {
    if (!worked || !m || Object.keys(labels).length === 0) return null;
    const photos = new Map([...worked.photos].map(([k, p]) => [k, { eligible: p.eligible, approved: p.approved }]));
    return { all: scoreLabels(m, categories, exceptions, photos, seen), random: scoreLabels(m, categories, exceptions, photos, labelParts(seen).random) };
  }, [worked, labels, seen]);
  // What the edits and settings waiting in a Save popup do to precision and recall.
  const editScores = useMemo(() => {
    if (!pendingEdit || !editWeighed) return null;
    const [before, after] = [scored(matches, inUse, list.exceptions), scored(editWeighed.afterMatches, pendingEdit.categories, pendingEdit.exceptions)];
    return before && after ? scoresChange(before, after) : null;
  }, [pendingEdit, editWeighed, scored, matches, inUse, list.exceptions]);
  const cardScores = useMemo(() => {
    if (!cardWeighed) return null;
    const [before, after] = [scored(matches, inUse, list.exceptions), scored(cardWeighed.afterMatches, inUse, list.exceptions)];
    return before && after ? scoresChange(before, after) : null;
  }, [cardWeighed, scored, matches, inUse, list.exceptions]);
  // The photos to label (a sample, when opened), and the ones labelled since, to go back through. [via]: where the
  // answers are given (the label book keeps it). [random]: photos drawn at random from the library, which join your
  // random draw once answered.
  const [labelling, setLabelling] = useState<{ queue: string[]; history: string[]; via: LabelSource; random: boolean } | null>(null);
  const openLabelling = (random: boolean) => {
    if (!worked || !matches || !counts) throw new Error('Labelling needs the suggestions worked out');
    const photos = new Map([...worked.photos].map(([k, p]) => [k, { eligible: p.eligible, approved: p.approved }]));
    if (!random) {
      setLabelling({ queue: oneOfEachMoment(labelSample(matches, counts, inUse, list.exceptions, photos, seen, SAMPLE_SIZES, 1), moments), history: [], via: 'edge', random });
      return;
    }
    // Drawn photos labelled before keep their answer, now in the random draw too; the rest are asked.
    // A drawn photo with a near-duplicate's label takes it as its own answer, given now.
    const { queue, reused } = randomSample(matches, photos, seen, RANDOM_SAMPLE_SIZE, 2);
    const at = Date.now();
    changeBook((b) => drawnAtRandom(reused.reduce((next, k) => (labels[k] === undefined ? answered(next, YOU, k, seen[k]!, 'random', at) : next), b), YOU, reused));
    setLabelling({ queue: oneOfEachMoment(queue, moments), history: [], via: 'random', random });
  };
  // Review labels (2026-11-28): any labeller's answers, found by filters, looked at in a grid or gone through again.
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>(() => anyFilter());
  const [reviewCopies, setReviewCopies] = useState(false);
  const [reviewAll, setReviewAll] = useState(false);
  const [reviewRun, setReviewRun] = useState<ReviewRun | null>(() => {
    try {
      return readRun(localStorage.getItem(REVIEW_RUN_KEY));
    } catch (error) {
      console.warn('Photo Cleaner: the go-through of Review labels kept in this browser couldn’t be read; it starts afresh', error);
      return null;
    }
  });
  // A label that says another category than the one a photo is shown in, badged on its tile (2026-12-02).
  const trashable = useMemo(() => (worked ? new Map([...worked.photos].map(([k, p]) => [k, { eligible: p.eligible, approved: p.approved }])) : null), [worked]);
  const reviewFound = useMemo(() => (matches && trashable ? reviewKeys(book, reviewFilter, matches, inUse, list.exceptions, trashable) : []), [book, reviewFilter, matches, inUse, list.exceptions, trashable]);
  // The labels reviewed, with their copies: yours or the agent's.
  const reviewOwn = useMemo(() => (reviewFilter.who === AGENT ? agentLabels : reviewFilter.who === YOU ? labels : labelsOf(book, reviewFilter.who)), [reviewFilter.who, agentLabels, labels, book]);
  const reviewSeen = useMemo(() => withDuplicates(reviewOwn, moments), [reviewOwn, moments]);
  const reviewGroups = useMemo(() => (reviewCopies ? copiedGroups(reviewFound, reviewOwn, reviewSeen, moments) : []), [reviewCopies, reviewFound, reviewOwn, reviewSeen, moments]);
  const reviewRunLeft = useMemo(() => (reviewRun && matches && trashable ? stillToReview(book, reviewKeys(book, reviewRun.filter, matches, inUse, list.exceptions, trashable), reviewRun.startedAt) : null), [reviewRun, book, matches, inUse, list.exceptions, trashable]);
  const startReviewRun = () => {
    const run: ReviewRun = { filter: reviewFilter, startedAt: Date.now() };
    try {
      localStorage.setItem(REVIEW_RUN_KEY, saveRun(run));
    } catch (error) {
      setSaveProblem(`The go-through couldn't be kept in this browser, so it can't be carried on after the page closes (${String(error)}).`);
    }
    setReviewRun(run);
    setLabelling({ queue: reviewFound, history: [], via: 'review', random: false });
  };
  const labelKinds = useMemo(() => inUse.filter(isLabelKind).map((c) => ({ id: c.id, label: c.label, verdict: c.verdict })), [inUse]);
  // How the labelling screen asks, kept in this browser: a friend's laptop stays on simple.
  const [labelMode, setLabelMode] = useState<LabelMode>(() => {
    try {
      return localStorage.getItem(LABEL_MODE_KEY) === 'simple' ? 'simple' : 'kinds';
    } catch (error) {
      console.warn('Photo Cleaner: the labelling mode kept in this browser couldn’t be read', error);
      return 'kinds';
    }
  });
  const chooseLabelMode = (mode: LabelMode) => {
    setLabelMode(mode);
    try {
      localStorage.setItem(LABEL_MODE_KEY, mode);
    } catch (error) {
      setSaveProblem(`The labelling mode couldn't be kept in this browser (${String(error)}).`);
    }
  };
  const labelGuesses = useCallback((key: string) => {
    const row = rows?.get(key);
    if (!worked || !row) throw new Error('A photo to label is missing from the scores');
    return kindGuesses(row, scores!.scored, settings);
  }, [worked, rows, scores, settings]);
  const labelThumb = useCallback((key: string) => worked?.photos.get(key)?.thumbUrl ?? null, [worked]);
  const labelText = useMemo(() => {
    const now = scored(matches, inUse, list.exceptions);
    return now ? labelLine(now.all, now.random) : null;
  }, [scored, matches, inUse, list.exceptions]);
  // Precision and recall now, for the top of Results.
  const scoresText = useMemo(() => {
    const now = scored(matches, inUse, list.exceptions);
    return now ? scoresLine(now) : null;
  }, [scored, matches, inUse, list.exceptions]);
  const edge = useMemo(() => (counts && Object.keys(seen).length > 0 ? edgeLines(edgeScores(counts, seen)) : null), [counts, seen]);
  // A photo opened large in Results or Review labels: your label, given or changed there (2026-11-28). None while the
  // labels kept can't be read, so nothing is written over them.
  const matchByKey = useMemo((): ReadonlyMap<string, AxisMatch> => new Map((matches ?? []).map((m) => [m.mediaKey, m])), [matches]);
  // The clutter categories offering a photo, for the category asked with your label.
  const offeredOf = useCallback((key: string) => {
    const match = matchByKey.get(key);
    return match ? offeredIn(match, inUse, list.exceptions) : [];
  }, [matchByKey, inUse, list.exceptions]);
  // Results' stamps and their filter (2026-12-02): each category's photos labelled otherwise, in place of its samples;
  // categories with none hidden.
  const badgeOf = useCallback((key: string, target: StampTarget) => labelBadge(book, key, target, kindIds, offeredOf(key), kindName), [book, kindIds, offeredOf, kindName]);
  const [otherwiseFilter, setOtherwiseFilter] = useState<OtherwiseFilter>('all');
  const otherwiseIn = useMemo(() => {
    if (otherwiseFilter === 'all' || !counts) return new Map<string, { keys: string[]; filter: Exclude<OtherwiseFilter, 'all'> }>();
    const filter = otherwiseFilter;
    return new Map([...counts.forms, ...counts.clutter, ...counts.keepers, ...counts.neither].map((c) => [countKey(c), { keys: labelledOtherwise(book, c.trashable.map((p) => p.mediaKey), stampOf(c.category as AxisCategory), kindIds, offeredOf, filter), filter }]));
  }, [otherwiseFilter, counts, book, kindIds, offeredOf]);
  // The photos with no side that counts, with the filter on: those it lets through, stamped as neither offered nor kept.
  const undecidedShown = useMemo(
    () => (otherwiseFilter === 'all' || !counts ? null : labelledOtherwise(book, counts.undecidedPhotos.map((p) => p.mediaKey), NEITHER_STAMP, kindIds, offeredOf, otherwiseFilter)),
    [otherwiseFilter, counts, book, kindIds, offeredOf],
  );
  const shownWithFilter = (c: CategoryCount) => otherwiseFilter === 'all' || (otherwiseIn.get(countKey(c))?.keys.length ?? 0) > 0;
  const zoomLabelling = useCallback((via: LabelSource): ZoomLabelling => ({
    label: (key) => zoomLabel(book, key, seen[key]?.copied ? seen[key] : undefined, kindName),
    onAnswer: (key, verdict) => changeBook((b) => answered(b, YOU, key, buttonAnswer(answerOf(b, YOU, key), verdict), via, Date.now())),
    onClear: (key) => changeBook((b) => cleared(b, YOU, key)),
    picker: (key) => kindPicker(answerOf(book, YOU, key), labelGuesses(key), labelKinds, offeredOf(key), kindName),
    onKind: (key, kind) => changeBook((b) => answered(b, YOU, key, withKind(answerOf(b, YOU, key), offeredOf(key), kind), via, Date.now())),
  }), [book, seen, kindName, changeBook, offeredOf, labelGuesses, labelKinds]);
  const resultsLabelling = useMemo(() => (labelBook ? zoomLabelling('results') : null), [labelBook, zoomLabelling]);
  const reviewLabelling = useMemo(() => (labelBook ? zoomLabelling('review') : null), [labelBook, zoomLabelling]);
  // A photo opened large from what the edits or the settings change, before Apply (2026-11-29).
  const changesLabelling = useMemo(() => (labelBook ? zoomLabelling('changes') : null), [labelBook, zoomLabelling]);
  // A labelled photo in Review labels' grid, its answer (or the label it copies) under it.
  const reviewTile = (key: string, caption: string): Tile => {
    const row = rows?.get(key);
    if (!worked || !scores || !row) throw new Error('A labelled photo is missing from the scores');
    // The scores' own categories: with the face vote on, People has one more description than the list (2026-12-01:
    // the list's own made every photo opened here fail).
    return { mediaKey: key, thumbUrl: worked.photos.get(key)?.thumbUrl ?? null, caption: plain(caption), breakdowns: () => axisCards(row, scores.scored, scores.overlap, settings, list.exceptions, null, SIDE_ROWS, facesOf(key)), everything: () => axisCards(row, scores.scored, scores.overlap, settings, list.exceptions, null, 'large', facesOf(key)) };
  };
  // The grid's photos: while the filters and the matches stay, those shown keep their places when a label changes
  // ([heldReview]), so a photo relabelled while open stays open.
  const reviewShownBefore = useRef<{ filter: ReviewFilter; matches: AxisMatch[] | null; keys: string[] } | null>(null);
  const reviewHeld = useMemo(() => {
    const before = reviewShownBefore.current;
    const keys = before && before.filter === reviewFilter && before.matches === matches ? heldReview(book, reviewFilter.who, before.keys, reviewFound) : reviewFound;
    reviewShownBefore.current = { filter: reviewFilter, matches, keys };
    return keys;
  }, [book, reviewFilter, matches, reviewFound]);
  const reviewTiles = useMemo(() => {
    if (!worked || !rows) return [];
    const answerLine = (key: string) => {
      const a = book.labellers[reviewFilter.who]?.answers[key];
      if (!a) throw new Error('A reviewed photo has no answer');
      return answerCaption(a, kindName);
    };
    if (reviewCopies) return reviewGroups.flatMap((g) => [...g.from.map((k) => reviewTile(k, answerLine(k))), ...g.copies.map((k) => reviewTile(k, copyCaption(reviewSeen[k]!, kindName)))]);
    return reviewHeld.map((k) => reviewTile(k, answerLine(k)));
    // reviewTile reads worked, the scores and their rows, settings and the exceptions, all listed.
  }, [worked, scores, rows, settings, list.exceptions, book, reviewFilter.who, kindName, reviewCopies, reviewGroups, reviewSeen, reviewHeld]);
  const reviewShown = reviewAll ? reviewTiles : reviewTiles.slice(0, REVIEW_SHOWN);
  const reviewWho = useMemo(() => whoOptions(book), [book]);
  const reviewDays = useMemo(() => dayOptions(book, reviewFilter.who), [book, reviewFilter.who]);
  const reviewKinds = useMemo(() => kindOptions(inUse.filter(isLabelKind)), [inUse]);
  const reviewTops = useMemo(() => topOptions(inUse), [inUse]);
  const reviewButtons = runButtons(reviewFound.length, reviewRun && reviewRunLeft ? { left: reviewRunLeft.length, startedAt: reviewRun.startedAt } : null);
  // Copy scores: the numbers alone, for someone who labelled their own library to send back.
  const [scoresCopied, setScoresCopied] = useState<string | null>(null);
  const copyScores = () => {
    if (!worked || !matches || !counts) throw new Error('Copy scores needs the suggestions worked out');
    const photos = new Map([...worked.photos].map(([k, p]) => [k, { eligible: p.eligible, approved: p.approved }]));
    const text = scoresReport({
      version: extensionVersion(), matched: counts.photos, totals: counts.totals, changes: changesFromShipped, scoring, settings,
      all: scoreLabels(matches, inUse, list.exceptions, photos, seen), random: scoreLabels(matches, inUse, list.exceptions, photos, labelParts(seen).random), edge: edgeScores(counts, seen),
    });
    navigator.clipboard.writeText(text).then(() => setScoresCopied('Copied: numbers only, no photos.'), (error: unknown) => setScoresCopied(`Couldn't copy (${String(error)}).`));
  };
  const suggested = counts ? counts.clutter.filter((c) => c.trashable.length >= minPhotos) : [];
  const tooFew = counts ? counts.clutter.filter((c) => c.trashable.length < minPhotos) : [];
  return (
    <TripReasoningContext.Provider value={tripOf}>
    <main className="review calibration">
      <header>
        <h1>Photo Cleaner <span className="muted">/ Lab (developer tool)</span></h1>
        <p className="account mono">{account ? `Google Photos account: ${accountLabel(account, answer?.account?.email ?? null)}` : 'No account yet'}</p>
        {/* Folded: one line that says it is there, the whole of it for whoever opens it. */}
        <details className="clutter-intro">
          <summary>How it works <span className="muted small">· nothing is trashed from this page: it is for tuning the suggestions</span></summary>
          <div className="muted clutter-intro-text">
            The AI compares each photo with {axisDescriptionCount(list).toLocaleString()} short descriptions, grouped into categories. Some categories are
            clutter, some are keepers (like memories, one-off moments), the rest neutral. They come in two flavours: subjects and settings. A subject is what a
            photo is of, a setting where it is. Each photo gets its best subject and its best setting.
            Keeper wins over clutter, unless you add an exception (see the Exceptions section).
            <br />
            <br />
            When is a photo offered for trashing? On each side (the subject and the setting) the winner category has to have a high enough confidence score and has to be far enough
            ahead of the other verdicts, in order to count (a second best of its own verdict doesn’t matter: two kinds of clutter close together still count as
            clutter). See the minimum confidence and minimum lead in Settings below. Then, in
            this order:
            <ul>
              <li>when the subject and the setting both count and there was an exception set naming that exact pair, that exception decides;</li>
              <li>else if either side (that counts) is a keeper, that side “keeps” the photo (not offered);</li>
              <li>with the “Keepers close behind keep it” setting enabled, even a side won by clutter/neutral can be overruled by a keeper close enough to the top (within the lead of the top category);</li>
              <li>else a clutter subject or setting (that counts) offers it for trashing.</li>
            </ul>
            Weights are added to scores before photos are compared (these are the weights for {scoringName(scoring)}; each scoring keeps its own); an empty
            minimum lead uses its side’s.
            <br />
            <br />
            Tags are different. Tags at the moment focus on the form of the photo and measure it against a baseline. For example, Accidental shots against
            Intended photos. Within each tag, the winner is found the same way (minimum confidence, minimum lead), but a tag takes no part in the order above:
            its clutter category offers the photo for trashing on its own, as a suggestion of its own, even when the subject or setting keeps it. This is in order to
            allow the user to decide separately what to do about screenshots/accidental shots.
            <br />
            <br />
            The system leans towards keeping, by design: a wrong offer costs much more than a missed one.
            <ul>
              <li>Keep beats clutter between the two sides: a subject that keeps wins over a setting that says clutter, and the other way round.</li>
              <li>Not offered is the default: clutter has to win outright on a side. A tie, a winner without a say, or a neutral winner leaves the photo alone.</li>
              <li>Neutral works against clutter: a neutral close behind stops clutter counting, and a photo nothing claims isn’t offered.</li>
              <li>The “Keepers close behind keep it” setting as well as trip detection and face detection, when on, only ever help keepers.</li>
              <li>Two things go the other way: tags offer a photo even when it is kept, and exceptions can make a pair clutter even in a keep setting.</li>
            </ul>
            <br />
            <br />
            Hover over a photo to see how it scored. Nothing is trashed from this page: it is for tuning the suggestions only.
            <br />
            All settings stay in this browser, until you ask Claude to bake them into the code.
          </div>
        </details>
      </header>
      {/* The library, read and scored when the page opens: every photo against every description, the slow part. A saved change to the
          categories scores the same photos again by itself (only new descriptions go to the AI); the settings need no scoring at all. */}
      <section className="card">
        <h2>Library</h2>
        {progress && <p className="working" role="status"><span className="spinner-inline" />{progress}</p>}
        {problem && <p className="warn">{problem}</p>}
        {needsPhotos && (
          <p className="warn">
            <a href="https://photos.google.com/" onClick={(e) => { e.preventDefault(); void openPhotos(); }}>Open Google Photos</a> first, so the account is known.
          </p>
        )}
        {counts && <p className="mono">{counts.photos.toLocaleString()} photos matched</p>}
        <div className="buttons clutter-show-all">
          <button disabled={progress !== null} onClick={() => void workOut()}>Read the library again</button>
          <Info>Read and scored automatically when this page opens, which takes a while. Needed again only after a new scan finds new photos: saving changes to the categories or settings works out the suggestions again by itself.</Info>
        </div>
      </section>
      <section className="card">
        {loaded.notes.map((note) => <p key={note} className="warn small">{note}</p>)}
        {saveProblem && <p className="warn small">{saveProblem}</p>}
        {momentsProblem && <p className="warn small">{momentsProblem}</p>}
        <ShippedView lines={fromShipped} copied={shippedCopied} onCopy={copyFromShipped} />
        <AxisListView
          list={{ categories: [...inUse], exceptions: list.exceptions }} changes={changesFromShipped} copied={copied} open={listOpen} onToggle={setListOpen} onCopy={copyChanges} canReset={worked !== null && progress === null && editing === null} onReset={resetToShipped}>
          <AxisEditor editing={editing ?? applied} edited={editing !== null} onChange={setEditing} settings={settings} scoring={scoring} problems={editProblems} working={editWorking} canSave={worked !== null && progress === null} onSave={() => void saveEdits()} onDiscard={() => { setEditing(null); setEditProblems([]); }} />
        </AxisListView>
      </section>
      {/* Shown straight away, like the categories: the fields need no scores; Save waits for them. */}
        <section className="card">
          <details className="clutter-settings">
          <summary>Settings{cardEdits.length > 0 && <span className="muted small"> · not saved yet</span>}</summary>
          <SettingsGroup title="Suggestions" info="A category offering fewer isn't suggested (it is listed at the end of Suggested searches). Counts at once, without Save.">
            <SettingsField label="Photos for a suggestion">
              <input type="number" value={minPhotos} step={5} min={0} onChange={(e) => Number.isFinite(e.target.valueAsNumber) && setMinPhotos(e.target.valueAsNumber)} />
            </SettingsField>
          </SettingsGroup>
          <SettingsGroup
            title="Scoring"
            info={`${cardScoring === 'raw'
              ? 'Scores as the AI model gives them. Some descriptions (short, vague ones most) score high on every photo, so they win more often.'
              : 'Each score is how far above that description’s average over the whole library the photo is, counted in its usual spread: 0 is average, 2 is far above it. A description that is high on every photo no longer wins by default.'} Each scoring keeps its own settings and weights.`}
          >
            <SettingsWide>
              <div className="segmented" role="group" aria-label="Scoring">
                <button className={cardScoring === 'raw' ? 'selected' : ''} aria-pressed={cardScoring === 'raw'} onClick={() => setCard((t) => ({ ...t, scoring: 'raw' }))}>Raw scores</button>
                <button className={cardScoring === 'evened' ? 'selected' : ''} aria-pressed={cardScoring === 'evened'} onClick={() => setCard((t) => ({ ...t, scoring: 'evened' }))}>Evened out</button>
              </div>
            </SettingsWide>
          </SettingsGroup>
          <SettingsGroup
            title="Leads"
            info="On each side the leader counts only with at least the minimum confidence, and only when it leads the other verdicts by the minimum lead. A category’s own minimum lead, set in the editor, replaces its side’s."
          >
            <SettingsWide>
              <table className="settings-table">
                <thead>
                  <tr>
                    <th />
                    <th>minimum confidence</th>
                    <th>minimum lead</th>
                  </tr>
                </thead>
                <tbody>
                  {(inUse.some((c) => c.axis === 'form') ? (['subject', 'setting', 'form'] as const) : (['subject', 'setting'] as const)).map((axis) => (
                    <tr key={axis}>
                      <th>{axis === 'subject' ? 'Subject' : axis === 'setting' ? 'Setting' : 'Tags'}</th>
                      {(['minScore', 'margin'] as const).map((key) => (
                        <td key={key}>
                          {number(cardSettings[axis][key], (x) => setSettings((s) => ({ ...s, [axis]: { ...s[axis], [key]: x } })), cardScoring === 'raw' ? (key === 'margin' ? 0.002 : 0.005) : 0.05, `${axis} ${key === 'margin' ? 'minimum lead' : 'minimum confidence'}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </SettingsWide>
          </SettingsGroup>
          {/* The two votes beside the lead, each a switch to measure what it does (2026-11-28). */}
          <SettingsGroup
            title="Keepers"
            info="A keeper close enough behind the leader (within its lead) keeps the photo. Off: only a keeper that leads keeps it."
          >
            <SettingsCheck label="Keepers close behind keep it" checked={cardSettings.keepersCloseBehind} onChange={(on) => setSettings((s) => ({ ...s, keepersCloseBehind: on }))} />
          </SettingsGroup>
          <SettingsGroup
            title="Pooling"
            info={
              <>
                On each side, the descriptions of one verdict (clutter, keep, or neither) close behind the best add to it, and the lead is measured between those pools.
                Each votes exp(−gap ÷ pooling), 1 when level with the best, then shrinks by how much it overlaps with one above it over the whole library: “a city view”,
                “a landscape” and “a sky adventure” count about once, “a famous landmark” on its own. The best votes count, as many as “Most votes per pool” (1 is the best
                alone): pool = best + pooling × ln(sum). With “Stop at another verdict”, a pool counts its descriptions in score order only until the first of another
                verdict: two clutter, a keeper, two more clutter is two clutter votes, not four. With “Pool keepers close behind”, the keepers’ pool is measured against
                the leader’s; without, their best description alone. Off: only the best counts.
              </>
            }
          >
            <SettingsCheck label="Pooling" checked={cardSettings.pooling > 0} onChange={(on) => toggle('pooling', on)} />
            {cardSettings.pooling > 0 && (
              <>
                <SettingsField label="How far behind a vote counts">{number(cardSettings.pooling, (x) => setSettings((s) => ({ ...s, pooling: x })), cardScoring === 'raw' ? 0.005 : 0.05, 'Pooling')}</SettingsField>
                <SettingsField label="Most votes per pool">{number(cardSettings.pooledVotes, (x) => setSettings((s) => ({ ...s, pooledVotes: x })), 1, 'Most votes per pool', { min: 1, max: POOLED_MAX })}</SettingsField>
                <SettingsCheck label="Stop at another verdict" checked={cardSettings.pooledRuns} onChange={(on) => setSettings((s) => ({ ...s, pooledRuns: on }))} />
                <SettingsCheck label="Each other verdict apart" checked={cardSettings.poolApart} onChange={(on) => setSettings((s) => ({ ...s, poolApart: on }))} />
                {cardSettings.keepersCloseBehind && <SettingsCheck label="Pool keepers close behind" checked={cardSettings.poolKeepers} onChange={(on) => setSettings((s) => ({ ...s, poolKeepers: on }))} />}
              </>
            )}
          </SettingsGroup>
          <SettingsGroup
            title="Trips"
            info="On a day spent away (a keeper day: many photos of views, sights, museums or nature, far more than usual around then; or a time zone rarely used around then), the clutter categories below are held back: kept, or offered only when clutter is further ahead. Trips only hold clutter back, never add any."
          >
            <SettingsCheck label="Trips" checked={cardSettings.trips.on} onChange={(on) => setTrips((t) => ({ ...t, on }))} />
            {locationText !== null && (
              <SettingsWide>
                {locationText.map((line) => <p key={line} className="muted small">{line}</p>)}
              </SettingsWide>
            )}
            {cardSettings.trips.on && (
              <>
                {tripField('awayPhotos', 'Keeper day: photos away, at least', 1)}
                {tripField('awayShare', 'and a share of the day of at least', 0.05)}
                {tripField('usualFactor', 'and × the usual share', 0.5)}
                {tripField('usualWindowDays', '“Usual” over ± days', 1)}
                {tripField('bridgeDays', 'Join trip days up to this many days apart', 1)}
                {tripField('dayStartHour', 'A day starts at (hour)', 1)}
                <SettingsCheck label="Time zones" checked={cardSettings.trips.timeZones} onChange={(on) => setTrips((t) => ({ ...t, timeZones: on }))} />
                {cardSettings.trips.timeZones && tripField('homeZoneShare', 'Home: a time zone on at least this share of the days around', 0.05)}
                {tripProblem !== null && (
                  <SettingsWide>
                    <p className="warn small">{tripProblem}</p>
                  </SettingsWide>
                )}
                <SettingsWide>
                  <table className="clutter-trip-rules">
                    <tbody>
                      {tripRows.map((row) => (
                        <tr key={row.id}>
                          <td>{row.label}</td>
                          <td>
                            <select aria-label={`On a trip: ${row.label}`} value={row.choice} onChange={(e) => setTripRule(row, e.target.value as TripRuleRow['choice'])}>
                              <option value="unchanged">unchanged on a trip</option>
                              <option value="keep">kept on a trip</option>
                              <option value="lead">on a trip, needs more lead</option>
                            </select>
                          </td>
                          <td>{row.lead !== null && number(row.lead, (x) => setTripRule(row, 'lead', x), cardScoring === 'raw' ? 0.005 : 0.05, `On a trip: ${row.label}, more lead`)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </SettingsWide>
              </>
            )}
          </SettingsGroup>
          {/* Faces (2026-11-29): what a face that counts is, for "needs a face" and the face vote alike, then the vote. */}
          <SettingsGroup
            title="Faces"
            info="A face the face model finds counts when it is at least this large, this sure, this whole and this much facing the camera (1 looks straight at it, 0 is a profile, from where the nose sits between the eyes; 0 counts every face). The same face counts for both: a category that needs a face drops out of a photo without one, and the face vote counts it for People."
          >
            {faceField('minSize', 'Counts from (share of the photo)', 0.001)}
            {faceField('minCertainty', 'At least this sure (0–1)', 0.05)}
            {faceField('maxCut', 'At most this much cut off (0–1)', 0.05)}
            {faceField('minFacing', 'At least this much facing the camera (0–1)', 0.1)}
            {faceProblem !== null && (
              <SettingsWide>
                <p className="warn small">{faceProblem}</p>
              </SettingsWide>
            )}
            <SettingsWide>
              <div className="row">
                <button disabled={worked === null || findingFaces !== null || facesLeft === 0} onClick={() => void findEveryFace()}>{worked !== null && facesLeft === 0 ? 'Faces found in every photo' : 'Find faces in every photo'}</button>
                {findingFaces !== null && <button onClick={() => (stopFaces.current = true)}>Stop</button>}
                <span className="muted small">{facesText}</span>
              </div>
            </SettingsWide>
          </SettingsGroup>
          <SettingsGroup
            title="Face vote"
            info={
              <>
                A face that counts is one more description of People, scored in the range People’s own descriptions score in this library: the least face that counts
                as People’s typical score (the median of each photo’s best), one of the full vote’s size or larger as its strongest (the 99th percentile), times the
                weight; between, by its size. It competes like any description: a face on a TV still has to beat Screens. Less sure faces, faces cut off and faces
                turned away count a little less (a profile 70%). Not against: clutter whose photos carry a face of their own (an ID card’s, a person on a TV or in a
                meme); when one of these is the best subject without the face, the face doesn’t vote. Raw scores only.
              </>
            }
          >
            <SettingsCheck label="Face vote" checked={cardSettings.faces.weight > 0} disabled={cardScoring !== 'raw'} onChange={(on) => setFaces((v) => ({ ...v, weight: on ? 1 : 0 }))} />
            {cardSettings.faces.weight > 0 && (
              <>
                {faceField('weight', 'Weight', 0.1)}
                {faceField('fullAt', 'Full vote from (share of the photo)', 0.01)}
                <SettingsWide>
                  {/* Clutter whose photos carry faces (2026-11-29): an ID card's, a TV's. */}
                  <p className="settings-subhead">Not against</p>
                  <div className="settings-choices">
                    {inUse.filter((c) => c.verdict === 'clutter' && c.axis === 'subject').map((c) => (
                      <SettingsCheck
                        key={c.id}
                        label={c.label}
                        checked={cardSettings.faces.notAgainst.includes(c.id)}
                        onChange={(on) => setFaces((v) => ({ ...v, notAgainst: on ? [...v.notAgainst, c.id] : v.notAgainst.filter((id) => id !== c.id) }))}
                      />
                    ))}
                  </div>
                </SettingsWide>
              </>
            )}
          </SettingsGroup>
          <div className="buttons clutter-show-all">
            <button className="primary" disabled={cardEdits.length === 0 || tripProblem !== null || faceProblem !== null || worked === null || progress !== null} onClick={() => (editing !== null ? void saveEdits(editing) : setCardSaving(true))}>Save settings…</button>
            <button disabled={cardDraft === null} onClick={() => setCardDraft(null)}>Discard</button>
            <span className="muted small">{cardEdits.length === 0 ? 'Changes here count only once saved and applied; the lab measures against what is applied.' : `Not applied yet: ${cardEdits.join(' · ')}`}</span>
          </div>
          </details>
        </section>
      {/* What the list and settings come to, as they stand: worked out again at once on every saved change. */}
      {/* Shown from the start, greyed out until the library is read, so the page keeps its shape. */}
      {!(counts && worked && scores) && (
        <section className="card clutter-results-waiting" aria-busy="true">
          <h2 className="clutter-results-title">Results</h2>
          <p className="clutter-results-totals">{needsPhotos ? 'Once Google Photos is open and the library is read.' : 'Once the library is read.'}</p>
          <div className="buttons clutter-show-all clutter-results-export">
            <button disabled>Export summary to folder…</button>
          </div>
          {['To suggest for the trash', 'Kept', 'Subject × setting matrix'].map((part) => (
            <p key={part} className="clutter-results-part clutter-results-part-waiting">▸ {part}</p>
          ))}
        </section>
      )}
      {counts && worked && scores && (
        <section className="card clutter-appear">
          <h2 className="clutter-results-title">Results</h2>
          <p className="mono clutter-results-totals">{counts.totals}</p>
          {tripsText !== null && settings.trips.on && <p className="muted small">{tripsText}. Photos a trip holds back are among each category’s just missed.</p>}
          {scoresText ? (
            <table className="mono clutter-results-scores">
              <thead>
                <tr><th />{scoresText.columns.map((c) => <th key={c}>{c}</th>)}</tr>
              </thead>
              <tbody>
                {scoresText.rows.map((r) => (
                  <tr key={r.name}><th>{r.name}</th>{r.cells.map((c, i) => <td key={i}>{c}</td>)}</tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="mono clutter-results-scores">Precision and recall: none yet. They show once photos are labelled (Labelling lab, below).</p>
          )}
          <div className="buttons clutter-show-all clutter-results-export">
            <button disabled={reviewing !== null && reviewing.endsWith('…')} onClick={() => void saveAllForReview()}>Export summary to folder…</button>
            {reviewing !== null && reviewing.endsWith('…') && (
              <button onClick={() => { cancelReview.current = true; setReviewing('Cancelling after this category…'); }}>Cancel</button>
            )}
            {reviewing !== null ? <span className="muted small">{reviewing}</span> : <Info>Every clutter category’s Riskiest, Lowest scores and Just missed as numbered contact sheets, with each photo’s scores as text, into a folder you choose.</Info>}
          </div>
          {/* Its parts fold away, closed until wanted. */}
          <OtherwiseChoice value={otherwiseFilter} onChange={setOtherwiseFilter} line={null} />
          <ZoomLabellingContext.Provider value={resultsLabelling}>
          <details className="clutter-results-part">
          <summary>To suggest for the trash</summary>
          {counts.forms.length > 0 && <Info>By tag, each a system of its own: a photo here may also be in another tag, in a suggestion below, or kept by subjects and settings.</Info>}
          {counts.forms.filter(shownWithFilter).map((c) => <AxisCategoryCard key={countKey(c)} count={c} worked={worked} scores={scores} settings={settings} exceptions={list.exceptions} preview={preview} openAll={() => openAll(c)} badgeOf={badgeOf} otherwise={otherwiseIn.get(countKey(c)) ?? null} />)}
          {suggested.length === 0 && <p className="muted">None by subject and setting with these settings.</p>}
          {suggested.filter(shownWithFilter).map((c) => <AxisCategoryCard key={countKey(c)} count={c} worked={worked} scores={scores} settings={settings} exceptions={list.exceptions} preview={preview} openAll={() => openAll(c)} badgeOf={badgeOf} otherwise={otherwiseIn.get(countKey(c)) ?? null} />)}
          {tooFew.length > 0 && <p className="muted small">Too few to suggest: {tooFew.map(countLine).join(' · ')}</p>}
          </details>
          <details className="clutter-results-part">
          <summary>Kept</summary>
          <Info>The photos each keep subject or setting keeps. A clutter photo here is one a keeper took away; check these hold the photos that should not be offered for the trash.</Info>
          {counts.keepers.filter(shownWithFilter).map((c) => <AxisCategoryCard key={countKey(c)} count={c} worked={worked} scores={scores} settings={settings} exceptions={list.exceptions} preview={preview} openAll={() => openAll(c)} badgeOf={badgeOf} otherwise={otherwiseIn.get(countKey(c)) ?? null} />)}
          </details>
          <details className="clutter-results-part">
          <summary>Neither</summary>
          <Info>The photos neither offered for the trash nor kept, under the neutral subject or setting that decided them (the subject’s first). Nothing here is offered; a clutter label is clutter missed.</Info>
          {counts.neither.filter(shownWithFilter).map((c) => <AxisCategoryCard key={countKey(c)} count={c} worked={worked} scores={scores} settings={settings} exceptions={list.exceptions} preview={preview} openAll={() => openAll(c)} badgeOf={badgeOf} otherwise={otherwiseIn.get(countKey(c)) ?? null} />)}
          {counts.undecided !== null && (undecidedShown === null || undecidedShown.length > 0) && (
            <UndecidedCard line={counts.undecided} photos={counts.undecidedPhotos} shown={undecidedShown} worked={worked} scores={scores} settings={settings} exceptions={list.exceptions} preview={preview} badgeOf={badgeOf} />
          )}
          </details>
          </ZoomLabellingContext.Provider>
          {pairs.length > 0 && (
          <details className="clutter-results-part">
          <summary>Subject × setting matrix</summary>
          <div className="segmented" role="group" aria-label="Group the pairs">
            <button className={pairsBy === null ? 'selected' : ''} aria-pressed={pairsBy === null} onClick={() => setPairsBy(null)}>All pairs</button>
            <button className={pairsBy === 'subject' ? 'selected' : ''} aria-pressed={pairsBy === 'subject'} onClick={() => setPairsBy('subject')}>By subject</button>
            <button className={pairsBy === 'setting' ? 'selected' : ''} aria-pressed={pairsBy === 'setting'} onClick={() => setPairsBy('setting')}>By setting</button>
          </div>
          {pairsBy === null ? (
            <>
              <Info>Every pair of subject and setting, by those that count (or too close), most photos first ({Math.min(PAIR_ROWS, pairs.length)} of {pairs.length.toLocaleString()}). A pair that should come to something else is one for an exception.</Info>
              <PairTable rows={pairs.slice(0, PAIR_ROWS)} onOpen={openPair} />
            </>
          ) : (
            <>
              <Info>Every {pairsBy} with its pairs, the {pairsBy === 'subject' ? 'subjects' : 'settings'} with most photos first. Open one to see where it is found (or what is found there).</Info>
              {groupPairs(pairs, pairsBy).map((g) => (
                <details key={g.name} className="clutter-pair-group">
                  <summary>{g.name} <span className="muted small">· {g.count.toLocaleString()} photos in {g.rows.length.toLocaleString()} {g.rows.length === 1 ? 'pair' : 'pairs'}</span></summary>
                  <PairTable rows={g.rows} onOpen={openPair} />
                </details>
              ))}
            </>
          )}
          </details>
          )}
        </section>
      )}
      {/* Like Results: shown from the start, greyed out until the library is read. */}
      {!counts && (
        <section className="card clutter-results-waiting" aria-busy="true">
          <h2>Labelling lab</h2>
          <div className="buttons clutter-show-all">
            <button disabled>Label edges and misses…</button>
            <button disabled>Label random photos…</button>
            <button disabled>Copy scores</button>
            <span className="muted small">Once the library is read.</span>
          </div>
          <p className="clutter-results-part clutter-results-part-waiting">▸ Review labels</p>
        </section>
      )}
      {counts && (
        <section className="card clutter-appear">
          <h2>Labelling lab</h2>
          {bookProblem && <p className="warn">{bookProblem}</p>}
          <div className="buttons clutter-show-all">
            <button disabled={!labelBook} onClick={() => openLabelling(false)}>Label edges and misses…</button>
            <button disabled={!labelBook} onClick={() => openLabelling(true)}>Label random photos…</button>
            <button disabled={Object.keys(labels).length === 0} onClick={copyScores}>Copy scores</button>
            {scoresCopied && <span className="muted small">{scoresCopied}</span>}
            <span className="muted small">
              {copiedText && <>{copiedText}. </>}
              {labelText ?? 'Your verdict on a sample of photos (keep, clutter and which kind, unsure), which the lab scores every change against. Random photos, drawn from the whole library, show its precision and recall.'}
            </span>
            <span className="muted small">{agentText}</span>
          </div>
          {edge && (
            <details className="clutter-edge">
              <summary className="small">{edge.summary}</summary>
              <ul className="small">{edge.lines.map((l) => <li key={l}>{l}</li>)}</ul>
            </details>
          )}
          <details className="clutter-results-part">
            <summary>Review labels</summary>
            <Info>Every answer, yours and the agent’s, by where and when it was given. The latest answer for a photo is the one that counts, whichever screen gave it; a photo drawn at random stays so. Open a photo large to answer it again, or go through them one at a time: your answers are saved as yours.</Info>
            <div className="buttons clutter-show-all clutter-review-filters">
              <ReviewSelect label="Whose labels" value={reviewFilter.who} options={reviewWho} onChange={(who) => setReviewFilter((f) => ({ ...f, who }))} />
              <ReviewSelect label="How the photo was drawn" value={reviewFilter.drawn} options={DRAWN_OPTIONS} onChange={(drawn) => setReviewFilter((f) => ({ ...f, drawn: drawn as ReviewFilter['drawn'] }))} />
              <ReviewSelect label="Where it was answered" value={reviewFilter.via} options={VIA_OPTIONS} onChange={(via) => setReviewFilter((f) => ({ ...f, via: via as ReviewFilter['via'] }))} />
              <ReviewSelect label="When it was answered" value={reviewFilter.day} options={reviewDays} onChange={(day) => setReviewFilter((f) => ({ ...f, day }))} />
              <ReviewSelect label="The answer" value={reviewFilter.answer} options={ANSWER_OPTIONS} onChange={(answer) => setReviewFilter((f) => ({ ...f, answer: answer as ReviewFilter['answer'] }))} />
              <ReviewSelect label="The kind" value={reviewFilter.kind} options={reviewKinds} onChange={(kind) => setReviewFilter((f) => ({ ...f, kind }))} />
              <ReviewSelect label="Offered now" value={reviewFilter.offered} options={OFFERED_OPTIONS} onChange={(offered) => setReviewFilter((f) => ({ ...f, offered: offered as ReviewFilter['offered'] }))} />
              <ReviewSelect label="Top subject or setting" value={reviewFilter.top} options={reviewTops} onChange={(top) => setReviewFilter((f) => ({ ...f, top }))} />
              <label className="small"><input type="checkbox" checked={reviewCopies} onChange={(e) => setReviewCopies(e.target.checked)} /> Copies: the near-duplicates that take these labels</label>
              <button onClick={() => setReviewFilter(anyFilter(reviewFilter.who))}>Clear the filters</button>
            </div>
            <div className="buttons clutter-show-all">
              <button disabled={!labelBook || reviewCopies || reviewFound.length === 0} onClick={startReviewRun}>{reviewButtons.start}</button>
              {reviewButtons.carryOn && reviewRun && reviewRunLeft && (
                <button disabled={!labelBook || reviewRunLeft.length === 0} onClick={() => setLabelling({ queue: reviewRunLeft, history: [], via: 'review', random: false })}>{reviewButtons.carryOn}</button>
              )}
              <span className="muted small">{reviewLine(reviewTiles.length, reviewShown.length, reviewCopies)}</span>
              {reviewShown.length < reviewTiles.length && <button onClick={() => setReviewAll(true)}>Show all</button>}
            </div>
            <ZoomLabellingContext.Provider value={reviewLabelling}>
              <PhotoGrid tiles={reviewShown} preview={preview} />
            </ZoomLabellingContext.Provider>
          </details>
        </section>
      )}
      {labelling && (
        <LabelScreen
          mode={labelMode}
          onMode={chooseLabelMode}
          queue={labelling.queue}
          labels={labels}
          kinds={labelKinds}
          guesses={labelGuesses}
          thumbUrl={labelThumb}
          preview={preview}
          onLabel={(key, label) => {
            // The latest answer is the one that holds, with where and when it was given; a photo drawn at random joins
            // your random draw once answered.
            const { via, random } = labelling;
            const at = Date.now();
            changeBook((b) => {
              const next = answered(b, YOU, key, label, via, at);
              return random ? drawnAtRandom(next, YOU, [key]) : next;
            });
            setLabelling((s) => (s ? { ...s, queue: s.queue.filter((k) => k !== key), history: [...s.history, key] } : s));
          }}
          onSkip={(key) => setLabelling((s) => (s ? { ...s, queue: s.queue.filter((k) => k !== key), history: [...s.history, key] } : s))}
          onUndo={() => {
            const last = labelling.history.at(-1);
            if (last === undefined) return false;
            // Its label stays (shown on the screen, replaced by a new answer): Back and then Close loses nothing.
            setLabelling((s) => (s ? { ...s, queue: [last, ...s.queue], history: s.history.slice(0, -1) } : s));
            return true;
          }}
          onClear={(key) => changeBook((b) => cleared(b, YOU, key))}
          onClose={() => setLabelling(null)}
        />
      )}
      {/* For a coding agent tuning the list from the project (lab/ in it): of no use without one, so folded away at the foot. */}
      <section className="card">
        <details className="clutter-settings" open={lab.state === 'reconnect'}>
          <summary>Lab folder <span className="muted small">· {lab.message}</span></summary>
          <div className="buttons clutter-show-all">
            {lab.state !== 'watching' && <button onClick={() => void connectLab()}>{lab.state === 'reconnect' ? 'Reconnect the lab folder' : 'Connect a lab folder…'}</button>}
            <Info>Only for a coding agent working in the project: it writes request.json into lab/ there; this page applies it to the list and settings and writes the results back. Without one, leave it unconnected.</Info>
          </div>
        </details>
      </section>
      {pendingEdit && editWeighed && (
        <ZoomLabellingContext.Provider value={changesLabelling}>
        <ChangePopup
          title="What the edits change"
          summary={editWeighed.summary}
          scores={editScores}
          note="Each caption says what the photo was and what it becomes; hover over one to see how it scores now and with the edits. Under a photo the edits take out of clutter: the description it scored as there, whose weight Stay raises just enough to keep it there (and others like it). Nothing changes until you apply them; Back to editing keeps your edits."
          applyLabel="Apply the edits"
          cancelLabel="Back to editing"
          grids={editGrids}
          preview={preview}
          problem={null}
          onApply={applyEdits}
          onCancel={() => setPendingEdit(null)}
        />
        </ZoomLabellingContext.Provider>
      )}
      {cardWeighed && (
        <ZoomLabellingContext.Provider value={changesLabelling}>
        <ChangePopup
          title="What the settings change"
          summary={cardWeighed.summary}
          scores={cardScores}
          note="Each caption says what the photo was and what it becomes; hover over one to see how it scores now and with the settings. Nothing changes until you apply them; Back to the settings keeps your changes."
          applyLabel="Apply the settings"
          cancelLabel="Back to the settings"
          grids={cardWeighed.grids}
          preview={preview}
          problem={null}
          onApply={applyCard}
          onCancel={() => setCardSaving(false)}
        />
        </ZoomLabellingContext.Provider>
      )}
    </main>
    </TripReasoningContext.Provider>
  );
}
