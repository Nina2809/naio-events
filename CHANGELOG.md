# Changelog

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
