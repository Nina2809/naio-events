/** "reading" is shown as "Talks & learning" in the app (UPDATES-2 §1.3); the key stays for older app versions. */
export type Category = 'creative' | 'culinary' | 'reading' | 'bookclubs' | 'concerts';
export const CATEGORIES: Category[] = ['creative', 'culinary', 'reading', 'bookclubs', 'concerts'];
export type SpecialKind = 'week' | 'month' | 'festival' | 'season';

/** What an adapter extracts. Dates are Ljubljana wall time. */
export type RawEvent = {
  title: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:mm, or null when only the day is known */
  time: string | null;
  /** false: the event has a time, but the source does not give it yet (app: "Evening · time TBA"). */
  timeKnown?: false;
  endTime?: string | null;
  venue?: string;
  address?: string | null;
  /** Narrow price text, e.g. from a dedicated price field. */
  priceText?: string;
  /** Category/type label shown by the source, e.g. "Delavnica za odrasle". */
  label?: string;
  /** Audience text shown by the source, e.g. "Odrasli, študenti". */
  audience?: string;
  /**
   * Structured fields, when the source has them (MKLJ, Mladi zmaji): one event type ("Predavanje",
   * "Delavnica") and audience tags ("Odrasli", "Mladi", "Otroci"). They decide category and audience
   * instead of keywords (see rules.ts → fromTags).
   */
  typeTag?: string;
  audienceTags?: string[];
  /** Set by sources whose whole programme is one category (e.g. a concert venue). */
  category?: Category;
  /** Name of the festival / series / programme the source says this event belongs to. */
  special?: string;
  /** A recurring series that is not a special (e.g. MKLJ "Borza zdravja"); used by "Hide this series". */
  series?: string;
  /** Organiser, when the source names one separately from the venue. */
  organizer?: string;
  description?: string;
  url: string;
  registrationUrl?: string | null;
};

/** A multi-day programme found by an adapter (festival, series, month-long programme). */
export type RawSpecial = {
  title: string;
  /** YYYY-MM-DD, or null when only linked events give the range. */
  start: string | null;
  end: string | null;
  kind?: SpecialKind;
  organizer?: string;
  venues?: string[];
  description?: string;
  url: string;
  image?: string | null;
  priceText?: string;
  /** Id of the special this one belongs to (Pogačarjev trg's concerts inside December v Ljubljani). */
  parent?: string;
};

/** `dropped` counts items the adapter itself filtered out (e.g. sport at Stožice, unparsable cards). */
export type AdapterResult = {
  events: RawEvent[];
  specials?: RawSpecial[];
  dropped?: Partial<Record<'parse' | 'category' | 'audience', number>>;
  /** Extra per-source facts for meta.json (e.g. MKLJ coverage). */
  diagnostics?: Record<string, unknown>;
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
  /** Only present (false) for a day-only event whose time is not announced yet: "Evening · time TBA". */
  timeKnown?: false;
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
  /** The special (festival, programme) this event belongs to, if any. */
  specialId: string | null;
  /** Series name for "Hide this series" in the app: the special's or the source's series, else null. */
  series: string | null;
  /** The source's own type and audience tags (MKLJ), so the quality gate can re-check the output. */
  tags?: { type: string; audience: string[] };
  /** Internal: the raw special name, resolved to specialId and then removed. */
  specialName?: string;
};

export type Special = {
  id: string;
  title: string;
  kind: SpecialKind;
  /** YYYY-MM-DD, Ljubljana days, inclusive. */
  start: string;
  end: string;
  organizer: string;
  venues: string[];
  description: string;
  url: string;
  image: string | null;
  price: number | null;
  isFree: boolean;
  priceText: string;
  linkedEventIds: string[];
  source: string;
  /** "venue": the app groups this special's events by venue (the December squares). */
  groupBy?: 'venue';
  /** Parent special id: shown inside it (e.g. "Concerts on Pogačarjev trg" in December v Ljubljani). */
  parent?: string;
};

export type Http = {
  text(url: string): Promise<string>;
  json<T>(url: string): Promise<T>;
};

export type Adapter = {
  id: string;
  name: string;
  homepage: string;
  /** When a required source fails completely, the previous events are kept (README → "Keep the last good data"). */
  required?: boolean;
  fetch(http: Http, window: { from: string; to: string }): Promise<RawEvent[] | AdapterResult>;
};
