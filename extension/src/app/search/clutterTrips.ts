// Trips in clutter matching (docs/trip-detection.md). The library is matched as usual ([matchAxes]); the
// trips are found from those matches (which photos suggest being away) and the photos' dates and time zones;
// then, on a photo taken on a trip, each clutter category with a trip rule ([AxisSettings.tripRules]) is held
// back: 'keep' takes away its say, a number needs that much more lead. A category held back no longer counts,
// so everything after (keep or clutter, the counts, precision and recall) follows as for any category too
// close to count, and the photo shows among the category's "just missed". Trips only ever hold clutter back:
// nothing becomes clutter on a trip that isn't without one.

import { tagOutcomes, matchAxes, type AxisCategory, type AxisMatch, type AxisPick, type AxisSettings, type Overlap, type ScoredAxis, type SideAxis, type TripRule } from './clutterAxes';
import { withSharpness, type Measured } from './clutterSharpness';
import { findTrips, suggestsAway, suggestsTravel, type TripPhoto, type TripReason, type Trips } from './trips';
import type { MediaKey } from '../../shared/ids';

/** When a photo was taken: what trips read of it besides its match. */
export interface Dated {
  takenAtMs: number;
  takenOffsetMs: number | null;
}

/** Subjects whose dates say nothing about where the user was, besides clutter forms (screenshots, accidental shots). */
const NOWHERE_SUBJECTS: readonly string[] = ['memes'];

/** The description at [index] of [category]. */
function descriptionOf(category: AxisCategory, index: number): string {
  const text = category.descriptions[index];
  if (text === undefined) throw new Error(`${category.label} has no description ${index}`);
  return text;
}

/** Each match as trips read it ([TripPhoto]), with its photo's date from [photos]. */
export function tripPhotosOf(matches: readonly AxisMatch[], categories: readonly AxisCategory[], photos: ReadonlyMap<string, Dated>): TripPhoto[] {
  return matches.map((m) => {
    const photo = photos.get(m.mediaKey);
    if (!photo) throw new Error('A matched photo is missing from the library');
    const keepers = [m.subject.keeper, m.setting.keeper].filter((k) => k !== null);
    const nowhere = tagOutcomes(m, categories).some((o) => o.verdict === 'clutter') || (m.subject.counts && NOWHERE_SUBJECTS.includes(categories[m.subject.best]!.id));
    return {
      mediaKey: m.mediaKey,
      takenAtMs: photo.takenAtMs,
      takenOffsetMs: photo.takenOffsetMs,
      counted: !nowhere,
      away: keepers.some((k) => suggestsAway(categories[k.index]!.id, descriptionOf(categories[k.index]!, k.description))),
      travelling: [m.subject, m.setting].some((p) => suggestsTravel(categories[p.best]!.id, descriptionOf(categories[p.best]!, p.description))),
    };
  });
}

/** [pick] on a trip with [rule]: no longer counting when the rule holds it back. */
function heldBack(pick: AxisPick, rule: TripRule | undefined, minimumLead: number): boolean {
  if (rule === undefined || !pick.counts) return false;
  return rule === 'keep' || pick.lead < minimumLead + rule;
}

/** [matches] with the trip rules of [settings] applied to the photos in [onTrip]. */
export function withTrips(matches: readonly AxisMatch[], categories: readonly AxisCategory[], settings: AxisSettings, onTrip: ReadonlyMap<string, TripReason>): AxisMatch[] {
  if (onTrip.size === 0) return [...matches];
  const hold = <P extends AxisPick>(pick: P, axis: SideAxis): P => {
    const category = categories[pick.best]!;
    if (category.verdict !== 'clutter') return pick;
    const minimumLead = settings.margins[category.id] ?? settings[axis].margin;
    return heldBack(pick, settings.tripRules[category.id], minimumLead) ? { ...pick, counts: false } : pick;
  };
  return matches.map((m) =>
    onTrip.has(m.mediaKey) ? { ...m, subject: hold(m.subject, 'subject'), setting: hold(m.setting, 'setting'), tags: m.tags.map((c) => hold(c, 'form')) } : m,
  );
}

/**
 * The library's rows matched with [settings], the sharpness check applied ([withSharpness]), trips found and applied.
 * With both off, the plain matches and no trips. With the sharpness check on, every photo needs its quality.
 */
export function matchLibrary(rows: ReadonlyMap<MediaKey, Float32Array>, scored: ScoredAxis[], overlap: Overlap, settings: AxisSettings, photos: ReadonlyMap<MediaKey, Dated & Measured>, facedOf: (mediaKey: MediaKey) => boolean | null = () => null): { matches: AxisMatch[]; trips: Trips } {
  const matched = [...rows].map(([key, row]) => matchAxes(key, row, scored, overlap, settings, facedOf(key)));
  return finishLibrary(matched, scored.map((s) => s.category), settings, photos);
}

/**
 * The library-wide steps of [matchLibrary] on every photo's [matchAxes] ([matched], in the library's order): the
 * sharpness check, then trips found and applied. Apart, so the Clutter tab can match photo by photo, a chunk at a time.
 */
export function finishLibrary(matched: readonly AxisMatch[], categories: readonly AxisCategory[], settings: AxisSettings, photos: ReadonlyMap<MediaKey, Dated & Measured>): { matches: AxisMatch[]; trips: Trips } {
  // Sharpness first: trips then hold back what it lets count, as they do any form.
  const plain = withSharpness(matched, categories, settings, photos);
  const trips = findTrips(settings.trips.on ? tripPhotosOf(plain, categories, photos) : [], settings.trips);
  return { matches: withTrips(plain, categories, settings, trips.byPhoto), trips };
}

/** One clutter category's trip rule, as the Settings card shows it. */
export interface TripRuleRow {
  id: string;
  label: string;
  choice: 'unchanged' | 'keep' | 'lead';
  /** The extra lead, when [choice] is 'lead'; null otherwise. */
  lead: number | null;
}

/** Every clutter category of [categories] with its rule in [rules], in the list's order. */
export function tripRuleRows(categories: readonly AxisCategory[], rules: Readonly<Record<string, TripRule>>): TripRuleRow[] {
  return categories
    .filter((c) => c.verdict === 'clutter')
    .map((c) => {
      const rule = rules[c.id];
      return { id: c.id, label: c.label, choice: rule === undefined ? 'unchanged' : rule === 'keep' ? 'keep' : 'lead', lead: typeof rule === 'number' ? rule : null };
    });
}

/** [rules] with [id]'s rule made [choice] ('lead' with [lead], or the lead it had, or [startingLead]). */
export function withTripRule(rules: Readonly<Record<string, TripRule>>, id: string, choice: TripRuleRow['choice'], startingLead: number, lead?: number): Record<string, TripRule> {
  const { [id]: was, ...rest } = rules;
  if (choice === 'unchanged') return rest;
  if (choice === 'keep') return { ...rest, [id]: 'keep' };
  return { ...rest, [id]: lead ?? (typeof was === 'number' ? was : startingLead) };
}
