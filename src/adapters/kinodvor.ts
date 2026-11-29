import type { Adapter, RawEvent } from '../types.ts';
import { clean, parseTime } from '../rules.ts';
import { absolute, html } from './util.ts';

const BASE = 'https://www.kinodvor.org';
// Screenings only count when they come with a talk, lecture or workshop.
const EXTRA = /pogovor|predavanj|delavnic|okrogl[ao] miz|diskusij|talk|q&a/i;

export const kinodvor: Adapter = {
  id: 'kinodvor',
  name: 'Kinodvor',
  homepage: `${BASE}/spored/`,
  async fetch(http) {
    const $ = await html(http, `${BASE}/spored/`);
    const events: RawEvent[] = [];
    $('[data-day]').each((_, day) => {
      const [d, m, y] = ($(day).attr('data-day') ?? '').split('-');
      if (!y) return;
      $(day)
        .find('.card-schedule-vertical')
        .each((_, el) => {
          const card = $(el);
          const notes = clean(card.find('i, .programmes').text());
          if (!EXTRA.test(notes)) return;
          const link = card.find('a[href*="/film/"]').first();
          const film = clean(link.find('h6').text() || link.text());
          const when = clean(card.find('.card-block b').first().text());
          events.push({
            title: /pogovor/i.test(notes) ? `${film} (s pogovorom)` : film,
            date: `${y}-${m}-${d}`,
            time: parseTime(when),
            venue: `Kinodvor${when.includes('/') ? ` · ${clean(when.split('/')[1])}` : ''}`,
            address: 'Kolodvorska ulica 13, Ljubljana',
            label: 'Film',
            description: notes,
            url: absolute(link.attr('href'), BASE),
          });
        });
    });
    return events;
  },
};
