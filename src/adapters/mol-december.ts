import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import type { Element } from 'domhandler';
import type { Adapter, Http, RawEvent, RawSpecial } from '../types.ts';
import { clean, ljubljanaToday } from '../rules.ts';
import { fold, rules, type Rules } from '../relevance.ts';
import { inSeason, parseSquarePage, seasonOf } from './december-squares.ts';

/**
 * December v Ljubljani concerts from the City of Ljubljana's article (UPDATES-3 §1.2). The article
 * is the primary source; Visit Ljubljana's per-square pages (rules.json → decemberSquares) only add
 * times and Pogačarjev trg's day-by-day line-up once they show the current season. When the
 * article cannot be read, the curated list in specials.curated.json → december2026Concerts is used.
 */
export const MOL_ARTICLE = 'https://www.ljubljana.si/sl/aktualno/novice/ljubljana-s-prizigom-luci-vstopa-v-praznicni-cas-2';
/** The article gives a time only for New Year's Eve (all four squares). */
const NEW_YEARS_EVE_TIME = '21:00';
export const POGACARJEV = 'Pogačarjev trg';
export const PLACEHOLDER_TITLE = 'Concerts on Pogačarjev trg';

/** "Na Kongresnem trgu," / "Novem trgu" / "Trgu francoske revolucije." → canonical square name. */
export function squareFromText(text: string): string | null {
  const t = fold(text);
  if (/pogacarjev/.test(t)) return POGACARJEV;
  if (/kongresn/.test(t)) return 'Kongresni trg';
  if (/\bnov(i|em|ega)\s+trg/.test(t)) return 'Novi trg';
  if (/\bmestn(i|em|ega)\s+trg/.test(t)) return 'Mestni trg';
  if (/francosk\w*\s+revolucij/.test(t)) return 'Trg francoske revolucije';
  if (/presernov/.test(t)) return 'Prešernov trg';
  if (/krekov/.test(t)) return 'Krekov trg';
  return null;
}

const pad = (n: number) => String(n).padStart(2, '0');
const slug = (text: string) => fold(text).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const capitalize = (text: string) => text.charAt(0).toLocaleUpperCase('sl') + text.slice(1);

/**
 * One list item → its days and performers. Supports "14. 12. Plateau", "14., 15. in 16. 12. nastopi …",
 * "14.–16. 12. …" and "1. 1. Queen Sensation". Null when the item does not start with a date.
 */
export function parseItem(text: string): { days: number[]; month: number; performers: string } | null {
  const m = /^(.*?)(\d{1,2})\.\s*(\d{1,2})\.\s+(.+)$/.exec(clean(text));
  if (!m) return null;
  const [, prefix = '', lastDay, month, rest = ''] = m;
  // Only earlier days may precede the date ("14., 15. in"); anything else is not a programme line.
  if (!/^[\d.,\s–-]*(?:\s(?:in|ter|and)\s)?[\d.,\s–-]*$/.test(` ${prefix}`)) return null;
  const last = Number(lastDay);
  const earlier = [...prefix.matchAll(/\d{1,2}/g)].map((d) => Number(d[0]));
  let days = [...earlier, last];
  // "14.–16. 12." is a range.
  if (earlier.length === 1 && /[–-]\s*$/.test(prefix)) days = Array.from({ length: last - earlier[0]! + 1 }, (_, i) => earlier[0]! + i);
  const mon = Number(month);
  if (mon < 1 || mon > 12 || days.some((d) => d < 1 || d > 31) || !/[a-zčšžćđ]/i.test(rest)) return null;
  return { days, month: mon, performers: capitalize(clean(rest).replace(/[;.]+$/, '')) };
}

/** "med 27. novembrom in 31. decembrom" → the period in the given season. */
function periodIn(text: string, season: number): { start: string; end: string } | null {
  const month = (word: string) => (/^nov/.test(word) ? 11 : /^dec/.test(word) ? 12 : /^jan/.test(word) ? 1 : 0);
  const m = /(\d{1,2})\.\s*(nov\w*|dec\w*)\s*(?:in|do|–|-)\s*(\d{1,2})\.\s*(dec\w*|jan\w*)/.exec(fold(text));
  if (!m) return null;
  const [m1, m2] = [month(m[2]!), month(m[4]!)];
  const day = (mon: number, d: string) => `${mon === 1 ? season + 1 : season}-${pad(mon)}-${pad(Number(d))}`;
  return { start: day(m1, m[1]!), end: day(m2, m[3]!) };
}

/** The season the article is about: its publication date, else "December 2026" in the text. */
export function articleSeason(html: string): number | null {
  const $ = load(html);
  const stamp =
    $('time[datetime]').first().attr('datetime') ??
    $('meta[property="article:published_time"]').attr('content') ??
    '';
  const d = /^(20\d{2})-(\d{2})/.exec(stamp);
  if (d) return seasonOf(`${d[1]}-${d[2]}-01`);
  const y = /decemb\w*\s+(20\d{2})/.exec(fold($('main').text() || $('body').text()));
  return y ? Number(y[1]) : null;
}

export type MolConcert = { date: string; square: string; performers: string; time: string | null };
export type MolArticle = {
  season: number | null;
  /** current = this season's programme; waiting = last season's article is still online. */
  status: 'current' | 'waiting' | 'no-section' | 'no-year';
  concerts: MolConcert[];
  /** Squares the article names without performers (Pogačarjev trg), with their period. */
  periods: { square: string; start: string; end: string; text: string }[];
};

/** Parses the "Glasbeni program" section: bold square name, then a list of "date performers". Pure. */
export function parseMolArticle(html: string, opts: { today: string }): MolArticle {
  const $ = load(html);
  const season = articleSeason(html);
  const result: MolArticle = { season, status: 'current', concerts: [], periods: [] };
  if (season === null) return { ...result, status: 'no-year' };
  if (season < seasonOf(opts.today)) return { ...result, status: 'waiting' };
  const nodes = $('h2, h3, p, ul').toArray() as Element[];
  const start = nodes.findIndex((n) => /^h[23]$/.test(n.name) && fold($(n).text()) === 'glasbeni program');
  if (start < 0) return { ...result, status: 'no-section' };
  let square: string | null = null;
  let squareHasList = false;
  let intro = '';
  const closeSquare = () => {
    // A square with only an intro paragraph (Pogačarjev trg: a period, no names).
    if (square && !squareHasList) {
      const period = periodIn(intro, season);
      if (period) result.periods.push({ square, ...period, text: intro });
    }
  };
  for (const node of nodes.slice(start + 1)) {
    if (node.name === 'h2') break;
    if (node.name === 'p') {
      if ($(node).parents('ul, ol').length) continue;
      const bold = clean($(node).find('strong, b').first().text());
      const named = bold ? squareFromText(bold) : null;
      if (named) {
        closeSquare();
        square = named;
        squareHasList = false;
        intro = clean($(node).text());
      }
      continue;
    }
    if (node.name === 'ul' && square) {
      squareHasList = true;
      for (const li of $(node).children('li').toArray()) {
        const item = parseItem($(li).text());
        if (!item) continue;
        for (const day of item.days) {
          const year = item.month === 1 ? season + 1 : season;
          const date = `${year}-${pad(item.month)}-${pad(day)}`;
          const time = item.month === 12 && day === 31 ? NEW_YEARS_EVE_TIME : null;
          result.concerts.push({ date, square, performers: item.performers, time });
        }
      }
    }
  }
  closeSquare();
  return result;
}

/** One calendar event per date per square (UPDATES-3 §1.2). The rules exclude school items later. */
export function concertEvent(c: MolConcert, url = MOL_ARTICLE, r: Rules = rules): RawEvent {
  return {
    title: c.performers,
    date: c.date,
    time: c.time,
    // No time in the article: shown as "Evening · time TBA" in the app.
    ...(c.time ? null : { timeKnown: false }),
    venue: c.square,
    address: `${c.square}, Ljubljana`,
    priceText: 'Free',
    label: 'Concert',
    category: 'concerts',
    special: r.decemberSquares.special,
    // normalize() drops children's and school items (rules.json) from these words.
    audience: c.performers,
    description: `${c.square} · ${c.performers}`,
    url: `${url}#${slug(c.square)}-${c.date}`,
  };
}

/** specials.curated.json → december2026Concerts: the fallback when the article cannot be read. */
export type CuratedConcerts = {
  source: string;
  verified?: string;
  periods?: { square: string; start: string; end: string; text?: string }[];
  concerts: { date: string; square: string; performers: string; time?: string | null }[];
};
export function curatedConcerts(): CuratedConcerts | null {
  const file = JSON.parse(readFileSync(new URL('../../specials.curated.json', import.meta.url), 'utf8')) as unknown;
  if (Array.isArray(file)) return null;
  return ((file as { december2026Concerts?: CuratedConcerts }).december2026Concerts ?? null);
}

/** Times (and extra dates) from Visit Ljubljana pages that show the current season. */
export type SquareTimes = { byDate: Map<string, string>; bySquare: Map<string, string>; events: RawEvent[]; currentSquares: Set<string> };

/**
 * Merges the article's concerts with Visit Ljubljana: the article wins on date + square; a current
 * Visit Ljubljana page gives the time (exact date, else the square's usual time) and adds dates the
 * article lacks (Pogačarjev trg). Pogačarjev trg gets one multi-day placeholder until its page is current.
 */
export function mergeConcerts(
  concerts: MolConcert[],
  periods: MolArticle['periods'],
  vl: SquareTimes,
  url: string,
): { events: RawEvent[]; specials: RawSpecial[] } {
  const byKey = new Map<string, RawEvent>();
  for (const c of concerts) {
    const key = `${c.date}|${c.square}`;
    if (byKey.has(key)) continue;
    const time = c.time ?? vl.byDate.get(key) ?? vl.bySquare.get(c.square) ?? null;
    byKey.set(key, concertEvent({ ...c, time }, url));
  }
  for (const e of vl.events) if (!byKey.has(`${e.date}|${e.venue}`)) byKey.set(`${e.date}|${e.venue}`, e);
  const specials: RawSpecial[] = [];
  for (const p of periods) {
    if (vl.currentSquares.has(p.square)) continue;
    specials.push({
      title: p.square === POGACARJEV ? PLACEHOLDER_TITLE : `Concerts on ${p.square}`,
      start: p.start,
      end: p.end,
      kind: 'month',
      organizer: 'Mestna občina Ljubljana',
      venues: [p.square],
      description: p.text || `Free concerts on ${p.square}; the performers are not announced yet.`,
      url: `${url}#${slug(p.square)}`,
      priceText: 'Free',
      parent: 'december-v-ljubljani',
    });
  }
  const events = [...byKey.values()].sort((a, b) => a.date.localeCompare(b.date) || (a.venue ?? '').localeCompare(b.venue ?? ''));
  return { events, specials };
}

/** data/december-visitljubljana.json: the last good parse, for runs where every page is refused. */
export type VlSnapshot = { season: number; savedAt: string; byDate: [string, string][]; bySquare: [string, string][]; events: RawEvent[]; currentSquares: string[] };
export const VL_SNAPSHOT = new URL('../../data/december-visitljubljana.json', import.meta.url);
export const toSnapshot = (vl: SquareTimes, season: number, savedAt: string): VlSnapshot => ({
  season,
  savedAt,
  byDate: [...vl.byDate],
  bySquare: [...vl.bySquare],
  events: vl.events,
  currentSquares: [...vl.currentSquares],
});
export const fromSnapshot = (s: VlSnapshot): SquareTimes => ({
  byDate: new Map(s.byDate),
  bySquare: new Map(s.bySquare),
  events: s.events,
  currentSquares: new Set(s.currentSquares),
});
function readSnapshot(season: number): VlSnapshot | null {
  try {
    const s = JSON.parse(readFileSync(VL_SNAPSHOT, 'utf8')) as VlSnapshot;
    return s.season === season && Array.isArray(s.events) ? s : null;
  } catch {
    return null;
  }
}
/** Set by a run whose Visit Ljubljana pages all answered; index.ts writes it to data/ when it publishes. */
export let snapshotToSave: VlSnapshot | null = null;

async function visitLjubljana(http: Http, today: string, pages: { url: string; status: string; events: number }[]): Promise<SquareTimes> {
  const out: SquareTimes = { byDate: new Map(), bySquare: new Map(), events: [], currentSquares: new Set() };
  const counts = new Map<string, Map<string, number>>();
  for (const { square, url } of rules.decemberSquares.pages) {
    const versions = [url];
    for (let i = 0; i < versions.length; i++) {
      try {
        const parsed = parseSquarePage(await http.text(versions[i]!), { url: versions[i]!, square, today });
        pages.push({ url: versions[i]!, status: parsed.status, events: parsed.events.length });
        if (i === 0 && parsed.alternate && parsed.alternate !== url) versions.push(parsed.alternate);
        if (parsed.status !== 'current') continue;
        for (const e of parsed.events) {
          const key = `${e.date}|${e.venue}`;
          out.currentSquares.add(e.venue!);
          if (e.time && !out.byDate.has(key)) out.byDate.set(key, e.time);
          if (e.time) {
            const c = counts.get(e.venue!) ?? new Map<string, number>();
            counts.set(e.venue!, c.set(e.time, (c.get(e.time) ?? 0) + 1));
          }
          if (!out.events.some((x) => x.date === e.date && x.venue === e.venue)) out.events.push(e);
        }
      } catch (error) {
        pages.push({ url: versions[i]!, status: `error: ${(error as Error).message}`, events: 0 });
      }
    }
  }
  // The square's usual time: the most frequent one on its current page.
  for (const [sq, c] of counts) out.bySquare.set(sq, [...c].sort((a, b) => b[1] - a[1])[0]![0]);
  return out;
}

/** Status of the last run, for meta.json notices. */
export let lastStatus: { status: string; source: 'article' | 'curated' | 'none'; pages: { url: string; status: string; events: number }[] } | null = null;

export const molDecember: Adapter = {
  id: 'mol-december',
  name: 'December v Ljubljani (MOL)',
  homepage: MOL_ARTICLE,
  async fetch(http) {
    const today = ljubljanaToday();
    if (!inSeason(today)) {
      lastStatus = { status: 'off season', source: 'none', pages: [] };
      return { events: [], diagnostics: { status: 'off season' } };
    }
    const pages: { url: string; status: string; events: number }[] = [];
    let article: MolArticle | null = null;
    let articleError: string | null = null;
    try {
      article = parseMolArticle(await http.text(MOL_ARTICLE), { today });
      pages.push({ url: MOL_ARTICLE, status: article.status, events: article.concerts.length });
      if (!article.concerts.length) articleError = `article: ${article.status}, no concerts found`;
    } catch (error) {
      articleError = `article: ${(error as Error).message}`;
      pages.push({ url: MOL_ARTICLE, status: `error: ${(error as Error).message}`, events: 0 });
    }
    const before = pages.length;
    let vl = await visitLjubljana(http, today, pages);
    const vlPages = pages.slice(before);
    const season = seasonOf(today);
    let vlSource = 'live';
    snapshotToSave = null;
    if (vlPages.length && vlPages.every((p) => p.status.startsWith('error'))) {
      // visitljubljana.com answers HTTP 403 to GitHub Actions: use the last good parse of this season.
      const snapshot = readSnapshot(season);
      if (snapshot) {
        vl = fromSnapshot(snapshot);
        vlSource = `snapshot of ${snapshot.savedAt}`;
      } else vlSource = 'unavailable';
    } else if (!vlPages.some((p) => p.status.startsWith('error')) && vl.currentSquares.size) {
      snapshotToSave = toSnapshot(vl, season, new Date().toISOString());
    }
    const curated = curatedConcerts();
    const curatedList: MolConcert[] = (curated?.concerts ?? []).map((c) => ({ ...c, time: c.time ?? null }));
    let concerts = article?.concerts ?? [];
    let periods = article?.periods ?? [];
    let source: 'article' | 'curated' | 'none' = 'article';
    if (articleError) {
      // The site changed or is down: fall back to the curated copy of the programme.
      source = curatedList.length ? 'curated' : 'none';
      periods = (curated?.periods ?? []).map((p) => ({ ...p, text: p.text ?? '' }));
      console.warn(`  · mol-december: ${articleError}; using ${source === 'curated' ? 'specials.curated.json → december2026Concerts' : 'nothing'}`);
    }
    // The article wins on date + square; curated entries fill only what it lacks.
    concerts = [...concerts, ...curatedList.filter((c) => !concerts.some((a) => a.date === c.date && a.square === c.square))];
    const { events, specials } = mergeConcerts(concerts, periods, vl, MOL_ARTICLE);
    const status =
      source === 'article'
        ? `article (${concerts.length} concerts)`
        : source === 'curated'
          ? `curated fallback (${articleError})`
          : `no programme (${articleError})`;
    lastStatus = { status: `${status}; Visit Ljubljana: ${vlSource}`, source, pages };
    return { events, specials, diagnostics: { status, source, visitLjubljana: vlSource, pages, timesFromVisitLjubljana: [...vl.currentSquares] } };
  },
};
