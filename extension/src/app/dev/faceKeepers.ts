// The trial behind the developer page dev-faces.html: would choosing which duplicate to keep by its faces (clear, turned
// to the camera) agree with the user better than today's rules do? Nothing here is used by the app. If it proves itself,
// the rule goes to the shared Kotlin rules (features/shared/duplicates), where keepers are chosen.

import type { Face } from '../ai/faces';
import type { ActiveDecision, DuplicateGroup, GroupMember } from '../duplicates/rules';
import { decisionSource } from '../shared/usageClient';
import { count, n } from '../shared/format';
import type { MediaKey } from '../../shared/ids';

export interface FaceRule {
  /** A face counts from this certainty (0–1) and this share of the photo. */
  minCertainty: number;
  minSize: number;
  /** How much better (0–1) a photo's faces must be than those of today's keeper to be kept instead. */
  lead: number;
  /** The least of today's keeper's sharpness a photo must have to be kept for its faces. */
  minSharpness: number;
}

/** First guesses, to be judged on the page. Faces are smaller here than Clutter asks for: a whole person's is under 1%. */
export const STARTING_RULE: FaceRule = { minCertainty: 0.7, minSize: 0.002, lead: 0.2, minSharpness: 0.5 };

/** Where the nose is on the way from the eyes (0) to the mouth (1) in a face held level; further down when it looks down. */
const LEVEL_NOSE = 0.55;
/** As far from [LEVEL_NOSE] as this, a face counts as looking fully up or down. */
const FULL_TILT = 0.35;

export interface Look {
  /** 1 turned straight to the camera, 0 a profile. */
  turned: number;
  /** 1 held level, 0 looking up or down. */
  level: number;
}

/**
 * How [face] looks at the camera, from its five marks, whichever way the head leans. [aspect] is the photo's width over
 * its height: the marks are in shares of each. What the marks can't say: whether it smiles or its eyes are open.
 */
export function look(face: Face, aspect: number): Look {
  if (face.marks.length < 10) throw new Error('A face without its marks can’t say where it looks');
  const at = (i: number) => ({ x: face.marks[i * 2]! * aspect, y: face.marks[i * 2 + 1]! });
  const [rightEye, leftEye, nose, mouthRight, mouthLeft] = [at(0), at(1), at(2), at(3), at(4)] as const;
  const eyes = { x: (rightEye.x + leftEye.x) / 2, y: (rightEye.y + leftEye.y) / 2 };
  const down = { x: (mouthRight.x + mouthLeft.x) / 2 - eyes.x, y: (mouthRight.y + mouthLeft.y) / 2 - eyes.y };
  const across = { x: leftEye.x - rightEye.x, y: leftEye.y - rightEye.y };
  const length = Math.hypot(down.x, down.y);
  const halfEyes = Math.hypot(across.x, across.y) / 2;
  if (!(length > 0) || !(halfEyes > 0)) return { turned: 0, level: 0 };
  const toNose = { x: nose.x - eyes.x, y: nose.y - eyes.y };
  const along = (toNose.x * down.x + toNose.y * down.y) / (length * length);
  const aside = Math.abs(toNose.x * down.y - toNose.y * down.x) / length;
  const share = (v: number) => Math.max(0, Math.min(1, v));
  return { turned: share(1 - aside / halfEyes), level: share(1 - Math.abs(along - LEVEL_NOSE) / FULL_TILT) };
}

/** What the page knows of an analysed photo. */
export interface PhotoFaces {
  sharpness: number;
  /** Width over height; null when unknown. */
  aspect: number | null;
  /** null: the face model hasn't looked at it. */
  faces: readonly Face[] | null;
  screenshot: boolean;
}

export type Facts = ReadonlyMap<MediaKey, PhotoFaces>;

const counted = (p: PhotoFaces, rule: FaceRule): Look[] =>
  (p.faces ?? [])
    .filter((f) => f.score >= rule.minCertainty && f.w * f.h >= rule.minSize)
    .map((f) => {
      const l = look(f, p.aspect ?? 1);
      return { turned: l.turned * (1 - f.cut), level: l.level };
    });

/** A keeper and the photos proposed because they are similar to it: what one choice of keeper was made from. */
export interface Choice {
  groupId: string;
  takenAtMs: number;
  members: GroupMember[];
}

/** Each keeper of [group] with the photos after it, up to the next keeper. */
export function choicesOf(group: DuplicateGroup): Choice[] {
  const out: Choice[] = [];
  for (const m of group.members) {
    if (m.role === 'KEEPER') out.push({ groupId: group.id, takenAtMs: group.takenAtMs, members: [] });
    const last = out.at(-1);
    if (!last) throw new Error('A duplicate group must start with its keeper.');
    last.members.push(m);
  }
  return out;
}

export interface Compared {
  choice: Choice;
  today: GroupMember;
  /** The photo to keep by its faces; today's when no other is clearly better. */
  byFaces: GroupMember;
  todayScore: number;
  facesScore: number;
}

/** Why a choice says nothing about faces. */
export type NotCompared = 'fixed' | 'no-faces' | 'not-looked-at';

/**
 * [choice] made by faces: the mean look of each photo's faces, a face missing from a photo counting as none, so a photo
 * with everybody in it wins. A keeper that is protected, an edited copy or a screenshot is not up for choice ('fixed').
 */
export function byFaces(choice: Choice, facts: Facts, rule: FaceRule): Compared | NotCompared {
  const today = choice.members[0]!;
  const factsOf = (m: GroupMember) => {
    const f = facts.get(m.mediaKey);
    if (!f) throw new Error('A photo in a duplicate group has no analysis.');
    return f;
  };
  const keeper = factsOf(today);
  if (!today.selectable || keeper.screenshot || today.reasons.some((r) => r.startsWith('Edited or cropped copy'))) return 'fixed';
  const candidates = choice.members.filter((m) => m.selectable && !factsOf(m).screenshot);
  if (candidates.length < 2) return 'fixed';
  if (candidates.some((m) => factsOf(m).faces === null)) return 'not-looked-at';
  const looks = new Map(candidates.map((m) => [m, counted(factsOf(m), rule)]));
  const most = Math.max(...[...looks.values()].map((l) => l.length));
  if (most === 0) return 'no-faces';
  const score = (m: GroupMember) => looks.get(m)!.reduce((sum, l) => sum + l.turned * l.level, 0) / most;
  const todayScore = score(today);
  let best = today;
  for (const m of candidates) {
    if (factsOf(m).sharpness < keeper.sharpness * rule.minSharpness) continue;
    if (score(m) - todayScore < rule.lead) continue;
    const ahead = score(m) - score(best);
    if (best === today || ahead > 0 || (ahead === 0 && factsOf(m).sharpness > factsOf(best).sharpness)) best = m;
  }
  return { choice, today, byFaces: best, todayScore, facesScore: score(best) };
}

/** What the user did with two photos they decided on together: which of them they kept, when only one. */
export type Kept = 'faces' | 'today' | 'both-or-neither';

export interface Trial {
  /** Choices where the two picks differ and the user decided on both photos in one go. */
  past: { compared: Compared; kept: Kept }[];
  /** Choices where the picks differ and none of the photos was decided on yet, newest first. */
  waiting: Compared[];
  /** Choices with faces where both picks are the same photo. */
  same: number;
  skipped: Record<NotCompared, number>;
}

/** [groups]: every group, as if nothing had been decided; [decisions]: the user's, not undone. */
export function trial(groups: readonly DuplicateGroup[], decisions: readonly ActiveDecision[], facts: Facts, rule: FaceRule): Trial {
  // By photo: each Duplicates decision that covered it, and whether it was trashed. Skipped groups weren't decided.
  const decided = new Map<MediaKey, Map<number, boolean>>();
  for (const d of decisions) {
    if (d.kind === 'DEFERRED' || decisionSource(d.groupId) !== 'duplicates') continue;
    const trashed = new Set(d.items.map((i) => i.mediaKey));
    for (const k of d.members) {
      if (!decided.has(k)) decided.set(k, new Map());
      decided.get(k)!.set(d.id, trashed.has(k));
    }
  }
  const out: Trial = { past: [], waiting: [], same: 0, skipped: { fixed: 0, 'no-faces': 0, 'not-looked-at': 0 } };
  for (const choice of groups.flatMap(choicesOf)) {
    const compared = byFaces(choice, facts, rule);
    if (typeof compared === 'string') {
      out.skipped[compared]++;
      continue;
    }
    if (compared.byFaces === compared.today) {
      out.same++;
      continue;
    }
    const [today, faces] = [decided.get(compared.today.mediaKey), decided.get(compared.byFaces.mediaKey)];
    const together = Math.max(-1, ...[...(today?.keys() ?? [])].filter((id) => faces?.has(id)));
    if (together >= 0) {
      const [todayTrashed, facesTrashed] = [today!.get(together)!, faces!.get(together)!];
      out.past.push({ compared, kept: todayTrashed === facesTrashed ? 'both-or-neither' : todayTrashed ? 'faces' : 'today' });
    } else if (choice.members.every((m) => !decided.has(m.mediaKey))) out.waiting.push(compared);
  }
  const newest = (a: Compared, b: Compared) => b.choice.takenAtMs - a.choice.takenAtMs;
  out.waiting.sort(newest);
  out.past.sort((a, b) => newest(a.compared, b.compared));
  return out;
}

export type Verdict = 'faces' | 'today' | 'equal';

/** A choice the user judged, told apart by its two photos: another rule may pick another photo of the same group. */
export const verdictKey = (c: Compared) => `${c.today.mediaKey}|${c.byFaces.mediaKey}`;

/** The results in lines, only counts and settings: safe to copy into a chat. */
export function trialLines(t: Trial, rule: FaceRule, verdicts: ReadonlyMap<string, Verdict>): string[] {
  const kept = (k: Kept) => t.past.filter((p) => p.kept === k).length;
  const said = t.waiting.flatMap((c) => verdicts.get(verdictKey(c)) ?? []);
  const judged = (v: Verdict) => said.filter((s) => s === v).length;
  return [
    `Rule: certainty ${rule.minCertainty}, size ${rule.minSize}, lead ${rule.lead}, sharpness ${rule.minSharpness}`,
    `Same pick either way: ${n(t.same)} · different: ${n(t.past.length + t.waiting.length)}`,
    `Your past picks, where they differ: kept the face pick ${n(kept('faces'))}, today's pick ${n(kept('today'))}, both or neither ${n(kept('both-or-neither'))}`,
    `Judged here, of ${count(t.waiting.length, 'group', 'groups')} still to review: face pick better ${n(judged('faces'))}, today's better ${n(judged('today'))}, no difference ${n(judged('equal'))}`,
    `Left out: no clear face ${n(t.skipped['no-faces'])}, keeper fixed (protected, edited or a screenshot) ${n(t.skipped.fixed)}, faces not looked for yet ${n(t.skipped['not-looked-at'])}`,
  ];
}

/** Under a photo: each face that counts, or that none does. */
export function facesText(photo: PhotoFaces, rule: FaceRule): string {
  const looks = counted(photo, rule);
  if (looks.length === 0) return 'No clear face';
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  return looks.map((l) => `turned to the camera ${pct(l.turned)}, level ${pct(l.level)}`).join(' · ');
}
