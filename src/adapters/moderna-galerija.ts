import type { Adapter, RawEvent } from '../types.ts';
import { clean, ljubljanaToday, parseDate, parseEndTime, parseTime } from '../rules.ts';
import { absolute, html } from './util.ts';

const BASE = 'https://www.mg-lj.si';
const VENUES: Record<string, [string, string]> = {
  'MG+': ['Moderna galerija', 'Tomšičeva ulica 14, Ljubljana'],
  MSUM: ['Muzej sodobne umetnosti Metelkova', 'Maistrova ulica 3, Ljubljana'],
};

export const modernaGalerija: Adapter = {
  id: 'moderna-galerija',
  name: 'Moderna galerija (MG+MSUM)',
  homepage: `${BASE}/si/dogodki/`,
  async fetch(http) {
    const today = ljubljanaToday();
    const events = new Map<string, RawEvent>();
    for (const path of ['/si/dogodki/', '/si/napovednik/']) {
      const $ = await html(http, BASE + path);
      $('.block-subsub').each((_, el) => {
        const item = $(el);
        const link = item.find('h2 a').first();
        const when = clean(item.find('.main-list-date').text());
        const date = parseDate(when, today);
        // Lists like "18. marec | 29. april | …" without a year are series overviews.
        if (!link.length || !date || !/\d{4}/.test(when)) return;
        const url = absolute(link.attr('href'), BASE);
        const place = clean(item.find('.main-list-place').text());
        const [venue, address] = VENUES[place] ?? VENUES[place.split('+')[0] + '+'] ?? ['Moderna galerija', null];
        events.set(`${url}|${date}`, {
          title: clean(link.text()),
          date,
          time: parseTime(when),
          endTime: parseEndTime(when),
          venue,
          address,
          priceText: when,
          description: clean(item.find('.block-subtext').text()),
          url,
        });
      });
    }
    return [...events.values()];
  },
};
