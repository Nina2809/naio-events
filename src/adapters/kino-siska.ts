import type { Adapter, RawEvent, RawSpecial } from '../types.ts';
import { classify, clean, excludedAudience, isConcert, ljubljanaToday, parseDate, parseTime } from '../rules.ts';
import { eachSafe, html, mainText, meta } from './util.ts';

const BASE = 'https://www.kinosiska.si';
const ADDRESS = 'Trg prekomorskih brigad 3, Ljubljana';

/**
 * Kino Šiška. Cards carry a category (Glasba, Film, Vizualna umetnost, Ples/gledališče …), a date
 * and a subtitle ("koncert", "predavanje"). Music → Concerts (any price); talks, workshops and free
 * gallery openings follow the keyword rules. A date run ("27. 11. - 04. 12.") is a festival or
 * programme, published as a Special. Event pages give the ticket prices (presale / walk-up / free entry).
 */
export const kinoSiska: Adapter = {
  id: 'kino-siska',
  name: 'Kino Šiška',
  homepage: `${BASE}/dogodek`,
  async fetch(http, window) {
    const $ = await html(http, `${BASE}/dogodek`);
    const today = ljubljanaToday();
    const candidates = new Map<string, RawEvent>();
    const specials: RawSpecial[] = [];
    let skipped = 0;
    $('article.card-event-small').each((_, el) => {
      const card = $(el);
      const url = card.closest('a').attr('href') ?? '';
      const when = clean(card.find('.time').text());
      const title = [clean(card.find('.supertitle').text()), clean(card.find('.title').text())].filter(Boolean).join(': ');
      const subtitle = clean(card.find('.subtitle').text());
      const category = clean(card.find('.category').text());
      if (!url || candidates.has(url)) return;
      const run = /(\d{1,2}\.\s*\d{1,2}\.)\s*-\s*(\d{1,2}\.\s*\d{1,2}\.)/.exec(when);
      if (run) {
        specials.push({
          title,
          start: parseDate(run[1]!, today),
          end: parseDate(run[2]!, today),
          organizer: 'Kino Šiška',
          venues: ['Kino Šiška'],
          description: subtitle,
          url: new URL(url, BASE).toString(),
          image: card.find('img').attr('src') ?? null,
        });
        return;
      }
      const date = parseDate(when, today);
      if (!date || date < window.from || date > window.to) return;
      // The subtitle is a type descriptor ("predavanje", "plesna predstava"), so it joins the label.
      const label = [category, subtitle].filter(Boolean).join(' · ');
      const music = /^glasba$/i.test(category) || isConcert(title, subtitle);
      if (excludedAudience(title, subtitle, label) || (!music && !classify(title, '', label))) {
        skipped += 1;
        return;
      }
      candidates.set(url, {
        title,
        date,
        time: parseTime(when),
        venue: 'Kino Šiška',
        address: ADDRESS,
        label,
        ...(music ? { category: 'concerts' as const } : null),
        description: subtitle,
        url: new URL(url, BASE).toString(),
      });
    });
    const events = await eachSafe([...candidates.values()], async (event) => {
      const page = await html(http, event.url);
      const text = mainText(page);
      return {
        ...event,
        // Ticket prices sit near the top, before the long description.
        priceText: text.slice(0, 500),
        description: [event.description, meta(page, 'og:description')].filter(Boolean).join(' — '),
      };
    });
    return { events, specials, dropped: { category: skipped } };
  },
};
