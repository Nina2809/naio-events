import type { MkljScan } from './adapters/mklj.ts';
import { decideByTags } from './relevance.ts';
import { TIME_ZONE } from './rules.ts';
import type { NormalizedEvent } from './types.ts';

export type CoverageDay = { date: string; links: number; cards: number; onSite: number; inFeed: number };

/**
 * UPDATES-2 §1.2 coverage check: for 7 days spread over the window, the adult events MKLJ lists
 * (by its own tags) against the MKLJ events in the feed. `links` vs `cards` shows how many event
 * links on the page the parser could read; both pairs must match.
 */
export function mkljCoverage(scan: MkljScan, events: NormalizedEvent[], window: { from: string; to: string }) {
  const days = scan.days.filter((d) => d.date >= window.from && d.date <= window.to && d.links > 0);
  const step = Math.max(1, Math.floor(days.length / 7));
  const picked = days.filter((_, i) => i % step === 0).slice(0, 7);
  const localDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date(iso));
  const feedUrls = new Set(events.filter((e) => e.source === 'Mestna knjižnica Ljubljana').map((e) => `${e.url}|${localDay(e.start)}`));
  const sample: CoverageDay[] = picked.map((d) => {
    const cards = scan.events.filter((e) => e.date === d.date);
    const adult = cards.filter((c) => c.typeTag && c.audienceTags.length && decideByTags(c.typeTag, c.audienceTags, c.title, c.description).keep);
    return {
      date: d.date,
      links: d.links,
      cards: d.cards,
      onSite: adult.length,
      inFeed: adult.filter((c) => feedUrls.has(`${c.url}|${d.date}`)).length,
    };
  });
  return {
    sample,
    match: sample.length > 0 && sample.every((d) => d.onSite === d.inFeed && d.links === d.cards),
    daysScanned: scan.days.length,
    detailPages: scan.detailPages,
    failedDays: scan.failedDays,
  };
}
