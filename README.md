# naio-events

A scraper for **events in Ljubljana** for people around 25–30. It feeds the Ljubljana tab of the NAIO planner app,
which downloads the files in `data/` from this repository.

- **Creative**, **Culinary** and **Reading & talks**: free or up to 15 €. Unknown prices are kept.
- **Concerts**: any price, always shown (presale/door, or "Price unknown").
- **Specials**: festivals, weeks, months and seasons (December v Ljubljani, CoFestival, Animateka …), any price.

Files:

- `data/events.json`: the published events (today + 45 days), sorted by start time.
- `data/specials.json`: specials running now or starting within 60 days, with the IDs of their events.
- `data/meta.json`: when the data last changed (`fetchedAt`), when it was last checked (`checkedAt`), the run status,
  and the per-source coverage report.
- `specials.curated.json`: the hand-edited list of recurring programmes (see [Editing specials](#editing-specials)).

## How updates work

- **Schedule:** GitHub Actions runs `.github/workflows/scrape.yml` **every 6 hours** (00:00, 06:00, 12:00 and 18:00 UTC).
  It installs, runs the tests, scrapes, and commits `data/` with the message `data: update <ISO time>`.
- **Manual run:** on GitHub, open **Actions → Scrape → Run workflow** (branch `main`). From a terminal:
  `gh workflow run scrape.yml && gh run watch`. A run takes about 15–20 minutes, mostly because MKLJ asks for 20 s
  between requests.
- **`meta.json` changes on every run** (`checkedAt`), so the app can show when the data was last checked.
  `events.json` and `specials.json` are rewritten only when their content changes, and `fetchedAt` moves only then.
  The app compares `fetchedAt` with its saved copy and downloads the events only when it is newer.
- **The last good data is kept.** If every source fails, if a required source (Center Rog, MGML, Cankarjev dom) fails
  completely, or if a run finds fewer than half as many events as the previous one, the previous `events.json` and
  `specials.json` stay. `meta.json` then says `"status": "partial"` (or `"failed"`) and lists the problems.
  The app keeps showing the old events, never an empty list.
- **raw.githubusercontent.com caches files for up to ~5 minutes**, so a refresh right after a run may still see the
  previous copy.
- **Local run:** `npm run scrape`, then commit and push `data/`. Kinodvor and Mladi zmaji only answer home
  connections (see below), so a local run is the only way their events reach the feed.

## Run it locally

Requires Node.js 24 or newer (TypeScript runs natively, no build step).

```sh
npm install
npm test             # price, category, audience, specials, MKLJ fixture and robots.txt rules
npm run scrape       # writes data/*.json (~15–20 min with MKLJ, ~2 min without)
node src/index.ts --skip=mklj                         # everything except MKLJ (writes data/)
node src/index.ts --only=cvetlicarna,stozice --verbose  # try a few sources; prints events and specials; writes nothing
```

## Rules

- **Window:** events from today through 45 days ahead (Europe/Ljubljana). Specials that run now or start within 60 days.
  Multi-week runs (exhibitions, courses) are not events. A source's multi-day festival or programme becomes a Special.
- **Price:** explicit amounts win; the lowest amount is the price (e.g. a presale or student ticket). With no amount,
  words like *brezplačno, vstop prost, prost vstop, brez vstopnine, free entry* mean free. Creative, Culinary and
  Reading & talks over 15 € are dropped. Concerts and Specials keep any price. Unknown prices are kept (`price: null`).
- **Categories:** when a source has structured tags (MKLJ), they decide (see below). Otherwise Slovenian/English
  keyword stems are scored: title ×3, the source's label ×2, description ×1, and at least 2 points are needed.
  Culinary wins ties, then Creative, then Reading & talks. Guided tours, lectures, panels, gallery openings and
  screenings with a talk count as Reading & talks. **Concerts** come from concert venues (Cvetličarna, Stožice concerts,
  Festival Ljubljana music, Kino Šiška "Glasba"), or from a title or label that says *koncert / concert / glasba / music*.
  Opera, ballet and theatre are not concerts.
- **Audience:** events clearly for children, families or seniors are dropped (*za otroke, družinska, pravljična ura,
  za mlada ušesa, 65+, "od 8 do 15 let", "(3+)"* …) unless adults or young people are explicitly included too.
- **Structured tags (MKLJ, UPDATES A3):** kept when the audience includes *Odrasli* or *Mladi*. Dropped when the audience is
  only children/families/pupils/seniors, or the type is *Ura pravljic*. Types map as follows:
  *Predavanje, Pogovor, Predstavitev knjige, Bralna skupina, Literarni večer, Bralni klub, Projekcija, Razstava* → Reading & talks.
  *Delavnica* → Creative, or Culinary when the title or teaser mentions *kuh, peči, peka, recept, fermentac, degustac*.
  MKLJ events are free (`priceText: "Free (library)"`).
- **De-duplication:** same title + local date + venue; the higher-priority source (order in `src/sources.ts`) wins and
  the drop is counted as `duplicate` for the other source.
- **Politeness:** every request checks the site's `robots.txt` (the `naio-events` group, otherwise `*`). There is at
  least 1.5 s between requests to the same host (more if `Crawl-delay` asks; MKLJ asks 20 s), and requests to one host
  never overlap, even though sources run in parallel. Requests time out after 25 s. The scraper identifies itself as
  `naio-events/1.0 (personal, non-commercial event digest; +https://github.com/<owner>/naio-events)`, and responses are
  fetched once per run. A failing source is logged in `meta.json` and the others still publish.

## Sources

Checked on 29 November 2026. "Published" is that day's local run (`--skip=mklj`): events left after all filters.

| Source | How it is read | Published |
| --- | --- | ---: |
| [Mestna knjižnica Ljubljana](https://www.mklj.si/dogodki/) *(new, see note)* | One **day page** per day (`/dogodki/YYYY-MM-DD/`) for the whole window; type and audience tags decide. | runs on GitHub |
| [Center Rog](https://center-rog.si/program/) | Workshop + event listings, then each detail page. Multi-day events and series ("Rogove praznične ustvarjalnice: …") become Specials. | 6 |
| [MGLC](https://mglc.si/sl/dogodki/) | Listing (date/time in the URL), detail page for venue and price. | 1 |
| [MGML](https://mgml.si/sl/dogodki/) | Listing with type and audience; detail page for price. | 33 |
| [Moderna galerija](https://www.mg-lj.si/si/dogodki/) | Events and *napovednik* listings. | 2 |
| [Kersnikova](https://kersnikova.org/) | WordPress REST API; single-day events only. | 0 |
| [Slovenski etnografski muzej](https://www.etno-muzej.si/sl/dogodki/delavnice) | Workshop and event listings, detail page for price. | 1 |
| [Ljubljanski grad](https://www.ljubljanskigrad.si/sl/dogodki/) | Events listing. | 0 |
| [Cankarjev dom](https://www.cd-cc.si/koledar) | Calendar JSON API with price and free-entry flag; concerts → Concerts. | 41 |
| [Kino Šiška](https://www.kinosiska.si/dogodek) | Listing + event page for prices. *Glasba* → Concerts (presale/walk-up price); runs like "27. 11. – 04. 12." → Specials. | 8 |
| [Kinodvor](https://www.kinodvor.org/spored/) | Screenings with a talk, lecture or workshop. | 3 |
| [Mladi zmaji](https://mladizmaji.si/program/) | One programme page per day; relevance from title and topic tags; audience text. | 23 |
| [Mestna občina Ljubljana](https://www.ljubljana.si/sl/aktualno/dogodki) | City events listing; events tagged *December v Ljubljani* link to that Special. | 6 |
| [Festival Ljubljana / Križanke](https://www.ljubljanafestival.si/en/events-calendar/) *(new)* | Calendar pages (music only) + event page for time; each event's series becomes a Special. | 20 |
| [Cvetličarna](http://www.cvetlicarna.info/si/423/Koledar.aspx) *(new)* | Calendar with schema.org markup; the site lists no prices ("Price unknown"). | 10 |
| [Arena Stožice / Šport Ljubljana](https://www.sport-ljubljana.si/en/events/) *(new)* | Events page; only cards marked `koncert` (sport matches, FNC etc. dropped). No prices listed. | 4 |
| [Slovenska kinoteka](https://kinoteka.si/spored/) *(new)* | Highlighted cycles with date ranges → Specials; screenings only with a talk. | 8 |

Total on 29 November 2026 (without MKLJ): 166 events (28 Creative, 11 Culinary, 57 Reading & talks, 70 Concerts) and
8 specials.

**MKLJ note.** mklj.si's `robots.txt` names Anthropic's crawler (`ClaudeBot`), so the AI assistant that wrote this
adapter did not open the site. The parser follows the structure described in UPDATES.md: cards with a title, a
date/time line, a branch, a type tag and audience tags. It is strict: a card without a type or an audience tag is counted
as `parse` and not guessed. `test/fixtures/mklj-day.html` is a **synthetic** page of that shape. For a real check,
save a day page from a browser over that file and run `npm test`, then look at `meta.json → sources → mklj` after the
next run. The site's `*` rules allow this scraper, and its 20 s crawl delay is respected.

**From GitHub Actions:** Kinodvor answers GitHub's servers with HTTP 403, and Mladi zmaji returns its day pages without
events, so both publish 0 there. These sites choose to turn away data-centre traffic, and the scraper respects that.

### Not included

| Source | Why |
| --- | --- |
| Visit Ljubljana (visitljubljana.com, incl. the weekly/two-week PDF exports and MOL's monthly *Napovednik* PDFs hosted there) | `robots.txt` blocks Anthropic's agents by name (`ClaudeBot`, `anthropic-ai`), so the assistant did not inspect it. Its `*` rules allow other bots, so an adapter can be written by hand. December concerts on the squares come from the curated *December v Ljubljani* special and MOL's tagged events instead. |
| Napovednik (napovednik.com) | Listings load through `/api/`, which `robots.txt` disallows; the HTML holds only a handful of items. |
| Kulturnik (dogodki.kulturnik.si) | Returned HTTP 502 on 29 November 2026; `/events/` is disallowed by robots.txt. Retry later. |
| Pritličje, BIC Ljubljana, KGBL | No parsable public programme (see git history). |

## Output format

```jsonc
// data/events.json
{
  "version": 2,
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
      "category": "creative",        // creative | culinary | reading | concerts
      "source": "Center Rog",
      "sourceUrl": "https://center-rog.si/program/",
      "url": "https://center-rog.si/program/…",
      "registrationUrl": null,
      "specialId": null              // id of the special it belongs to, if any
    }
  ]
}

// data/specials.json
{
  "version": 1,
  "timeZone": "Europe/Ljubljana",
  "specials": [
    {
      "id": "december-v-ljubljani",
      "title": "December v Ljubljani",
      "kind": "month",               // week | month | festival | season
      "start": "2026-11-27",         // Ljubljana days, inclusive
      "end": "2026-12-31",
      "organizer": "Mestna občina Ljubljana",
      "venues": ["Kongresni trg", "…"],
      "description": "…",
      "url": "https://…",
      "image": null,
      "price": 0, "isFree": true, "priceText": "Free",
      "linkedEventIds": ["…"],
      "source": "specials.curated.json"
    }
  ]
}

// data/meta.json
{
  "schemaVersion": 2,
  "status": "ok",                    // ok = published; partial/failed = previous events kept
  // "problems" lists failing sources even when status is ok (e.g. Kinodvor's 403 on GitHub).
  "fetchedAt": "…",                  // when events/specials last changed
  "checkedAt": "…",                  // this run
  "window": { "from": "2026-11-29", "to": "2027-01-13" },
  "total": 166, "found": 166,
  "byCategory": { "creative": 28, "culinary": 11, "reading": 57, "concerts": 70 },
  "specials": { "total": 8, "runningNow": 4, "undated": 16, "past": 1 },
  "problems": [],
  "sources": [
    { "id": "mgml", "name": "…", "url": "…", "ok": true, "required": true, "pagesFetched": 37, "found": 36,
      "kept": 36, "published": 33, "dropped": { "duplicate": 3 }, "specials": 0, "ms": 56000 }
  ]
}
```

`dropped` reasons: `price`, `audience`, `category`, `duplicate`, `parse` (a card that could not be read), and `window`
(outside the 45 days).

## Editing specials

`specials.curated.json` is a list of recurring Ljubljana programmes. Edit it on GitHub (pencil icon) or locally, then
commit; the next run publishes it. **Check the dates every year.**

```jsonc
{
  "id": "junij-v-ljubljani",           // kebab-case, unique, never change it once published
  "title": "Junij v Ljubljani",
  "kind": "month",                     // week | month | festival | season
  "start": "2027-06-01",               // YYYY-MM-DD, or null while the dates are not announced
  "end": "2027-06-30",                 // set both start and end, or neither
  "organizer": "Festival Ljubljana",
  "venues": ["Kongresni trg"],
  "description": "Open-air evenings in June; all events are free.",
  "url": "https://…",                  // must start with https://
  "priceText": "Brezplačno",           // optional; "Brezplačno"/"Free" → Free tag, "od 10 €" → 10 €
  "aliases": ["Junij v Ljubljani"],    // names that link events and auto-found specials to this entry
  "verified": "2027-05-02, organiser's site",
  "note": "Every June."
}
```

- An entry with `start`/`end` set to `null` is skipped, unless a source finds the programme itself (CoFestival from
  Kino Šiška, Rogove praznične ustvarjalnice from Center Rog). It then takes the source's dates, or the first and last
  day of its linked events, and keeps the curated title and text.
- Events link to a special when their source names it (a Festival Ljubljana series, a MOL tag, a Center Rog title
  prefix), or when the event title contains one of the aliases (e.g. "CoFestival 2026 I …"), within its dates.
- `npm test` validates the file, so a typo fails the run instead of publishing a broken special.

## Adding a source

1. Create `src/adapters/<name>.ts` exporting an `Adapter` (`id`, `name`, `homepage`, `fetch(http, window)`). It returns raw
   events (title, local date/time, venue, price text, label, description, URL, optional `category`, `typeTag`,
   `audienceTags`, `special`) or `{ events, specials, dropped }`. Use the provided `http` client so robots.txt and
   delays are respected.
2. Add it to `src/sources.ts` and run `node src/index.ts --only=<id> --verbose`.

## License

MIT
