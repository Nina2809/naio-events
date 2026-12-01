import { createHash } from 'node:crypto';
import type { Category, NormalizedEvent, RawEvent } from './types.ts';
import { blockedBy, decideByTags, rules } from './relevance.ts';

export const MAX_PRICE_EUR = 15;
/** Days ahead the feed covers (rules.json → horizonDays.events). */
export const WINDOW_DAYS = rules.horizonDays.events;
export const TIME_ZONE = 'Europe/Ljubljana';

// ---------- text ----------

/** Lowercase, no diacritics, single spaces: "Kuharska DELAVNICA" → "kuharska delavnica". */
export const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
export const clean = (text: string | undefined | null) =>
  (text ?? '')
    .replace(/ /g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
export function shorten(text: string, max = 280) {
  const value = clean(text);
  if (value.length <= max) return value;
  const cut = value.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 40)).trimEnd()}…`;
}

// ---------- dates ----------

const MONTHS: Record<string, number> = {
  jan: 1, januar: 1, januarja: 1, january: 1,
  feb: 2, februar: 2, februarja: 2, february: 2,
  mar: 3, marec: 3, marca: 3, march: 3,
  apr: 4, april: 4, aprila: 4,
  maj: 5, maja: 5, may: 5,
  jun: 6, junij: 6, junija: 6, june: 6,
  jul: 7, julij: 7, julija: 7, july: 7,
  avg: 8, avgust: 8, avgusta: 8, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, septembra: 9,
  okt: 10, oktober: 10, oktobra: 10, oct: 10, october: 10,
  nov: 11, november: 11, novembra: 11,
  dec: 12, december: 12, decembra: 12,
};
const pad = (n: number) => String(n).padStart(2, '0');
export const dayKey = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const validDay = (y: number, m: number, d: number) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

/** A year for "3. 12." without one: this year, unless that date is over 30 days ago. */
export function inferYear(month: number, day: number, today: string) {
  const year = Number(today.slice(0, 4));
  return dayKey(year, month, day) < addDays(today, -30) ? year + 1 : year;
}

/**
 * Finds the first date in Slovenian/English text: "3. 12. 2026", "03.12.2026", "3. december 2026",
 * "Četrtek, 3. december 2026", "07. dec 2026", "2026-12-03", or "3. 12." (year inferred).
 */
export function parseDate(text: string, today: string): string | null {
  const t = fold(text);
  let m = /(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return validDay(+m[1]!, +m[2]!, +m[3]!) ? dayKey(+m[1]!, +m[2]!, +m[3]!) : null;
  m = /(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})/.exec(t);
  if (m) return validDay(+m[3]!, +m[2]!, +m[1]!) ? dayKey(+m[3]!, +m[2]!, +m[1]!) : null;
  m = /(\d{1,2})\.?\s+([a-z]{3,10})\.?,?\s+(\d{4})/.exec(t);
  if (m && MONTHS[m[2]!]) {
    const [y, mo, d] = [+m[3]!, MONTHS[m[2]!]!, +m[1]!];
    return validDay(y, mo, d) ? dayKey(y, mo, d) : null;
  }
  m = /(\d{1,2})\.\s*(\d{1,2})\.(?!\s*\d)/.exec(t);
  if (m) {
    const [mo, d] = [+m[2]!, +m[1]!];
    const y = inferYear(mo, d, today);
    return validDay(y, mo, d) ? dayKey(y, mo, d) : null;
  }
  return null;
}
/** First time like "17:00", "17.00", "ob 17h" → "17:00". */
export function parseTime(text: string): string | null {
  const m = /(?:^|[^\d.])([01]?\d|2[0-3])[:.]([0-5]\d)(?![\d.])/.exec(text) ?? /\bob\s+([01]?\d|2[0-3])\.?\s*(?:h|uri|ure)\b/i.exec(text);
  return m ? `${pad(+m[1]!)}:${m[2] ?? '00'}` : null;
}
/** Second time in "16:30 - 19:30" / "od 16.00 do 21.00". */
export function parseEndTime(text: string): string | null {
  const m = /([01]?\d|2[0-3])[:.]([0-5]\d)\s*(?:-|–|—|do)\s*([01]?\d|2[0-3])[:.]([0-5]\d)/.exec(text);
  return m ? `${pad(+m[3]!)}:${m[4]}` : null;
}

/** Offset of Europe/Ljubljana at a UTC instant, in minutes. */
function offsetMinutes(utc: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(utc);
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return Math.round((wall - utc.getTime()) / 60000);
}
/** Ljubljana wall time → UTC ISO string (DST aware). */
export function ljubljanaToISO(date: string, time: string | null) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = (time ?? '00:00').split(':').map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let instant = guess - offsetMinutes(new Date(guess)) * 60000;
  instant = guess - offsetMinutes(new Date(instant)) * 60000;
  return new Date(instant).toISOString();
}
export function ljubljanaToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(now);
}
export function addDays(day: string, n: number) {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d + n));
  return dayKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

// ---------- price ----------

const FREE = [
  'brezplacn', 'vstop prost', 'prost vstop', 'vstop je prost', 'brez vstopnine', 'vstopnine ni',
  'free entry', 'free admission', 'admission free', 'free of charge', 'entrance free',
];
export type Price = { price: number | null; isFree: boolean; priceText: string };
/**
 * Explicit amounts win over free words (a paid workshop may mention a "free place" for someone else);
 * the lowest amount is the price. No amount and a free word → free. Otherwise unknown.
 */
export function parsePrice(text: string | undefined): Price {
  const raw = clean(text);
  const t = fold(raw);
  const amounts: number[] = [];
  const num = (s: string) => Number(s.replace(',', '.'));
  for (const m of t.matchAll(/(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:-|–|do)\s*(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:€|eur\b|evr)/g))
    amounts.push(num(m[1]!), num(m[2]!));
  for (const m of t.matchAll(/(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:€|eur\b|evr)/g)) amounts.push(num(m[1]!));
  for (const m of t.matchAll(/(?:€|eur)\s*(\d{1,4}(?:[.,]\d{1,2})?)/g)) amounts.push(num(m[1]!));
  const valid = amounts.filter((n) => Number.isFinite(n) && n >= 0 && n < 10000);
  // A bare "free" counts only in a short price label (not "gluten-free" in a description).
  const free = FREE.some((word) => t.includes(word)) || (t.length <= 24 && /^free\b/.test(t));
  if (valid.length) {
    const price = Math.min(...valid);
    return { price, isFree: price === 0, priceText: price === 0 ? 'Free' : `${formatEur(price)} €` };
  }
  if (free) return { price: 0, isFree: true, priceText: 'Free' };
  return { price: null, isFree: false, priceText: 'Price unknown' };
}
const formatEur = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace('.', ','));
export const affordable = (p: Price) => p.isFree || p.price === null || p.price <= MAX_PRICE_EUR;

// ---------- category ----------

const stems = (words: string[]) => new RegExp(`(?:^|[^a-z])(?:${words.join('|')})`, 'g');
const CULINARY = stems([
  'kuhar', 'kuhanj', 'kuhamo', 'kuhinj', 'kulinar', 'degustac', 'pokusin', 'gastro', 'recept', 'slascic',
  'piskot', 'cokolad', 'pecenj', 'pecemo', 'peka ', 'vinsk', 'cooking', 'culinary', 'tasting', 'food ', 'chef',
  'jedi', 'kruh', 'churros', 'testenin', 'fermentir',
]);
const CREATIVE_SPECIFIC = stems([
  'keramik', 'loncar', 'sivanj', 'sivaln', 'risanj', 'risba', 'slikanj', 'kaligraf', 'sitotis', 'linorez',
  'grafic', 'tkanj', 'tkaln', 'kvackanj', 'pletenj', 'vezenj', 'klekljanj', 'nakit', 'uhan', 'diy', 'izdelav',
  'izdelaj', 'izdelovanj', 'fotograf', 'ilustrac', 'akvarel', 'kolaz', 'izrezank', 'papir', 'svec', 'vencek',
  'venck', 'voscilnic', 'okrask', 'ustvarjaln', 'crafts?', 'ceramic', 'pottery', 'sewing', 'drawing', 'painting',
  'photograph', 'makers', 'makerspace', 'fablab', 'tekstil', 'lesarsk', 'stekl', 'kozmetik', 'mil[ao] ', 'zmaja',
  'krmilnic', 'popravljaln',
]);
const CREATIVE_GENERIC = stems(['delavnic', 'workshop', 'atelje']);
const CREATIVE_NOT = stems([
  'ples', 'jog[aeio]', 'yoga', 'vadb', 'glasb', 'dusevno zdrav', 'instrument', 'gaming', 'sport', 'fitnes', 'poslovn', 'podjetn',
  'kariern', 'jezik', 'tecaj angl', 'programiranj', 'meditac', 'pilates', 'sahov', 'turnir', 'igre', 'igra ',
  'videoigr', 'podkast', 'teren',
]);
const READING = stems([
  'branj', 'bralni', 'bralnic', 'knjig', 'literar', 'poezij', 'pesnik', 'pesnic', 'pisatelj', 'predavanj',
  'pogovor', 'okrogl[ao] miz', 'diskusij', 'debat', 'tribun', 'simpozij', 'lecture', 'talk', 'book', 'reading',
  'discussion', 'poetry', 'kustos', 'vodstvo po razstavi', 'javno vodstvo', 'javna vodstva', 'vodeni ogled',
  'knjizni', 'esej', 'literatur', 'humanistik', 'monografij', 'predstavitev knjig',
  // Gallery openings and screenings with a talk count as Reading & talks until a Film & exhibitions category exists (S1).
  'odprtje razstave', 'otvoritev razstave', 'exhibition opening',
]);
// Guided tours, lectures and panels are talks even when their subject is photography, design or crafts.
const TALKS = stems(['vodstvo', 'vodstva', 'vodeni? ogled', 'kustos', 'guided tour', 'predavanj', 'lecture', 'okrogl[ao] miz']);
// Concerts and stage shows are out of scope even when they mention a workshop or an author.
const NOT_TARGET = stems([
  'koncert', 'concert', 'opera', 'balet', 'muzikal', 'gledalisc', 'plesna predstava', 'predstava', 'stand-?up',
  'dj ', 'party', 'zabava', 'sejem', 'ples',
]);
const count = (re: RegExp, text: string) => (text.match(re) ?? []).length;

// ---------- concerts ----------

const CONCERT = stems(['koncert', 'concert', 'recital', 'glasba', 'glasben', 'music', 'jazz', 'live ', 'gig ']);
const STAGE = stems(['opera', 'balet', 'plesna predstava', 'gledalisc', 'stand-?up', 'predstava za otroke']);
/** A concert by its title or the source's label ("Glasba", "Music", "koncert"); stage shows are not. */
export function isConcert(title: string, label = '') {
  const head = ` ${fold(title)} `;
  const tag = ` ${fold(label)} `;
  if (count(STAGE, head) + count(STAGE, tag) > 0) return false;
  return count(CONCERT, head) + count(CONCERT, tag) > 0;
}

/**
 * Keyword score (title ×3, source label ×2, details ×1, needs ≥ 2); ties go to culinary, then creative, then reading. Null when none fit, or when the
 * title or the source's label marks a concert or stage show.
 */
export function classify(title: string, details = '', label = ''): Category | null {
  const head = ` ${fold(title)} `;
  const tag = ` ${fold(label)} `;
  if (count(NOT_TARGET, head) + count(NOT_TARGET, tag) > 0) return null;
  const body = ` ${fold(details)} `;
  const score = (re: RegExp) => count(re, head) * 3 + count(re, tag) * 2 + count(re, body);
  const culinary = score(CULINARY);
  const specific = score(CREATIVE_SPECIFIC);
  const generic = score(CREATIVE_GENERIC);
  const blocked = count(CREATIVE_NOT, head) + count(CREATIVE_NOT, tag) > 0;
  const creative = specific + (blocked ? 0 : generic);
  const reading = score(READING);
  if (count(CULINARY, head) === 0 && count(TALKS, head) > 0) return 'reading';
  const best = Math.max(culinary, creative, reading);
  // One title hit (3) or at least two hits in the details; a single passing mention is not enough.
  if (best < 2) return null;
  if (culinary === best) return 'culinary';
  if (creative === best) return 'creative';
  return 'reading';
}

// ---------- audience ----------

// Children / family / senior words live in rules.json (childrenKeywords), shared with the tests.
const CHILDREN = stems(rules.childrenKeywords.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
const ADULTS = stems(['odrasl', 'mlad', 'student', 'adults', 'young adults', '15-29', '18\\+']);
/** True when an event is clearly for children, families or seniors (and not also for adults). */
export function excludedAudience(...texts: (string | undefined)[]) {
  const t = ` ${fold(texts.filter(Boolean).join(' · '))} `;
  // "za mlada ušesa" (for young ears) is a children's series, although it says "mlad".
  if (t.includes('mlada usesa')) return true;
  for (const m of t.matchAll(/(?:od\s*)?(\d{1,2})\s*(?:-|–|do)\s*(\d{1,2})\s*let/g))
    if (Number(m[2]) < 18) return true;
  for (const m of t.matchAll(/\(?\b(\d{1,2})\s*\+\s*\)?(?:\s*let)?/g)) if (Number(m[1]) > 0 && Number(m[1]) < 12) return true;
  return count(CHILDREN, t) > 0 && count(ADULTS, t) === 0;
}

// ---------- structured tags (MKLJ, Mladi zmaji) ----------

const ADULT_TAGS = ['odrasli', 'mladi'];
const READING_TYPES = ['predavanje', 'pogovor', 'predstavitev knjige', 'bralna skupina', 'literarni vecer', 'bralni klub', 'projekcija', 'razstava'];
const COOKING = /kuh|peci|pece|peka|recept|fermentac|degustac/;
/**
 * Decides audience and category from a source's own tags (UPDATES A3): kept when the audience
 * includes Odrasli or Mladi; dropped when it is only children/families/pupils/seniors or the type is
 * Ura pravljic. Delavnica → Creative, or Culinary for cooking words. Null category = unknown type,
 * so keyword rules decide.
 */
export function fromTags(
  typeTag: string | undefined,
  audienceTags: string[] | undefined,
  title: string,
  description = '',
): { audience: 'keep' | 'drop' | 'unknown'; category: Category | null } {
  const type = fold(typeTag ?? '');
  const tags = (audienceTags ?? []).map(fold).filter(Boolean);
  let audience: 'keep' | 'drop' | 'unknown' = 'unknown';
  if (type.includes('ura pravljic')) audience = 'drop';
  else if (tags.length) audience = tags.some((t) => ADULT_TAGS.some((a) => t === a || t.startsWith(`${a} `)) && !/\(1[0-6]\s*-\s*1[0-6]\)/.test(t)) ? 'keep' : 'drop';
  let category: Category | null = null;
  if (type === 'delavnica' || type.startsWith('delavnica'))
    category = COOKING.test(fold(`${title} ${description}`)) ? 'culinary' : 'creative';
  else if (READING_TYPES.some((t) => type === t || type.startsWith(t))) category = 'reading';
  return { audience, category };
}

// ---------- normalize ----------

export const eventId = (source: string, url: string, start: string) =>
  createHash('sha256').update(`${source}|${url}|${start}`).digest('hex').slice(0, 16);

/** Why an event was dropped (counted per source in meta.json). */
export type Rejection = 'window' | 'category' | 'audience' | 'type' | 'price' | 'parse' | 'duplicate' | `rule:${string}`;
/** Price rules (A6): ≤ 15 € for creative, culinary, talks and book clubs; any price for concerts. */
export const priceCapped = (category: Category) => category !== 'concerts';

export function normalize(
  raw: RawEvent,
  source: { id: string; name: string; homepage: string },
  window: { from: string; to: string },
): NormalizedEvent | Rejection {
  const title = clean(raw.title);
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(raw.date) || !/^https?:\/\//.test(raw.url)) return 'parse';
  if (raw.date < window.from || raw.date > window.to) return 'window';
  let category: Category | null;
  if (source.id === 'mklj' && raw.typeTag && raw.audienceTags?.length) {
    // MKLJ: the library's own type and audience tags decide (UPDATES-2 §1.2), never keywords.
    const decision = decideByTags(raw.typeTag, raw.audienceTags, title, raw.description);
    if (!decision.keep) return decision.reason;
    category = decision.category;
  } else {
    const tags = fromTags(raw.typeTag, raw.audienceTags, title, raw.description);
    if (tags.audience === 'drop') return 'audience';
    if (tags.audience === 'unknown' && excludedAudience(title, raw.label, raw.audience, raw.description)) return 'audience';
    category =
      raw.category ??
      tags.category ??
      classify(title, raw.description ?? '', raw.label ?? '') ??
      (isConcert(title, raw.label) ? 'concerts' : null);
  }
  if (!category) return 'category';
  const blocked = blockedBy({
    title,
    description: raw.description,
    venue: raw.venue,
    label: raw.label,
    organizer: raw.organizer,
    series: [raw.special, raw.series].filter(Boolean).join(' · '),
    sourceId: source.id,
    sourceName: source.name,
    category,
  });
  if (blocked) return `rule:${blocked}`;
  const price = parsePrice(raw.priceText ?? '');
  // Keep a source's own free wording, e.g. "Free (library)" for MKLJ.
  if (price.isFree && /^Free \(/.test(raw.priceText ?? '')) price.priceText = raw.priceText!;
  if (priceCapped(category) && !affordable(price)) return 'price';
  const start = ljubljanaToISO(raw.date, raw.time);
  const end = raw.time && raw.endTime && raw.endTime > raw.time ? ljubljanaToISO(raw.date, raw.endTime) : null;
  return {
    id: eventId(source.id, raw.url, start),
    title,
    description: shorten(raw.description ?? ''),
    start,
    end,
    allDay: raw.time === null,
    ...(raw.time === null && raw.timeKnown === false ? { timeKnown: false as const } : null),
    venue: clean(raw.venue) || source.name,
    address: clean(raw.address) || null,
    ...price,
    category,
    source: source.name,
    sourceUrl: source.homepage,
    url: raw.url,
    registrationUrl: raw.registrationUrl ?? null,
    specialId: null,
    series: clean(raw.series ?? raw.special) || null,
    ...(source.id === 'mklj' && raw.typeTag && raw.audienceTags?.length ? { tags: { type: raw.typeTag, audience: raw.audienceTags } } : null),
    ...(raw.special ? { specialName: clean(raw.special) } : null),
  };
}

/**
 * Same title + local date + venue across sources: keep the first (adapters run in priority order).
 * `duplicates` counts the dropped copies per source name for the coverage report.
 */
export function dedupe(events: NormalizedEvent[], duplicates = new Map<string, number>()) {
  const seen = new Map<string, NormalizedEvent>();
  for (const event of events) {
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date(event.start));
    const key = `${fold(event.title).replace(/[^a-z0-9]/g, '')}|${date}|${fold(event.venue).replace(/[^a-z0-9]/g, '')}`;
    const kept = seen.get(key);
    if (kept) duplicates.set(event.source, (duplicates.get(event.source) ?? 0) + 1);
    if (!kept) seen.set(key, event);
    else if (kept.price === null && event.price !== null) seen.set(key, { ...kept, price: event.price, isFree: event.isFree, priceText: event.priceText });
  }
  return [...seen.values()].sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
}
