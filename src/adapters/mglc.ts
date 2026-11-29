import type { Adapter, RawEvent } from '../types.ts';
import { clean } from '../rules.ts';
import { absolute, eachSafe, html, mainText, meta } from './util.ts';

const BASE = 'https://mglc.si';

export const mglc: Adapter = {
  id: 'mglc',
  name: 'MGLC – Mednarodni grafični likovni center',
  homepage: `${BASE}/sl/dogodki/`,
  async fetch(http, window) {
    const $ = await html(http, `${BASE}/sl/dogodki/`);
    const found = new Map<string, { date: string; time: string; card: string }>();
    $('a[href*="/sl/dogodki/"]').each((_, a) => {
      const href = $(a).attr('href') ?? '';
      // /sl/dogodki/288/2026-12-03/17-00/slug/ carries the date and time.
      const m = /\/sl\/dogodki\/\d+\/(\d{4}-\d{2}-\d{2})\/(\d{2})-(\d{2})\//.exec(href);
      if (!m) return;
      const url = absolute(href, BASE);
      const card = clean($(a).text());
      // "27. 10. 2026–8. 2. 2027" is a long-running programme.
      if (found.has(url) || /\d{4}\s*[–-]\s*\d/.test(card)) return;
      found.set(url, { date: m[1]!, time: `${m[2]}:${m[3]}`, card });
    });
    const inWindow = [...found].filter(([, v]) => v.date >= window.from && v.date <= window.to);
    return eachSafe(inWindow, async ([url, { date, time }]): Promise<RawEvent> => {
      const page = await html(http, url);
      const text = mainText(page);
      const title = clean(page('h1').first().text()) || meta(page, 'og:title');
      // Before the title: "3. 12. 2026 17:00 Grad Tivoli Vstop prost".
      const beforeTitle = text.slice(0, Math.max(0, text.indexOf(title)));
      const place = clean(
        beforeTitle.replace(/^[\d.\s:–-]+/, '').replace(/vstop prost|brezplačn\w*|\d+(?:[,.]\d+)?\s*(?:€|eur)/gi, ''),
      );
      return {
        title,
        date,
        time,
        venue: place ? `MGLC · ${place}` : 'MGLC',
        address: 'Pod turnom 3, Ljubljana',
        priceText: beforeTitle,
        description: meta(page, 'og:description') || text.slice(text.indexOf(title) + title.length, text.indexOf(title) + title.length + 400),
        url,
      };
    });
  },
};
