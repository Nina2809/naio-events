import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DAY_TEMPLATES, scanMklj } from '../src/adapters/mklj.ts';
import { qualityGate } from '../src/gate.ts';
import type { Http, NormalizedEvent } from '../src/types.ts';

const card = (slug: string, title: string, when: string) => `
  <article class="event"><h3><a href="/dogodek/${slug}/">${title}</a></h3>
  <div class="meta"><span class="time">${when}</span> <span class="location">Knjižnica Šiška</span></div>
  <div class="tags"><span>Predavanje</span> <span>Odrasli</span></div></article>`;
const page = (cards: string) => `<html><body><main><div class="events">${cards}</div></main></body></html>`;
const fakeHttp = (route: (url: string) => string | null): Http & { urls: string[] } => {
  const urls: string[] = [];
  return {
    urls,
    async text(url) {
      urls.push(url);
      const body = route(url);
      if (body === null) throw new Error(`HTTP 404 for ${url}`);
      return body;
    },
    async json() {
      throw new Error('no json');
    },
  };
};

describe('MKLJ scan when the day URL ignores the date (as on 30 Nov 2026)', () => {
  // Every /dogodki/<date>/ answers with the same list; cards carry no date, the detail pages do.
  const same = page(card('predavanje-a', 'Predavanje A', '18.00') + card('predavanje-b', 'Predavanje B', '19.00'));
  const http = fakeHttp((url) => {
    if (url.includes('/dogodek/predavanje-a/')) return '<main><p>Datum: 1. 12. 2026</p><p>Vrsta: Predavanje</p></main>';
    if (url.includes('/dogodek/predavanje-b/')) return '<main><p>Datum: 3. 12. 2026</p><p>Vrsta: Predavanje</p></main>';
    if (url.includes('/dogodki/seznam/stran/')) return page('');
    if (url.includes('/dogodki/')) return same;
    return null;
  });

  it('does not repeat events: it switches to per-card dates from the detail pages', async () => {
    const scan = await scanMklj(http, { from: '2026-11-30', eventsTo: '2027-01-31' });
    assert.equal(scan.mode, 'list');
    assert.equal(scan.dayTemplate, null);
    assert.deepEqual(scan.events.map((e) => [e.title, e.date]), [['Predavanje A', '2026-12-01'], ['Predavanje B', '2026-12-03']]);
    // Each detail page once; day pages only for the check.
    assert.equal(http.urls.filter((u) => u.includes('/dogodek/')).length, 2);
    // Today's page plus one try per day-URL format; no scan of 120 identical day pages.
    const dayUrls = http.urls.filter((u) => u.includes('/dogodki/') && !u.includes('/seznam/'));
    assert.ok(dayUrls.length <= 1 + DAY_TEMPLATES.length, dayUrls.join('\n'));
  });
});

describe('MKLJ scan when a day URL filters by date', () => {
  const http = fakeHttp((url) => {
    const day = /datum=(\d{4}-\d{2}-\d{2})/.exec(url)?.[1];
    if (day) return day <= '2026-12-04' ? page(card(`p-${day}`, `Predavanje ${day}`, '18.00')) : page('');
    if (url.endsWith('/dogodki/2026-11-30/')) return page(card('p-2026-11-30', 'Predavanje 2026-11-30', '18.00'));
    if (url.includes('/dogodki/')) return page(card('p-2026-11-30', 'Predavanje 2026-11-30', '18.00'));
    return '<main></main>';
  });

  it('finds the working format and dates each card by its day page', async () => {
    const scan = await scanMklj(http, { from: '2026-11-30', eventsTo: '2026-12-10' });
    assert.equal(scan.mode, 'day-pages');
    assert.equal(scan.dayTemplate, 'https://www.mklj.si/dogodki/?datum={date}');
    assert.deepEqual(scan.events.map((e) => e.date), ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
    assert.deepEqual(scan.datedBy, { card: 0, api: 0, detail: 0, page: 5 });
  });
});

describe('quality gate', () => {
  it('fails when one event page appears on many dates', () => {
    const events = Array.from({ length: 12 }, (_, i) => ({
      id: String(i), title: 'Čarobni svet Kamišibaja', description: '', start: `2026-12-${String(i + 1).padStart(2, '0')}T08:00:00.000Z`,
      end: null, allDay: false, venue: 'MKLJ · Knjižnica Fužine', address: null, price: 0, isFree: true, priceText: 'Free',
      category: 'reading', source: 'Mestna knjižnica Ljubljana', sourceUrl: '', url: 'https://www.mklj.si/dogodek/carobni-svet-kamisibaja-2/',
      registrationUrl: null, specialId: null, series: null,
    })) as NormalizedEvent[];
    const gate = qualityGate(events, [], '2026-11-30');
    assert.ok(gate.failures.some((f) => f.startsWith('same event page on 12 dates')), gate.failures.join('\n'));
  });
});

describe('MKLJ dates from the page itself', () => {
  it('reads occurrence URLs and JSON-LD start dates, ignoring the page URL date', async () => {
    const { parseMkljDay } = await import('../src/adapters/mklj.ts');
    const html = `<html><head><script type="application/ld+json">[{"@context":"http://schema.org","@type":"Event",
      "name":"Izgorelost","url":"https://www.mklj.si/dogodek/izgorelost-na-polno-do-praznega-matej-lukman/",
      "startDate":"2026-12-17T18:00:00+01:00"}]</script></head><body><main>
      ${card('izgorelost-na-polno-do-praznega-matej-lukman', 'Izgorelost: na polno do praznega', '18.00 - 19.30')}
      <article class="event"><h3><a href="/dogodek/slovenske-pogovorne-ure/2026-12-21/">Slovenske pogovorne ure</a></h3>
      <span>9.00</span><div class="tags"><span>Delavnica</span> <span>Odrasli, Tujci</span></div></article>
      </main></body></html>`;
    const { events } = parseMkljDay(html, '2026-11-30');
    assert.deepEqual(events.map((e) => [e.title, e.date, e.time, e.dateFromCard]), [
      ['Izgorelost: na polno do praznega', '2026-12-17', '18:00', true],
      ['Slovenske pogovorne ure', '2026-12-21', '09:00', true],
    ]);
  });
});
