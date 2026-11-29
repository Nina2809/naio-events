import type { Adapter, RawEvent } from '../types.ts';
import { classify, clean, excludedAudience, ljubljanaToday, parseDate, parseTime } from '../rules.ts';
import { absolute, eachSafe, html, mainText } from './util.ts';

const BASE = 'https://www.etno-muzej.si';
const LISTS = ['/sl/dogodki/delavnice', '/sl/dogodki/delavnica-za-odrasle', '/sl/dogodki/dogodki'];

export const etnoMuzej: Adapter = {
  id: 'etno-muzej',
  name: 'Slovenski etnografski muzej',
  homepage: `${BASE}/sl/dogodki/delavnice`,
  async fetch(http, window) {
    const today = ljubljanaToday();
    const candidates = new Map<string, RawEvent>();
    for (const path of LISTS) {
      const $ = await html(http, BASE + path);
      $('.node-event').each((_, el) => {
        const item = $(el);
        const link = item.find('h2 a').first();
        const when = clean(item.find('.field-name-dogodek-od-clone').text());
        const date = parseDate(clean(item.find('.field-name-field-date-start').text()) || when, today);
        const url = absolute(link.attr('href'), BASE);
        if (!link.length || !date || date < window.from || date > window.to || candidates.has(url)) return;
        const event: RawEvent = {
          title: clean(link.text()),
          date,
          time: parseTime(when.split(' - ').slice(1).join(' ')),
          venue: `Slovenski etnografski muzej${item.find('.field-name-field-lokacija').length ? ` · ${clean(item.find('.field-name-field-lokacija').text())}` : ''}`,
          address: 'Metelkova ulica 2, Ljubljana',
          label: clean(item.find('.field-name-field-tip-dogodka').text()),
          description: clean(item.find('.field-name-body').text()),
          url,
        };
        if (excludedAudience(event.title, event.label) || !classify(event.title, event.description ?? '', event.label)) return;
        candidates.set(url, event);
      });
    }
    return eachSafe([...candidates.values()], async (event) => {
      const text = mainText(await html(http, event.url), '#content, main');
      return {
        ...event,
        priceText: text.match(/(?:cena|kotizacija|vstopnina|prispevek)[^.]{0,120}|brezplačn[^.]{0,60}|vstop (?:je )?prost/i)?.[0] ?? '',
        description: text.slice(0, 600) || event.description,
      };
    });
  },
};
