import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  curatedConcerts,
  mergeConcerts,
  MOL_ARTICLE,
  parseItem,
  parseMolArticle,
  PLACEHOLDER_TITLE,
  squareFromText,
  fromSnapshot,
  toSnapshot,
  type SquareTimes,
} from '../src/adapters/mol-december.ts';
import { normalize } from '../src/rules.ts';
import { validateCurated } from '../src/specials.ts';
import type { NormalizedEvent } from '../src/types.ts';

const article = readFileSync(new URL('./fixtures/december/mol-2026.html', import.meta.url), 'utf8');
const source = { id: 'mol-december', name: 'December v Ljubljani (MOL)', homepage: MOL_ARTICLE };
const window = { from: '2026-12-01', to: '2027-02-01' };
const today = '2026-12-01';
const noVisitLjubljana: SquareTimes = { byDate: new Map(), bySquare: new Map(), events: [], currentSquares: new Set() };

/** UPDATES-3 §1.3: the 21 concerts, as [date, time, square, performers]. */
const EXPECTED: [string, string | null, string, string][] = [
  ['2026-12-15', null, 'Novi trg', 'Plateau'],
  ['2026-12-16', null, 'Novi trg', 'Jana Šušteršič z bendom'],
  ['2026-12-17', null, 'Novi trg', 'HELP! – A Beatles Tribute'],
  ['2026-12-18', null, 'Novi trg', 'Saraphines'],
  ['2026-12-19', null, 'Novi trg', 'Big Band Domžale z gostjo Patricijo Škof'],
  ['2026-12-20', null, 'Novi trg', 'Masharik'],
  ['2026-12-21', null, 'Novi trg', 'Veronika Strnad z bendom'],
  ['2026-12-22', null, 'Novi trg', 'Katalena'],
  ['2026-12-23', null, 'Novi trg', 'Žan Videc'],
  ['2026-12-25', null, 'Novi trg', 'Pepel in Kri'],
  ['2026-12-24', null, 'Mestni trg', 'Tradicionalni božični koncert z Evo Černe Avbelj'],
  ['2026-12-31', '21:00', 'Mestni trg', 'Eva Boto & Band, gost: Rok Piletič'],
  ['2026-12-26', null, 'Kongresni trg', 'Luka Basi, Tony Cetinski'],
  ['2026-12-27', null, 'Kongresni trg', 'MI2, Big Foot Mama'],
  ['2026-12-28', null, 'Kongresni trg', 'Flirrt, Fehtarji'],
  ['2026-12-29', null, 'Kongresni trg', 'Tabu, Ivan Zak'],
  ['2026-12-30', null, 'Kongresni trg', 'Bruno Rački, Petar Grašo'],
  ['2026-12-31', '21:00', 'Kongresni trg', 'Lea Sirk, Samuel Lucas'],
  ['2027-01-01', null, 'Kongresni trg', 'Queen Sensation'],
  ['2026-12-30', null, 'Trg francoske revolucije', 'Majmunska Posla, Delta Riff, DEMM, Alo!Stari'],
  ['2026-12-31', '21:00', 'Trg francoske revolucije', 'Noctiferia, Koala Voice, Klemen Klemen'],
];
const sorted = <T extends unknown[]>(rows: T[]) => [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

function pipeline(concerts = parseMolArticle(article, { today }), vl = noVisitLjubljana) {
  const merged = mergeConcerts(concerts.concerts, concerts.periods, vl, MOL_ARTICLE);
  const outcomes = merged.events.map((e) => ({ raw: e, out: normalize(e, source, window) }));
  const kept = outcomes.filter((o): o is { raw: typeof o.raw; out: NormalizedEvent } => typeof o.out === 'object');
  const dropped = outcomes.filter((o) => typeof o.out === 'string');
  return { merged, kept, dropped };
}

describe('mol-december (UPDATES-3 §1.2)', () => {
  it('reads square names in their Slovenian case forms', () => {
    assert.equal(squareFromText('Na Kongresnem trgu,'), 'Kongresni trg');
    assert.equal(squareFromText('Glasbeni program na Novem trgu'), 'Novi trg');
    assert.equal(squareFromText('Na Mestnem trgu'), 'Mestni trg');
    assert.equal(squareFromText('Trgu francoske revolucije.'), 'Trg francoske revolucije');
    assert.equal(squareFromText('Pogačarjevem trgu'), 'Pogačarjev trg');
    assert.equal(squareFromText('med 14. in 25. novembrom'), null);
  });

  it('parses single days, several days and the next year', () => {
    assert.deepEqual(parseItem('14. 12. Plateau'), { days: [14], month: 12, performers: 'Plateau' });
    assert.deepEqual(parseItem('14., 15. in 16. 12. nastopi pevskih zborov'), { days: [14, 15, 16], month: 12, performers: 'Nastopi pevskih zborov' });
    assert.deepEqual(parseItem('14.–16. 12. Something'), { days: [14, 15, 16], month: 12, performers: 'Something' });
    assert.deepEqual(parseItem('1. 1. Queen Sensation'), { days: [1], month: 1, performers: 'Queen Sensation' });
    assert.equal(parseItem('Brez datuma'), null);
  });

  it('returns exactly the 21 concerts of the fixture, and none of the school items', () => {
    const parsed = parseMolArticle(article, { today });
    assert.equal(parsed.season, 2026);
    assert.equal(parsed.status, 'current');
    const { kept, dropped } = pipeline(parsed);
    assert.deepEqual(
      sorted(kept.map(({ raw }) => [raw.date, raw.time, raw.venue, raw.title])),
      sorted(EXPECTED),
    );
    // Excluded by rules.json: 14. 12. Novi trg (pupils, Hit betona) and 14.–16. 12. Mestni trg (school choirs).
    assert.deepEqual(
      sorted(dropped.map(({ raw, out }) => [raw.date, raw.venue, String(out).split(':')[0] + ':' + String(out).split(':')[1]])),
      sorted([
        ['2026-12-14', 'Novi trg', 'rule:school'],
        ['2026-12-14', 'Mestni trg', 'rule:school'],
        ['2026-12-15', 'Mestni trg', 'rule:school'],
        ['2026-12-16', 'Mestni trg', 'rule:school'],
      ]),
    );
    for (const { out } of kept) assert.doesNotMatch(out.title, /osnovn|zbor/i);
  });

  it('makes free concerts linked to December v Ljubljani, with the time TBA unless it is New Year’s Eve', () => {
    const { kept } = pipeline();
    for (const { out } of kept) {
      assert.equal(out.category, 'concerts');
      assert.equal(out.isFree, true);
      assert.equal(out.priceText, 'Free');
      assert.equal(out.specialName, 'December v Ljubljani');
      assert.equal(out.address, `${out.venue}, Ljubljana`);
      assert.ok(out.url.startsWith(`${MOL_ARTICLE}#`));
    }
    const plateau = kept.find(({ out }) => out.title === 'Plateau')!.out;
    assert.equal(plateau.allDay, true);
    assert.equal(plateau.timeKnown, false);
    const eve = kept.find(({ out }) => out.title === 'Lea Sirk, Samuel Lucas')!.out;
    assert.equal(eve.allDay, false);
    assert.equal(eve.timeKnown, undefined);
    assert.equal(eve.start, '2026-12-31T20:00:00.000Z');
    // One URL per date and square, so the quality gate's "same page on many dates" check passes.
    assert.equal(new Set(kept.map(({ out }) => out.url)).size, kept.length);
  });

  it('adds one Pogačarjev trg placeholder while Visit Ljubljana is not current, and drops it once it is', () => {
    const { merged } = pipeline();
    assert.deepEqual(
      merged.specials.map((s) => [s.title, s.start, s.end, s.venues, s.parent]),
      [[PLACEHOLDER_TITLE, '2026-11-27', '2026-12-31', ['Pogačarjev trg'], 'december-v-ljubljani']],
    );
    assert.ok(!merged.events.some((e) => e.venue === 'Pogačarjev trg'), 'no daily events for Pogačarjev trg');
    // Visit Ljubljana's Pogačarjev page is now for this season: its lines become events, no placeholder.
    const day = { title: 'Natalija Verboten', date: '2026-12-05', time: '19:30', venue: 'Pogačarjev trg', url: 'https://www.visitljubljana.com/x#p', category: 'concerts' as const, priceText: 'Free', special: 'December v Ljubljani' };
    const vl: SquareTimes = {
      byDate: new Map([['2026-12-05|Pogačarjev trg', '19:30'], ['2026-12-26|Kongresni trg', '19:00']]),
      bySquare: new Map([['Pogačarjev trg', '19:30'], ['Kongresni trg', '19:00']]),
      events: [day, { ...day, title: 'Luka Basi', date: '2026-12-26', venue: 'Kongresni trg', time: '19:00' }],
      currentSquares: new Set(['Pogačarjev trg', 'Kongresni trg']),
    };
    const updated = pipeline(undefined, vl);
    assert.deepEqual(updated.merged.specials, []);
    assert.ok(updated.kept.some(({ out }) => out.title === 'Natalija Verboten'));
    // The article wins on date + square; the current page only gives the time.
    const basi = updated.kept.filter(({ raw }) => raw.date === '2026-12-26' && raw.venue === 'Kongresni trg');
    assert.deepEqual(basi.map(({ raw }) => [raw.title, raw.time]), [['Luka Basi, Tony Cetinski', '19:00']]);
    // Other days on that square take the page's usual time; New Year's Eve stays 21:00.
    assert.equal(updated.kept.find(({ raw }) => raw.title === 'MI2, Big Foot Mama')!.raw.time, '19:00');
    assert.equal(updated.kept.find(({ raw }) => raw.title === 'Lea Sirk, Samuel Lucas')!.raw.time, '21:00');
  });

  it('does not import last season’s article', () => {
    const old = article.replace('datetime="2026-11-24', 'datetime="2025-11-24');
    const parsed = parseMolArticle(old, { today });
    assert.equal(parsed.status, 'waiting');
    assert.deepEqual(parsed.concerts, []);
  });

  it('has the same 21 concerts in the curated fallback (specials.curated.json → december2026Concerts)', () => {
    const curated = curatedConcerts()!;
    assert.ok(curated);
    assert.deepEqual(sorted(curated.concerts.map((c) => [c.date, c.time ?? null, c.square, c.performers])), sorted(EXPECTED));
    validateCurated(JSON.parse(readFileSync(new URL('../specials.curated.json', import.meta.url), 'utf8')));
    const fallback = pipeline({
      season: 2026,
      status: 'current',
      concerts: curated.concerts.map((c) => ({ ...c, time: c.time ?? null })),
      periods: (curated.periods ?? []).map((p) => ({ ...p, text: p.text ?? '' })),
    });
    assert.equal(fallback.kept.length, 21);
    assert.equal(fallback.merged.specials.length, 1);
  });

  it('keeps Visit Ljubljana times in a snapshot for runs where the site refuses (GitHub Actions)', () => {
    const vl: SquareTimes = {
      byDate: new Map([['2026-12-26|Kongresni trg', '19:00']]),
      bySquare: new Map([['Kongresni trg', '19:00']]),
      events: [],
      currentSquares: new Set(['Kongresni trg']),
    };
    const back = fromSnapshot(JSON.parse(JSON.stringify(toSnapshot(vl, 2026, '2026-12-01T06:00:00Z'))));
    assert.deepEqual(back, vl);
  });
});
