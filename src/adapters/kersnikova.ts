import { load } from 'cheerio';
import type { Adapter, RawEvent } from '../types.ts';
import { clean, ljubljanaToday, parseDate, parseEndTime, parseTime } from '../rules.ts';

const BASE = 'https://kersnikova.org';
type WpEvent = {
  link: string;
  title: { rendered: string };
  content: { rendered: string };
  date_of_event?: string;
  unit_title?: string;
  subtitle?: string;
};
const text = (htmlText: string) =>
  clean(load(htmlText.replace(/\[\/?et_pb[^\]]*\]/g, ' ')).text().replace(/[“”″]/g, '"'));

export const kersnikova: Adapter = {
  id: 'kersnikova',
  name: 'Kersnikova (Kapelica, Rampa)',
  homepage: `${BASE}/`,
  async fetch(http) {
    const posts = await http.json<WpEvent[]>(`${BASE}/wp-json/wp/v2/event?per_page=40&orderby=date&order=desc`);
    const today = ljubljanaToday();
    const events: RawEvent[] = [];
    for (const post of posts) {
      const when = clean(post.date_of_event);
      // "17. november do 11. december 2026" is an exhibition run.
      if (!when || /\bdo\b/.test(when)) continue;
      const date = parseDate(when, today);
      if (!date) continue;
      const body = text(post.content.rendered);
      const lead = body.slice(0, 400);
      events.push({
        title: text(post.title.rendered),
        date,
        time: parseTime(lead),
        endTime: parseEndTime(lead),
        venue: `Kersnikova${post.unit_title ? ` · ${post.unit_title}` : ''}`,
        address: 'Kersnikova ulica 4, Ljubljana',
        priceText: lead,
        description: body,
        url: post.link,
      });
    }
    return events;
  },
};
