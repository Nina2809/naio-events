import type { Adapter, RawEvent } from '../types.ts';
import { classify, clean, excludedAudience, fold, isConcert, ljubljanaToday, parseDate, parseTime } from '../rules.ts';
import { absolute, eachSafe, html, mainText, meta } from './util.ts';

const BASE = 'https://www.ljubljana.si';

export const ljubljanaSi: Adapter = {
  id: 'ljubljana-si',
  name: 'Mestna občina Ljubljana',
  homepage: `${BASE}/sl/aktualno/dogodki`,
  async fetch(http, window) {
    const $ = await html(http, `${BASE}/sl/aktualno/dogodki?nrOfItems=96&start=0`);
    const today = ljubljanaToday();
    const candidates: RawEvent[] = [];
    $('li.list-type--card--item').each((_, el) => {
      const item = $(el);
      const link = item.find('h3 a').first();
      const when = clean(item.find('.date-from').first().text());
      const date = parseDate(when, today);
      const title = clean(link.text());
      if (!link.length || !date || date < window.from || date > window.to) return;
      const tags = item.find('.list-tags-item').map((_, t) => clean($(t).text())).get();
      const place = clean(item.find('.item-iteration-list').text()) || clean(item.find('.item-content').text().replace(title, '').replace(when, '').replace(/Več informacij|Prireditev ima več ponovitev\.?/g, '').replace(tags.join(' '), ''));
      if (excludedAudience(title, place) || (!classify(title, place) && !isConcert(title))) return;
      // The city tags its festive programme "December v Ljubljani"; those events link to that Special.
      const december = tags.some((t) => fold(t) === 'december v ljubljani');
      candidates.push({ title, date, time: parseTime(when), venue: place, url: absolute(link.attr('href'), BASE), ...(december ? { special: 'December v Ljubljani' } : null) });
    });
    return eachSafe(candidates, async (event) => {
      const page = await html(http, event.url);
      const text = mainText(page);
      return {
        ...event,
        priceText: text.match(/(?:cena|kotizacija|vstopnina|prispevek)[^.]{0,120}|brezplačn[^.]{0,60}|vstop (?:je )?prost/i)?.[0] ?? '',
        description: meta(page, 'og:description') || text.replace(/^.*?Deli na omrežju X \(Odpre se v novem oknu\)/, '').slice(0, 400),
      };
    });
  },
};
