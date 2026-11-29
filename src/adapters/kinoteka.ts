import type { Adapter, RawEvent, RawSpecial } from '../types.ts';
import { classify, clean, dayKey, ljubljanaToday, parseDate } from '../rules.ts';
import { html } from './util.ts';

const BASE = 'https://kinoteka.si';
const MONTHS: Record<string, number> = {
  januar: 1, februar: 2, marec: 3, april: 4, maj: 5, junij: 6, julij: 7, avgust: 8, september: 9, oktober: 10, november: 11, december: 12,
};

/**
 * Slovenska kinoteka. The programme page highlights its current cycles with a date range
 * ("23. Animateka · 30. novembra 2026 – 6. decembra 2026"), which become Specials. Screenings are
 * kept only when they come with a talk or lecture (like Kinodvor); plain screenings are out of scope.
 */
export const kinoteka: Adapter = {
  id: 'kinoteka',
  name: 'Slovenska kinoteka',
  homepage: `${BASE}/spored/`,
  async fetch(http, window) {
    const $ = await html(http, `${BASE}/spored/`);
    const today = ljubljanaToday();
    const specials: RawSpecial[] = [];
    $('.schedule-highlight').each((_, el) => {
      const box = $(el);
      const range = clean(box.find('.season-date').text());
      const [from, to] = range.split(/\s+[–-]\s+/);
      const start = parseDate(from ?? '', today);
      const end = parseDate(to ?? '', today);
      if (!start || !end || end === start) return;
      specials.push({
        title: clean(box.find('.season-title').text()),
        start,
        end,
        organizer: 'Slovenska kinoteka',
        venues: ['Slovenska kinoteka'],
        url: box.find('.season-title a').attr('href') ?? `${BASE}/spored/`,
        image: box.find('img').attr('src') ?? null,
      });
    });
    // Day headers ("29 november nedelja") precede that day's screenings.
    const events: RawEvent[] = [];
    let date: string | null = null;
    let skipped = 0;
    $('.schedule-date-heading, .schedule-screening').each((_, el) => {
      const node = $(el);
      if (!node.hasClass('schedule-screening')) {
        const m = /(\d{1,2})\s+([a-zč]+)/i.exec(clean(node.text()).toLowerCase());
        const month = m ? MONTHS[m[2]!] : undefined;
        if (m && month) {
          const year = Number(today.slice(0, 4)) + (month < Number(today.slice(5, 7)) - 1 ? 1 : 0);
          date = dayKey(year, month, Number(m[1]));
        }
        return;
      }
      if (!date || date < window.from || date > window.to) return;
      const title = clean(node.find('.schedule-title').text());
      const series = clean(node.find('.schedule-seasons').text());
      if (!classify(title, '', series)) {
        skipped += 1;
        return;
      }
      events.push({
        title,
        date,
        time: clean(node.find('.schedule-time').text()) || null,
        venue: `Slovenska kinoteka · ${clean(node.find('.schedule-venue').text())}`,
        address: 'Miklošičeva cesta 28, Ljubljana',
        label: series,
        special: series || undefined,
        url: node.find('.schedule-title a').attr('href') ?? `${BASE}/spored/`,
      });
    });
    return { events, specials, dropped: { category: skipped } };
  },
};
