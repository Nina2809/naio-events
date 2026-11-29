import type { Adapter, RawEvent } from '../types.ts';
import { clean } from '../rules.ts';
import { absolute, html } from './util.ts';

const BASE = 'http://www.cvetlicarna.info';

/**
 * Cvetličarna (Kranjčeva 20): concert and club venue. The home page lists upcoming events with
 * schema.org markup (startDate, name, url) and a ticket link; the site shows no prices.
 */
export const cvetlicarna: Adapter = {
  id: 'cvetlicarna',
  name: 'Cvetličarna',
  homepage: `${BASE}/si/423/Koledar.aspx`,
  async fetch(http, window) {
    const $ = await html(http, `${BASE}/si/423/Koledar.aspx`);
    const events = new Map<string, RawEvent>();
    $('tr[itemtype="http://schema.org/Event"]').each((_, el) => {
      const row = $(el);
      const start = row.find('[itemprop="startDate"]').attr('content') ?? '';
      const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(start);
      const link = row.find('a[itemprop="url"]').first();
      const url = absolute(link.attr('href'), BASE);
      if (!m || !url || events.has(url) || m[1]! < window.from || m[1]! > window.to) return;
      const ticket = row.find('td.ticket a').attr('href');
      events.set(url, {
        title: clean(row.find('[itemprop="name"]').text()) || clean(link.attr('title')),
        date: m[1]!,
        time: m[2]!,
        venue: 'Cvetličarna',
        address: 'Kranjčeva ulica 20, Ljubljana',
        category: 'concerts',
        label: 'Koncert',
        url,
        registrationUrl: ticket && /^https?:\/\//.test(ticket) ? ticket : null,
      });
    });
    return [...events.values()];
  },
};
