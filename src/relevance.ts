import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { Category } from './types.ts';

/** rules.json (UPDATES-2 §5.1): the one source of truth for who the feed is for. */
export type Rules = {
  version: string;
  horizonDays: { events: number; bookClubs: number; bookClubsStopAfterEmptyDays: number; specialsAhead: number };
  audience: { keep: string[]; keepWhenOnly: string[]; block: string[] };
  blockedTypes: string[];
  typeCategories: Record<string, Category | 'workshop'>;
  workshopKeywords: { culinary: string[]; creative: string[] };
  blockedKeywords: { id: string; description?: string; appliesTo: 'concerts' | 'all'; words: string[] }[];
  childrenKeywords: string[];
  blockedSeries: { id: string; description?: string; source?: string; sourceName?: string; match: string[] }[];
  allowedVenues: string[];
  minimums: { days: number; sources: Record<string, number> };
  decemberSquares: { special: string; pages: { square: string | null; url: string }[] };
};

export const RULES_FILE = new URL('../rules.json', import.meta.url);
export const RULES_TEXT = readFileSync(RULES_FILE, 'utf8');
export const rules: Rules = validateRules(JSON.parse(RULES_TEXT));
/** Short hash of the file, so an edit without a version bump is still visible in meta.json. */
export const rulesHash = createHash('sha256').update(RULES_TEXT).digest('hex').slice(0, 8);

export function validateRules(value: unknown): Rules {
  const r = value as Rules;
  const fail = (what: string) => {
    throw new Error(`rules.json: ${what}`);
  };
  if (!r || typeof r !== 'object') fail('must be an object');
  if (typeof r.version !== 'string' || !r.version) fail('version is required');
  for (const key of ['events', 'bookClubs', 'bookClubsStopAfterEmptyDays', 'specialsAhead'] as const)
    if (!Number.isInteger(r.horizonDays?.[key]) || r.horizonDays[key] <= 0) fail(`horizonDays.${key} must be a positive integer`);
  for (const key of ['keep', 'keepWhenOnly', 'block'] as const)
    if (!Array.isArray(r.audience?.[key])) fail(`audience.${key} must be a list`);
  if (!Array.isArray(r.blockedTypes)) fail('blockedTypes must be a list');
  const categories = ['creative', 'culinary', 'reading', 'bookclubs', 'concerts', 'workshop'];
  for (const [type, category] of Object.entries(r.typeCategories ?? {}))
    if (!categories.includes(category)) fail(`typeCategories["${type}"] must be one of ${categories.join(', ')}`);
  for (const group of r.blockedKeywords ?? []) {
    if (!group.id || !Array.isArray(group.words) || !group.words.length) fail('every blockedKeywords group needs an id and words');
    if (!['concerts', 'all'].includes(group.appliesTo)) fail(`blockedKeywords[${group.id}].appliesTo must be concerts or all`);
  }
  for (const series of r.blockedSeries ?? [])
    if (!series.id || !Array.isArray(series.match) || !series.match.length) fail('every blockedSeries entry needs an id and match words');
  if (!Array.isArray(r.allowedVenues) || !Array.isArray(r.childrenKeywords)) fail('allowedVenues and childrenKeywords must be lists');
  if (!r.decemberSquares?.pages?.every((p) => /^https:\/\//.test(p.url))) fail('decemberSquares.pages need https URLs');
  return r;
}

/** Lowercase, no diacritics, unified dashes, single spaces. */
export const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[‐-―]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

/** True when `word` starts a word in `text` (both folded; a trailing space in `word` is kept, e.g. "gs "). */
export function startsWord(text: string, word: string) {
  const t = ` ${text} `;
  const w = fold(word.trimEnd()) + (word.endsWith(' ') ? ' ' : '');
  let at = t.indexOf(w);
  while (at >= 0) {
    if (at === 0 || !/[a-z0-9]/.test(t[at - 1]!)) return true;
    at = t.indexOf(w, at + 1);
  }
  return false;
}

// ---------- structured tags (MKLJ) ----------

/** "Mladi (12 – 16)" → "mladi (12-16)". */
const tagKey = (tag: string) => fold(tag).replace(/\s*\(\s*/g, ' (').replace(/\s*-\s*/g, '-').replace(/\s*\)/g, ')');

export type TagDecision =
  | { keep: true; category: Category }
  | { keep: false; reason: 'audience' | 'type'; rule: string };

/**
 * MKLJ events (UPDATES-2 §1.2): kept when the audience includes Odrasli or plain Mladi, or is only
 * Tujci; dropped for children/family/pupil/teen/senior-only audiences and for the blocked types.
 * The category comes from the type, so an adult library event is never dropped for a missing keyword.
 */
export function decideByTags(
  typeTag: string,
  audienceTags: string[],
  title: string,
  description = '',
  r: Rules = rules,
): TagDecision {
  const type = tagKey(typeTag);
  if (r.blockedTypes.some((t) => tagKey(t) === type)) return { keep: false, reason: 'type', rule: `type:${typeTag}` };
  const tags = audienceTags.map(tagKey);
  const keep = r.audience.keep.map(tagKey);
  const only = r.audience.keepWhenOnly.map(tagKey);
  const adult = tags.some((t) => keep.includes(t));
  const foreignersOnly = tags.length > 0 && tags.every((t) => only.includes(t));
  if (!adult && !foreignersOnly) return { keep: false, reason: 'audience', rule: `audience:${audienceTags.join('+') || 'none'}` };
  const mapped = Object.entries(r.typeCategories).find(([t]) => tagKey(t) === type)?.[1] ?? 'reading';
  if (mapped !== 'workshop') return { keep: true, category: mapped };
  const text = fold(`${title} ${description}`);
  // Cooking words are the more specific signal ("peka božičnih piškotov" is not a craft).
  if (r.workshopKeywords.culinary.some((w) => startsWord(text, w))) return { keep: true, category: 'culinary' };
  if (r.workshopKeywords.creative.some((w) => startsWord(text, w))) return { keep: true, category: 'creative' };
  return { keep: true, category: 'reading' };
}

// ---------- blocked keywords and series ----------

export type Candidate = {
  title: string;
  description?: string;
  venue?: string;
  label?: string;
  organizer?: string;
  /** The festival / series the source names. */
  series?: string;
  sourceId?: string;
  /** The source's display name (the app only knows this one). */
  sourceName?: string;
  category: Category;
};

export const allowedVenue = (venue: string | undefined, r: Rules = rules) =>
  !!venue && r.allowedVenues.some((v) => startsWord(fold(venue), v));

/**
 * The rule that removes this event, or null (UPDATES-2 §3.1). Blocked series apply to every
 * category; classical and school keywords to concerts. At allow-listed venues only the title and the
 * source's label are checked (a band's biography may mention a violin); elsewhere also the
 * description, organiser and venue.
 */
export function blockedBy(event: Candidate, r: Rules = rules): string | null {
  const head = fold([event.title, event.label, event.series].filter(Boolean).join(' · '));
  for (const series of r.blockedSeries) {
    // A source-scoped series ("Christmas Concerts" of Festival Ljubljana) needs that source.
    if (series.source && !(event.sourceId === series.source || (series.sourceName && event.sourceName === series.sourceName))) continue;
    if (series.match.some((w) => startsWord(head, w))) return `series:${series.id}`;
  }
  const full = allowedVenue(event.venue, r)
    ? head
    : fold([head, event.description, event.organizer, event.venue].filter(Boolean).join(' · '));
  for (const group of r.blockedKeywords) {
    if (group.appliesTo === 'concerts' && event.category !== 'concerts') continue;
    const word = group.words.find((w) => startsWord(full, w));
    if (word) return `${group.id}:${word.trim()}`;
  }
  return null;
}

/** The same check for a special (festival, cycle): its title against the blocked series. */
export function specialBlockedBy(title: string, organizer = '', r: Rules = rules): string | null {
  const head = fold(title);
  for (const series of r.blockedSeries) {
    if (series.sourceName && fold(organizer) !== fold(series.sourceName)) continue;
    if (series.match.some((w) => startsWord(head, w))) return `series:${series.id}`;
  }
  return null;
}
