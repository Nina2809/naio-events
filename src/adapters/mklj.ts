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
/** A date written out with its year ("17. 12. 2026", "17. decembra 2026"); never guesses the year. */
const fullDate = (text: string) => {
  const m = /\b\d{1,2}\.\s*(?:\d{1,2}\.|[a-zA-ZčšžČŠŽ]{3,10})\s*\d{4}\b/.exec(text);
  return m ? parseDate(m[0], '2000-01-01') : null;
};

/**
 * Links to an event's own page: https://www.mklj.si/dogodek/<slug>/. The previous adapter accepted
 * only "/dogodki/<slug>" (plural: the list and day-page section), so it matched no event on any day
 * page. That is why "Izgorelost: na polno do praznega" and every other MKLJ event were missing.
 */
export const isEventLink = (href: string) =>
  /^\/dogodek\/[^/?#]+\/?(?:\d{4}-\d{2}-\d{2}\/?)?(?:[?#].*)?$/.test(href.replace(/^https?:\/\/(?:www\.)?mklj\.si/, ''));
/** The date in an occurrence URL of a recurring event: /dogodek/<slug>/2026-12-17/. */
export const occurrenceDate = (url: string) => /\/dogodek\/[^/]+\/(\d{4}-\d{2}-\d{2})\/?(?:[?#]|$)/.exec(url)?.[1] ?? null;
const normUrl = (url: string) => url.replace(/[?#].*$/, '').replace(/\/?$/, '/');

/**
 * Event start times from a page's JSON-LD (The Events Calendar writes one schema.org Event per
 * listed event, and one on each event page): url → { date, time }.
 */
export function jsonLdStarts($: CheerioAPI) {
  const out = new Map<string, { date: string; time: string | null }>();
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    const n = node as Record<string, unknown>;
    if (n['@graph']) visit(n['@graph']);
    const type = n['@type'];
    const isEvent = type === 'Event' || (Array.isArray(type) && type.includes('Event'));
    const m = typeof n.startDate === 'string' ? /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/.exec(n.startDate) : null;
    if (isEvent && m && typeof n.url === 'string') out.set(normUrl(n.url), { date: m[1]!, time: m[2] ?? null });
  };
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      visit(JSON.parse($(el).text()));
    } catch {
      /* not JSON */
    }
  });
  return out;
}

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
  // Labelled fields, one element at a time ("<li>Ciljna skupina: Odrasli, Mladi</li>", or
  // "Vrsta: X · Ciljna skupina: Y" in one line), so a list next to it is never read as tags.
  root
    .find('*')
    .addBack()
    .each((_, el) => {
      const children = (el as Element).children ?? [];
      if (children.some((c) => c.type === 'tag' && !INLINE.has((c as Element).name))) return;
      for (const part of fold(clean($(el).text())).split(/\s+[·|]\s+/)) {
        const typeText = afterLabel(part, ['vrsta dogodka', 'vrsta']);
        if (typeText && !typeTag) typeTag = MKLJ_TYPES.find((t) => typeText.startsWith(tagKey(t))) ?? null;
        const audienceText = afterLabel(part, ['ciljna skupina', 'ciljne skupine']);
        if (!audienceText) continue;
        let rest = audienceText;
        for (;;) {
          rest = rest.replace(/^[\s,;/]+/, '');
          const hit = [...AUDIENCE_KEYS.keys()].sort((a, b) => b.length - a.length).find((k) => rest.startsWith(k));
          if (!hit) break;
          audiences.add(AUDIENCE_KEYS.get(hit)!);
          rest = rest.slice(hit.length);
        }
      }
    });
  const leafAudiences = new Set<string>();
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
      if (parts.every(Boolean)) for (const a of parts) leafAudiences.add(a!);
    });
  // Six or more audiences from separate elements is a filter list on the page, not this event's tags.
  if (leafAudiences.size < 6) for (const a of leafAudiences) audiences.add(a);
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
  const starts = jsonLdStarts($);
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
    // The event's own date: occurrence URL, the page's JSON-LD, or a full date on the card.
    // The page URL's date is only a fallback (it is ignored by the site's list view).
    const ld = starts.get(normUrl(url));
    const cardDate = occurrenceDate(url) ?? ld?.date ?? fullDate(rest);
    const venue =
      clean(card.find('[class*="location"], [class*="venue"], [class*="place"], [class*="lokacija"], [class*="branch"]').first().text()) ||
      /((?:Knjižnica|Bralnica) [A-ZČŠŽ][\wčšžćđČŠŽĆĐ.-]+(?: [A-ZČŠŽ][\wčšžćđČŠŽĆĐ.-]+){0,3}|Slovanska knjižnica|Potujoča knjižnica)/.exec(rest)?.[1];
    events.set(url, {
      title,
      date: cardDate ?? date,
      dateFromCard: !!cardDate,
      time: ld?.time ?? parseTime(rest),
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
export function parseMkljDetail(page: string): MkljDetail {
  const $ = load(page);
  // Before scripts are stripped below.
  const ldDate = [...jsonLdStarts($).values()][0] ?? null;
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
    // Structured first (JSON-LD, the calendar's start-date markup), then a "Datum:" field with a year.
    date:
      ldDate?.date ??
      (/^\d{4}-\d{2}-\d{2}/.exec($('[class*="start-date"][title], abbr.dtstart[title]').first().attr('title') ?? '')?.[0] ||
        fullDate(when) ||
        null),
    description: paragraphs.join(' '),
    venue: field(['Lokacija', 'Prizorišče', 'Kraj']),
    room: field(['Prostor', 'Dvorana', 'Soba']),
    facilitator: field([
      'Vodi', 'Vodita', 'Mentor', 'Mentorica', 'Moderator', 'Moderatorka', 'Moderira', 'Izvajalec', 'Izvajalka', 'Izvajalci',
    ]),
    registration: registrationLink ? absolute(registrationLink, BASE) : field(['Prijave', 'Prijava', 'Obvezne prijave'], 160),
    priceText: paid ? parsePrice(text).priceText : null,
    time: ldDate?.time ?? parseTime(when),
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
  /** How the kept cards got their date. */
  datedBy: Record<'card' | 'api' | 'detail' | 'page', number>;
  /** The Events Calendar REST API: events read, pages, category names seen, or the error. */
  api: { events: number; pages: number; categories: string[]; error: string | null };
  /** Per list page: event links, cards read, new URLs, date range. */
  listPages: { n: number; links: number; cards: number; fresh: number; from: string | null; to: string | null }[];
};

export const isBookClubType = (type: string | undefined) => !!type && BOOK_CLUB_TYPES.includes(type);
const isAdult = (card: MkljCard, r: Rules) => {
  const keep = r.audience.keep.map(tagKey);
  return card.audienceTags.some((t) => keep.includes(tagKey(t)));
};
/** At most this many detail pages per run, so one markup change cannot make a run take an hour. */
const MAX_DETAILS = 400;
/**
 * Book-club detail pages have their own budget: they are never cached between runs (a "no book yet"
 * must be re-checked every hour, UPDATES-5 §1.2) and must not be crowded out by other events.
 */
const MAX_BOOK_CLUB_DETAILS = 300;
/** About one day of events per list page (10 events), so 130 pages reach the 120-day book-club horizon. */
const LIST_PAGES = 130;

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
    api: { events: 0, pages: 0, categories: [], error: null }, listPages: [],
    datedBy: { card: 0, api: 0, detail: 0, page: 0 },
  };
  // 0. The Events Calendar REST API: authoritative start dates for every occurrence.
  const api = await readApi(http, opts.from, lastDayFor(opts.from, r), scan);
  const lastDay = lastDayFor(opts.from, r);
  const seen = new Set<string>();
  const details = new Map<string, MkljDetail | null>();
  let bookClubPages = 0;
  /** `bookClub`: book-club pages are re-read on every run (UPDATES-5 §1.2), past the general cap. */
  const detail = async (url: string, bookClub = false) => {
    if (details.has(url)) return details.get(url)!;
    if (bookClub ? bookClubPages >= MAX_BOOK_CLUB_DETAILS : scan.detailPages >= MAX_DETAILS) return null;
    if (bookClub) bookClubPages += 1;
    scan.detailPages += 1;
    try {
      const page = parseMkljDetail(await http.text(url));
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
    let how: keyof MkljScan['datedBy'] = card.dateFromCard ? 'card' : 'page';
    const known = api.get(normUrl(card.url));
    if (known && !card.dateFromCard) {
      card = { ...card, date: known.date, time: known.time ?? card.time, dateFromCard: true };
      how = 'api';
    }
    const needsDate = !card.dateFromCard && !pageDateTrusted;
    if (card.incomplete || needsDate || isBookClubType(card.typeTag)) {
      const page = await detail(card.url, isBookClubType(card.typeTag));
      if (page) {
        const dated = card.dateFromCard;
        card = withDetail(card, page);
        if (!dated && card.dateFromCard) how = 'detail';
      }
    }
    if (!card.dateFromCard && !pageDateTrusted) {
      scan.undated += 1;
      return;
    }
    if (card.date < opts.from || card.date > lastDay) return;
    scan.datedBy[how] += 1;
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
    // A format filters by date only if two different days give two different lists (and neither is today's).
    for (const template of [...DAY_TEMPLATES, ...found.templates]) {
      try {
        const a = await fetchDay(template, addDays(opts.from, 2));
        if (!a.stats.links || sameSet(urlSet(a.events), set0)) continue;
        const b = await fetchDay(template, addDays(opts.from, 3));
        if (b.stats.links && !sameSet(urlSet(a.events), urlSet(b.events))) {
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
      const fresh = parsed.events.filter((c) => !seen.has(c.url)).length;
      for (const card of parsed.events) await take(card, false);
      const dated = parsed.events.filter((c) => c.dateFromCard);
      const days = dated.map((c) => c.date).sort();
      scan.listPages.push({ n, links: parsed.stats.links, cards: parsed.stats.cards, fresh, from: days[0] ?? null, to: days.at(-1) ?? null });
      // A page that brings nothing new means the list repeats itself.
      if (!fresh) break;
      // The list runs by date; three pages past the horizon in a row = done.
      beyond = dated.length && dated.every((c) => c.date > lastDay) ? beyond + 1 : 0;
      if (beyond >= 3 || scan.detailPages >= MAX_DETAILS) break;
    }
  }
  // 3. Occurrences the API lists but no HTML page showed: build them from the API (+ detail page).
  for (const [url, start] of api) {
    if (seen.has(url) || start.date < opts.from || start.date > lastDay) continue;
    if (start.date > opts.eventsTo && !/bralna|bralni|knjig|krozek|krožek|bere/i.test(url)) continue;
    if (scan.detailPages >= MAX_DETAILS && !(start.type && start.audience.length)) continue;
    const card: MkljCard = {
      title: start.title,
      date: start.date,
      time: start.time,
      endTime: start.endTime,
      venue: start.venue ? `MKLJ · ${start.venue}` : 'Mestna knjižnica Ljubljana',
      ...(start.type ? { typeTag: start.type, label: start.type } : null),
      audienceTags: start.audience,
      priceText: 'Free (library)',
      description: start.description,
      url,
      incomplete: !start.type || !start.audience.length,
      dateFromCard: true,
    };
    await take(card, true);
  }
  return scan;
}

const lastDayFor = (from: string, r: Rules) => addDays(from, r.horizonDays.bookClubs);
const decode = (html: string) => clean(load(`<p>${html}</p>`)('p').text());

type ApiStart = {
  date: string;
  time: string | null;
  endTime: string | null;
  title: string;
  venue: string;
  description: string;
  type: string | null;
  audience: string[];
};
/**
 * Reads https://www.mklj.si/wp-json/tribe/events/v1/events for the window (The Events Calendar's
 * public REST API). Types and audiences are taken from its categories/tags when they use MKLJ's
 * names. Any failure just leaves the map empty; the HTML pages still work.
 */
async function readApi(http: Http, from: string, to: string, scan: MkljScan) {
  const out = new Map<string, ApiStart>();
  const names = new Set<string>();
  try {
    for (let n = 1; n <= 80; n++) {
      const json = await http.json<{ events?: Record<string, unknown>[]; next_rest_url?: string; total_pages?: number }>(
        `${BASE}/wp-json/tribe/events/v1/events?start_date=${from}%2000:00:00&end_date=${to}%2023:59:59&per_page=50&page=${n}`,
      );
      scan.api.pages = n;
      for (const e of json.events ?? []) {
        const url = typeof e.url === 'string' ? normUrl(e.url) : '';
        const m = typeof e.start_date === 'string' ? /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/.exec(e.start_date) : null;
        if (!url || !m) continue;
        const end = typeof e.end_date === 'string' ? /^\d{4}-\d{2}-\d{2} (\d{2}:\d{2})/.exec(e.end_date)?.[1] ?? null : null;
        const labels = [...((e.categories as { name?: string }[]) ?? []), ...((e.tags as { name?: string }[]) ?? [])]
          .map((c) => decode(c?.name ?? ''))
          .filter(Boolean);
        labels.forEach((l) => names.add(l));
        const type = labels.map((l) => TYPE_KEYS.get(tagKey(l))).find(Boolean) ?? null;
        const audience = [...new Set(labels.map((l) => AUDIENCE_KEYS.get(tagKey(l))).filter((a): a is string => !!a))];
        const venue = e.venue && typeof e.venue === 'object' ? decode(String((e.venue as { venue?: string }).venue ?? '')) : '';
        out.set(url, {
          date: m[1]!,
          time: e.all_day === true ? null : m[2]!,
          endTime: e.all_day === true ? null : end,
          title: decode(String(e.title ?? '')),
          venue,
          description: decode(String(e.description ?? '')).slice(0, 600),
          type,
          audience,
        });
      }
      if (!json.next_rest_url || (json.total_pages && n >= json.total_pages)) break;
    }
  } catch (error) {
    scan.api.error = (error as Error).message.slice(0, 200);
  }
  scan.api.events = out.size;
  scan.api.categories = [...names].slice(0, 40);
  return out;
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
      diagnostics: {
        mode: scan.mode, dayTemplate: scan.dayTemplate, datedBy: scan.datedBy, api: scan.api, listPages: scan.listPages.slice(0, 20),
        dateLinks: scan.dateLinks, undated: scan.undated, detailPages: scan.detailPages,
      },
    };
  },
};
