import { load, type CheerioAPI } from 'cheerio';
import type { Http } from '../types.ts';
import { clean } from '../rules.ts';

export const absolute = (href: string | undefined, base: string) => (href ? new URL(href, base).toString() : '');
export const html = async (http: Http, url: string) => load(await http.text(url));
export const meta = ($: CheerioAPI, name: string) =>
  clean($(`meta[property="${name}"], meta[name="${name}"]`).first().attr('content'));
/** Visible text of the first matching element, without scripts, navigation and footers. */
export function mainText($: CheerioAPI, selector = 'main') {
  const root = $(selector).first().length ? $(selector).first().clone() : $('body').clone();
  root.find('script, style, noscript, nav, header, footer, svg, form').remove();
  return clean(root.text());
}
/** Runs `work` for each item sequentially, collecting results and skipping items that fail. */
export async function eachSafe<T, R>(items: T[], work: (item: T) => Promise<R | null>): Promise<R[]> {
  const out: R[] = [];
  for (const item of items) {
    try {
      const result = await work(item);
      if (result) out.push(result);
    } catch (error) {
      console.warn(`  · skipped item: ${(error as Error).message}`);
    }
  }
  return out;
}
