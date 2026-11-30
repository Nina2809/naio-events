import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalize } from '../src/rules.ts';
import { blockedBy, rules, specialBlockedBy, startsWord, validateRules } from '../src/relevance.ts';
import type { RawEvent } from '../src/types.ts';

/**
 * UPDATES-2 §0 / §3.1 / §5.3: the events an adult aged 25–30 should and should not see. Each raw
 * event is what the source's adapter hands to normalize() (shapes taken from the published feed).
 */
const window = { from: '2026-11-29', to: '2027-01-31' };
const src = {
  festival: { id: 'festival-ljubljana', name: 'Festival Ljubljana', homepage: 'https://www.ljubljanafestival.si/en/events-calendar/' },
  cd: { id: 'cankarjev-dom', name: 'Cankarjev dom', homepage: 'https://www.cd-cc.si/koledar' },
  siska: { id: 'kino-siska', name: 'Kino Šiška', homepage: 'https://www.kinosiska.si/dogodek' },
  mklj: { id: 'mklj', name: 'Mestna knjižnica Ljubljana', homepage: 'https://www.mklj.si/dogodki/' },
  squares: { id: 'december-squares', name: 'December v Ljubljani (Visit Ljubljana)', homepage: 'https://www.visitljubljana.com/' },
};
const raw = (over: Partial<RawEvent>): RawEvent => ({ title: 'X', date: '2026-12-05', time: '19:30', url: 'https://example.si/e', ...over });

describe('must exclude', () => {
  const excluded = (r: RawEvent, source: (typeof src)[keyof typeof src]) => {
    const out = normalize(r, source, window);
    assert.equal(typeof out, 'string', `${r.title} should be excluded`);
    return out as string;
  };
  it('Festival Ljubljana music-school Christmas concerts', () => {
    const out = excluded(
      raw({ title: '6th Christmas Concert: Ljubljana Moste-Polje Music School', category: 'concerts', label: 'Music', venue: "Knights' Hall, Križanke", special: 'Ljubljana Festival Christmas Concerts' }),
      src.festival,
    );
    assert.equal(out, 'rule:series:festival-ljubljana-christmas-concerts');
  });
  it('a Mladi virtuozi concert (by its series, although the title says nothing)', () => {
    assert.equal(
      excluded(raw({ title: 'Guitar Duo Vitja and Maks and Zala Zarja Mesec', category: 'concerts', special: '34th Young Virtuosi' }), src.festival),
      'rule:series:mladi-virtuozi',
    );
  });
  it('classical concerts at Cankarjev dom', () => {
    for (const title of [
      'Kromatika 3: Operna noč',
      'Novoletni koncert Orkestra Slovenske filharmonije',
      'Laeticia Hormuth, sopran & Eva Kokot, sopran',
      'Brina Podgajski Kampuš, viola & Trobilni kvintet FiveBrass',
      'Michael Spyres, baritenor & Mathieu Pordoy, klavir',
    ])
      assert.match(excluded(raw({ title, category: 'concerts', venue: 'Cankarjev dom · Gallusova dvorana' }), src.cd), /^rule:/, title);
  });
  it('a MKLJ story hour and a senior-only event', () => {
    assert.equal(excluded(raw({ title: 'Zimska ura pravljic', typeTag: 'Ura pravljic', audienceTags: ['Predšolski otroci (2-6)'] }), src.mklj), 'type');
    assert.equal(excluded(raw({ title: 'Telovadba za možgane', typeTag: 'Delavnica', audienceTags: ['Starejši'] }), src.mklj), 'audience');
  });
  it("a children's choir on a December square", () => {
    assert.equal(
      excluded(raw({ title: 'Otroški pevski zbor OŠ Prule', category: 'concerts', venue: 'Novi trg', special: 'December v Ljubljani' }), src.squares),
      'audience',
    );
  });
  it('(Ne)Klasično is excluded by default', () => {
    assert.match(excluded(raw({ title: '(Ne)Klasično: Večer s Simfoniki', category: 'concerts', venue: 'Kino Šiška' }), src.siska), /^rule:/);
  });
});

describe('must include', () => {
  const kept = (r: RawEvent, source: (typeof src)[keyof typeof src]) => {
    const out = normalize(r, source, window);
    assert.equal(typeof out, 'object', `${r.title} should be kept, got ${String(out)}`);
    return out as Exclude<typeof out, string>;
  };
  it('the Izgorelost workshop (MKLJ, Delavnica, Odrasli)', () => {
    const e = kept(
      raw({
        title: 'Izgorelost: na polno do praznega (Matej Lukman)',
        date: '2026-12-17',
        time: '18:00',
        typeTag: 'Delavnica',
        audienceTags: ['Odrasli'],
        series: 'Borza zdravja',
        priceText: 'Free (library)',
        url: 'https://www.mklj.si/dogodek/izgorelost-na-polno-do-praznega-matej-lukman/',
      }),
      src.mklj,
    );
    assert.equal(e.category, 'reading');
    assert.equal(e.series, 'Borza zdravja');
  });
  it('the Domačica book club', () => {
    const e = kept(raw({ title: 'Domačica. Nekadilci brez otrok', typeTag: 'Bralna skupina', audienceTags: ['Odrasli'], url: 'https://www.mklj.si/dogodek/domacica-nekadilci-brez-otrok/' }), src.mklj);
    assert.equal(e.category, 'bookclubs');
  });
  it('Kino Šiška non-classical concerts, even when the band bio mentions a violin', () => {
    kept(raw({ title: 'KINO ŠIŠKA X MLADINA: BOB VYLAN', category: 'concerts', label: 'Glasba · koncert', venue: 'Kino Šiška', description: 'Punk duo with a violin intro.' }), src.siska);
    kept(raw({ title: 'SBO FOREVER – POSLOVILNI KONCERT', category: 'concerts', label: 'Glasba', venue: 'Kino Šiška' }), src.siska);
  });
  it('a December square concert, and a pop Christmas concert outside Festival Ljubljana', () => {
    kept(raw({ title: 'Joker Out', category: 'concerts', venue: 'Kongresni trg', priceText: 'Free', special: 'December v Ljubljani' }), src.squares);
    kept(raw({ title: 'Helena Blagne, ekskluzivni božični koncert', category: 'concerts', venue: 'Cankarjev dom · Gallusova dvorana' }), src.cd);
    kept(raw({ title: 'Perpetuum Jazzile - praznični koncert', category: 'concerts', venue: 'Cankarjev dom · Gallusova dvorana' }), src.cd);
  });
  it('an adult library lecture about opera is not a concert, so it stays', () => {
    kept(raw({ title: 'Predavanje: Zgodovina opere', typeTag: 'Predavanje', audienceTags: ['Odrasli'] }), src.mklj);
  });
});

describe('rules.json', () => {
  it('is valid and versioned', () => {
    assert.doesNotThrow(() => validateRules(rules));
    assert.match(rules.version, /^\d{4}-\d{2}-\d{2}\.\d+$/);
    assert.throws(() => validateRules({ ...rules, version: '' }), /version/);
  });
  it('matches at the start of a word, ignoring case and diacritics', () => {
    assert.equal(startsWord('koncert glasbene sole', 'glasbene sole'), true);
    assert.equal(startsWord('neoclassical', 'classical'), false);
    assert.equal(startsWord('gs moste polje', 'gs '), true);
    assert.equal(startsWord('drugs', 'gs '), false);
  });
  it('blocks specials of blocked series, scoped to their source', () => {
    assert.equal(specialBlockedBy('Ljubljana Festival Christmas Concerts', 'Festival Ljubljana'), 'series:festival-ljubljana-christmas-concerts');
    assert.equal(specialBlockedBy('34th Young Virtuosi', 'Festival Ljubljana'), 'series:mladi-virtuozi');
    assert.equal(specialBlockedBy('December v Ljubljani', 'Mestna občina Ljubljana'), null);
    assert.equal(blockedBy({ title: 'Božični koncert', category: 'concerts', sourceName: 'Cankarjev dom' }), null);
  });
});
