import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  affordable,
  classify,
  dedupe,
  excludedAudience,
  fromTags,
  isConcert,
  inferYear,
  ljubljanaToISO,
  normalize,
  parseDate,
  parsePrice,
  parseTime,
} from '../src/rules.ts';
import { allowed, parseRobots } from '../src/http.ts';

describe('price parsing', () => {
  it('detects free events in Slovenian and English', () => {
    for (const text of ['Brezplačno', 'Vstop prost', 'VSTOP PROST', 'Prost vstop.', 'Brez vstopnine', 'Free entry', 'Free'])
      assert.deepEqual(parsePrice(text), { price: 0, isFree: true, priceText: 'Free' }, text);
  });
  it('takes the lowest amount and formats it', () => {
    assert.equal(parsePrice('Predprodaja 12 € Na dan 15 € s popustom (d/š/u) 9 €').price, 9);
    assert.equal(parsePrice('za člane €30 za goste €45').price, 30);
    assert.equal(parsePrice('Cena: 8,50 EUR').price, 8.5);
    assert.equal(parsePrice('Kotizacija 10–20 €').price, 10);
    assert.equal(parsePrice('8,25 EUR').priceText, '8,25 €');
  });
  it('lets explicit amounts win over a free mention', () => {
    // A paid community kitchen that "gives a free place" to someone else.
    const p = parsePrice('€30 … z udeležbo omogočiš brezplačno mesto eni osebi');
    assert.equal(p.price, 30);
    assert.equal(p.isFree, false);
  });
  it('keeps unknown prices and applies the 15 € limit', () => {
    const unknown = parsePrice('Nakup vstopnice');
    assert.deepEqual(unknown, { price: null, isFree: false, priceText: 'Price unknown' });
    assert.equal(parsePrice('gluten-free menu').isFree, false);
    assert.equal(affordable(unknown), true);
    assert.equal(affordable(parsePrice('15 €')), true);
    assert.equal(affordable(parsePrice('15,50 €')), false);
  });
});

describe('category classification', () => {
  it('recognises the three categories in Slovenian and English', () => {
    assert.equal(classify('Delavnica keramike'), 'creative');
    assert.equal(classify('Šivalne urice'), 'creative');
    assert.equal(classify('Pottery workshop'), 'creative');
    assert.equal(classify('Kuharska delavnica'), 'culinary');
    assert.equal(classify('Degustacija vin'), 'culinary');
    assert.equal(classify('Rogove praznične ustvarjalnice: Praznični piškotki'), 'culinary');
    assert.equal(classify('Bralni klub'), 'reading');
    assert.equal(classify('Literarni večer s pesnico'), 'reading');
    assert.equal(classify('Predavanje: Kako megatrendi oblikujejo ustvarjalnost'), 'reading');
    assert.equal(classify('Javno vodstvo po razstavi fotografij'), 'reading');
  });
  it('uses the source label and details, but needs more than a passing mention', () => {
    assert.equal(classify('Hamlet', '', 'Literatura in humanistika'), 'reading');
    assert.equal(classify('JUNAKI SOČE', '', 'Film · predavanje'), 'reading');
    assert.equal(classify('Večer v BAZI', 'druženje, kjer se včasih tudi pogovarjamo'), null);
    assert.equal(classify('Ustvarjalni večer', 'izdelava nakita in risanje'), 'creative');
  });
  it('discards events outside the three categories', () => {
    assert.equal(classify('Eagle-Eye Cherry'), null);
    assert.equal(classify('Božično-novoletni koncert'), null);
    assert.equal(classify('Koncertni atelje skladateljev'), null);
    assert.equal(classify('Plesna delavnica'), null);
    assert.equal(classify('Delavnica joge smeha'), null);
    assert.equal(classify('Šahovski ponedeljki'), null);
    assert.equal(classify('Avtorski projekt: Sabat', '', 'Gledališče in ples'), null);
  });
});

describe('audience filter', () => {
  it('excludes events clearly for children, families or seniors', () => {
    assert.equal(excludedAudience('Delavnica za otroke'), true);
    assert.equal(excludedAudience('Pravljična ura'), true);
    assert.equal(excludedAudience('Družinska delavnica'), true);
    assert.equal(excludedAudience('Predavanje', 'Za starejše'), true);
    assert.equal(excludedAudience('Spirulaktor', 'Delavnica za otroke od 8 do 15 let'), true);
    assert.equal(excludedAudience('Predstava', 'Otroke (3+) in družine vabimo'), true);
    assert.equal(excludedAudience('Family day at the museum'), true);
    assert.equal(excludedAudience('Lutkovna predstava', 'Za otroke'), true);
  });
  it('keeps events that include adults or young people', () => {
    assert.equal(excludedAudience('Delavnica sveč', 'Delavnica za odrasle', 'Odrasli, študenti, seniorji'), false);
    assert.equal(excludedAudience('Kuharska delavnica', 'Mladim od 15 do 29 let'), false);
    assert.equal(excludedAudience('Keramika', 'Program je namenjen starejšim od 14 let'), false);
    assert.equal(excludedAudience('Bralni klub'), false);
  });
});

describe('dates and time zone', () => {
  const today = '2026-11-28';
  it('parses the date formats used by the sources', () => {
    assert.equal(parseDate('petek 4. 12. 2026', today), '2026-12-04');
    assert.equal(parseDate('28.11.2026', today), '2026-11-28');
    assert.equal(parseDate('Četrtek, 3. december 2026 | 17:00', today), '2026-12-03');
    assert.equal(parseDate('07. dec 2026 ob 17:30', today), '2026-12-07');
    assert.equal(parseDate('29. 11. / ned / 20:00', today), '2026-11-29');
    assert.equal(parseDate('2027-01-05', today), '2027-01-05');
    assert.equal(parseDate('31. 2. 2026', today), null);
  });
  it('infers the next year for dates without one', () => {
    assert.equal(inferYear(1, 10, today), 2027);
    assert.equal(inferYear(11, 1, today), 2026);
    assert.equal(parseDate('10. 1.', today), '2027-01-10');
  });
  it('reads times and converts Ljubljana wall time across DST', () => {
    assert.equal(parseTime('ura 16:30 - 19:30'), '16:30');
    assert.equal(parseTime('od 9.00 do 14.00'), '09:00');
    assert.equal(parseTime('ob 18h'), '18:00');
    assert.equal(parseTime('28. 11. 2026'), null);
    assert.equal(ljubljanaToISO('2026-12-03', '17:00'), '2026-12-03T16:00:00.000Z');
    assert.equal(ljubljanaToISO('2026-07-03', '17:00'), '2026-07-03T15:00:00.000Z');
    assert.equal(ljubljanaToISO('2026-12-03', null), '2026-12-02T23:00:00.000Z');
  });
});

describe('normalization and de-duplication', () => {
  const source = { id: 'test', name: 'Test', homepage: 'https://example.org' };
  const window = { from: '2026-11-28', to: '2027-01-12' };
  const raw = { title: 'Delavnica keramike', date: '2026-12-03', time: '17:00', url: 'https://example.org/a', priceText: '10 €', venue: 'Center' };
  it('rejects by window, category, audience and price', () => {
    assert.equal(normalize({ ...raw, date: '2027-02-01' }, source, window), 'window');
    assert.equal(normalize({ ...raw, title: 'Letni zbor članov' }, source, window), 'category');
    assert.equal(normalize({ ...raw, label: 'Za otroke' }, source, window), 'audience');
    assert.equal(normalize({ ...raw, priceText: '25 €' }, source, window), 'price');
  });
  it('produces stable ids and removes cross-source duplicates', () => {
    const a = normalize(raw, source, window);
    const b = normalize({ ...raw, url: 'https://other.org/x', priceText: '' }, { ...source, id: 'other', name: 'Other' }, window);
    assert.ok(typeof a === 'object' && typeof b === 'object');
    assert.equal(a.id, (normalize(raw, source, window) as typeof a).id);
    assert.equal(a.category, 'creative');
    assert.equal(a.end, null);
    assert.equal(dedupe([b, a]).length, 1);
    assert.equal(dedupe([b, a])[0]!.price, 10);
  });
});

describe('robots.txt', () => {
  const rules = parseRobots('User-agent: ClaudeBot\nDisallow: /\n\nUser-agent: *\nDisallow: /api/\nAllow: /api/public\nCrawl-delay: 5');
  it('applies the * group with longest-match precedence and crawl delay', () => {
    assert.equal(allowed(rules, '/program/'), true);
    assert.equal(allowed(rules, '/api/events'), false);
    assert.equal(allowed(rules, '/api/public/x'), true);
    assert.equal(rules.delayMs, 5000);
  });
  it('uses a group naming our agent when present', () => {
    assert.equal(allowed(parseRobots('User-agent: naio-events\nDisallow: /\n\nUser-agent: *\nAllow: /'), '/x'), false);
  });
});

describe('concerts and specials price rules (A2, A6)', () => {
  const window = { from: '2026-12-01', to: '2027-01-15' };
  const source = { id: 't', name: 'Test', homepage: 'https://example.org' };
  const base = { date: '2026-12-05', time: '20:00', url: 'https://example.org/x' };
  it('detects concerts by title or label, but not stage shows', () => {
    assert.equal(isConcert('Napalm Death', 'Koncert'), true);
    assert.equal(isConcert('BRKOVI', 'Glasba · koncert'), true);
    assert.equal(isConcert('Labodje jezero', 'balet'), false);
  });
  it('keeps concerts at any price and shows the real price', () => {
    const r = normalize({ ...base, title: 'Bryan Adams', category: 'concerts', priceText: 'Predprodaja 45 €' }, source, window);
    assert.ok(typeof r === 'object');
    assert.equal(r.category, 'concerts');
    assert.equal(r.priceText, '45 €');
    const unknown = normalize({ ...base, title: 'Koncert skupine X' }, source, window);
    assert.ok(typeof unknown === 'object');
    assert.equal(unknown.category, 'concerts');
    assert.equal(unknown.priceText, 'Price unknown');
  });
  it('still caps the other categories at 15 €', () => {
    assert.equal(normalize({ ...base, title: 'Delavnica keramike', priceText: '40 €' }, source, window), 'price');
  });
  it('maps structured type and audience tags (A3)', () => {
    assert.deepEqual(fromTags('Delavnica', ['Odrasli'], 'Peka kruha'), { audience: 'keep', category: 'culinary' });
    assert.deepEqual(fromTags('Delavnica', ['Mladi'], 'Linorez'), { audience: 'keep', category: 'creative' });
    assert.deepEqual(fromTags('Predavanje', ['Odrasli', 'Starejši'], 'X'), { audience: 'keep', category: 'reading' });
    assert.equal(fromTags('Delavnica', ['Otroci', 'Družine'], 'X').audience, 'drop');
    assert.equal(fromTags('Ura pravljic', ['Odrasli'], 'X').audience, 'drop');
    assert.equal(fromTags(undefined, undefined, 'X').audience, 'unknown');
  });
  it('treats "za mlada ušesa" as a children\'s series', () => {
    assert.equal(excludedAudience('CikCak koncerti: MRFY', 'cikel koncertov za mlada ušesa'), true);
  });
  it('counts duplicates per source', () => {
    const a = normalize({ ...base, title: 'Koncert', category: 'concerts', venue: 'Križanke' }, source, window);
    const b = normalize({ ...base, title: 'Koncert', category: 'concerts', venue: 'Križanke', url: 'https://example.org/y' }, { ...source, name: 'Other' }, window);
    const counts = new Map<string, number>();
    assert.equal(dedupe([a, b] as never, counts).length, 1);
    assert.equal(counts.get('Other'), 1);
  });
});
