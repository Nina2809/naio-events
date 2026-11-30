import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSpecials, inferKind, specialKey, validateCurated, type CuratedSpecial } from '../src/specials.ts';
import { ljubljanaToISO } from '../src/rules.ts';
import type { NormalizedEvent } from '../src/types.ts';

const event = (id: string, title: string, day: string, specialName?: string): NormalizedEvent => ({
  id,
  title,
  description: '',
  start: ljubljanaToISO(day, '18:00'),
  end: null,
  allDay: false,
  venue: 'Somewhere',
  address: null,
  price: 0,
  isFree: true,
  priceText: 'Free',
  category: 'concerts',
  source: 'Test',
  sourceUrl: 'https://example.org',
  url: `https://example.org/${id}`,
  registrationUrl: null,
  specialId: null, series: null,
  ...(specialName ? { specialName } : null),
});
const curated: CuratedSpecial[] = [
  { id: 'december-v-ljubljani', title: 'December v Ljubljani', kind: 'month', start: '2026-11-27', end: '2026-12-31', url: 'https://www.ljubljana.si/', priceText: 'Brezplačno', aliases: ['December v Ljubljani'] },
  { id: 'cofestival', title: 'CoFestival', kind: 'festival', start: null, end: null, url: 'https://cofestival.si/', aliases: ['CoFestival'] },
  { id: 'junij', title: 'Junij v Ljubljani', kind: 'month', start: null, end: null, url: 'https://www.ljubljana.si/' },
];

describe('specials', () => {
  it('ignores ordinals and years when matching names', () => {
    assert.equal(specialKey('23. Animateka'), 'animateka');
    assert.equal(specialKey('CoFestival 2026'), 'cofestival');
    assert.equal(specialKey('34th Young Virtuosi'), 'young virtuosi');
  });

  it('merges curated and found specials, links events, and keeps the window', () => {
    const events = [
      event('a', 'Božični koncert na Kongresnem trgu', '2026-12-05', 'December v Ljubljani'),
      event('b', 'CoFestival 2026 I Moritz Ostruschnjak: Non + Ultras', '2026-11-29'),
      event('c', 'Winter Festival Gala', '2026-12-06', 'Ljubljana Winter Festival'),
      event('d', 'Unrelated', '2026-12-06'),
    ];
    const found = [
      { source: 'Kino Šiška', special: { title: 'CoFestival 2026', start: '2026-11-27', end: '2026-12-04', url: 'https://www.kinosiska.si/x' } },
      { source: 'Festival Ljubljana', special: { title: 'Ljubljana Winter Festival', start: '2026-11-23', end: '2026-12-23', url: 'https://www.ljubljanafestival.si/x' } },
      // A blocked series in rules.json is not published as a special.
      { source: 'Festival Ljubljana', special: { title: 'Ljubljana Festival Christmas Concerts', start: '2026-11-23', end: '2026-12-17', url: 'https://www.ljubljanafestival.si/y' } },
      { source: 'Kinoteka', special: { title: 'Old cycle', start: '2026-10-01', end: '2026-10-20', url: 'https://kinoteka.si/x' } },
    ];
    const { specials, skipped } = buildSpecials(curated, found, events, '2026-11-29');
    const byId = new Map(specials.map((s) => [s.id, s]));
    // Curated text wins, dates come from the source when the curated entry has none.
    const co = byId.get('cofestival')!;
    assert.equal(co.title, 'CoFestival');
    assert.equal(co.start, '2026-11-27');
    assert.deepEqual(co.linkedEventIds, ['b']);
    const dec = byId.get('december-v-ljubljani')!;
    assert.deepEqual(dec.linkedEventIds, ['a']);
    assert.equal(dec.isFree, true);
    const xmas = specials.find((s) => s.title === 'Ljubljana Winter Festival')!;
    assert.ok(!specials.some((s) => /Christmas Concerts/.test(s.title)));
    assert.equal(xmas.kind, 'festival');
    assert.deepEqual(xmas.linkedEventIds, ['c']);
    assert.equal(events[0]!.specialId, 'december-v-ljubljani');
    assert.equal(events[3]!.specialId, null);
    assert.ok(events.every((e) => !('specialName' in e)));
    assert.deepEqual(skipped, { undated: 1, past: 1, blocked: 1 });
  });

  it('infers the kind from the name and length', () => {
    assert.equal(inferKind('10th Winter Festival', '2027-01-10', '2027-01-20'), 'festival');
    assert.equal(inferKind('Kino-uho', '2026-12-10', '2026-12-30'), 'month');
    assert.equal(inferKind('Božični ARTish', '2026-12-10', '2026-12-12'), 'week');
    assert.equal(inferKind('Young Virtuosi', '2026-10-01', '2027-05-30'), 'season');
  });

  it('accepts the shipped specials.curated.json and rejects broken entries', () => {
    const file = JSON.parse(readFileSync(new URL('../specials.curated.json', import.meta.url), 'utf8'));
    assert.ok(validateCurated(file).length >= 18);
    assert.throws(() => validateCurated([{ id: 'x', title: 'X', kind: 'festival', start: '2026-12-01', end: null, url: 'https://a.si' }]), /both start and end/);
    assert.throws(() => validateCurated([{ id: 'Bad id', title: 'X', kind: 'festival', start: null, end: null, url: 'https://a.si' }]), /kebab-case/);
  });
});
