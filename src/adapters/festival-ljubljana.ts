import type { Adapter, RawEvent, RawSpecial } from '../types.ts';
import { addDays, clean, ljubljanaToday, parseDate, parseTime } from '../rules.ts';
import { absolute, eachSafe, html } from './util.ts';

const BASE = 'https://www.ljubljanafestival.si';

/**
 * Festival Ljubljana / Križanke: Christmas concerts, the Young Virtuosi cycle, the Winter Festival and
 * the summer festival. The calendar lists date, venue and "Free ticket" / "Tickets"; each event page
 * adds the time and links the series it belongs to, which becomes a Special (dates from the series page).
 */
export const festivalLjubljana: Adapter = {
  id: 'festival-ljubljana',
  name: 'Festival Ljubljana',
  homepage: `${BASE}/en/events-calendar/`,
  async fetch(http, window) {
    const today = ljubljanaToday();
    const candidates: RawEvent[] = [];
    let skipped = 0;
    for (let page = 1; page <= 8; page++) {
      const $ = await html(http, `${BASE}/en/events-calendar/${page > 1 ? `?pg=${page}` : ''}`);
      $('.p-event-list-item').each((_, el) => {
        const item = $(el);
        const link = item.find('h3 a').first();
        const dates = item.find('.date-location__date').map((_, d) => clean($(d).text())).get();
        const date = parseDate(dates[0] ?? '', today);
        if (!link.length || !date || date < window.from || date > window.to) return;
        // Exhibitions run for weeks (two dates); only music is in scope here.
        if (clean(item.find('.category').first().text()) !== 'Music' || dates.length > 1) {
          skipped += 1;
          return;
        }
        candidates.push({
          title: clean(link.text()),
          date,
          time: null,
          venue: clean(item.find('.date-location__location').text()) || 'Križanke',
          address: 'Trg francoske revolucije 1, Ljubljana',
          priceText: clean(item.find('.event-dates').text()).replace(/^Tickets$/, ''),
          label: 'Music',
          category: 'concerts',
          description: clean(item.find('.summary').text()),
          url: absolute(link.attr('href'), BASE),
        });
      });
      if (!$(`a[href*="?pg=${page + 1}"]`).length) break;
    }
    const series = new Map<string, string>();
    const events = await eachSafe(candidates, async (event) => {
      const $ = await html(http, event.url);
      const when = clean($('.date-location__date').first().text());
      const link = $('.top-row__right a').first();
      const name = clean(link.attr('title') ?? link.text());
      if (name) series.set(name, absolute(link.attr('href'), BASE));
      return { ...event, time: parseTime(when.replace(/^.*\bat\b/, '')), ...(name ? { special: name } : null) };
    });
    // A series page lists all its events: their first and last date are the special's range.
    const specials = await eachSafe([...series], async ([title, url]): Promise<RawSpecial> => {
      const $ = await html(http, url);
      const days = $('.date-location__date')
        .map((_, d) => parseDate(clean($(d).text()), today))
        .get()
        // Series pages also show past seasons; only this edition's dates count.
        .filter((d): d is string => Boolean(d) && d >= addDays(today, -120))
        .sort() as string[];
      return { title, start: days[0] ?? null, end: days.at(-1) ?? null, organizer: 'Festival Ljubljana', venues: ['Križanke'], url };
    });
    return { events, specials, dropped: { category: skipped } };
  },
};
