import type { Adapter, RawEvent } from '../types.ts';
import { clean, parseDate, parseEndTime, parseTime, ljubljanaToday } from '../rules.ts';
import { absolute, eachSafe, html, meta } from './util.ts';

const BASE = 'https://center-rog.si';
// Courses and clubs run for months; only workshops and events are one-off.
const CATEGORIES = ['delavnice', 'dogodki'];

export const centerRog: Adapter = {
  id: 'center-rog',
  name: 'Center Rog',
  homepage: `${BASE}/program/`,
  async fetch(http) {
    // Card text per URL: the listing shows "Brezplačno" even when the detail page has no price block.
    const links = new Map<string, string>();
    for (const category of CATEGORIES) {
      for (let page = 1; page <= 5; page++) {
        const $ = await html(http, `${BASE}/program/?category=${category}${page > 1 ? `&page=${page}` : ''}`);
        $('a.events-card').each((_, a) => {
          links.set(absolute($(a).attr('href'), BASE), clean($(a).text()));
        });
        if (!$(`a[href="?category=${category}&page=${page + 1}"], a[href="?page=${page + 1}"]`).length) break;
      }
    }
    const today = ljubljanaToday();
    return eachSafe([...links], async ([url, card]): Promise<RawEvent | null> => {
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
      };
    });
  },
};
