import type { Adapter, RawEvent, RawSpecial } from '../types.ts';
import { clean, parseDate, parseEndTime, parseTime, ljubljanaToday } from '../rules.ts';
import { absolute, eachSafe, html, meta } from './util.ts';

const BASE = 'https://center-rog.si';
// Courses and clubs run for months; only workshops and events are one-off.
const CATEGORIES = ['delavnice', 'dogodki'];

export const centerRog: Adapter = {
  id: 'center-rog',
  name: 'Center Rog',
  required: true,
  homepage: `${BASE}/program/`,
  async fetch(http) {
    // Card text per URL: the listing shows "Brezplačno" even when the detail page has no price block.
    const links = new Map<string, string>();
    const specials: RawSpecial[] = [];
    const titles = new Map<string, string>();
    for (const category of CATEGORIES) {
      for (let page = 1; page <= 5; page++) {
        const $ = await html(http, `${BASE}/program/?category=${category}${page > 1 ? `&page=${page}` : ''}`);
        $('a.events-card').each((_, a) => {
          const card = $(a);
          const url = absolute(card.attr('href'), BASE);
          const when = clean(card.find('.event-time').text());
          const title = clean(card.find('.card-title').text());
          const range = /^(.+?)\s+do\s+(.+)$/.exec(when);
          // A multi-day event ("10. 12. 2026 do 12. 12. 2026") is a programme of its own: a Special.
          if (range && category === 'dogodki' && /^dogodki$/i.test(clean(card.find('.event-category').text()))) {
            if (!specials.some((sp) => sp.url === url))
              specials.push({
                title,
                start: parseDate(range[1]!, ljubljanaToday()),
                end: parseDate(range[2]!, ljubljanaToday()),
                organizer: 'Center Rog',
                venues: ['Center Rog'],
                url,
                image: card.find('img').attr('src') ?? null,
              });
            return;
          }
          if (range) return; // courses and clubs ("Krožki", "Tečaji") run for months
          links.set(url, clean(card.text()));
          titles.set(url, title);
        });
        if (!$(`a[href="?category=${category}&page=${page + 1}"], a[href="?page=${page + 1}"]`).length) break;
      }
    }
    const today = ljubljanaToday();
    // A title prefix used by several workshops ("Rogove praznične ustvarjalnice: …") names a series.
    const prefix = (title: string) => (title.includes(':') ? clean(title.split(':')[0]) : '');
    const counts = new Map<string, number>();
    for (const title of titles.values()) if (prefix(title)) counts.set(prefix(title), (counts.get(prefix(title)) ?? 0) + 1);
    const series = (title: string) => ((counts.get(prefix(title)) ?? 0) >= 2 ? prefix(title) : undefined);
    const events = await eachSafe([...links], async ([url, card]): Promise<RawEvent | null> => {
      const $ = await html(http, url);
      const field = (label: string) => {
        const box = $('.notice-info').filter((_, el) => clean($(el).find('.small').first().text()) === label).first();
        const copy = box.clone();
        copy.find('.small').remove();
        return clean(copy.text());
      };
      const date = parseDate(field('datum'), today);
      if (!date) return null;
      const hours = field('ura');
      const title = clean($('h1').first().text()) || meta($, 'og:title');
      const prices = clean($('.event-price').text()) || (/brezplačn/i.test(card) ? 'Brezplačno' : '');
      const registration = $('a').filter((_, a) => /prijav/i.test($(a).text())).first().attr('href');
      return {
        title,
        date,
        time: parseTime(hours),
        endTime: parseEndTime(hours),
        venue: `Center Rog${field('lokacija') ? ` · ${field('lokacija')}` : ''}`,
        address: 'Trubarjeva cesta 72, Ljubljana',
        priceText: prices,
        label: clean($('.event-category, .badge').first().text()),
        description: meta($, 'og:description') || meta($, 'description'),
        url,
        registrationUrl: registration ? absolute(registration, url) : null,
        special: series(titles.get(url) ?? title),
      };
    });
    for (const [name, n] of counts)
      if (n >= 2) specials.push({ title: name, start: null, end: null, kind: 'week', organizer: 'Center Rog', venues: ['Center Rog'], url: `${BASE}/program/` });
    return { events, specials };
  },
};
