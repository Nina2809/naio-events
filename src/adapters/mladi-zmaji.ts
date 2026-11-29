import type { Adapter, RawEvent } from '../types.ts';
import { addDays, classify, clean, ljubljanaToday, parseDate, parseEndTime, parseTime } from '../rules.ts';
import { html } from './util.ts';

const BASE = 'https://mladizmaji.si';

export const mladiZmaji: Adapter = {
  id: 'mladi-zmaji',
  name: 'Mladi zmaji',
  homepage: `${BASE}/program/`,
  async fetch(http, window) {
    const today = ljubljanaToday();
    const events = new Map<string, RawEvent>();
    // The programme shows one day per page.
    for (let day = window.from; day <= window.to; day = addDays(day, 1)) {
      let $;
      try {
        $ = await html(http, `${BASE}/program/?datum=${day.replace(/-/g, '')}`);
      } catch (error) {
        console.warn(`  · ${day}: ${(error as Error).message}`);
        continue;
      }
      $('.box').each((_, el) => {
        const box = $(el);
        const link = box.find('h3.title a').first();
        if (!link.length) return;
        const spans = box.find('p.line-2 > span');
        const byIcon = (icon: string) =>
          clean(spans.filter((_, s) => $(s).find(`.icon.${icon}`).length > 0).first().text());
        const date = parseDate(byIcon('calendar'), today) ?? day;
        const hours = byIcon('clock');
        const url = link.attr('href') ?? '';
        const key = `${url}|${date}`;
        const title = clean(link.text());
        const tags = clean(box.find('p.gap-bottom-none').first().text());
        // Descriptions here are long and generic; decide relevance from the title and topic tags only.
        if (!url || events.has(key) || !classify(title, tags, tags)) return;
        events.set(key, {
          title,
          date,
          time: parseTime(hours),
          endTime: parseEndTime(hours),
          venue: `Mladi zmaji${byIcon('pin') ? ` · ${byIcon('pin')}` : ''}`,
          priceText: byIcon('euro'),
          label: tags,
          audience: clean(spans.first().text()),
          description: clean(box.find('p.gap-bottom-20').first().text()),
          url,
        });
      });
    }
    return [...events.values()];
  },
};
