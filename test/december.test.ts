import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { headerRanges, pageSeason, parseSquarePage, seasonOf } from '../src/adapters/december-squares.ts';
import { normalize } from '../src/rules.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/december/${name}`, import.meta.url), 'utf8');
const source = { id: 'december-squares', name: 'December v Ljubljani (Visit Ljubljana)', homepage: 'https://www.visitljubljana.com/' };
const window = { from: '2026-11-30', to: '2027-01-31' };
const today = '2026-11-30';
const base = 'https://www.visitljubljana.com/en/visitors/events/events-in-ljubljana/';

describe('December squares', () => {
  it('knows which season a day and a page belong to', () => {
    assert.equal(seasonOf('2026-11-30'), 2026);
    assert.equal(seasonOf('2027-01-01'), 2026);
    assert.equal(pageSeason('5 Dec – 30 Dec 2025, 19:30–22:30'), 2025);
    assert.equal(pageSeason('31. 12. 2025 – 1. 1. 2026'), 2025);
    assert.equal(pageSeason('No dates here'), null);
  });

  it('reads a different time per header range (Novi trg 2026: 14 Dec 18:00, 15–25 Dec 19:00)', () => {
    const header = '14 Dec 2026, 18:00-21:00 Novi trg, 1000 Ljubljana 15 Dec - 25 Dec 2026, 19:00-21:00 Novi trg';
    assert.deepEqual(headerRanges(header), [
      { from: '2026-12-14', to: '2026-12-14', time: '18:00' },
      { from: '2026-12-15', to: '2026-12-25', time: '19:00' },
    ]);
    assert.deepEqual(headerRanges('30 Dec - 1 Jan 2027, 21:00'), [{ from: '2026-12-30', to: '2027-01-01', time: '21:00' }]);
    const page = parseSquarePage(
      `<main><p>${header}</p><p>Programme</p><p>14 December – Hit betona</p><p>15 December – Plateau</p></main>`,
      { url: `${base}novi-trg`, square: 'Novi trg', today },
    );
    assert.deepEqual(page.events.map((e) => [e.date, e.time]), [['2026-12-14', '18:00'], ['2026-12-15', '19:00']]);
  });

  it('turns a square page into one free concert per date, linked to December v Ljubljani', () => {
    const page = parseSquarePage(fixture('pogacarjev-2026.html'), { url: `${base}concerts-at-pogacarjev-trg-square`, square: 'Pogačarjev trg', today });
    assert.equal(page.status, 'current');
    assert.equal(page.alternate, 'https://www.visitljubljana.com/sl/obiskovalci/dogodki/dogodki-v-ljubljani/koncerti-na-pogacarjevem-trgu');
    assert.deepEqual(
      page.events.map((e) => [e.date, e.time, e.title, e.venue]),
      [
        ['2026-12-05', '19:30', 'Natalija Verboten', 'Pogačarjev trg'],
        ['2026-12-06', '19:30', 'Rock Partyzani', 'Pogačarjev trg'],
        ['2026-12-07', '20:00', 'Tribute to Queen', 'Pogačarjev trg'],
        ['2026-12-08', '19:30', "Children's choir of OŠ Prule", 'Pogačarjev trg'],
      ],
    );
    const out = page.events.map((e) => normalize(e, source, window));
    const verboten = out[0]!;
    assert.ok(typeof verboten === 'object');
    assert.equal(verboten.category, 'concerts');
    assert.equal(verboten.isFree, true);
    assert.equal(verboten.specialName, 'December v Ljubljani');
    assert.equal(typeof out[3], 'string', "the children's choir is dropped");
  });

  it('splits several dates in one paragraph', () => {
    const page = parseSquarePage(fixture('kongresni-2026.html'), { url: `${base}kongresni`, square: 'Kongresni trg', today });
    assert.deepEqual(
      page.events.map((e) => [e.date, e.title]),
      [
        ['2026-12-26', 'Žan Serčič, Jelena Rozga'],
        ['2026-12-27', 'Helena Blagne, Jan Plestenjak'],
        ['2026-12-28', 'Mrfy, Joker Out'],
      ],
    );
    assert.ok(page.events.every((e) => e.time === '19:00'));
  });

  it("never imports last season's programme", () => {
    const page = parseSquarePage(fixture('novi-trg-2025.html'), { url: `${base}novi-trg`, square: 'Novi trg', today });
    assert.equal(page.season, 2025);
    assert.equal(page.status, 'waiting');
    assert.deepEqual(page.events, []);
    // The same page in the 2025 season would be read, without the pupils' concert.
    const then = parseSquarePage(fixture('novi-trg-2025.html'), { url: `${base}novi-trg`, square: 'Novi trg', today: '2025-12-01' });
    const kept = then.events.map((e) => normalize(e, source, { from: '2025-12-01', to: '2026-01-31' })).filter((e) => typeof e === 'object');
    assert.deepEqual(kept.map((e) => e.title), ['Avtomobili', 'ViaEntropia']);
  });
});
