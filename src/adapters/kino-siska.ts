import type { Adapter, RawEvent } from '../types.ts';
import { classify, clean, excludedAudience, ljubljanaToday, parseDate, parseTime } from '../rules.ts';
import { eachSafe, html, mainText, meta } from './util.ts';

const BASE = 'https://www.kinosiska.si';

export const kinoSiska: Adapter = {
  id: 'kino-siska',
  name: 'Kino Šiška',
  homepage: `${BASE}/dogodek`,
  async fetch(http, window) {
    const $ = await html(http, `${BASE}/dogodek`);
    const today = ljubljanaToday();
    const candidates = new Map<string, RawEvent>();
    $('article.card-event-small').each((_, el) => {
      const card = $(el);
      const url = card.closest('a').attr('href') ?? '';
      const when = clean(card.find('.time').text());
      // "27. 11. - 04. 12." is a festival or exhibition run, not a single event.
      if (!url || candidates.has(url) || /\d\.\s*-\s*\d/.test(when)) return;
      const date = parseDate(when, today);
      const title = [clean(card.find('.supertitle').text()), clean(card.find('.title').text())].filter(Boolean).join(': ');
      const subtitle = clean(card.find('.subtitle').text());
      // The subtitle is a type descriptor ("predavanje", "plesna predstava"), so it joins the label.
      const label = [clean(card.find('.category').text()), subtitle].filter(Boolean).join(' · ');
      if (!date || date < window.from || date > window.to) return;
      if (!classify(title, '', label) || excludedAudience(title, subtitle, label)) return;
      candidates.set(url, { title, date, time: parseTime(when), venue: 'Kino Šiška', address: 'Trg prekomorskih brigad 3, Ljubljana', label, description: subtitle, url });
    });
    return eachSafe([...candidates.values()], async (event) => {
      const page = await html(http, event.url);
      const text = mainText(page);
      return {
        ...event,
        // Ticket prices sit near the top, before the long description.
        priceText: text.slice(0, 500),
        description: [event.description, meta(page, 'og:description')].filter(Boolean).join(' — '),
      };
    });
  },
};
