import { load, type Cheerio, type CheerioAPI } from 'cheerio';
import type { AnyNode, Element } from 'domhandler';
import type { Adapter, Http, RawEvent } from '../types.ts';
import { addDays, clean, parseDate, parseEndTime, parsePrice, parseTime } from '../rules.ts';
import { fold, rules, type Rules } from '../relevance.ts';
import { absolute } from './util.ts';

const BASE = 'https://www.mklj.si';

/** MKLJ's own event types ("Vrsta"), as listed on the site (UPDATES-2 §1.2). Longest first. */
export const MKLJ_TYPES = [
  'Voden obisk knjižnice', 'Igralna ura s knjigo', 'Gledališka predstava', 'Predstavitev knjige', 'Sprehod z ogledom',
  'Pogovor o knjigi', 'Bralna skupina', 'Ura pravljic', 'Predavanje', 'Projekcija', 'Delavnica', 'Razstava', 'Pogovor',
  'Nastop', 'Drugo',
];
/** MKLJ's audiences ("Ciljna skupina"). Age-qualified ones first, so "Mladi (12-16)" is never read as "Mladi". */
export const MKLJ_AUDIENCES = [
  'Osnovnošolski otroci (6-15)', 'Predšolski otroci (2-6)', 'Mladi (12-16)', 'Družine', 'Mladi', 'Odrasli', 'Otroci',
  'Starejši', 'Tujci',
];
/** Book-club types, which also go to data/bookclubs.json. */
export const BOOK_CLUB_TYPES = ['Bralna skupina', 'Pogovor o knjigi'];

/** "Mladi ( 12 – 16 )," → "mladi (12-16)" */
export const tagKey = (text: string) =>
  fold(text)
    .replace(/[,;:.·|]+$/, '')
    .replace(/\s*\(\s*/g, ' (')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s*\)/g, ')')
    .trim();
const TYPE_KEYS = new Map(MKLJ_TYPES.map((t) => [tagKey(t), t]));
const AUDIENCE_KEYS = new Map<string, string>([
  ...MKLJ_AUDIENCES.map((a) => [tagKey(a), a] as [string, string]),
  // Short forms without the age range.
  ['osnovnosolski otroci', 'Osnovnošolski otroci (6-15)'],
  ['predsolski otroci', 'Predšolski otroci (2-6)'],
]);
const SEPARATORS = /,|;|·|\||\//;

/**
 * Links to an event's own page: https://www.mklj.si/dogodek/<slug>/. The previous adapter accepted
 * only "/dogodki/<slug>" (plural: the list and day-page section), so it matched no event on any day
 * page. That is why "Izgorelost: na polno do praznega" and every other MKLJ event were missing.
 */
export const isEventLink = (href: string) =>
  /^\/dogodek\/[^/?#]+\/?(?:[?#].*)?$/.test(href.replace(/^https?:\/\/(?:www\.)?mklj\.si/, ''));

/** Visible text with a space between elements, so adjacent tags ("Pogovor", "Odrasli") stay separate words. */
function spacedText(node: Cheerio<AnyNode>) {
  const parts: string[] = [];
  const walk = (n: AnyNode) => {
    if (n.type === 'text') parts.push((n as unknown as { data: string }).data);
    else if ('children' in n && !['script', 'style', 'noscript'].includes((n as { name?: string }).name ?? ''))
      for (const c of (n as { children: AnyNode[] }).children) walk(c);
    parts.push(' ');
  };
  node.each((_, n) => walk(n));
  return clean(parts.join(''));
}

export type Tags = { typeTag: string | null; audienceTags: string[] };
const INLINE = new Set(['br', 'span', 'i', 'b', 'strong', 'em', 'small']);

/** Text right after a label ("Vrsta: …"), folded; null when the label is absent. */
const afterLabel = (folded: string, labels: string[]) => {
  for (const label of labels) {
    const at = new RegExp(`(?:^|[^a-z])${label}\\s*:?\\s+`).exec(folded);
    if (at) return folded.slice(at.index + at[0].length, at.index + at[0].length + 200);
  }
  return null;
};

/**
 * Reads the type and audience tags of one card or detail page. Two shapes are understood:
 * - labelled: "Vrsta: Delavnica", "Ciljna skupina: Odrasli, Mladi";
 * - tag elements: a leaf element whose whole text is one type, or one or more audiences.
 * Free text (titles, teasers) is never searched, because "drugo", "pogovor" or "razstava" are also
 * ordinary Slovenian words.
 */
export function readTags($: CheerioAPI, root: Cheerio<AnyNode>): Tags {
  let typeTag: string | null = null;
  const audiences = new Set<string>();
  const folded = fold(spacedText(root));
  const typeText = afterLabel(folded, ['vrsta dogodka', 'vrsta']);
  if (typeText) typeTag = MKLJ_TYPES.find((t) => typeText.startsWith(tagKey(t))) ?? null;
  const audienceText = afterLabel(folded, ['ciljna skupina', 'ciljne skupine']);
  if (audienceText) {
    // "Odrasli, Mladi Lokacija: …": read audiences one by one until something else starts.
    let rest = audienceText;
    for (;;) {
      rest = rest.replace(/^[\s,;·|/]+/, '');
      const hit = [...AUDIENCE_KEYS.keys()].sort((a, b) => b.length - a.length).find((k) => rest.startsWith(k));
      if (!hit) break;
      audiences.add(AUDIENCE_KEYS.get(hit)!);
      rest = rest.slice(hit.length);
    }
  }
  root
    .find('*')
    .addBack()
    .each((_, el) => {
      const children = (el as Element).children ?? [];
      if (children.some((c) => c.type === 'tag' && !INLINE.has((c as Element).name))) return;
      const leaf = clean($(el).text());
      if (!leaf || leaf.length > 120) return;
      const type = TYPE_KEYS.get(tagKey(leaf));
      if (type) {
        typeTag ??= type;
        return;
      }
      const parts = leaf.split(SEPARATORS).map((p) => AUDIENCE_KEYS.get(tagKey(p)));
      if (parts.every(Boolean)) for (const a of parts) audiences.add(a!);
    });
  return { typeTag, audienceTags: [...audiences] };
}

/** Smallest ancestor of the link that holds only this event and at least one tag. */
function cardOf($: CheerioAPI, link: Cheerio<AnyNode>, url: string) {
  let node = link.parent();
  for (let depth = 0; depth < 8 && node.length && !node.is('body, main, html'); depth++, node = node.parent()) {
    const links = new Set(
      node
        .find('a[href]')
        .map((_, a) => $(a).attr('href') ?? '')
        .get()
        .filter(isEventLink)
        .map((h: string) => absolute(h, BASE)),
    );
    // A node with links to several events is the list around the cards.
    if (links.size > 1 || (links.size === 1 && !links.has(url))) return null;
    const tags = readTags($, node);
    if (tags.typeTag || tags.audienceTags.length) return { node, tags };
  }
  return null;
}

export type MkljCard = RawEvent & {
  audienceTags: string[];
  /** True when the date was read from the card itself, not taken from the page URL. */
  dateFromCard: boolean;
  /** True when the card lacked a tag, so the detail page is needed. */
  incomplete: boolean;
};
export type MkljDayStats = { links: number; cards: number };

/**
 * Parses one day page (https://www.mklj.si/dogodki/YYYY-MM-DD/). Pure, so the fixture tests run
 * without the network. `stats.links` counts distinct event links on the page, `stats.cards` the
 * cards read with both tags; when they differ, meta.json shows it.
 */
export function parseMkljDay(page: string, date: string): { events: MkljCard[]; stats: MkljDayStats } {
  const $ = load(page);
  const events = new Map<string, MkljCard>();
  const links = new Set<string>();
  $('a[href]').each((_, a) => {
    const link = $(a);
    const href = link.attr('href') ?? '';
    if (!isEventLink(href)) return;
    const url = absolute(href, BASE);
    links.add(url);
    if (events.has(url)) return;
    const found = cardOf($, link, url);
    const card = found?.node ?? link.parent();
    const raw = spacedText(card);
    const title =
      clean(card.find('h1, h2, h3, h4, h5').first().text()) ||
      clean(link.attr('title')) ||
      clean(link.text()) ||
      clean(
        $('a[href]')
          .filter((_, x) => absolute($(x).attr('href'), BASE) === url && clean($(x).text()).length > 3)
          .first()
          .text(),
      );
    if (!title) return;
    const tags = found?.tags ?? { typeTag: null, audienceTags: [] };
    const rest = raw.replace(title, ' ');
    // The card's own date ("pon, 30. 11.", "17. 12. 2026"); the page URL's date is only a fallback.
    const cardDate = parseDate(rest, date);
    const venue =
      clean(card.find('[class*="location"], [class*="venue"], [class*="place"], [class*="lokacija"], [class*="branch"]').first().text()) ||
      /((?:Knjižnica|Bralnica) [A-ZČŠŽ][\wčšžćđČŠŽĆĐ.-]+(?: [A-ZČŠŽ][\wčšžćđČŠŽĆĐ.-]+){0,3}|Slovanska knjižnica|Potujoča knjižnica)/.exec(rest)?.[1];
    events.set(url, {
      title,
      date: cardDate ?? date,
      dateFromCard: !!cardDate,
      time: parseTime(rest),
      endTime: parseEndTime(rest),
      venue: venue ? `MKLJ · ${clean(venue)}` : 'Mestna knjižnica Ljubljana',
      ...(tags.typeTag ? { typeTag: tags.typeTag, label: tags.typeTag } : null),
      audienceTags: tags.audienceTags,
      // MKLJ events are free unless the detail page says otherwise.
      priceText: 'Free (library)',
      description: card
        .find('p')
        .map((_, p) => clean($(p).text()))
        .get()
        .filter((p: string) => p !== title && !parseTime(p))
        .reduce((a: string, b: string) => (b.length > a.length ? b : a), ''),
      url,
      incomplete: !tags.typeTag || !tags.audienceTags.length,
    });
  });
  const all = [...events.values()];
  return { events: all, stats: { links: links.size, cards: all.filter((e) => !e.incomplete).length } };
}

export type MkljDetail = Tags & {
  /** The event's date from its page (YYYY-MM-DD), or null. */
  date: string | null;
  description: string;
  venue: string | null;
  room: string | null;
  facilitator: string | null;
  registration: string | null;
  priceText: string | null;
  time: string | null;
  endTime: string | null;
  series: string | null;
};

/**
 * "Label: value" pairs of a page: one per short element ("<li>Vodi: Maja Novak</li>") or per
 * <dt>/<dd> pair. Several pairs in one element ("Vrsta: X · Ciljna skupina: Y") are split.
 */
function labelledFields($: CheerioAPI, root: Cheerio<AnyNode>) {
  const fields = new Map<string, string>();
  const add = (label: string, value: string) => {
    const k = fold(label);
    if (!fields.has(k) && clean(value)) fields.set(k, clean(value));
  };
  root.find('dt').each((_, dt) => add($(dt).text().replace(/:\s*$/, ''), $(dt).next('dd').text()));
  root.find('li, p, dd, div, span, td').each((_, el) => {
    const children = (el as Element).children ?? [];
    if (children.some((c) => c.type === 'tag' && !INLINE.has((c as Element).name) && (c as Element).name !== 'a')) return;
    const text = clean($(el).text());
    if (text.length > 240) return;
    for (const part of text.split(/\s+[·|]\s+/)) {
      const m = /^([A-ZČŠŽ][a-zčšž]+(?: [a-zčšž]+)?)\s*:\s*(.+)$/.exec(part);
      if (m) add(m[1]!, m[2]!);
    }
  });
  return (labels: string[], max = 120) => {
    for (const label of labels) {
      const value = fields.get(fold(label));
      if (value) return value.slice(0, max);
    }
    return null;
  };
}

/** Reads an event page (https://www.mklj.si/dogodek/<slug>/): tags, description, branch/room, facilitator, registration, price. */
export function parseMkljDetail(page: string, today = new Date().toISOString().slice(0, 10)): MkljDetail {
  const $ = load(page);
  const main = $('main, article, .entry-content, #content').first();
  const root = main.length ? main : $('body');
  root.find('nav, header, footer, script, style, form, aside').remove();
  const text = spacedText(root);
  const tags = readTags($, root);
  const field = labelledFields($, root);
  const paragraphs = root
    .find('p')
    .map((_, p) => clean($(p).text()))
    .get()
    .filter((p: string) => p.length > 40 && !/^[A-ZČŠŽ][a-zčšž]+(?: [a-zčšž]+)?\s*:/.test(p));
  const registrationLink = root
    .find('a[href]')
    .filter((_, a) => /prijav|registr/i.test(`${$(a).text()} ${$(a).attr('href')}`))
    .first()
    .attr('href');
  const when = field(['Čas', 'Ura', 'Termin', 'Datum'], 60) ?? '';
  // Free unless the page names an amount, a fee (kotizacija) or an entrance charge (vstopnina).
  const paid = /\d+(?:[.,]\d+)?\s*(?:€|eur\b)|kotizacij|vstopnin/i.test(text) && !/brez kotizacije|brezplačn/i.test(text);
  return {
    ...tags,
    date: parseDate(when, today) ?? parseDate(text, today),
    description: paragraphs.join(' '),
    venue: field(['Lokacija', 'Prizorišče', 'Kraj']),
    room: field(['Prostor', 'Dvorana', 'Soba']),
    facilitator: field([
      'Vodi', 'Vodita', 'Mentor', 'Mentorica', 'Moderator', 'Moderatorka', 'Moderira', 'Izvajalec', 'Izvajalka', 'Izvajalci',
    ]),
    registration: registrationLink ? absolute(registrationLink, BASE) : field(['Prijave', 'Prijava', 'Obvezne prijave'], 160),
    priceText: paid ? parsePrice(text).priceText : null,
    time: parseTime(when),
    endTime: parseEndTime(when),
    series: field(['Cikel', 'Sklop', 'Serija'], 60),
  };
}

/** Applies a detail page to a card: tags the card was missing, plus richer text. */
export function withDetail(card: MkljCard, detail: MkljDetail): MkljCard {
  const typeTag = card.typeTag ?? detail.typeTag ?? undefined;
  const audienceTags = card.audienceTags.length ? card.audienceTags : detail.audienceTags;
  const date = card.dateFromCard ? card.date : (detail.date ?? card.date);
  return {
    ...card,
    date,
    dateFromCard: card.dateFromCard || !!detail.date,
    ...(typeTag ? { typeTag, label: typeTag } : null),
    audienceTags,
    time: card.time ?? detail.time,
    endTime: card.endTime ?? detail.endTime,
    description: detail.description || card.description,
    ...(detail.priceText ? { priceText: detail.priceText } : null),
    ...(detail.registration && /^https?:/.test(detail.registration) ? { registrationUrl: detail.registration } : null),
    ...(detail.series ? { series: detail.series } : null),
    incomplete: !typeTag || !audienceTags.length,
  };
}

export type MkljDay = { date: string; links: number; cards: number; adult: number };
export type MkljScan = {
  /** Every card in the main window, once per URL (normalize() applies the rules). */
  events: MkljCard[];
  /** Adult book-club meetings up to the book-club horizon, with their detail pages. */
  bookClubs: { card: MkljCard; detail: MkljDetail | null }[];
  days: MkljDay[];
  detailPages: number;
  failedDays: number;
  lastError: string;
  /** How dates were found: a date-specific day URL, or the paginated list with per-card dates. */
  mode: 'day-pages' | 'list';
  /** The day URL template that really filters by date (`{date}` = YYYY-MM-DD), if one was found. */
  dayTemplate: string | null;
  /** Hrefs on the first page that contain a date (structure only), to help fix the adapter. */
  dateLinks: string[];
  /** Cards dropped because no date could be found for them. */
  undated: number;
};

export const isBookClubType = (type: string | undefined) => !!type && BOOK_CLUB_TYPES.includes(type);
const isAdult = (card: MkljCard, r: Rules) => {
  const keep = r.audience.keep.map(tagKey);
  return card.audienceTags.some((t) => keep.includes(tagKey(t)));
};
/** At most this many detail pages per run, so one markup change cannot make a run take an hour. */
const MAX_DETAILS = 400;
const LIST_PAGES = 60;

/** Day-URL formats to try when /dogodki/YYYY-MM-DD/ turns out to ignore the date. */
export const DAY_TEMPLATES = [
  `${BASE}/dogodki/{date}/`,
  `${BASE}/dogodki/?datum={date}`,
  `${BASE}/dogodki/?date={date}`,
  `${BASE}/dogodki/?dan={date}`,
  `${BASE}/dogodki/datum/{date}/`,
  `${BASE}/dogodki/{y}/{m}/{d}/`,
  `${BASE}/dogodki/?od={date}&do={date}`,
];
export const fillTemplate = (template: string, day: string) => {
  const [y, m, d] = day.split('-');
  return template.replaceAll('{date}', day).replaceAll('{y}', y!).replaceAll('{m}', m!).replaceAll('{d}', d!);
};
/** Date-bearing hrefs on a page, turned into templates for `day` ("…?datum=2026-12-01" → "…?datum={date}"). */
export function dateLinkTemplates(page: string, day: string) {
  const $ = load(page);
  const [y, m, d] = day.split('-') as [string, string, string];
  const forms: [string, string][] = [
    [day, '{date}'],
    [`${y}/${m}/${d}`, '{y}/{m}/{d}'],
    [`${d}.${m}.${y}`, '{d}.{m}.{y}'],
    [`${d}-${m}-${y}`, '{d}-{m}-{y}'],
  ];
  const all = new Set<string>();
  const templates = new Set<string>();
  $('a[href]').each((_, a) => {
    const href = absolute($(a).attr('href'), BASE);
    if (!href.startsWith(BASE) || isEventLink(href)) return;
    if (/\d{4}-\d{2}-\d{2}|\d{4}\/\d{2}\/\d{2}|\d{1,2}\.\d{1,2}\.\d{4}/.test(href)) all.add(href);
    for (const [form, slot] of forms) if (href.includes(form)) templates.add(href.replace(form, slot));
  });
  return { links: [...all].slice(0, 15), templates: [...templates] };
}
const urlSet = (cards: MkljCard[]) => new Set(cards.map((c) => c.url));
const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

/**
 * Scans MKLJ from `from`: every event up to `eventsTo`, then book clubs only, up to the book-club
 * horizon or until `bookClubsStopAfterEmptyDays` days in a row without a new event.
 *
 * On 30 Nov 2026 /dogodki/YYYY-MM-DD/ returned the same list for every date, so a page's date is
 * never trusted alone: the adapter first checks that the next day's page lists different events,
 * tries other day-URL formats (and date links found on the page), and otherwise pages through the
 * list (/dogodki/seznam/stran/N/). Each card's own date wins; a card without one gets the date from
 * its detail page, or is dropped. Every event URL is read once.
 */
export async function scanMklj(
  http: Http,
  opts: { from: string; eventsTo: string; bookClubsOnly?: boolean },
  r: Rules = rules,
): Promise<MkljScan> {
  const scan: MkljScan = {
    events: [], bookClubs: [], days: [], detailPages: 0, failedDays: 0, lastError: '',
    mode: 'day-pages', dayTemplate: null, dateLinks: [], undated: 0,
  };
  const lastDay = addDays(opts.from, r.horizonDays.bookClubs);
  const seen = new Set<string>();
  const details = new Map<string, MkljDetail | null>();
  const detail = async (url: string) => {
    if (details.has(url)) return details.get(url)!;
    if (scan.detailPages >= MAX_DETAILS) return null;
    scan.detailPages += 1;
    try {
      const page = parseMkljDetail(await http.text(url), opts.from);
      details.set(url, page);
      return page;
    } catch {
      details.set(url, null);
      return null;
    }
  };
  const fetchDay = async (template: string, day: string) => parseMkljDay(await http.text(fillTemplate(template, day)), day);

  /** Completes, dates and files one card; returns false when it is outside the scan. */
  const take = async (card0: MkljCard, pageDateTrusted: boolean) => {
    if (seen.has(card0.url)) return;
    seen.add(card0.url);
    let card = card0;
    const needsDate = !card.dateFromCard && !pageDateTrusted;
    if (card.incomplete || needsDate || isBookClubType(card.typeTag)) {
      const page = await detail(card.url);
      if (page) card = withDetail(card, page);
    }
    if (!card.dateFromCard && !pageDateTrusted) {
      scan.undated += 1;
      return;
    }
    if (card.date < opts.from || card.date > lastDay) return;
    if (card.date <= opts.eventsTo && !opts.bookClubsOnly) scan.events.push(card);
    if (isBookClubType(card.typeTag) && isAdult(card, r)) scan.bookClubs.push({ card, detail: details.get(card.url) ?? null });
  };

  // 1. Which day URL really filters by date?
  let first: ReturnType<typeof parseMkljDay> | null = null;
  try {
    const page0 = await http.text(fillTemplate(DAY_TEMPLATES[0]!, opts.from));
    first = parseMkljDay(page0, opts.from);
    const found = dateLinkTemplates(page0, addDays(opts.from, 1));
    scan.dateLinks = found.links;
    const set0 = urlSet(first.events);
    for (const template of [...DAY_TEMPLATES, ...found.templates]) {
      try {
        const next = await fetchDay(template, addDays(opts.from, 1));
        if (next.stats.links && !sameSet(urlSet(next.events), set0)) {
          scan.dayTemplate = template;
          break;
        }
      } catch {
        /* this format does not exist */
      }
    }
  } catch (error) {
    scan.failedDays += 1;
    scan.lastError = (error as Error).message;
  }

  if (scan.dayTemplate) {
    // 2a. Day pages: the page's date counts for cards without their own.
    let empty = 0;
    for (let day = opts.from; day <= lastDay; day = addDays(day, 1)) {
      let parsed: ReturnType<typeof parseMkljDay>;
      try {
        parsed = await fetchDay(scan.dayTemplate, day);
      } catch (error) {
        scan.failedDays += 1;
        scan.lastError = (error as Error).message;
        continue;
      }
      const fresh = parsed.events.filter((c) => !seen.has(c.url));
      empty = fresh.length ? 0 : empty + 1;
      if (day > opts.eventsTo && empty >= r.horizonDays.bookClubsStopAfterEmptyDays) break;
      const before = scan.events.length;
      for (const card of parsed.events) await take(card, true);
      scan.days.push({
        date: day,
        links: parsed.stats.links,
        cards: parsed.stats.cards,
        adult: scan.events.slice(before).filter((c) => isAdult(c, r)).length,
      });
    }
  } else {
    // 2b. No date-specific page: today's page, then the paginated list, with per-card dates.
    scan.mode = 'list';
    if (first) {
      for (const card of first.events) await take(card, false);
      scan.days.push({ date: opts.from, links: first.stats.links, cards: first.stats.cards, adult: 0 });
    }
    let beyond = 0;
    for (let n = 1; n <= LIST_PAGES; n++) {
      let parsed: ReturnType<typeof parseMkljDay>;
      try {
        parsed = parseMkljDay(await http.text(`${BASE}/dogodki/seznam/stran/${n}/`), opts.from);
      } catch (error) {
        scan.failedDays += 1;
        scan.lastError = (error as Error).message;
        break;
      }
      if (!parsed.events.length) break;
      for (const card of parsed.events) await take(card, false);
      const dated = parsed.events.filter((c) => c.dateFromCard);
      // The list runs by date; three pages past the horizon in a row = done.
      beyond = dated.length && dated.every((c) => c.date > lastDay) ? beyond + 1 : 0;
      if (beyond >= 3 || scan.detailPages >= MAX_DETAILS) break;
    }
  }
  return scan;
}

/** The last full scan, read by index.ts for book clubs and the coverage report. */
export let lastScan: MkljScan | null = null;

/**
 * Mestna knjižnica Ljubljana (UPDATES-2 §1). One day page per day, so no event is lost to the list's
 * pagination. Every event is kept or dropped by MKLJ's own type and audience tags
 * (relevance.ts → decideByTags), never by keywords. Book clubs are read up to 120 days ahead.
 */
export const mklj: Adapter = {
  id: 'mklj',
  name: 'Mestna knjižnica Ljubljana',
  homepage: `${BASE}/dogodki/`,
  async fetch(http, window) {
    const scan = await scanMklj(http, { from: window.from, eventsTo: window.to });
    lastScan = scan;
    if (scan.failedDays && !scan.days.length && !scan.events.length) throw new Error(`MKLJ pages failed: ${scan.lastError}`);
    return {
      events: scan.events.filter((e) => !e.incomplete).map(({ incomplete: _i, dateFromCard: _d, ...e }) => e),
      dropped: { parse: scan.events.filter((e) => e.incomplete).length + scan.undated },
      diagnostics: { mode: scan.mode, dayTemplate: scan.dayTemplate, dateLinks: scan.dateLinks, undated: scan.undated, detailPages: scan.detailPages },
    };
  },
};
