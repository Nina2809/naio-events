export type Category = 'creative' | 'culinary' | 'reading';

/** What an adapter extracts. Dates are Ljubljana wall time. */
export type RawEvent = {
  title: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:mm, or null when only the day is known */
  time: string | null;
  endTime?: string | null;
  venue?: string;
  address?: string | null;
  /** Narrow price text, e.g. from a dedicated price field. */
  priceText?: string;
  /** Category/type label shown by the source, e.g. "Delavnica za odrasle". */
  label?: string;
  /** Audience text shown by the source, e.g. "Odrasli, študenti". */
  audience?: string;
  description?: string;
  url: string;
  registrationUrl?: string | null;
};

/** The published shape, read by the NAIO app. */
export type NormalizedEvent = {
  id: string;
  title: string;
  description: string;
  /** ISO 8601 UTC instants; all-day events start at local midnight. */
  start: string;
  end: string | null;
  allDay: boolean;
  venue: string;
  address: string | null;
  /** Lowest price in EUR, 0 when free, null when unknown. */
  price: number | null;
  isFree: boolean;
  priceText: string;
  category: Category;
  source: string;
  sourceUrl: string;
  url: string;
  registrationUrl: string | null;
};

export type Http = {
  text(url: string): Promise<string>;
  json<T>(url: string): Promise<T>;
};

export type Adapter = {
  id: string;
  name: string;
  homepage: string;
  fetch(http: Http, window: { from: string; to: string }): Promise<RawEvent[]>;
};
