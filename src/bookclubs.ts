import type { MkljCard, MkljDetail } from './adapters/mklj.ts';
import { clean, ljubljanaToday, ljubljanaToISO } from './rules.ts';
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
  /** Same as `time` (UPDATES-5 §1.1 name). */
  startTime: string | null;
  /** "Knjižnica Šiška · Čitalnica" (library, plus the room when known). */
  venue: string;
  /** Normalised "booktitle|bookauthor" (lower case, no diacritics); null while no book is announced. */
  bookKey: string | null;
  /** When the scraper first saw this meeting (kept across runs). */
  firstSeenAt: string;
  /** When the scraper first saw the current bookKey; null while no book is announced. */
  bookAnnouncedAt: string | null;
};

export type BookClubsFile = {
  version: 1 | 2;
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

/**
 * Stable id from the source URL (UPDATES-5 §1.1), never from the array index or the time:
 *   https://www.mklj.si/dogodek/domacica-nekadilci-brez-otrok/              → domacica-nekadilci-brez-otrok
 *   https://www.mklj.si/dogodek/nemski-bralni-krog-za-odrasle-14/2026-12-01/ → nemski-bralni-krog-za-odrasle-14-2026-12-01
 */
export function bookClubId(url: string) {
  const path = (() => {
    try {
      return new URL(url).pathname;
    } catch {
      return url;
    }
  })();
  const parts = path.split('/').filter(Boolean);
  const at = parts.indexOf('dogodek');
  const slug = (at >= 0 ? parts.slice(at + 1) : parts.slice(-2)).join('-');
  return fold(decodeURIComponent(slug)).replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'mklj';
}

/** "Nekadilci brez otrok", "Nika Nikolič" → "nekadilci brez otrok|nika nikolic"; null without a book. */
export const bookKeyOf = (title: string | null, author: string | null) =>
  title ? `${fold(title)}|${fold(author ?? '')}` : null;

/** "MKLJ · Knjižnica Šiška" → "Knjižnica Šiška". */
const branch = (venue: string | undefined, detail: MkljDetail | null) =>
  clean(detail?.venue ?? '') || clean(venue).replace(/^MKLJ · /, '') || 'Mestna knjižnica Ljubljana';

/** A scraped meeting before its history is merged in, plus whether its detail page was read. */
export type ScrapedBookClub = { club: BookClub; detailRead: boolean };

/**
 * Builds the meetings from MKLJ book-club cards. The history fields (firstSeenAt, bookAnnouncedAt)
 * are set to `now` here and corrected by mergeBookClubs. Meetings before `today` are left out.
 */
export function buildBookClubs(
  items: { card: MkljCard; detail: MkljDetail | null }[],
  previous: BookClub[],
  now: string,
  today: string,
): ScrapedBookClub[] {
  const known = [...new Set([...KNOWN_GROUPS, ...previous.map((b) => b.groupName)])];
  const out = new Map<string, ScrapedBookClub>();
  for (const { card, detail } of items) {
    if (card.date < today) continue;
    let id = bookClubId(card.url);
    // One URL for several dates (rare): the date keeps the ids apart.
    if (out.has(id) && out.get(id)!.club.date !== card.date) id = `${id}-${card.date}`;
    const book = parseBook(card.title, detail?.description || card.description || '', known);
    const library = branch(card.venue, detail);
    const room = detail?.room ?? null;
    const bookKey = bookKeyOf(book.bookTitle, book.bookAuthor);
    out.set(id, {
      detailRead: !!detail,
      club: {
        id,
        title: clean(card.title),
        ...book,
        library,
        room,
        date: card.date,
        time: card.time,
        endTime: card.endTime ?? null,
        start: ljubljanaToISO(card.date, card.time),
        facilitator: detail?.facilitator ?? null,
        registration: detail?.registration ?? card.registrationUrl ?? null,
        url: card.url,
        source: 'Mestna knjižnica Ljubljana',
        startTime: card.time,
        venue: [library, room].filter(Boolean).join(' · '),
        bookKey,
        firstSeenAt: now,
        bookAnnouncedAt: bookKey ? now : null,
      },
    });
  }
  return [...out.values()];
}

export type BookClubChange = { kind: 'new' | 'book'; club: BookClub };

/** Previous entries from older files have no bookKey yet: derive it, and treat a known book as announced at firstSeenAt. */
const historyOf = (b: BookClub) => {
  const bookKey = b.bookKey !== undefined ? b.bookKey : bookKeyOf(b.bookTitle, b.bookAuthor);
  return { bookKey, bookAnnouncedAt: b.bookAnnouncedAt ?? (bookKey ? b.firstSeenAt : null) };
};
const sortClubs = (list: BookClub[]) =>
  list.sort((a, b) => a.start.localeCompare(b.start) || a.groupName.localeCompare(b.groupName) || a.id.localeCompare(b.id));

/**
 * Merges this run's scrape with the previous data/bookclubs.json (UPDATES-5 §1.2–1.3):
 * - matched by id (older files, whose ids were hashes, by url + date);
 * - new id → firstSeenAt = now; known id → previous firstSeenAt;
 * - bookKey null → value, or value → other value: bookAnnouncedAt = now; unchanged: kept;
 * - a book that vanished only because the detail page could not be read is kept;
 * - meetings before today (Europe/Ljubljana) and meetings missing from the scrape are dropped.
 * Returns the merged list and the changes worth a push (new meetings, new or changed books).
 */
export function mergeBookClubs(
  scraped: ScrapedBookClub[],
  previous: BookClub[],
  now: Date,
): { bookClubs: BookClub[]; changes: BookClubChange[] } {
  const stamp = now.toISOString();
  const today = ljubljanaToday(now);
  const byId = new Map(previous.map((b) => [b.id, b]));
  const byUrl = new Map(previous.map((b) => [`${b.url}|${b.date}`, b]));
  const changes: BookClubChange[] = [];
  const out: BookClub[] = [];
  for (const { club, detailRead } of scraped) {
    if (club.date < today) continue;
    const before = byId.get(club.id) ?? byUrl.get(`${club.url}|${club.date}`);
    if (!before) {
      const fresh = { ...club, firstSeenAt: stamp, bookAnnouncedAt: club.bookKey ? stamp : null };
      out.push(fresh);
      changes.push({ kind: 'new', club: fresh });
      continue;
    }
    const history = historyOf(before);
    let next: BookClub = { ...club, firstSeenAt: before.firstSeenAt };
    if (!next.bookKey && history.bookKey && !detailRead) {
      // The detail page failed this run; do not "lose" the book and announce it again next hour.
      next = {
        ...next,
        bookTitle: before.bookTitle,
        bookAuthor: before.bookAuthor,
        bookConfidence: before.bookConfidence,
        bookKey: history.bookKey,
        bookAnnouncedAt: history.bookAnnouncedAt,
      };
    } else if (!next.bookKey) next = { ...next, bookAnnouncedAt: null };
    else if (next.bookKey === history.bookKey) next = { ...next, bookAnnouncedAt: history.bookAnnouncedAt };
    else {
      next = { ...next, bookAnnouncedAt: stamp };
      changes.push({ kind: 'book', club: next });
    }
    out.push(next);
  }
  return { bookClubs: sortClubs(out), changes };
}

/** True when the meetings differ (generatedAt and other file-level timestamps are ignored). */
export const sameBookClubs = (a: BookClub[], b: BookClub[]) => JSON.stringify(a) === JSON.stringify(b);

/** "9. 12." */
const shortDate = (date: string) => {
  const [, m, d] = date.split('-').map(Number) as [number, number, number];
  return `${d}. ${m}.`;
};
const bookText = (b: BookClub) => `"${b.bookTitle}"${b.bookAuthor ? ` – ${b.bookAuthor}` : ''}`;

/**
 * One line per change, in Slovenian (UPDATES-5 §1.4):
 *   Nova knjiga: "Nekadilci brez otrok" – Nika Nikolič, Knjižnica Domžale, 9. 12.
 *   Nov bralni klub: Domačica – "Nekadilci brez otrok" – Nika Nikolič, Knjižnica Šiška, 17. 12. ob 18:00
 */
export function changeLine({ kind, club: b }: BookClubChange) {
  const when = `${shortDate(b.date)}${b.time ? ` ob ${b.time}` : ''}`;
  if (kind === 'book') return `Nova knjiga: ${bookText(b)}, ${b.library}, ${shortDate(b.date)}`;
  return `Nov bralni klub: ${b.groupName}${b.bookTitle ? ` – ${bookText(b)}` : ''}, ${b.library}, ${when}`;
}

/** At most this many lines in the push; the rest is summed up. */
const MAX_LINES = 8;

/** The one push for a run, or null when nothing changed. */
export function pushFor(changes: BookClubChange[]): { title: string; message: string; click: string } | null {
  if (!changes.length) return null;
  const books = changes.filter((c) => c.kind === 'book').length;
  const meetings = changes.length - books;
  const parts = [
    meetings ? `${meetings} ${meetings === 1 ? 'nov dogodek' : meetings === 2 ? 'nova dogodka' : meetings <= 4 ? 'novi dogodki' : 'novih dogodkov'}` : '',
    books ? `${books} ${books === 1 ? 'nova knjiga' : books === 2 ? 'novi knjigi' : books <= 4 ? 'nove knjige' : 'novih knjig'}` : '',
  ].filter(Boolean);
  const lines = changes.slice(0, MAX_LINES).map(changeLine);
  if (changes.length > MAX_LINES) lines.push(`… in še ${changes.length - MAX_LINES}`);
  return {
    title: `Bralni klubi: ${parts.join(', ')}`,
    message: lines.join('\n'),
    click: changes.length === 1 ? changes[0]!.club.url : 'https://www.mklj.si/dogodki/',
  };
}

/**
 * Why a scan must not replace data/bookclubs.json, or null when it looks fine: nothing read, every
 * meeting gone, or fewer than half of the upcoming meetings left (with at least 6 before).
 */
export function scanLooksBroken(daysRead: number, failedDays: number, meetings: number, upcomingBefore: number): string | null {
  if (!daysRead) return 'no page read';
  if (meetings === 0 && upcomingBefore >= 3) return 'every meeting vanished';
  if (upcomingBefore >= 6 && meetings < upcomingBefore / 2) return failedDays ? 'pages failed and over half the meetings vanished' : 'over half the meetings vanished';
  return null;
}
