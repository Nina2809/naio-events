import { createHash } from 'node:crypto';
import type { MkljCard, MkljDetail } from './adapters/mklj.ts';
import { clean, ljubljanaToISO, TIME_ZONE } from './rules.ts';
import { fold } from './relevance.ts';

/** One book-club meeting in data/bookclubs.json (UPDATES-2 §2.1). */
export type BookClub = {
  id: string;
  /** The event's own title, e.g. "Domačica. Nekadilci brez otrok". */
  title: string;
  groupName: string;
  bookTitle: string | null;
  bookAuthor: string | null;
  /** Where the book came from: the event title, its description, or not announced yet. */
  bookConfidence: 'title' | 'description' | 'unknown';
  /** Branch, e.g. "Knjižnica Šiška". */
  library: string;
  room: string | null;
  /** YYYY-MM-DD, Ljubljana. */
  date: string;
  /** HH:mm or null. */
  time: string | null;
  endTime: string | null;
  /** ISO start instant (for calendars and sorting). */
  start: string;
  facilitator: string | null;
  /** A registration link or text ("Obvezne prijave na …"), if any. */
  registration: string | null;
  url: string;
  source: string;
  /** When the scraper first saw this meeting (kept across runs). */
  firstSeenAt: string;
};

export type BookClubsFile = {
  version: 1;
  generatedAt: string;
  rulesVersion: string;
  timeZone: string;
  bookClubs: BookClub[];
};

/** Words that make a title part a group name rather than a book. */
const GROUP_WORDS = /\b(bralna skupina|bralni (klub|krozek)|krozek|book club|reading group|bralnica|klub|skupina|debatni|bralno)\b/;
/** Group names seen before, so "Domačica. X" is read as group + book. */
export const KNOWN_GROUPS = ['Domačica', 'Res(no) bereš?', 'Angleški bralno-debatni krožek', 'Bralna skupina Zalog'];
const looksLikeGroup = (text: string, known: string[]) =>
  GROUP_WORDS.test(fold(text)) || known.some((g) => fold(g) === fold(text));
const unquote = (text: string) => clean(text).replace(/^[»«„“"'‚‘]+|[»«„“"'’‘]+$/g, '').trim();

/** "avtorice Nike Nikolič" → "Nika Nikolič": the feminine genitive of first names is regular enough. */
function nominative(name: string, feminine: boolean) {
  if (!feminine) return name;
  const words = name.split(' ');
  return words.map((w, i) => (i < words.length - 1 && /e$/.test(w) ? `${w.slice(0, -1)}a` : w)).join(' ');
}

/** The book named in a description: "o romanu Nekadilci brez otrok avtorice Nike Nikolič", "discuss X by Y". */
export function bookFromDescription(description: string): { title: string; author: string | null } | null {
  const text = clean(description);
  const sl =
    /\bo\s+(?:romanu|knjigi|zbirki|delu|noveli|novelah|kratkih zgodbah|zgodbah|esejih|biografiji|memoarih|pesniški zbirki|stripu)\s+([»„“"]?[A-ZČŠŽĆĐ0-9][^.!?»«“”"]*?[«»“”"]?)(?:\s+(avtorice|avtorja|pisateljice|pisatelja|pesnice|pesnika)\s+([A-ZČŠŽĆĐ][\wčšžćđČŠŽĆĐ.-]+(?:\s+[A-ZČŠŽĆĐ][\wčšžćđČŠŽĆĐ.-]+){0,3}))?\s*[.,;!?]/.exec(text);
  if (sl) {
    // Feminine genitives ("avtorice Nike Nikolič") turn back regularly; masculine ones ("avtorja
    // Draga Jančarja" = Drago Jančar) do not, so the author is left out rather than misspelled.
    const author = sl[3] && /ice$/.test(sl[2]!) ? nominative(sl[3], true) : null;
    return { title: unquote(sl[1]!), author };
  }
  const en = /\b(?:discuss(?:ing)?|read(?:ing)?|talk about)\s+([»„“"]?[A-Z0-9][^.!?]*?)\s+by\s+([A-Z][\w.'-]+(?:\s+[A-Z][\w.'-]+){0,3})/.exec(text);
  if (en) return { title: unquote(en[1]!), author: en[2]!.replace(/\.$/, '') };
  return null;
}

/**
 * Group, book and author from a meeting title (UPDATES-2 §2.1), falling back to the description:
 *   "Res(no) bereš? – Nika Nikolič: Nekadilci brez otrok"   Group – Author: Title
 *   "Angleški bralno-debatni krožek: The Remains of the Day" Group: Title
 *   "Domačica. Nekadilci brez otrok"                          Group. Title
 *   "Nekadilci brez otrok. Bralna skupina Zalog"              Title. Group
 */
export function parseBook(title: string, description = '', known: string[] = KNOWN_GROUPS) {
  const t = clean(title);
  const fromText = bookFromDescription(description);
  const result = (groupName: string, bookTitle: string | null, bookAuthor: string | null, from: 'title' | 'description' | 'unknown') => ({
    groupName: unquote(groupName),
    bookTitle: bookTitle ? unquote(bookTitle) : null,
    // The description often names the author when the title does not.
    bookAuthor: bookAuthor ?? (from === 'title' && fromText && bookTitle && fold(fromText.title) === fold(unquote(bookTitle)) ? fromText.author : null),
    bookConfidence: from,
  });
  let m = /^(.+?)\s+[–—-]\s+([^:]{3,60}):\s+(.+)$/.exec(t);
  if (m) return result(m[1]!, m[3]!, m[2]!, 'title');
  m = /^(.+?):\s+(.+)$/.exec(t);
  if (m && !/^\d/.test(m[2]!)) {
    // "Group: Author – Title" or "Group: Title".
    const inner = /^([^–—]{3,60})\s+[–—]\s+(.+)$/.exec(m[2]!);
    return inner && !looksLikeGroup(inner[1]!, known) ? result(m[1]!, inner[2]!, inner[1]!, 'title') : result(m[1]!, m[2]!, null, 'title');
  }
  m = /^(.+?)\.\s+(.+)$/.exec(t);
  if (m) {
    const [a, b] = [m[1]!, m[2]!];
    const descriptionNames = (x: string) => !!fromText && fold(fromText.title) === fold(unquote(x));
    if (looksLikeGroup(a, known) || descriptionNames(b)) return result(a, b, null, 'title');
    if (looksLikeGroup(b, known) || descriptionNames(a)) return result(b, a, null, 'title');
    return result(a, b, null, 'title');
  }
  if (fromText) return result(t, fromText.title, fromText.author, 'description');
  return result(t, null, null, 'unknown');
}

export const bookClubId = (url: string, date: string, time: string | null) =>
  createHash('sha256').update(`${url}|${date}|${time ?? ''}`).digest('hex').slice(0, 16);

/** "MKLJ · Knjižnica Šiška" → "Knjižnica Šiška". */
const branch = (venue: string | undefined, detail: MkljDetail | null) =>
  clean(detail?.venue ?? '') || clean(venue).replace(/^MKLJ · /, '') || 'Mestna knjižnica Ljubljana';

/**
 * Builds the meetings from MKLJ book-club cards, keeping `firstSeenAt` of meetings seen before
 * (by id). Everything else is rebuilt from scratch each run.
 */
export function buildBookClubs(
  items: { card: MkljCard; detail: MkljDetail | null }[],
  previous: BookClub[],
  now: string,
  today: string,
): BookClub[] {
  const seen = new Map(previous.map((b) => [b.id, b.firstSeenAt]));
  const known = [...new Set([...KNOWN_GROUPS, ...previous.map((b) => b.groupName)])];
  const out = new Map<string, BookClub>();
  for (const { card, detail } of items) {
    if (card.date < today) continue;
    const id = bookClubId(card.url, card.date, card.time);
    const book = parseBook(card.title, detail?.description || card.description || '', known);
    out.set(id, {
      id,
      title: clean(card.title),
      ...book,
      library: branch(card.venue, detail),
      room: detail?.room ?? null,
      date: card.date,
      time: card.time,
      endTime: card.endTime ?? null,
      start: ljubljanaToISO(card.date, card.time),
      facilitator: detail?.facilitator ?? null,
      registration: detail?.registration ?? card.registrationUrl ?? null,
      url: card.url,
      source: 'Mestna knjižnica Ljubljana',
      firstSeenAt: seen.get(id) ?? now,
    });
  }
  return [...out.values()].sort((a, b) => a.start.localeCompare(b.start) || a.groupName.localeCompare(b.groupName));
}

/** Meetings in `next` that were not in `previous` (by id). */
export const newMeetings = (previous: BookClub[], next: BookClub[]) => {
  const before = new Set(previous.map((b) => b.id));
  return next.filter((b) => !before.has(b.id));
};

/** "Domačica · Knjižnica Šiška · Thu 17 Dec 18:00" */
export function notificationFor(b: BookClub) {
  const when = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(b.time ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' as const } : null),
  })
    .format(new Date(b.start))
    .replace(',', '');
  return {
    title: `New book club: ${b.bookTitle ?? b.groupName}`,
    message: [b.groupName, b.library, when].join(' · ') + (b.bookAuthor ? `\n${b.bookAuthor}` : ''),
    click: b.url,
  };
}
