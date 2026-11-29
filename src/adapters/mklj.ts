import { load, type Cheerio, type CheerioAPI } from 'cheerio';
import type { AnyNode } from 'domhandler';
import type { Adapter, RawEvent } from '../types.ts';
import { addDays, clean, fold, parseEndTime, parseTime } from '../rules.ts';
import { absolute } from './util.ts';

const BASE = 'https://www.mklj.si';

/** Event types MKLJ shows as a tag on each card (folded). Unknown types are still read, see below. */
const TYPES = [
  'predstavitev knjige', 'literarni vecer', 'bralna skupina', 'bralni klub', 'ura pravljic', 'predavanje', 'pogovor',
  'delavnica', 'projekcija', 'razstava', 'koncert', 'tecaj', 'srecanje', 'predstava', 'kviz', 'vodeni ogled',
  'igralne urice', 'potopis', 'okrogla miza',
];
/** Audience tags, longest first so "predsolski otroci" wins over "otroci". */
const AUDIENCES = ['predsolski otroci', 'osnovnosolski otroci', 'otroci', 'druzine', 'mladi', 'odrasli', 'starejsi'];
const DISPLAY: Record<string, string> = {
  'predsolski otroci': 'Predšolski otroci', 'osnovnosolski otroci': 'Osnovnošolski otroci', otroci: 'Otroci',
  druzine: 'Družine', mladi: 'Mladi', odrasli: 'Odrasli', starejsi: 'Starejši',
};
const wholeWord = (text: string, word: string) => new RegExp(`(?:^|[^a-z])${word}(?:$|[^a-z])`).test(text);

/** Links to an event's own page (not the list, a day page or a filter). */
const isEventLink = (href: string) =>
  /\/dogodki\/[^/?#]+/.test(href) && !/\/dogodki\/(seznam|\d{4}-\d{2}-\d{2}|iskanje|filter|kategorija)/.test(href);

/** Text with a space between elements, so adjacent tags ("Pogovor", "Odrasli") stay separate words. */
function spacedText($: CheerioAPI, node: Cheerio<AnyNode>) {
  const parts: string[] = [];
  const walk = (n: AnyNode) => {
    if (n.type === 'text') parts.push((n as unknown as { data: string }).data);
    else if ('children' in n && !['script', 'style'].includes((n as { name?: string }).name ?? '')) for (const c of (n as { children: AnyNode[] }).children) walk(c);
    parts.push(' ');
  };
  node.each((_, n) => walk(n));
  return clean(parts.join(''));
}

/** Smallest ancestor of the link that holds the card's time and at least one tag. */
function cardOf($: CheerioAPI, link: Cheerio<AnyNode>) {
  let node = link.parent();
  for (let depth = 0; depth < 7 && node.length; depth++, node = node.parent()) {
    // A card holds one event; a node with links to several events is the list around them.
    const links = new Set(node.find('a[href]').map((_, a) => $(a).attr('href')).get().filter(isEventLink));
    if (links.size > 1) return null;
    const raw = spacedText($, node);
    const text = fold(raw);
    if (parseTime(raw) && (TYPES.some((t) => wholeWord(text, t)) || AUDIENCES.some((a) => wholeWord(text, a))))
      return node;
  }
  return null;
}

/**
 * Parses one day page (https://www.mklj.si/dogodki/YYYY-MM-DD/). Kept as a pure function so the
 * fixture test can run it without the network. A card without a type or an audience tag is counted
 * as a parse error rather than guessed.
 */
export function parseMkljDay(page: string, date: string) {
  const $ = load(page);
  const events = new Map<string, RawEvent>();
  let parseErrors = 0;
  const seenCards = new Set<AnyNode>();
  $('a[href]').each((_, a) => {
    const link = $(a);
    const href = link.attr('href') ?? '';
    if (!isEventLink(href)) return;
    const url = absolute(href, BASE);
    if (events.has(url)) return;
    const card = cardOf($, link);
    if (!card) {
      // An event link without a recognisable card (no time or tags around it).
      if (!events.has(url) && link.text().trim()) parseErrors += 1;
      return;
    }
    const node = card.get(0)!;
    if (seenCards.has(node)) return;
    seenCards.add(node);
    const raw = spacedText($, card);
    const text = fold(raw);
    const title = clean(card.find('h1, h2, h3, h4').first().text()) || clean(link.text());
    const typeTag = TYPES.find((t) => wholeWord(text.replace(fold(title), ' '), t));
    const audience: string[] = [];
    let rest = ` ${text.replace(fold(title), ' ')} `;
    for (const a of AUDIENCES)
      if (wholeWord(rest, a)) {
        audience.push(DISPLAY[a]!);
        rest = rest.replace(new RegExp(a, 'g'), ' ');
      }
    if (!title || !typeTag || !audience.length) {
      parseErrors += 1;
      return;
    }
    const venue = clean(card.find('[class*="location"], [class*="venue"], [class*="place"], [class*="lokacija"]').first().text()) ||
      /(Knjižnica [A-ZČŠŽ][\wčšžČŠŽ.-]+(?: [A-ZČŠŽ][\wčšžČŠŽ.-]+){0,3}|Slovanska knjižnica)/.exec(raw)?.[1];
    events.set(url, {
      title,
      date,
      time: parseTime(raw),
      endTime: parseEndTime(raw),
      venue: venue ? `MKLJ · ${venue}` : 'Mestna knjižnica Ljubljana',
      typeTag: typeTag.replace(/^./, (c) => c.toUpperCase()),
      audienceTags: audience,
      label: typeTag,
      // MKLJ events are free unless the detail page says otherwise.
      priceText: 'Free (library)',
      // The longest paragraph is the teaser (the others hold the time and branch).
      description: card
        .find('p')
        .map((_, p) => clean($(p).text()))
        .get()
        .reduce((a: string, b: string) => (b.length > a.length ? b : a), ''),
      url,
    });
  });
  return { events: [...events.values()], parseErrors };
}

/**
 * Mestna knjižnica Ljubljana (UPDATES A3). Reads one day page per day for the whole window, so no
 * event is lost to the ~1000-page list's pagination. robots.txt asks for a 20 s crawl delay, which the
 * http client respects, so this source takes ~15 minutes; it runs in parallel with the others.
 *
 * Not verified against a live page by the assistant that wrote it: mklj.si's robots.txt names
 * Anthropic's crawler, so the parser follows the structure described in UPDATES.md and is
 * deliberately strict. Check `meta.json → sources[mklj]` after the first run, and replace
 * test/fixtures/mklj-day.html with a page saved from a browser.
 */
export const mklj: Adapter = {
  id: 'mklj',
  name: 'Mestna knjižnica Ljubljana',
  homepage: `${BASE}/dogodki/`,
  async fetch(http, window) {
    const events: RawEvent[] = [];
    let parseErrors = 0;
    let failedDays = 0;
    let lastError = '';
    for (let day = window.from; day <= window.to; day = addDays(day, 1)) {
      try {
        const parsed = parseMkljDay(await http.text(`${BASE}/dogodki/${day}/`), day);
        events.push(...parsed.events);
        parseErrors += parsed.parseErrors;
      } catch (error) {
        failedDays += 1;
        lastError = (error as Error).message;
      }
    }
    if (failedDays && !events.length) throw new Error(`all ${failedDays} day pages failed: ${lastError}`);
    return { events, dropped: { parse: parseErrors } };
  },
};
