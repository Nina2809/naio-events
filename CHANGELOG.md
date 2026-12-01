# Changelog

## 2026-12-01 — Update 5 (book clubs)

- **Stable ids and announcement history** in `data/bookclubs.json` (`version: 2`): `id` from the MKLJ URL slug,
  `startTime`, `venue`, `bookKey`, `firstSeenAt`, `bookAnnouncedAt`. `mergeBookClubs` keeps the history across runs
  (matching older hash-id files by URL + date, so the switch announces nothing).
- Book-club detail pages are re-read every run with their own budget (300), so a later announcement or a changed book is
  picked up; a book is kept when its page fails once. Past meetings (Ljubljana date) and vanished ones are removed.
- **One ntfy push per run**, in Slovenian, only for new meetings and new or changed books; none without changes.
- `data/bookclubs.json` is committed only when a meeting changed (generatedAt ignored); `meta.json →
  bookclubsCheckedAt` is stamped on every run (Scrape keeps the field; the hourly job re-applies it on the newest
  `main`, Scrape rebases with `-X theirs`).
- `npm run test:bookclubs` (merge fixtures, fixed clock at 00:30/23:30 Ljubljana, Domačica regression) runs before the
  scan in CI; a failure commits nothing and the existing failure alert reports it. `--previous/--out/--dry-run` for
  local simulation; `bookclubs:notify -- --dry-run`.

## 2026-12-01 — Update 3

- **December concerts from the City of Ljubljana (`mol-december`).** New primary source: the MOL article's
  "Glasbeni program" section, one free concert per date per square (21 this season), linked to *December v Ljubljani*.
  School items are removed by `rules.json` (new school keywords `pevskih zbor`, `osnovnih sol` …; rules `2026-12-01.1`).
  Times come from Visit Ljubljana's square pages when they show the current season (otherwise `timeKnown: false`);
  Pogačarjev trg gets a multi-day placeholder special until its page is current. Replaces `december-squares` in the
  source list (its parser is reused). Fallback: `specials.curated.json → december2026Concerts`; the file is now
  `{ specials, december2026Concerts }`.
- Visit Ljubljana pages: each header range keeps its own time (Novi trg 14 Dec 18:00, 15–25 Dec 19:00).
- `data/december-visitljubljana.json`: last good Visit Ljubljana parse, used when the site refuses GitHub Actions.
- *December v Ljubljani* now ends on 1 Jan 2027, so Queen Sensation (1 Jan, Kongresni trg) is linked to it.
- **Run #8 (30 Nov, 16:28 UTC) failed** in "Unit tests": commit `f5f680a` was pushed with a failing MKLJ test (an
  audience filter list read as the event's tags, `test/mklj.test.ts:117`). `8c46cba`, pushed 48 s later, fixed it;
  runs #9–#11 passed.
- GitHub Actions: `actions/checkout@v7` and `actions/setup-node@v7` (Node 24; removes the Node 20 deprecation
  warning), Node 24 LTS as locally, a name on every step, failing sources as run warnings.
- Schedules: crons moved off the hour (Scrape `23 */6`, Book clubs `41 *`) because GitHub dropped them; each workflow
  starts the other if GitHub skipped it (`src/run-alert.ts watchdog`).
- ntfy alert "NAIO scraper failed: <reason>" after two failed scheduled runs in a row (`src/run-alert.ts alert`).
