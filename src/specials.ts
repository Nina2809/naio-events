import { createHash } from 'node:crypto';
import { addDays, clean, fold, parsePrice, shorten, TIME_ZONE } from './rules.ts';
import { rules, specialBlockedBy } from './relevance.ts';
import type { NormalizedEvent, RawSpecial, Special, SpecialKind } from './types.ts';

/** How far ahead "Coming up" looks (UPDATES A4). */
export const SPECIALS_AHEAD_DAYS = rules.horizonDays.specialsAhead;

/** One entry of specials.curated.json (hand-edited; see README → "Editing specials"). */
export type CuratedSpecial = {
  id: string;
  title: string;
  kind: SpecialKind;
  /** YYYY-MM-DD. Null = dates for this year not announced or not verified yet: the entry is skipped. */
  start: string | null;
  end: string | null;
  organizer?: string;
  venues?: string[];
  description?: string;
  url: string;
  image?: string | null;
  priceText?: string;
  /** Names that link events and auto-found specials to this entry ("Animateka", "CoFestival"). */
  aliases?: string[];
  /** When the dates were last checked, and where. */
  verified?: string;
  /** "venue": the app lists this special's events grouped by venue (one header per square). */
  groupBy?: 'venue';
  /** Free text for whoever edits the file next ("usually the first two weeks of June"). */
  note?: string;
};

const localDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date(iso));
/** "23. Animateka" → "animateka"; "CoFestival 2026" → "cofestival": the part that stays the same every year. */
export const specialKey = (title: string) =>
  fold(title)
    .replace(/\b(19|20)\d\d(\/\d{2,4})?\b/g, ' ')
    .replace(/\b\d+(st|nd|rd|th)\b/g, ' ')
    .replace(/^\s*\d+\s*\.?\s*/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const idFor = (title: string) => createHash('sha256').update(specialKey(title)).digest('hex').slice(0, 12);
const days = (start: string, end: string) =>
  Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;

export function inferKind(title: string, start: string, end: string): SpecialKind {
  if (/festival|bienal|biennial|sejem|fair|teden|week/.test(fold(title))) return /teden|week/.test(fold(title)) ? 'week' : 'festival';
  const length = days(start, end);
  if (length <= 10) return 'week';
  if (length <= 40) return 'month';
  return 'season';
}

/** True when the alias appears as whole words in the text. */
const mentions = (text: string, alias: string) => {
  const a = specialKey(alias);
  return a.length >= 4 && ` ${specialKey(text)} `.includes(` ${a} `);
};

type Draft = Omit<Special, 'linkedEventIds' | 'start' | 'end'> & {
  start: string | null;
  end: string | null;
  aliases: string[];
};

/**
 * Merges curated and auto-found specials, links events to them, and keeps those running now or
 * starting within 60 days. Curated entries win (their text and dates); an auto-found special fills
 * in missing dates. A special without its own dates takes the range of its linked events.
 */
export function buildSpecials(
  curated: CuratedSpecial[],
  found: { source: string; special: RawSpecial }[],
  events: NormalizedEvent[],
  today: string,
): { specials: Special[]; skipped: { undated: number; past: number; blocked: number } } {
  const drafts: Draft[] = [];
  const skipped = { undated: 0, past: 0, blocked: 0 };
  // Specials merge only on the same name ("23. Animateka" = "Animateka"); events may also link by mention.
  const match = (title: string) => drafts.find((d) => d.aliases.some((a) => specialKey(a) === specialKey(title)));

  for (const c of curated) {
    drafts.push({
      id: c.id,
      title: c.title,
      kind: c.kind,
      start: c.start,
      end: c.end,
      organizer: c.organizer ?? '',
      venues: c.venues ?? [],
      description: shorten(c.description ?? '', 600),
      url: c.url,
      image: c.image ?? null,
      ...parsePrice(c.priceText ?? ''),
      source: 'specials.curated.json',
      ...(c.groupBy === 'venue' ? { groupBy: 'venue' as const } : null),
      aliases: [c.title, ...(c.aliases ?? [])],
    });
  }
  for (const { source, special } of found) {
    // Blocked series (rules.json) are not specials either, e.g. the music schools' Christmas concerts.
    if (specialBlockedBy(special.title, special.organizer ?? source)) {
      skipped.blocked += 1;
      continue;
    }
    const existing = match(special.title);
    if (existing) {
      // Curated text wins; take dates from the source's own page when the curated entry has none.
      if (!existing.start && special.start) existing.start = special.start;
      if (!existing.end && special.end) existing.end = special.end;
      if (!existing.image && special.image) existing.image = special.image;
      if (existing.source !== 'specials.curated.json') existing.venues = [...new Set([...existing.venues, ...(special.venues ?? [])])];
      continue;
    }
    drafts.push({
      id: idFor(special.title),
      title: clean(special.title),
      kind: special.kind ?? 'festival',
      start: special.start,
      end: special.end,
      organizer: clean(special.organizer) || source,
      venues: special.venues ?? [],
      description: shorten(special.description ?? '', 600),
      url: special.url,
      image: special.image ?? null,
      ...parsePrice(special.priceText ?? ''),
      source,
      ...(special.parent ? { parent: special.parent } : null),
      aliases: [special.title],
    });
  }

  // Link events: the source named the programme, or the event title names a special.
  const links = new Map<string, NormalizedEvent[]>();
  for (const event of events) {
    const draft = (event.specialName && match(event.specialName)) || drafts.find((d) => d.aliases.some((a) => mentions(event.title, a)));
    if (!draft) continue;
    links.set(draft.id, [...(links.get(draft.id) ?? []), event]);
  }

  const horizon = addDays(today, SPECIALS_AHEAD_DAYS);
  const specials: Special[] = [];
  for (const draft of drafts) {
    const linked = links.get(draft.id) ?? [];
    const eventDays = linked.map((e) => localDay(e.start)).sort();
    const start = draft.start ?? eventDays[0] ?? null;
    const end = draft.end ?? eventDays.at(-1) ?? start;
    if (!start || !end) {
      skipped.undated += 1;
      continue;
    }
    if (end < today || start > horizon) {
      skipped.past += 1;
      continue;
    }
    // Events outside the special's own range (e.g. a later concert of the same series) stay unlinked.
    const inside = linked.filter((e) => {
      const day = localDay(e.start);
      return day >= start && day <= end;
    });
    for (const e of inside) e.specialId = draft.id;
    const { aliases: _aliases, ...rest } = draft;
    specials.push({
      ...rest,
      start,
      end,
      kind: draft.source === 'specials.curated.json' ? draft.kind : inferKind(draft.title, start, end),
      linkedEventIds: inside.map((e) => e.id),
    });
  }
  for (const e of events) delete e.specialName;
  specials.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
  return { specials, skipped };
}

/** Validates the curated file so a typo fails the test run instead of publishing a broken special. */
export function validateCurated(file: unknown): CuratedSpecial[] {
  // The file is { specials, december2026Concerts } since UPDATES-3; a bare array is the older form.
  const list = Array.isArray(file) ? file : (file as { specials?: unknown } | null)?.specials;
  if (!Array.isArray(list)) throw new Error('specials.curated.json must have a "specials" array');
  validateConcerts((file as { december2026Concerts?: unknown } | null)?.december2026Concerts);
  const ids = new Set<string>();
  const day = /^\d{4}-\d{2}-\d{2}$/;
  for (const [i, entry] of list.entries()) {
    const e = entry as CuratedSpecial;
    const where = `specials.curated.json[${i}] (${e?.id ?? '?'})`;
    if (!e || typeof e.id !== 'string' || !/^[a-z0-9-]+$/.test(e.id)) throw new Error(`${where}: id must be kebab-case`);
    if (ids.has(e.id)) throw new Error(`${where}: duplicate id`);
    ids.add(e.id);
    if (!e.title || typeof e.title !== 'string') throw new Error(`${where}: title is required`);
    if (!['week', 'month', 'festival', 'season'].includes(e.kind)) throw new Error(`${where}: kind must be week, month, festival or season`);
    if (!/^https:\/\//.test(e.url)) throw new Error(`${where}: url must start with https://`);
    if ((e.start === null) !== (e.end === null)) throw new Error(`${where}: set both start and end, or neither`);
    if (e.start !== null && (!day.test(e.start) || !day.test(e.end!) || e.end! < e.start))
      throw new Error(`${where}: start/end must be YYYY-MM-DD with end ≥ start`);
  }
  return list as CuratedSpecial[];
}

/** specials.curated.json → december2026Concerts (UPDATES-3 §1.3): dates, squares and performers. */
export function validateConcerts(value: unknown) {
  if (value === undefined) return;
  const v = value as { source?: unknown; concerts?: unknown; periods?: unknown };
  const fail = (what: string) => {
    throw new Error(`specials.curated.json → december2026Concerts: ${what}`);
  };
  if (typeof v.source !== 'string' || !/^https:\/\//.test(v.source)) fail('source must be an https URL');
  if (!Array.isArray(v.concerts)) fail('concerts must be a list');
  const seen = new Set<string>();
  for (const [i, c] of (v.concerts as Record<string, unknown>[]).entries()) {
    if (typeof c.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(c.date)) fail(`concerts[${i}].date must be YYYY-MM-DD`);
    if (typeof c.square !== 'string' || !c.square) fail(`concerts[${i}].square is required`);
    if (typeof c.performers !== 'string' || !c.performers) fail(`concerts[${i}].performers is required`);
    if (c.time != null && (typeof c.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(c.time))) fail(`concerts[${i}].time must be HH:mm or null`);
    const key = `${c.date}|${c.square}`;
    if (seen.has(key)) fail(`concerts[${i}]: ${key} is listed twice`);
    seen.add(key);
  }
  if (v.periods !== undefined && !Array.isArray(v.periods)) fail('periods must be a list');
}
