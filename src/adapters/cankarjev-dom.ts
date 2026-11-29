import type { Adapter, RawEvent } from '../types.ts';
import { clean } from '../rules.ts';

const BASE = 'https://www.cd-cc.si';
type CdEvent = {
  title: string;
  url: string;
  category: string;
  categories?: { name: string }[];
  hall?: string;
  intro?: string;
  price?: string;
  freeEntry?: boolean;
  time?: string;
};
type CdResponse = { days: { date: string; events: CdEvent[] }[]; hasMore: boolean; offset: number; limit: number };

export const cankarjevDom: Adapter = {
  id: 'cankarjev-dom',
  name: 'Cankarjev dom',
  required: true,
  homepage: `${BASE}/koledar`,
  async fetch(http, window) {
    const events: RawEvent[] = [];
    for (let offset = 0; offset < 200; offset += 15) {
      const page = await http.json<CdResponse>(`${BASE}/koledar/api?from=${window.from}&to=${window.to}&offset=${offset}&limit=15`);
      for (const day of page.days)
        for (const e of day.events) {
          // Exhibitions are listed on every day they are open, without a time.
          const labels = [e.category, ...(e.categories ?? []).map((c) => c.name)].join(', ');
          if (!e.time || /razstav/i.test(labels)) continue;
          events.push({
            title: clean(e.title),
            date: day.date,
            time: e.time,
            venue: `Cankarjev dom${e.hall ? ` · ${clean(e.hall)}` : ''}`,
            address: 'Prešernova cesta 10, Ljubljana',
            priceText: e.freeEntry ? 'Brez vstopnine' : clean(e.price),
            label: labels,
            description: clean(e.intro),
            url: new URL(e.url, BASE).toString(),
          });
        }
      if (!page.hasMore) break;
    }
    return events;
  },
};
