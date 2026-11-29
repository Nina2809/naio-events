import type { Adapter, RawEvent } from '../types.ts';
import { clean, ljubljanaToday, parseDate, parseEndTime, parseTime } from '../rules.ts';
import { absolute, html } from './util.ts';

const BASE = 'https://www.ljubljanskigrad.si';

export const ljubljanskiGrad: Adapter = {
  id: 'ljubljanski-grad',
  name: 'Ljubljanski grad',
  homepage: `${BASE}/sl/dogodki/`,
  async fetch(http) {
    const $ = await html(http, `${BASE}/sl/dogodki/`);
    const today = ljubljanaToday();
    const events: RawEvent[] = [];
    $('.generic-list-item.events-list').each((_, el) => {
      const item = $(el);
      const link = item.find('h2 a').first();
      const when = clean(item.find('strong').first().text());
      // "od 27. nov 2026 do 02. feb 2027, …" is a run of days (exhibition, fair).
      if (!link.length || /^od\s+\d/.test(when)) return;
      const date = parseDate(when, today);
      if (!date) return;
      const place = clean(when.split(',').slice(1).join(','));
      events.push({
        title: clean(link.text()),
        date,
        time: parseTime(when),
        endTime: parseEndTime(when),
        venue: place ? `Ljubljanski grad · ${place.replace(/,?\s*Ljubljanski grad$/, '')}` : 'Ljubljanski grad',
        address: 'Grajska planota 1, Ljubljana',
        label: clean(item.find('.category-tag').text()),
        description: clean(item.find('.event-list-content').text()),
        url: absolute(link.attr('href'), BASE),
      });
    });
    return events;
  },
};
