import { load, type CheerioAPI } from 'cheerio';
import type { Element } from 'domhandler';
import type { Adapter, RawEvent } from '../types.ts';
import { clean, ljubljanaToday, parseTime } from '../rules.ts';
import { fold, rules, type Rules } from '../relevance.ts';
import { absolute } from './util.ts';

const MONTHS: Record<string, number> = {
  nov: 11, november: 11, novembra: 11, novembru: 11,
  dec: 12, december: 12, decembra: 12, decembru: 12,
  jan: 1, januar: 1, januarja: 1, january: 1,
};
const MONTH = '(nov(?:ember|embra|embru)?|dec(?:ember|embra|embru)?|jan(?:uar|uarja|uary)?)\\.?';
/** "5 December –", "5. decembra:", "26 Dec –", "31. 12. –" at the start of a programme entry. */
const MARKER = new RegExp(`(?:^|[\\s;,(])(\\d{1,2})\\.?\\s*(?:${MONTH}|(1[12]|0?1)\\.)(?:\\s*(\\d{4}))?\\s*(?:[–—-]|:)\\s*`, 'gi');
const HAS_MARKER = new RegExp(MARKER.source, 'i');

/** The December season a day belongs to: the year of its December (Nov–Dec → that year, Jan → the year before). */
export function seasonOf(day: string) {
  const [y, m] = day.split('-').map(Number) as [number, number];
  return m >= 7 ? y : y - 1;
}
/** December v Ljubljani runs late November – early January; outside it there is nothing to look for. */
export const inSeason = (day: string) => {
  const m = Number(day.slice(5, 7));
  return m >= 11 || m === 1;
};

/** The season year a page is about: from its dates with a year ("5 Dec – 30 Dec 2025", "1. 1. 2026"). */
export function pageSeason(text: string): number | null {
  const t = fold(text);
  const seasons: number[] = [];
  for (const m of t.matchAll(new RegExp(`(\\d{1,2})\\.?\\s*${MONTH},?\\s*(20\\d{2})`, 'g'))) {
    const month = MONTHS[m[2]!.replace(/\.$/, '')] ?? 12;
    seasons.push(month === 1 ? Number(m[3]) - 1 : Number(m[3]));
  }
  for (const m of t.matchAll(/(\d{1,2})\.\s*(1[12]|0?1)\.\s*(20\d{2})/g)) seasons.push(Number(m[2]) === 1 ? Number(m[3]) - 1 : Number(m[3]));
  if (seasons.length) return Math.max(...seasons);
  // Only a bare year (e.g. "December 2026" in a heading).
  const years = [...t.matchAll(/\b(20\d{2})\b/g)].map((m) => Number(m[1]));
  return years.length ? Math.max(...years) : null;
}

/**
 * Date ranges with their time from a page header: "14 Dec 2026, 18:00-21:00",
 * "15 Dec - 25 Dec 2026, 19:00-21:00" → [{ from: "2026-12-14", to: "2026-12-14", time: "18:00" }, …].
 */
export function headerRanges(text: string): { from: string; to: string; time: string }[] {
  const t = fold(text);
  const out: { from: string; to: string; time: string }[] = [];
  const re = new RegExp(`(\\d{1,2})\\.?\\s*${MONTH}(?:\\s*(?:20\\d{2}))?(?:\\s*[–-]\\s*(\\d{1,2})\\.?\\s*${MONTH})?\\s*(20\\d{2}),?\\s*([01]?\\d|2[0-3])[:.]([0-5]\\d)`, 'g');
  const iso = (y: number, mon: number, d: string) => `${y}-${String(mon).padStart(2, '0')}-${d.padStart(2, '0')}`;
  for (const m of t.matchAll(re)) {
    const year = Number(m[5]);
    const m1 = MONTHS[m[2]!.replace(/\.$/, '')] ?? 12;
    const m2 = m[4] ? (MONTHS[m[4].replace(/\.$/, '')] ?? 12) : m1;
    // "30 Dec – 1 Jan 2027": the year belongs to the end of the range.
    const fromYear = m1 === 12 && m2 === 1 ? year - 1 : year;
    const from = iso(fromYear, m1, m[1]!);
    out.push({ from, to: m[3] ? iso(year, m2, m[3]) : from, time: `${m[6]!.padStart(2, '0')}:${m[7]}` });
  }
  return out;
}

/** Text blocks of the page's main content, in order (headings, paragraphs, list items, table cells). */
function blocks($: CheerioAPI) {
  const root = $('main').first().length ? $('main').first() : $('body');
  root.find('nav, header, footer, script, style, form, aside, noscript').remove();
  const out: { text: string; heading: boolean }[] = [];
  root.find('h1, h2, h3, h4, h5, p, li, td, dd, dt, div').each((_, el) => {
    const node = el as Element;
    // Only the innermost blocks, so text is not read twice.
    if ($(el).find('h1, h2, h3, h4, h5, p, li, td, dd, dt, div').length) return;
    const text = clean($(el).text());
    if (text) out.push({ text, heading: /^h[1-5]$/.test(node.name) || ($(el).find('strong, b').text().trim() === text && text.length < 60) });
  });
  return out;
}

const SQUARES = ['Pogačarjev trg', 'Kongresni trg', 'Novi trg', 'Mestni trg', 'Trg francoske revolucije', 'Prešernov trg', 'Krekov trg'];
/** "Kongresni trg", "Kongresni trg square", "Congress Square" → canonical Slovenian square name. */
export function squareIn(text: string): string | null {
  const t = fold(text);
  const english: Record<string, string> = {
    'congress square': 'Kongresni trg', 'town square': 'Mestni trg', 'french revolution square': 'Trg francoske revolucije',
    'new square': 'Novi trg', 'preseren square': 'Prešernov trg',
  };
  for (const s of SQUARES) if (t.includes(fold(s).replace(/ trg$/, '')) && /trg|square/.test(t)) return s;
  for (const [en, sl] of Object.entries(english)) if (t.includes(en)) return sl;
  return null;
}

export type SquarePage = {
  url: string;
  square: string | null;
  season: number | null;
  /** current = this season's programme; waiting = an older season is still online. */
  status: 'current' | 'waiting' | 'no-year';
  events: RawEvent[];
  alternate: string | null;
};

/**
 * Parses one square page into one event per date (per square, for pages that cover several squares).
 * Pure, so the fixture tests run it without the network.
 */
export function parseSquarePage(page: string, opts: { url: string; square: string | null; today: string }, r: Rules = rules): SquarePage {
  const $ = load(page);
  const alternateHref = $('link[rel="alternate"][hreflang^="sl"]').attr('href') ?? $('a[hreflang^="sl"]').attr('href');
  const alternate = alternateHref ? absolute(alternateHref, opts.url) : null;
  const list = blocks($);
  const all = list.map((b) => b.text).join('\n');
  const season = pageSeason(`${$('title').text()}\n${all}`);
  const current = seasonOf(opts.today);
  const status: SquarePage['status'] = season === null ? 'no-year' : season >= current ? 'current' : 'waiting';
  const result: SquarePage = { url: opts.url, square: opts.square, season, status, events: [], alternate };
  // Never import a past season (UPDATES-2 §3.2); a page without any year is not trusted either.
  if (status !== 'current') return result;
  // The page header usually gives the daily time ("19:30–22:30").
  const defaultTime = parseTime(all.slice(0, 600));
  // A page may give different times for different dates (Novi trg: 14 Dec 18:00, 15–25 Dec 19:00).
  const ranges = headerRanges(all);
  let square = opts.square;
  const seen = new Set<string>();
  for (const block of list) {
    if (block.heading && !HAS_MARKER.test(block.text)) {
      square = squareIn(block.text) ?? square;
      continue;
    }
    const markers = [...block.text.matchAll(MARKER)];
    for (const [i, m] of markers.entries()) {
      const start = m.index! + m[0].length;
      const end = markers[i + 1]?.index ?? block.text.length;
      let segment = clean(block.text.slice(start, end)).replace(/[;,.]+$/, '');
      // "Kongresni trg: Joker Out" on a page that covers several squares.
      const prefix = /^([^:]{3,40}):\s*(.+)$/.exec(segment);
      let where = square;
      if (prefix && squareIn(prefix[1]!)) {
        where = squareIn(prefix[1]!);
        segment = prefix[2]!;
      }
      const title = clean(
        segment
          .replace(/\(?\b(?:at|ob|od)?\s*([01]?\d|2[0-3])[:.]([0-5]\d)(?:\s*[–-]\s*([01]?\d|2[0-3])[:.]([0-5]\d))?\s*(?:h|uri)?\)?/gi, ' ')
          .replace(/\s+[–-]\s*$/, ''),
      ).replace(/[;,.]+$/, '');
      // Header ranges ("5 Dec – 30 Dec 2025") and empty entries are not performers.
      if (!/[a-zčšžćđ]/i.test(title) || /^\d/.test(title) || title.length > 160) continue;
      if (!where) continue;
      const day = Number(m[1]);
      const month = m[2] ? MONTHS[m[2].toLowerCase().replace(/\.$/, '')]! : Number(m[3]);
      const year = month === 1 ? (season ?? current) + 1 : (season ?? current);
      const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const time = parseTime(segment) ?? ranges.find((r) => r.from <= date && date <= r.to)?.time ?? defaultTime;
      const key = `${date}|${where}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.events.push({
        title,
        date,
        time,
        venue: where,
        address: `${where}, Ljubljana`,
        priceText: 'Free',
        label: 'Concert',
        category: 'concerts',
        special: r.decemberSquares.special,
        // Used by normalize() to drop children's and school items on these pages.
        audience: segment,
        description: `${where} · ${segment}`.slice(0, 280),
        url: `${opts.url}#${fold(where).replace(/[^a-z0-9]+/g, '-')}-${date}`,
      });
    }
  }
  return result;
}

/** Status of the last run, for meta.json ("december-squares: waiting for current programme"). */
export let lastStatus: { status: string; pages: { url: string; season: number | null; status: string; events: number }[] } | null = null;

/**
 * December v Ljubljani on the squares (UPDATES-2 §3.2): Visit Ljubljana's page per square
 * (rules.json → decemberSquares.pages), in English and its Slovenian alternate. One free concert
 * per date per square, linked to the special "December v Ljubljani". If a page still shows last
 * year's programme it is skipped and meta.json says "waiting for current programme"; every run retries.
 */
export const decemberSquares: Adapter = {
  id: 'december-squares',
  name: 'December v Ljubljani (Visit Ljubljana)',
  homepage: 'https://www.visitljubljana.com/en/visitors/sights-and-activities/highlights/festive-december-in-ljubljana',
  async fetch(http) {
    const today = ljubljanaToday();
    if (!inSeason(today)) {
      lastStatus = { status: 'off season', pages: [] };
      return { events: [], diagnostics: { status: 'off season' } };
    }
    const events = new Map<string, RawEvent>();
    const pages: NonNullable<typeof lastStatus>['pages'] = [];
    let errors = 0;
    for (const { square, url } of rules.decemberSquares.pages) {
      const versions = [url];
      for (let i = 0; i < versions.length; i++) {
        try {
          const parsed = parseSquarePage(await http.text(versions[i]!), { url: versions[i]!, square, today });
          pages.push({ url: versions[i]!, season: parsed.season, status: parsed.status, events: parsed.events.length });
          if (i === 0 && parsed.alternate && parsed.alternate !== url) versions.push(parsed.alternate);
          // English first; the Slovenian page fills dates the English one lacks.
          for (const e of parsed.events) if (!events.has(`${e.date}|${e.venue}`)) events.set(`${e.date}|${e.venue}`, e);
        } catch (error) {
          errors += 1;
          pages.push({ url: versions[i]!, season: null, status: `error: ${(error as Error).message}`, events: 0 });
        }
      }
    }
    if (errors && errors === pages.length)
      throw new Error(`all ${errors} December pages failed: ${pages.map((p) => p.status.replace(/^error: /, '')).join(' | ')}`);
    const status = events.size ? 'current programme' : pages.some((p) => p.status === 'waiting') ? 'waiting for current programme' : 'no programme found';
    lastStatus = { status, pages };
    return { events: [...events.values()], diagnostics: { status, pages } };
  },
};
