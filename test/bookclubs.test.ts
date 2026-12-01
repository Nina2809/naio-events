import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMkljDay, parseMkljDetail, withDetail } from '../src/adapters/mklj.ts';
import { bookFromDescription, bookKeyOf, buildBookClubs, mergeBookClubs, parseBook } from '../src/bookclubs.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/mklj/${name}`, import.meta.url), 'utf8');

describe('book and group from the title', () => {
  it('reads the title patterns of UPDATES-2 §2.1', () => {
    assert.deepEqual(parseBook('Res(no) bereš? – Nika Nikolič: Nekadilci brez otrok'), {
      groupName: 'Res(no) bereš?', bookTitle: 'Nekadilci brez otrok', bookAuthor: 'Nika Nikolič', bookConfidence: 'title',
    });
    assert.deepEqual(parseBook('Angleški bralno-debatni krožek: The Remains of the Day'), {
      groupName: 'Angleški bralno-debatni krožek', bookTitle: 'The Remains of the Day', bookAuthor: null, bookConfidence: 'title',
    });
    assert.equal(parseBook('Domačica. Nekadilci brez otrok').groupName, 'Domačica');
    assert.equal(parseBook('Nekadilci brez otrok. Bralna skupina Zalog').groupName, 'Bralna skupina Zalog');
    assert.equal(parseBook('Nekadilci brez otrok. Bralna skupina Zalog').bookTitle, 'Nekadilci brez otrok');
  });
  it('falls back to the description, else "unknown"', () => {
    assert.deepEqual(bookFromDescription('Tokrat se bomo pogovarjali o romanu Nekadilci brez otrok avtorice Nike Nikolič.'), {
      title: 'Nekadilci brez otrok', author: 'Nika Nikolič',
    });
    assert.deepEqual(bookFromDescription('This month we discuss Klara and the Sun by Kazuo Ishiguro.'), { title: 'Klara and the Sun', author: 'Kazuo Ishiguro' });
    assert.deepEqual(parseBook('Bralna skupina Zalog', 'Pogovarjali se bomo o romanu »Čudovita leta« avtorja Draga Jančarja.'), {
      groupName: 'Bralna skupina Zalog', bookTitle: 'Čudovita leta', bookAuthor: null, bookConfidence: 'description',
    });
    assert.equal(parseBook('Bralna skupina Zalog', 'Srečanje bralne skupine.').bookConfidence, 'unknown');
  });
});

describe('Domačica meeting (fixture domacica-nekadilci-brez-otrok)', () => {
  const day = parseMkljDay(fixture('day-2026-12-17.html'), '2026-12-17');
  const card = day.events.find((e) => e.title.startsWith('Domačica'))!;
  const detail = parseMkljDetail(fixture('domacica-nekadilci-brez-otrok.html'));
  const items = [{ card: withDetail(card, detail), detail }];
  const [meeting] = mergeBookClubs(buildBookClubs(items, [], '2026-11-30T10:00:00.000Z', '2026-11-30'), [], new Date('2026-11-30T10:00:00.000Z')).bookClubs;

  it('has the book, author, library, room, facilitator and registration (regression, UPDATES-5 §1.6 test 7)', () => {
    assert.ok(meeting);
    assert.equal(meeting.id, 'domacica-nekadilci-brez-otrok');
    assert.equal(meeting.groupName, 'Domačica');
    assert.equal(meeting.bookTitle, 'Nekadilci brez otrok');
    assert.equal(meeting.bookAuthor, 'Nika Nikolič');
    assert.equal(meeting.bookKey, 'nekadilci brez otrok|nika nikolic');
    assert.equal(meeting.bookKey, bookKeyOf('Nekadilci brez otrok', 'Nika Nikolič'));
    assert.equal(meeting.bookConfidence, 'title');
    assert.equal(meeting.library, 'Knjižnica Šiška');
    assert.equal(meeting.room, 'Čitalnica');
    assert.equal(meeting.venue, 'Knjižnica Šiška · Čitalnica');
    assert.equal(meeting.facilitator, 'Maja Novak');
    assert.equal(meeting.registration, 'https://www.mklj.si/prijave/domacica/');
    assert.equal(meeting.date, '2026-12-17');
    assert.equal(meeting.time, '18:00');
    assert.equal(meeting.startTime, '18:00');
    assert.equal(meeting.url, 'https://www.mklj.si/dogodek/domacica-nekadilci-brez-otrok/');
    assert.equal(meeting.firstSeenAt, '2026-11-30T10:00:00.000Z');
    assert.equal(meeting.bookAnnouncedAt, '2026-11-30T10:00:00.000Z');
  });

  it('keeps firstSeenAt and bookAnnouncedAt across runs, with no change to announce', () => {
    const later = mergeBookClubs(buildBookClubs(items, [meeting!], '2026-11-30T11:00:00.000Z', '2026-11-30'), [meeting!], new Date('2026-11-30T11:00:00.000Z'));
    assert.equal(later.bookClubs[0]!.firstSeenAt, '2026-11-30T10:00:00.000Z');
    assert.equal(later.bookClubs[0]!.bookAnnouncedAt, '2026-11-30T10:00:00.000Z');
    assert.deepEqual(later.changes, []);
  });

  it('drops past meetings', () => {
    assert.deepEqual(buildBookClubs(items, [], '2026-12-20T10:00:00.000Z', '2026-12-20'), []);
  });
});
