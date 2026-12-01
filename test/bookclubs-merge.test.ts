import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bookClubId, changeLine, mergeBookClubs, pushFor, sameBookClubs, scanLooksBroken, type BookClub, type BookClubsFile, type ScrapedBookClub } from '../src/bookclubs.ts';

/**
 * UPDATES-5 §1.6: the merge of a scrape with the previous data/bookclubs.json, on fixture pairs
 * (test/fixtures/bookclubs/*previous.json + *scraped.json) and a fixed clock.
 */
const fixture = <T>(name: string) => JSON.parse(readFileSync(new URL(`./fixtures/bookclubs/${name}`, import.meta.url), 'utf8')) as T;
const previous = fixture<BookClubsFile>('previous.json').bookClubs;
const scraped = (name = 'scraped.json', detailRead = true): ScrapedBookClub[] =>
  fixture<BookClub[]>(name).map((club) => ({ club, detailRead }));

/** 10:00 Ljubljana (CET = UTC+1) on Wednesday 9 December 2026. */
const NOW = new Date('2026-12-09T09:00:00.000Z');
const run = mergeBookClubs(scraped(), previous, NOW);
const get = (id: string) => run.bookClubs.find((b) => b.id === id);
const kinds = (r: typeof run) => r.changes.map((c) => `${c.kind}:${c.club.id}`).sort();

describe('mergeBookClubs (UPDATES-5 §1.2–1.3)', () => {
  it('1. a new event gets firstSeenAt = now (and no bookAnnouncedAt without a book)', () => {
    assert.equal(get('brand-new')?.firstSeenAt, NOW.toISOString());
    assert.equal(get('brand-new')?.bookAnnouncedAt, null);
    assert.equal(get('brand-new')?.bookKey, null);
  });

  it('2. a book announced later gets bookAnnouncedAt = now; firstSeenAt is unchanged', () => {
    const b = get('announced-later')!;
    assert.equal(b.bookKey, 'nekadilci brez otrok|nika nikolic');
    assert.equal(b.bookAnnouncedAt, NOW.toISOString());
    assert.equal(b.firstSeenAt, '2026-12-01T08:00:00.000Z');
  });

  it('3. a changed book gets a new bookAnnouncedAt', () => {
    const b = get('changed-book')!;
    assert.equal(b.bookTitle, 'Druga knjiga');
    assert.equal(b.bookKey, 'druga knjiga|nova avtorica');
    assert.equal(b.bookAnnouncedAt, NOW.toISOString());
    assert.equal(b.firstSeenAt, '2026-12-01T08:00:00.000Z');
  });

  it('4. an unchanged book keeps its timestamps', () => {
    const b = get('unchanged-book')!;
    assert.equal(b.firstSeenAt, '2026-12-01T08:00:00.000Z');
    assert.equal(b.bookAnnouncedAt, '2026-12-01T08:00:00.000Z');
  });

  it('5. yesterday is removed and today kept, by the Ljubljana date (00:30 and 23:30)', () => {
    // 00:30 on 9 Dec in Ljubljana is still 8 Dec in UTC: a UTC "today" would keep yesterday's meeting.
    const early = mergeBookClubs(scraped(), previous, new Date('2026-12-08T23:30:00.000Z'));
    assert.equal(early.bookClubs.some((b) => b.id === 'yesterday'), false);
    assert.equal(early.bookClubs.some((b) => b.id === 'today'), true);
    // 23:30 on 9 Dec in Ljubljana: today's meeting stays until the day is over.
    const late = mergeBookClubs(scraped(), previous, new Date('2026-12-09T22:30:00.000Z'));
    assert.equal(late.bookClubs.some((b) => b.id === 'yesterday'), false);
    assert.equal(late.bookClubs.some((b) => b.id === 'today'), true);
    // 00:30 on 10 Dec: the 9 Dec meetings are gone.
    const next = mergeBookClubs(scraped(), previous, new Date('2026-12-09T23:30:00.000Z'));
    assert.deepEqual(next.bookClubs.filter((b) => b.date < '2026-12-10'), []);
  });

  it('6. an event that disappears from the source is removed', () => {
    assert.equal(get('cancelled'), undefined);
    assert.equal(run.bookClubs.length, 5);
  });

  it('announces only new events and new or changed books', () => {
    assert.deepEqual(kinds(run), ['book:announced-later', 'book:changed-book', 'new:brand-new']);
    // The same scrape an hour later: nothing changed, nothing to announce, the file is the same.
    const again = mergeBookClubs(scraped(), run.bookClubs, new Date(NOW.getTime() + 3_600_000));
    assert.deepEqual(again.changes, []);
    assert.ok(sameBookClubs(again.bookClubs, run.bookClubs));
  });

  it('keeps a known book when this run could not read the detail page', () => {
    const noBook = scraped().map(({ club }) =>
      club.id === 'unchanged-book' ? { club: { ...club, bookTitle: null, bookAuthor: null, bookKey: null }, detailRead: false } : { club, detailRead: true },
    );
    const r = mergeBookClubs(noBook, previous, NOW);
    const b = r.bookClubs.find((x) => x.id === 'unchanged-book')!;
    assert.equal(b.bookTitle, 'Nekadilci brez otrok');
    assert.equal(b.bookAnnouncedAt, '2026-12-01T08:00:00.000Z');
    assert.equal(r.changes.some((c) => c.club.id === 'unchanged-book'), false);
  });

  it('moves from the UPDATES-2 file (hash ids) without announcing anything', () => {
    const legacy = fixture<BookClubsFile>('legacy-previous.json').bookClubs;
    const r = mergeBookClubs(scraped('legacy-scraped.json'), legacy, NOW);
    assert.deepEqual(r.changes, []);
    assert.deepEqual(r.bookClubs.map((b) => [b.id, b.firstSeenAt, b.bookAnnouncedAt]), [
      ['nemski-bralni-krog-za-odrasle-14-2026-12-15', '2026-11-30T16:13:56.297Z', null],
      ['domacica-nekadilci-brez-otrok', '2026-11-30T16:13:56.297Z', '2026-11-30T16:13:56.297Z'],
    ]);
  });
});

describe('ids and pushes', () => {
  it('uses the MKLJ URL slug as a stable id', () => {
    assert.equal(bookClubId('https://www.mklj.si/dogodek/domacica-nekadilci-brez-otrok/'), 'domacica-nekadilci-brez-otrok');
    assert.equal(bookClubId('https://www.mklj.si/dogodek/nemski-bralni-krog-za-odrasle-14/2026-12-01/'), 'nemski-bralni-krog-za-odrasle-14-2026-12-01');
  });

  it('words one push per run in Slovenian, and none without changes', () => {
    const book = run.changes.find((c) => c.club.id === 'announced-later')!;
    assert.equal(changeLine(book), 'Nova knjiga: "Nekadilci brez otrok" – Nika Nikolič, Knjižnica Domžale, 9. 12.');
    const push = pushFor(run.changes)!;
    assert.equal(push.title, 'Bralni klubi: 1 nov dogodek, 2 novi knjigi');
    assert.equal(push.message.split('\n').length, 3);
    assert.match(push.message, /Nov bralni klub: Bralna skupina brand-new, Knjižnica Domžale, 15\. 12\. ob 18:00/);
    assert.equal(pushFor([]), null);
  });
});

describe('broken scans are not published', () => {
  it('keeps the file when pages failed and most meetings vanished (MKLJ error page, 1 Dec 2026: 4 of 28)', () => {
    assert.equal(scanLooksBroken(1, 1, 4, 28), 'pages failed and over half the meetings vanished');
    assert.equal(scanLooksBroken(0, 0, 0, 28), 'no page read');
    assert.equal(scanLooksBroken(30, 0, 0, 5), 'every meeting vanished');
    assert.equal(scanLooksBroken(30, 0, 26, 28), null);
    assert.equal(scanLooksBroken(30, 2, 3, 4), null);
  });
});
