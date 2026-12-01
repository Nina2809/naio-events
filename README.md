# naio-events

A scraper for **events in Ljubljana for an adult aged 25–30**. It feeds the Ljubljana tab of the NAIO planner app,
which downloads the files in `data/` from this repository.

- **Creative**, **Culinary**, **Talks & learning** (key `reading`) and **Book clubs** (key `bookclubs`): free or up to
  15 €. Unknown prices are kept.
- **Concerts**: non-classical only (pop, rock, indie, electronic, hip-hop, jazz/world, singer-songwriter, tribute acts),
  any price, always shown. Free December concerts on the squares are included.
- **Specials**: festivals, weeks, months and seasons (December v Ljubljani, CoFestival, Animateka …), any price.
- **Not included:** anything for children, families, pupils, teens (12–16) or seniors only; story hours; music-school
  concerts; children's and school choirs; classical music. The rules are in [`rules.json`](#rules-rulesjson).

Files:

| File | Written by | What |
| --- | --- | --- |
| `data/events.json` | Scrape (6-hourly) | Published events, today + 62 days, sorted by start. |
| `data/specials.json` | Scrape | Specials running now or starting within 60 days, with the IDs of their events. |
| `data/rules.json` | Scrape | A copy of `rules.json`; the app applies its blocked rules again before display. |
| `data/meta.json` | Scrape (+ Book clubs: `bookclubsCheckedAt`) | `fetchedAt`, `checkedAt`, `status`, `rulesVersion`, per-source counts, excluded-by-rule counts, the quality gate, MKLJ coverage, notices; `bookclubsCheckedAt` = last hourly book-club check. |
| `data/bookclubs.json` | Book clubs (hourly) | Upcoming book-club meetings (today + 120 days) with book, author, library, time, and announcement history (see [Book-club data](#book-club-data)). |
| `rules.json` | You | Who the feed is for: audiences, types, blocked keywords and series, allowed venues, minimums, December pages. |
| `specials.curated.json` | You | Recurring programmes (see [Editing specials](#editing-specials)). |

## How updates work

- **Scrape, every 6 hours** (`.github/workflows/scrape.yml`, 00:23/06:23/12:23/18:23 UTC, about 10–15 minutes):
  unit tests → scrape → **quality gate** (`npm run test:relevance`) → commit `data/` (`data: update <ISO time>`).
- **Book clubs, every hour** (`.github/workflows/bookclubs.yml`, at :41, 3–6 minutes): merge tests
  (`npm run test:bookclubs`; a failure stops the run, nothing is committed) → scan only MKLJ book clubs → merge with the
  previous file → commit `data/bookclubs.json` only when a meeting changed, and `meta.json → bookclubsCheckedAt` on
  every run → one push listing new meetings and new or changed books
  (see [Book-club notifications](#book-club-notifications-ntfy)).
- **Manual run:** on GitHub, **Actions → Scrape → Run workflow** (or **Book clubs → Run workflow**), branch `main`.
  From a terminal: `gh workflow run scrape.yml && gh run watch`.
- **The two workflows never write the same data.** Scrape writes `events.json`, `specials.json`, `rules.json` and
  `meta.json` (keeping `bookclubsCheckedAt`); Book clubs writes `bookclubs.json` and only the `bookclubsCheckedAt`
  field of `meta.json`, re-applied on top of the newest `main` on every push attempt. Each has its own concurrency
  group, so one never cancels the other.
- **Rebuilt from scratch.** Every run generates `events.json` and `specials.json` anew. `bookclubs.json` is rebuilt from
  the scrape too, but merged with the previous file for its history fields (below).
  The app replaces its saved copy with the downloaded files, so removed events also disappear from the phone.
- **`meta.json` changes on every run** (`checkedAt`). `fetchedAt` moves only when events, specials or rules change,
  and the app downloads the events only then. When `rulesVersion` changes, the app downloads `rules.json` and
  re-filters its saved events at once.
- **When GitHub skips the schedule.** GitHub delays or drops scheduled runs under load, worst at the top of the hour
  (30 Nov 2026: Book clubs never ran on its `:25` schedule; Scrape ran 2 of 4 times, 4–5 h late). So the crons are off
  the hour, and each workflow checks the other at its end (`src/run-alert.ts watchdog`): Book clubs starts Scrape if
  Scrape's newest run is over 8 h old, and Scrape starts Book clubs after 3 h. The run page then shows a warning.
- **When a run breaks.** If a **scheduled** run fails and the previous scheduled run of the same workflow failed too,
  `src/run-alert.ts alert` pushes **"NAIO scraper failed: <workflow> · step "<name>" · N scheduled runs in a row"** to the
  same ntfy topic as the book clubs (secret `NTFY_TOPIC`), with a link to the run. While it keeps failing it reminds
  once a day. One successful run resets it; there is no state file. A single source failing does not fail the run (it
  shows as a warning and in `meta.json → problems`); the quality gate does.
- **raw.githubusercontent.com caches files for up to ~5 minutes**, so a refresh right after a run may see the old copy.

### Keep the last good data

`events.json` and `specials.json` are **not** replaced, and `meta.json` says why (`status: "partial"` or `"failed"`,
`problems`), when:

- every source fails, or a required source (Center Rog, MGML, Cankarjev dom) fails completely;
- a run finds fewer than half as many events as the previous one;
- the **quality gate** fails: an event or special in the output matches a blocked keyword, series, type or audience,
  or a source is below its minimum (`rules.json → minimums`, e.g. MKLJ ≥ 20 events in the next 30 days).

The generated output of every run is in `.cache/candidate/` (not committed). If `npm run test:relevance` fails in
GitHub Actions, the workflow restores `data/`, records the failure in `meta.json`, commits only `meta.json`, and the run
is marked failed. The app keeps showing the previous events, never an empty list.

## Rules (`rules.json`)

One file, read by the scraper on every run, by the tests, and (as `data/rules.json`) by the app. **Bump `version` on
every change** (e.g. `2026-12-02.1`): the app re-filters its saved events when it changes. Keywords are matched
case- and diacritics-insensitively at the start of a word (`filharmoni` matches *Filharmonija*, *filharmonije*).

| Key | What it does |
| --- | --- |
| `horizonDays` | `events` 62, `bookClubs` 120 (or until `bookClubsStopAfterEmptyDays` = 21 days in a row without any MKLJ event), `specialsAhead` 60. |
| `audience` | MKLJ audiences: `keep` (Odrasli, plain Mladi), `keepWhenOnly` (Tujci), `block` (children, families, pupils, Mladi (12-16), seniors). |
| `blockedTypes` | MKLJ types that are never shown: Ura pravljic, Igralna ura s knjigo, Voden obisk knjižnice. |
| `typeCategories` | MKLJ type → category. `workshop` (Delavnica) becomes Culinary or Creative by `workshopKeywords`, else Talks & learning. |
| `blockedKeywords` | Groups with `appliesTo: "concerts"`: `classical` (orkester, simfoni, filharmoni, komorn, kvartet, recital, opera, violin …) and `school` (glasbena šola, music school, pevski zbor, otroški zbor …). |
| `childrenKeywords` | For sources without audience tags: *za otroke, družinska, pravljic, za starejše …* (unless adults are named too). |
| `blockedSeries` | Removed in every category and as specials: Festival Ljubljana Christmas Concerts (music schools), Mladi virtuozi / Young Virtuosi, Cellofest, Slovenska filharmonija series (Kromatika, FKK), (Ne)Klasično. A `source`/`sourceName` limits an entry to one source. |
| `allowedVenues` | Venues that are almost always relevant (Kino Šiška, Cvetličarna, Stožice, Orto bar, Channel Zero, Gala hala, Menza pri koritu, K4, Tobačna 001, Pritličje, the December squares). There only the title and the source's label are checked against blocked keywords, not the description. |
| `minimums` | Quality gate: published events per source within `days`. |
| `decemberSquares` | Visit Ljubljana's square pages for the December concerts. |

Other rules (in code):

- **Price:** explicit amounts win; the lowest amount is the price. With no amount, *brezplačno, vstop prost, free entry …*
  mean free. Creative, Culinary, Talks & learning and Book clubs over 15 € are dropped; Concerts and Specials keep any
  price. Unknown prices are kept (`price: null`).
- **MKLJ:** kept or dropped **only** by its own type and audience tags. An adult library event is never dropped for a
  missing keyword. MKLJ events are free (`priceText: "Free (library)"`) unless the detail page names a fee.
- **Other sources:** keyword categories (title ×3, the source's label ×2, description ×1, at least 2 points). Concerts
  come from concert venues or a title/label saying *koncert / concert / glasba / music*. Opera, ballet and theatre are
  not concerts.
- **De-duplication:** same title + local date + venue; the higher-priority source (order in `src/sources.ts`) wins.
- **Politeness:** every request checks the site's `robots.txt` (the `naio-events` group, otherwise `*`), at least 1.5 s
  between requests to one host (more if `Crawl-delay` asks), never two requests to one host at once, 25 s timeout. The
  scraper identifies itself as `naio-events/1.0 (personal, non-commercial event digest; +https://github.com/<owner>/naio-events)`.

## Book-club data

Each meeting in `data/bookclubs.json` (`version: 2`) has, besides date, time, library, room, title and URL:

| Field | Meaning |
|---|---|
| `id` | Stable id from the MKLJ URL slug (`domacica-nekadilci-brez-otrok`; recurring events add the date, `nemski-bralni-krog-za-odrasle-14-2026-12-01`). |
| `startTime`, `venue` | Same as `time`; library plus room. |
| `bookTitle`, `bookAuthor` | `null` while the book is not announced. |
| `bookKey` | `booktitle\|bookauthor`, lower case, no diacritics; `null` without a book. The app's "New" uses `id` + `bookKey`. |
| `firstSeenAt` | When the meeting first appeared in our data. |
| `bookAnnouncedAt` | When the current `bookKey` was first seen; `null` without a book. |

Every hour (`mergeBookClubs` in `src/bookclubs.ts`): each scraped meeting is matched to the previous file by `id`
(files from before `bookKey` by URL + date, so the switch to slug ids announced nothing). A new id gets
`firstSeenAt = now`; a book that appears or changes gets `bookAnnouncedAt = now`; an unchanged book keeps its time.
Every book-club detail page is read again on every run (no "no book yet" is cached), with its own budget of 300
pages; if a page cannot be read, a book seen before is kept rather than "lost" and re-announced. Meetings before today
(Europe/Ljubljana, so today's stay until midnight) and meetings no longer on the site are removed.

Simulate locally without touching `data/` or sending anything:

```sh
npm run bookclubs -- --previous /tmp/previous.json --out /tmp/next.json --dry-run   # prints the push it would send
npm run bookclubs:notify -- --dry-run                                               # the push for the last real scan
```

## Book-club notifications (ntfy)

The app alone cannot notify reliably (no server; iOS background refresh is unpredictable), so the hourly
**Book clubs** workflow pushes a notification through [ntfy](https://ntfy.sh) — free, no account, no server —
for a **new meeting** or a **new or changed book** — one push per run listing the changes, none when nothing changed:

> **Bralni klubi: 1 nova knjiga**
> Nova knjiga: "Nekadilci brez otrok" – Nika Nikolič, Knjižnica Domžale, 9. 12.

Tapping it opens the event page (or the MKLJ events list for several changes). The app also shows a "New" badge on
Book clubs and a local notification on its next refresh.

### Set it up (once, about 5 minutes)

1. **Pick a topic name.** Anyone who knows the name can read and send messages on that topic, so make it long and
   random, e.g. run `openssl rand -hex 16` in a terminal and use `naio-bookclubs-<that output>`.
2. **Store it as a GitHub secret.** On GitHub: this repository → **Settings → Secrets and variables → Actions → New
   repository secret**. Name: `NTFY_TOPIC`, value: the topic name. (From a terminal: `gh secret set NTFY_TOPIC`, then
   paste the name.) Never commit the name to the repository.
3. **Install ntfy on the iPhone:** App Store → search **ntfy** (by Philipp Heckel, free) → install → open it and allow
   notifications.
4. **Subscribe:** in the ntfy app tap **+**, enter the topic name exactly, leave the server as `https://ntfy.sh`, and tap
   **Subscribe**.
5. **Test it:** on GitHub, **Actions → Book clubs → Run workflow**, tick **Only send a test notification**, and run.
   Within a few seconds the phone shows "NAIO test notification". (From a terminal:
   `gh workflow run bookclubs.yml -f test_notification=true`.)

Notes:

- The first run with an empty `data/bookclubs.json` records every meeting without notifying. After that each run with
  changes sends one push. More than 15 changes at once (e.g. after a parser change) send a short summary instead.
- Notifications go out only after the commit is pushed, so a failed run never announces a change twice.
- Without the `NTFY_TOPIC` secret the job still updates `data/bookclubs.json`; it just skips the notifications.
- To stop notifications, unsubscribe in the ntfy app, or delete the secret.

## December concerts on the squares

`src/adapters/mol-december.ts` (UPDATES-3) reads the City of Ljubljana's article
[Ljubljana s prižigom luči vstopa v praznični čas](https://www.ljubljana.si/sl/aktualno/novice/ljubljana-s-prizigom-luci-vstopa-v-praznicni-cas-2),
section **Glasbeni program**: a paragraph with the square in bold ("Na **Kongresnem trgu**"), then a list of
`date performers` ("14. 12. Plateau", "14., 15. in 16. 12. …", "1. 1. Queen Sensation"). Each date becomes **one free
concert per square**, category Concerts, linked to the special *December v Ljubljani*. The season year comes from the
article's date. School and children's items are removed by `rules.json` (keywords `osnovnosolc`, `pevskih zbor`, …).

- **Times:** the article only gives 21:00 for New Year's Eve. Other times come from Visit Ljubljana's square pages
  (`rules.json → decemberSquares.pages`), only when they show the **current** season (each header range has its own time,
  e.g. Novi trg 14 Dec 18:00, 15–25 Dec 19:00). Otherwise the event has `"timeKnown": false` and the app shows
  "Evening · time TBA".
- **Pogačarjev trg:** the article names no performers. While its Visit Ljubljana page is not current, the feed has one
  multi-day special *Concerts on Pogačarjev trg* (`"parent": "december-v-ljubljani"`). When the page is current, its
  per-day lines become single concerts and the placeholder disappears.
- **Visit Ljubljana refuses GitHub Actions (HTTP 403).** A run where all its pages answer saves the parse to
  `data/december-visitljubljana.json`; a run where all are refused uses that snapshot (same season only).
  `meta.json → notices` says which (`Visit Ljubljana: live | snapshot of … | unavailable`).
- **Fallback:** `specials.curated.json → december2026Concerts` holds the same programme by hand. The adapter output wins
  on date + square; the curated entries fill gaps, and are used alone when the article cannot be read
  (notice `mol-december: curated fallback (…)`).
- Outside November–January the adapter does nothing. For next season, update the article URL (`MOL_ARTICLE`) and the
  curated list.

## Run it locally

Requires Node.js 24 or newer (TypeScript runs natively, no build step).

```sh
npm install
npm test                  # unit tests: MKLJ, relevance, December concerts, book clubs, prices, specials
npm run test:relevance    # relevance fixtures + live check of the last generated output (.cache/candidate or data/)
npm run scrape            # writes data/*.json (~10–15 min)
npm run bookclubs         # book clubs only: writes data/bookclubs.json and .cache/new-bookclubs.json
NTFY_TOPIC=… npm run bookclubs:test-notify   # one test push
node src/index.ts --only=cvetlicarna,stozice --verbose   # try a few sources; prints events; writes nothing to data/
```

## Sources

| Source | How it is read |
| --- | --- |
| [Mestna knjižnica Ljubljana](https://www.mklj.si/dogodki/) | WordPress + The Events Calendar. `/dogodki/YYYY-MM-DD/` ignores the date (checked on every run), so the adapter pages through `/dogodki/seznam/stran/N/` (~10 events, about one day, per page) and reads the REST API `/wp-json/tribe/events/v1/events`. Dates come only from occurrence URLs (`/dogodek/<slug>/<date>/`), JSON-LD, the API or a written date with a year. Type (*Vrsta*) and audience (*Ciljna skupina*) tags decide; a card without tags is completed from its detail page. `meta.json → sources[mklj].diagnostics` shows the mode, `datedBy`, list pages and the API result. |
| [Center Rog](https://center-rog.si/program/) | Workshop + event listings, then each detail page; multi-day programmes become Specials. |
| [MGLC](https://mglc.si/sl/dogodki/), [MGML](https://mgml.si/sl/dogodki/), [Moderna galerija](https://www.mg-lj.si/si/dogodki/), [Etnografski muzej](https://www.etno-muzej.si/sl/dogodki/delavnice), [Ljubljanski grad](https://www.ljubljanskigrad.si/sl/dogodki/), [Kersnikova](https://kersnikova.org/) | Listings + detail pages. |
| [Cankarjev dom](https://www.cd-cc.si/koledar) | Calendar JSON API; concerts → Concerts (classical removed by the rules). |
| [Kino Šiška](https://www.kinosiska.si/dogodek) | Listing + event page for prices; *Glasba* → Concerts. |
| [Kinodvor](https://www.kinodvor.org/spored/), [Mladi zmaji](https://mladizmaji.si/program/) | Answer GitHub's servers with 403 / empty pages, so they publish only from a local run. |
| [Mestna občina Ljubljana](https://www.ljubljana.si/sl/aktualno/dogodki) | City events; *December v Ljubljani* tags link to that special. |
| [Festival Ljubljana](https://www.ljubljanafestival.si/en/events-calendar/) | Music calendar; its Christmas Concerts (music schools) and Young Virtuosi series are removed by the rules. |
| [Cvetličarna](http://www.cvetlicarna.info/si/423/Koledar.aspx), [Arena Stožice](https://www.sport-ljubljana.si/en/events/) | Concert calendars (no prices listed: "Price unknown"); sport at Stožice is dropped. |
| [Slovenska kinoteka](https://kinoteka.si/spored/) | Cycles → Specials; screenings only with a talk. |
| [Mestna občina Ljubljana](https://www.ljubljana.si/sl/aktualno/novice/ljubljana-s-prizigom-luci-vstopa-v-praznicni-cas-2) December article | December concerts on the squares (above). |
| [Visit Ljubljana](https://www.visitljubljana.com/) square pages | Times and Pogačarjev trg's line-up for the December concerts, when current. |

**About MKLJ and Visit Ljubljana.** Both sites' `robots.txt` name Anthropic's crawler (`ClaudeBot`), so the AI assistant
that wrote these adapters did not open them. Their `*` rules allow this scraper, which fetches them from GitHub
Actions. The fixtures in `test/fixtures/mklj/` and the Visit Ljubljana ones in `test/fixtures/december/` are
**synthetic**: they follow the structure described in the specs. `test/fixtures/december/mol-2026.html` is a real copy
of the City of Ljubljana article (ljubljana.si allows all crawlers), saved on 1 Dec 2026. To test against the real markup, save a page from a browser over a fixture and run `npm test`.
After every run, `meta.json → coverage.mklj` compares, for 7 sample days, the event links on the day page with the cards
read (`links` vs `cards`) and the adult events on the page with those in the feed (`onSite` vs `inFeed`).

**Not included:** Napovednik (listings come from a robots-disallowed `/api/`), Kulturnik (`/events/` disallowed; HTTP 502
on 29 Nov 2026), Knjigarna Konzorcij (no reachable programme page on 30 Nov 2026), Pritličje / BIC / KGBL (no parsable
programme). Slovanska knjižnica is an MKLJ branch, so its book clubs come with MKLJ.

## Output format

```jsonc
// data/events.json
{
  "version": 2,
  "timeZone": "Europe/Ljubljana",
  "events": [
    {
      "id": "3f2a…",                 // sha256(source | url | start), first 16 hex chars
      "title": "Izgorelost: na polno do praznega (Matej Lukman)",
      "description": "At most 280 characters",
      "start": "2026-12-17T17:00:00.000Z",  // UTC; all-day events start at local midnight
      "end": "2026-12-17T18:30:00.000Z",    // or null
      "allDay": false,
      "venue": "MKLJ · Knjižnica Otona Župančiča",
      "address": null,
      "price": 0, "isFree": true, "priceText": "Free (library)",
      "category": "reading",         // creative | culinary | reading (Talks & learning) | bookclubs | concerts
      "source": "Mestna knjižnica Ljubljana",
      "sourceUrl": "https://www.mklj.si/dogodki/",
      "url": "https://www.mklj.si/dogodek/izgorelost-na-polno-do-praznega-matej-lukman/",
      "registrationUrl": null,
      "specialId": null,             // id of the special it belongs to, if any
      "series": "Borza zdravja",     // the source's series or special name, for "Hide this series"
      "tags": { "type": "Delavnica", "audience": ["Odrasli"] }  // MKLJ only
    }
  ]
}

// data/bookclubs.json
{
  "version": 1, "generatedAt": "…", "rulesVersion": "2026-11-30.1", "timeZone": "Europe/Ljubljana",
  "bookClubs": [
    {
      "id": "…", "title": "Domačica. Nekadilci brez otrok",
      "groupName": "Domačica", "bookTitle": "Nekadilci brez otrok", "bookAuthor": "Nika Nikolič",
      "bookConfidence": "title",     // title | description | unknown ("Book not announced yet")
      "library": "Knjižnica Šiška", "room": "Čitalnica",
      "date": "2026-12-17", "time": "18:00", "endTime": "19:30", "start": "2026-12-17T17:00:00.000Z",
      "facilitator": "Maja Novak", "registration": "https://…", "url": "https://www.mklj.si/dogodek/…",
      "source": "Mestna knjižnica Ljubljana", "firstSeenAt": "2026-11-30T10:25:00.000Z"
    }
  ]
}

// data/meta.json
{
  "schemaVersion": 3,
  "rulesVersion": "2026-11-30.1", "rulesHash": "3ad45c32",
  "status": "ok",                    // ok = published; partial/failed = previous events kept (see problems)
  "fetchedAt": "…", "checkedAt": "…",
  "window": { "from": "2026-11-30", "to": "2027-01-31" },
  "total": 180, "found": 180,
  "byCategory": { "creative": 0, "culinary": 0, "reading": 0, "bookclubs": 0, "concerts": 0 },
  "excludedByRule": { "audience": 0, "type": 0, "series:festival-ljubljana-christmas-concerts": 18, "classical:sopran": 1 },
  "rebuilt": true,
  "gate": { "ok": true, "counts": { "mklj": 0 }, "failures": [] },
  "specials": { "total": 8, "runningNow": 4, "undated": 16, "past": 1, "blocked": 2 },
  "problems": [],
  "notices": ["mol-december: article (25 concerts); Visit Ljubljana: live"],
  "coverage": { "mklj": { "match": true, "sample": [{ "date": "…", "links": 0, "cards": 0, "onSite": 0, "inFeed": 0 }] } },
  "sources": [{ "id": "mklj", "found": 0, "kept": 0, "published": 0, "dropped": { "audience": 0, "type": 0 } }]
}
```

`dropped` reasons per source: `price`, `audience`, `type`, `category`, `duplicate`, `parse` (a card that could not be
read), `window`, and `rule:<rule>` (a blocked keyword or series from `rules.json`).

## Editing specials

`specials.curated.json` has two parts: `specials`, a list of recurring Ljubljana programmes, and
`december2026Concerts`, the December square concerts (see above). Edit it on GitHub (pencil icon) or locally, then
commit; the next run publishes it. **Check the dates every year.** One entry of `specials`:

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
  "groupBy": "venue",                  // optional: the app groups this special's events by venue
  "verified": "2027-05-02, organiser's site",
  "note": "Every June."
}
```

- An entry with `start`/`end` set to `null` is skipped, unless a source finds the programme itself. It then takes the
  source's dates, or the first and last day of its linked events.
- Events link to a special when their source names it, or when the event title contains one of the aliases.
- A special whose name matches `rules.json → blockedSeries` is never published.
- `npm test` validates the file, so a typo fails the run instead of publishing a broken special.

## Adding a source

1. Create `src/adapters/<name>.ts` exporting an `Adapter` (`id`, `name`, `homepage`, `fetch(http, window)`). It returns raw
   events (title, local date/time, venue, price text, label, description, URL, optional `category`, `typeTag`,
   `audienceTags`, `special`, `series`) or `{ events, specials, dropped, diagnostics }`. Use the provided `http` client so
   robots.txt and delays are respected.
2. Add it to `src/sources.ts` and run `node src/index.ts --only=<id> --verbose`.
3. Add a fixture test, and a minimum in `rules.json` if the source matters.

## License

MIT
