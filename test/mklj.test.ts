import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isEventLink, parseMkljDay, parseMkljDetail, withDetail } from '../src/adapters/mklj.ts';
import { normalize } from '../src/rules.ts';
import { decideByTags } from '../src/relevance.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/mklj/${name}`, import.meta.url), 'utf8');
const source = { id: 'mklj', name: 'Mestna knjižnica Ljubljana', homepage: 'https://www.mklj.si/dogodki/' };
const window = { from: '2026-12-01', to: '2027-01-31' };

describe('MKLJ event links (the cause of the missing events)', () => {
  it('accepts event pages at /dogodek/<slug>/', () => {
    assert.equal(isEventLink('https://www.mklj.si/dogodek/izgorelost-na-polno-do-praznega-matej-lukman/'), true);
    assert.equal(isEventLink('/dogodek/domacica-nekadilci-brez-otrok/'), true);
  });
  it('rejects the list, day pages and filters', () => {
    assert.equal(isEventLink('/dogodki/'), false);
    assert.equal(isEventLink('/dogodki/2026-12-17/'), false);
    assert.equal(isEventLink('/dogodki/seznam/stran/2/'), false);
    assert.equal(isEventLink('?vrsta=delavnica'), false);
  });
});

describe('MKLJ day page', () => {
  const { events, stats } = parseMkljDay(fixture('day-2026-12-17.html'), '2026-12-17');
  const byTitle = (title: string) => events.find((e) => e.title.startsWith(title))!;
  const outcome = (title: string) => {
    const card = byTitle(title);
    assert.ok(card, `card ${title} should be parsed`);
    return normalize(card, source, window);
  };
  const kept = (title: string) => {
    const r = outcome(title);
    assert.ok(r && typeof r === 'object', `${title} should be kept, got ${String(r)}`);
    return r;
  };

  it('reads every event link, and both tag shapes (tag elements and "Vrsta:" labels)', () => {
    assert.equal(stats.links, 11);
    assert.equal(stats.cards, 10, 'one card has no tags and needs its detail page');
    const walk = byTitle('Plečnikova');
    assert.equal(walk.typeTag, 'Sprehod z ogledom');
    assert.deepEqual(walk.audienceTags, ['Odrasli', 'Starejši']);
    assert.equal(byTitle('Večer brez oznak').incomplete, true);
  });

  it('keeps the Izgorelost workshop (regression: https://www.mklj.si/dogodek/izgorelost-na-polno-do-praznega-matej-lukman/)', () => {
    const card = byTitle('Izgorelost');
    assert.equal(card.url, 'https://www.mklj.si/dogodek/izgorelost-na-polno-do-praznega-matej-lukman/');
    assert.equal(card.time, '18:00');
    assert.equal(card.endTime, '19:30');
    assert.equal(card.typeTag, 'Delavnica');
    assert.deepEqual(card.audienceTags, ['Odrasli']);
    const event = kept('Izgorelost');
    // A health workshop matches no creative or cooking word: Talks & learning, not dropped.
    assert.equal(event.category, 'reading');
    assert.equal(event.isFree, true);
    assert.match(event.venue, /Otona Župančiča/);
  });

  it('maps types to categories without keywords', () => {
    assert.equal(kept('Domačica').category, 'bookclubs');
    assert.equal(kept('Voščilnice').category, 'creative');
    assert.equal(kept('Fermentirana').category, 'culinary');
    assert.equal(kept('Plečnikova').category, 'reading');
    assert.equal(kept('Slovene Conversation Club').category, 'reading', 'Tujci only is kept');
  });

  it('drops story hours, library tours, and children/teen/senior-only events', () => {
    assert.equal(outcome('Zimska ura pravljic'), 'type');
    assert.equal(outcome('Spoznajmo knjižnico'), 'type');
    assert.equal(outcome('Telovadba za možgane'), 'audience');
    assert.equal(outcome('Stripovska delavnica'), 'audience', '"Mladi (12-16)" is not plain "Mladi"');
  });

  it('completes a card from its detail page', () => {
    const detail = parseMkljDetail(fixture('izgorelost-na-polno-do-praznega-matej-lukman.html'));
    assert.equal(detail.typeTag, 'Delavnica');
    assert.deepEqual(detail.audienceTags, ['Odrasli']);
    assert.equal(detail.series, 'Borza zdravja');
    const card = withDetail({ ...byTitle('Večer brez oznak'), audienceTags: [] }, detail);
    assert.equal(card.incomplete, false);
  });

  it('reads book-club details: room, facilitator, registration and the description', () => {
    const detail = parseMkljDetail(fixture('domacica-nekadilci-brez-otrok.html'));
    assert.equal(detail.typeTag, 'Bralna skupina');
    assert.equal(detail.venue, 'Knjižnica Šiška');
    assert.equal(detail.room, 'Čitalnica');
    assert.equal(detail.facilitator, 'Maja Novak');
    assert.equal(detail.registration, 'https://www.mklj.si/prijave/domacica/');
    assert.match(detail.description, /romanu Nekadilci brez otrok/);
    assert.equal(detail.priceText, null);
  });
});

describe('decideByTags', () => {
  it('follows rules.json', () => {
    assert.deepEqual(decideByTags('Predavanje', ['Odrasli', 'Starejši'], 'X'), { keep: true, category: 'reading' });
    assert.deepEqual(decideByTags('Pogovor o knjigi', ['Mladi'], 'X'), { keep: true, category: 'bookclubs' });
    assert.deepEqual(decideByTags('Delavnica', ['Odrasli'], 'Peka piškotov'), { keep: true, category: 'culinary' });
    assert.deepEqual(decideByTags('Igralna ura s knjigo', ['Odrasli'], 'X'), { keep: false, reason: 'type', rule: 'type:Igralna ura s knjigo' });
    assert.equal(decideByTags('Delavnica', ['Otroci', 'Družine'], 'X').keep, false);
    assert.equal(decideByTags('Predavanje', ['Tujci', 'Otroci'], 'X').keep, false);
    assert.equal(decideByTags('Neznana vrsta', ['Odrasli'], 'X').keep, true, 'an unknown type still keeps an adult event');
  });
});

describe('MKLJ detail page with a filter list', () => {
  it('ignores a list of all audiences (a filter widget) and keeps the labelled one', () => {
    const page = `<main><article><h1>Domačica. Nekadilci brez otrok</h1>
      <p>Vrsta: Bralna skupina</p><p>Ciljna skupina: Odrasli</p>
      <ul class="filters">${['Družine', 'Mladi', 'Mladi (12-16)', 'Odrasli', 'Otroci', 'Osnovnošolski otroci (6-15)', 'Predšolski otroci (2-6)', 'Starejši', 'Tujci']
        .map((a) => `<li><a href="?cs=${a}">${a}</a></li>`)
        .join('')}</ul></article></main>`;
    assert.deepEqual(parseMkljDetail(page).audienceTags, ['Odrasli']);
  });
});
