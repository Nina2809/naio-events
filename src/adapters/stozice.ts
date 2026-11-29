import type { Adapter, RawEvent } from '../types.ts';
import { clean, parseTime } from '../rules.ts';
import { html } from './util.ts';

const BASE = 'https://www.sport-ljubljana.si';

/**
 * Arena Stožice and the other Šport Ljubljana halls. The events page mixes sport and concerts;
 * each card has data-event="koncert" | "sport_event" | "kulturni_dogodek" and data-calendar=YYYY-MM-DD.
 * Only concerts are kept (matches, FNC fight nights and other sport are dropped). No prices are listed.
 */
export const stozice: Adapter = {
  id: 'stozice',
  name: 'Arena Stožice (Šport Ljubljana)',
  homepage: `${BASE}/en/events/`,
  async fetch(http, window) {
    const $ = await html(http, `${BASE}/en/events/`);
    const events: RawEvent[] = [];
    let skipped = 0;
    $('.service_item[data-calendar]').each((_, el) => {
      const card = $(el);
      const date = card.attr('data-calendar') ?? '';
      if (date < window.from || date > window.to) return;
      if (card.attr('data-event') !== 'koncert') {
        skipped += 1;
        return;
      }
      const url = card.find('a.button_green').attr('href') ?? '';
      events.push({
        title: clean(card.find('h2').first().text()) || clean(card.attr('title')),
        date,
        time: parseTime(clean(card.find('.objekt_date').text())),
        venue: clean(card.find('.objekt_location').text()) || 'Arena Stožice',
        category: 'concerts',
        label: 'Concert',
        url,
      });
    });
    return { events, dropped: { category: skipped } };
  },
};
