# naio-events

A small daily scraper for **free and cheap (≤ 15 €) events in Ljubljana** for people around 25–30, in three
categories: **Creative** workshops, **Culinary** events and **Reading & Talks**. It feeds the Ljubljana tab of the
NAIO planner app, which downloads `data/events.json` from this repository.

- `data/events.json` — the published events (next ~45 days), sorted by start time.
- `data/meta.json` — when the scrape ran, plus per-source counts and errors.
- A GitHub Actions workflow runs it every day at 04:00 UTC and commits `data/` only when the events changed.

## Run it locally

Requires Node.js 24 or newer (TypeScript runs natively, no build step).

```sh
npm install
npm test             # price, category, audience, date and robots.txt rules
npm run scrape       # writes data/events.json and data/meta.json (takes ~4 minutes)
node src/index.ts --only=cankarjev-dom,mgml --verbose   # try a few sources; prints kept events; writes nothing
```

## Rules

- **Window:** from today through 45 days ahead (Europe/Ljubljana). Multi-week runs (exhibitions, courses, fairs) are skipped.
- **Price:** explicit amounts win; the lowest amount is the price (e.g. a student ticket). With no amount, words like
  *brezplačno, vstop prost, prost vstop, brez vstopnine, free entry* mean free. Events with a lowest price above 15 €
  are dropped; **unknown prices are kept** (`price: null`).
- **Categories:** Slovenian/English keyword stems, weighted title ×3, the source's own label ×2, description ×1, and
  at least 2 points are needed. Culinary wins ties, then Creative, then Reading & Talks. Guided tours, lectures and
  panels are Reading & Talks. Concerts and stage shows are never included. Events that fit no category are dropped.
- **Audience:** events clearly for children, families or seniors are dropped (*za otroke, družinska, pravljična ura,
  za starejše, 65+, "od 8 do 15 let", "(3+)"* …) unless adults or young people are explicitly included too.
- **De-duplication:** same title + local date + venue; the higher-priority source (order in `src/sources.ts`) wins.
- **Politeness:** every request checks the site's `robots.txt` (the `naio-events` group, otherwise `*`), waits at least
  1.5 s between requests to the same host (longer if `Crawl-delay` asks), times out after 25 s, and identifies itself as
  `naio-events/1.0 (personal, non-commercial event digest; +https://github.com/<owner>/naio-events)`.
  Detail pages are only fetched for likely matches. A failing source is logged in `meta.json` and the others still publish.

## Sources

Verified on 28 November 2026. Counts are from that day's run (events published after all filters).

| Source | How it is read | Published |
| --- | --- | ---: |
| [Center Rog](https://center-rog.si/program/) | Workshop + event listings, then each detail page (date, time, lab, member/guest prices). Courses and clubs are skipped. | 8 |
| [MGLC](https://mglc.si/sl/dogodki/) | Listing (date/time in the URL), detail page for venue and price. | 2 |
| [MGML](https://mgml.si/sl/dogodki/) (Mestni muzej, Galerija Jakopič, Vžigalica, …) | Listing with type and audience; detail page for price. | 33 |
| [Moderna galerija (MG+MSUM)](https://www.mg-lj.si/si/dogodki/) | Events and *napovednik* listings (date, time, VSTOP PROST). | 2 |
| [Kersnikova (Kapelica, Rampa)](https://kersnikova.org/) | WordPress REST API (`/wp-json/wp/v2/event`); single-day events only. | 0 |
| [Slovenski etnografski muzej](https://www.etno-muzej.si/sl/dogodki/delavnice) *(added)* | Workshop and event listings, detail page for price. | 1 |
| [Ljubljanski grad](https://www.ljubljanskigrad.si/sl/dogodki/) *(added)* | Events listing (category tag, date, place). | 0 |
| [Cankarjev dom](https://www.cd-cc.si/koledar) | The calendar's JSON API (`/koledar/api?from=…&to=…`), with price and free-entry flag. | 12 |
| [Kino Šiška](https://www.kinosiska.si/dogodek) | Listing; detail page for ticket prices of likely matches. | 2 |
| [Kinodvor](https://www.kinodvor.org/spored/) | Full programme page; only screenings with a talk, lecture or workshop. | 3 |
| [Mladi zmaji](https://mladizmaji.si/program/) *(added; youth centres, 15–29)* | One programme page per day (`?datum=YYYYMMDD`); relevance from title and topic tags. | 24 |
| [Mestna občina Ljubljana](https://www.ljubljana.si/sl/aktualno/dogodki) | City events listing (`nrOfItems=96`), detail page for price. | 4 |

Total: 91 events (23 Creative, 12 Culinary, 56 Reading & Talks). A count of 0 means the source was read
successfully but had nothing matching this window (e.g. Kersnikova currently lists exhibitions; the castle's December
events are for children).

**From GitHub Actions** (first run, 2026-11-29): Kinodvor answers GitHub's servers with HTTP 403, and Mladi zmaji
returns its day pages without events, so both publish 0 there. Both still work from a home connection. These sites
choose to turn away data-centre traffic, and the scraper respects that rather than working around it. Their events
reach the feed only from a local run (`npm run scrape`, then commit and push `data/`).

### Dropped or not included

| Source | Why |
| --- | --- |
| Mestna knjižnica Ljubljana (mklj.si) | Its `robots.txt` blocks Anthropic's crawler (`ClaudeBot`), so the AI assistant that built this did not open its pages. Its rules for other bots (`*`) do not block this scraper; an adapter can be added by hand later. |
| Visit Ljubljana (visitljubljana.com) | Same: `robots.txt` blocks Anthropic's agents (`ClaudeBot`, `anthropic-ai`, `Claude-Web`), so it was not inspected. Its `*` rules allow other bots. |
| Napovednik (napovednik.com) | Listings load through `/api/`, which `robots.txt` disallows; the server-rendered HTML holds only a handful of items, so it cannot be parsed reliably. |
| Pritličje (pritlicje.si) | Its WordPress site does not expose events through the REST API, and the HTML is built by a page builder without stable structure. |
| BIC Ljubljana, KGBL | Checked for cooking/creative workshops: they list school programmes and music seminars, not public one-off events. |

## Output format

```jsonc
{
  "version": 1,
  "timeZone": "Europe/Ljubljana",
  "events": [
    {
      "id": "3f2a…",                 // sha256(source | url | start), first 16 hex chars
      "title": "Delavnica keramike",
      "description": "Short text, at most 280 characters",
      "start": "2026-12-03T16:00:00.000Z",  // UTC; all-day events start at local midnight
      "end": "2026-12-03T18:00:00.000Z",    // or null
      "allDay": false,
      "venue": "Center Rog · Keramičarski lab",
      "address": "Trubarjeva cesta 72, Ljubljana",
      "price": 8,                    // lowest EUR price, 0 = free, null = unknown
      "isFree": false,
      "priceText": "8 €",
      "category": "creative",        // creative | culinary | reading
      "source": "Center Rog",
      "sourceUrl": "https://center-rog.si/program/",
      "url": "https://center-rog.si/program/…",
      "registrationUrl": null
    }
  ]
}
```

`events.json` deliberately has no timestamp, so an unchanged day produces no commit. The scrape time is in `meta.json`.

## Adding a source

1. Create `src/adapters/<name>.ts` exporting an `Adapter` (`id`, `name`, `homepage`, `fetch(http, window)`) that returns
   raw events (title, local date/time, venue, price text, label, description, URL). Use the provided `http` client so
   robots.txt and delays are respected.
2. Add it to `src/sources.ts` and run `node src/index.ts --only=<id> --verbose`.

## License

MIT
