import { addDays, TIME_ZONE } from './rules.ts';
import { blockedBy, decideByTags, rules, specialBlockedBy, type Rules } from './relevance.ts';
import type { NormalizedEvent, Special } from './types.ts';

export type GateResult = {
  ok: boolean;
  /** One line per failure, for meta.json and the run log. */
  failures: string[];
  /** Published events per source id within `minimums.days`. */
  counts: Record<string, number>;
};

/** More dates than this for one event URL fails the gate. */
const MAX_DATES_PER_URL = 10;
const SOURCE_IDS: Record<string, string> = { 'Mestna knjižnica Ljubljana': 'mklj' };

/**
 * The quality gate (UPDATES-2 §5.3), run on the generated output before it is published and again
 * by `npm run test:relevance`: no event or special may match a blocked keyword, series, type or
 * audience in rules.json, and each source with a minimum must reach it within the next N days.
 */
export function qualityGate(
  events: NormalizedEvent[],
  specials: Special[],
  today: string,
  sourceIds: Record<string, string> = SOURCE_IDS,
  r: Rules = rules,
): GateResult {
  const failures: string[] = [];
  for (const e of events) {
    const rule = blockedBy(
      { title: e.title, description: e.description, venue: e.venue, series: e.series ?? undefined, sourceName: e.source, sourceId: sourceIds[e.source], category: e.category },
      r,
    );
    if (rule) failures.push(`blocked event in output (${rule}): ${e.title}`);
    if (e.tags) {
      const decision = decideByTags(e.tags.type, e.tags.audience, e.title, e.description, r);
      if (!decision.keep) failures.push(`blocked ${decision.reason} in output (${decision.rule}): ${e.title}`);
    }
  }
  // One event page on many dates means the dates were not read from the source (30 Nov 2026: MKLJ).
  const datesPerUrl = new Map<string, Set<string>>();
  for (const e of events) datesPerUrl.set(e.url, (datesPerUrl.get(e.url) ?? new Set()).add(e.start.slice(0, 10)));
  for (const [url, dates] of datesPerUrl)
    if (dates.size > MAX_DATES_PER_URL) failures.push(`same event page on ${dates.size} dates (dates not read from the source): ${url}`);
  for (const s of specials) {
    const rule = specialBlockedBy(s.title, s.organizer, r);
    if (rule) failures.push(`blocked special in output (${rule}): ${s.title}`);
  }
  const last = addDays(today, r.minimums.days);
  const localDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date(iso));
  const counts: Record<string, number> = {};
  for (const e of events) {
    const id = sourceIds[e.source] ?? e.source;
    const day = localDay(e.start);
    if (day >= today && day <= last) counts[id] = (counts[id] ?? 0) + 1;
  }
  for (const [id, min] of Object.entries(r.minimums.sources))
    if ((counts[id] ?? 0) < min) failures.push(`${id}: ${counts[id] ?? 0} events in the next ${r.minimums.days} days (minimum ${min})`);
  return { ok: failures.length === 0, failures, counts };
}
