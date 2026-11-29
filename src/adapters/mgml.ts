import type { Adapter, RawEvent } from '../types.ts';
import { classify, clean, excludedAudience, parseEndTime } from '../rules.ts';
import { absolute, eachSafe, html, mainText, meta } from './util.ts';

const BASE = 'https://mgml.si';

export const mgml: Adapter = {
  id: 'mgml',
  name: 'MGML – Muzej in galerije mesta Ljubljane',
  required: true,
  homepage: `${BASE}/sl/dogodki/`,
  async fetch(http, window) {
    const $ = await html(http, `${BASE}/sl/dogodki/`);
    const candidates = new Map<string, RawEvent>();
    $('.event__item').each((_, el) => {
      const item = $(el);
      const link = item.find('.event__title a').first();
      const href = link.attr('href') ?? '';
      const m = /\/dogodki\/\d+\/(\d{4}-\d{2}-\d{2})\/(\d{2})-(\d{2})\//.exec(href);
      if (!m) return;
      const url = absolute(href, BASE);
      const event: RawEvent = {
        title: clean(link.text()),
        date: m[1]!,
        time: `${m[2]}:${m[3]}`,
        venue: clean(item.find('.event__location').text()) || 'MGML',
        label: clean(item.find('.event__type').text()),
        audience: clean(item.find('.event__audience').text()).replace(/^•\s*/, ''),
        description: clean(item.find('.event__blurb').text()),
        url,
      };
      if (candidates.has(url) || event.date < window.from || event.date > window.to) return;
      if (excludedAudience(event.title, event.label, event.audience) || !classify(event.title, event.description ?? '', event.label)) return;
      candidates.set(url, event);
    });
    return eachSafe([...candidates.values()], async (event) => {
      const page = await html(http, event.url);
      const text = mainText(page);
      const at = text.search(/Čas:/);
      return {
        ...event,
        endTime: parseEndTime(text.slice(at, at + 40)),
        priceText: text.match(/(?:cena|kotizacija|vstopnina|prispevek)[^.]{0,120}|brezplačn[^.]{0,60}|vstop prost/i)?.[0] ?? '',
        description: meta(page, 'og:description') || event.description,
      };
    });
  },
};
