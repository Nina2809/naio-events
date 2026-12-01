import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { counting, http, USER_AGENT } from './http.ts';
import { addDays, dedupe, ljubljanaToday, normalize, WINDOW_DAYS, type Rejection } from './rules.ts';
import { buildSpecials, validateCurated } from './specials.ts';
import { adapters } from './sources.ts';
import { lastScan } from './adapters/mklj.ts';
import { lastStatus as decemberStatus, snapshotToSave, VL_SNAPSHOT } from './adapters/mol-december.ts';
import { rules, rulesHash, RULES_TEXT } from './relevance.ts';
import { mkljCoverage } from './coverage.ts';
import { qualityGate } from './gate.ts';
import { CATEGORIES, type AdapterResult, type NormalizedEvent, type RawSpecial } from './types.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = join(ROOT, 'data');
/** This run's output before the gate decides; `npm run test:relevance` checks it. */
const CANDIDATE = join(ROOT, '.cache', 'candidate');
const verbose = process.argv.includes('--verbose');
const list = (flag: string) => process.argv.find((a) => a.startsWith(`--${flag}=`))?.slice(flag.length + 3).split(',');
const only = list('only');
const skip = list('skip') ?? [];
/** Publish only if at least this share of the previous event count is found (README → "Keep the last good data"). */
const MIN_SHARE = 0.5;
export const SCHEMA_VERSION = 3;

type SourceReport = {
  id: string;
  name: string;
  url: string;
  ok: boolean;
  required: boolean;
  pagesFetched: number;
  found: number;
  kept: number;
  published: number;
  dropped: Partial<Record<Rejection, number>>;
  specials: number;
  error?: string;
  diagnostics?: Record<string, unknown>;
  ms: number;
};

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function main() {
  const today = ljubljanaToday();
  const window = { from: today, to: addDays(today, WINDOW_DAYS) };
  console.log(`naio-events · ${window.from} → ${window.to} · ${USER_AGENT}`);
  const selected = adapters.filter((a) => (!only || only.includes(a.id)) && !skip.includes(a.id));

  // Sources run in parallel; politeness delays are per host, so each site still sees one request at a time.
  const results = await Promise.all(
    selected.map(async (adapter) => {
      const started = Date.now();
      const client = counting(http);
      const report: SourceReport = {
        id: adapter.id,
        name: adapter.name,
        url: adapter.homepage,
        ok: true,
        required: adapter.required ?? false,
        pagesFetched: 0,
        found: 0,
        kept: 0,
        published: 0,
        dropped: {},
        specials: 0,
        ms: 0,
      };
      let result: AdapterResult = { events: [] };
      try {
        const raw = await adapter.fetch(client, window);
        result = Array.isArray(raw) ? { events: raw } : raw;
      } catch (error) {
        // A failing source is logged and skipped; the others still publish.
        report.ok = false;
        report.error = (error as Error).message;
      }
      report.pagesFetched = client.pages();
      report.ms = Date.now() - started;
      for (const [reason, n] of Object.entries(result.dropped ?? {})) if (n) report.dropped[reason as Rejection] = n;
      if (result.diagnostics) report.diagnostics = result.diagnostics;
      console.log(`  ${report.ok ? '✓' : '✗'} ${adapter.id} done in ${Math.round(report.ms / 1000)} s`);
      return { adapter, report, result };
    }),
  );

  // Normalise in priority order, so de-duplication keeps the preferred source.
  const all: NormalizedEvent[] = [];
  const found: { source: string; special: RawSpecial }[] = [];
  for (const { adapter, report, result } of results) {
    report.found = result.events.length + Object.values(result.dropped ?? {}).reduce((a, n) => a + (n ?? 0), 0);
    report.specials = result.specials?.length ?? 0;
    for (const special of result.specials ?? []) found.push({ source: adapter.name, special });
    for (const event of result.events) {
      const outcome = normalize(event, adapter, window);
      if (typeof outcome === 'string') report.dropped[outcome] = (report.dropped[outcome] ?? 0) + 1;
      else {
        if (verbose) console.log(`    + [${outcome.category}] ${outcome.start.slice(0, 16)} ${outcome.priceText} · ${outcome.title}`);
        all.push(outcome);
        report.kept += 1;
      }
    }
  }
  const duplicates = new Map<string, number>();
  const events = dedupe(all, duplicates);
  const curated = validateCurated(JSON.parse(await readFile(join(ROOT, 'specials.curated.json'), 'utf8')));
  const { specials, skipped } = buildSpecials(curated, found, events, today);

  const reports = results.map(({ report }) => {
    const dup = duplicates.get(report.name);
    if (dup) report.dropped.duplicate = dup;
    report.published = events.filter((e) => e.source === report.name).length;
    return report;
  });
  for (const r of reports)
    console.log(
      `${r.ok ? '✓' : '✗'} ${r.id.padEnd(18)} pages ${String(r.pagesFetched).padStart(3)} · found ${String(r.found).padStart(3)} · kept ${String(r.kept).padStart(3)} · published ${String(r.published).padStart(3)}` +
        (r.specials ? ` · specials ${r.specials}` : '') +
        (r.ok ? ` · dropped ${JSON.stringify(r.dropped)}` : ` · ${r.error}`),
    );
  const coverage = lastScan ? mkljCoverage(lastScan, events, window) : null;
  if (coverage) {
    console.log(`\nMKLJ coverage (adult events on the day page vs in the feed): ${coverage.match ? 'match' : 'MISMATCH'}`);
    for (const d of coverage.sample)
      console.log(`  ${d.date}  links ${String(d.links).padStart(3)} · cards ${String(d.cards).padStart(3)} · adult on site ${String(d.onSite).padStart(3)} · in feed ${String(d.inFeed).padStart(3)}`);
  }
  // Events removed per rule (rules.json), across all sources: "audience", "type", "rule:classical:opera" …
  const excludedByRule: Record<string, number> = {};
  for (const r of reports)
    for (const [reason, n] of Object.entries(r.dropped))
      if (n && (reason === 'audience' || reason === 'type' || reason.startsWith('rule:')))
        excludedByRule[reason.replace(/^rule:/, '')] = (excludedByRule[reason.replace(/^rule:/, '')] ?? 0) + n;
  console.log(`rules ${rules.version} (${rulesHash}) · excluded by rule:`, excludedByRule);
  const byCategory = Object.fromEntries(CATEGORIES.map((c) => [c, events.filter((e) => e.category === c).length]));
  console.log(`\n${events.length} events after de-duplication · ${specials.length} specials (${skipped.undated} undated, ${skipped.past} outside the window)`);
  console.log('per category:', byCategory);
  if (verbose) for (const s of specials) console.log(`    ★ ${s.start} → ${s.end} [${s.kind}] ${s.title} · ${s.linkedEventIds.length} events · ${s.source}`);

  // ---- quality gate (UPDATES-2 §5.3) ----
  const sourceIds = Object.fromEntries(adapters.map((a) => [a.name, a.id]));
  const gate = qualityGate(events, specials, today, sourceIds);
  console.log(`\nquality gate: ${gate.ok ? 'passed' : 'FAILED'} · next ${rules.minimums.days} days per source:`, gate.counts);
  for (const f of gate.failures.slice(0, 30)) console.log(`  ✗ ${f}`);
  await mkdir(CANDIDATE, { recursive: true });
  await writeFile(join(CANDIDATE, 'events.json'), JSON.stringify({ version: 2, timeZone: 'Europe/Ljubljana', events }, null, 2) + '\n');
  await writeFile(join(CANDIDATE, 'specials.json'), JSON.stringify({ version: 1, timeZone: 'Europe/Ljubljana', specials }, null, 2) + '\n');
  await writeFile(join(CANDIDATE, 'gate.json'), JSON.stringify({ today, sourceIds, ...gate }, null, 2) + '\n');

  if (only) return console.log('(--only run: data/ not written)');

  // ---- keep the last good data ----
  const previousEvents = await readJson<{ events: unknown[] }>(join(DATA, 'events.json'));
  const previousMeta = await readJson<{ fetchedAt?: string; total?: number; bookclubsCheckedAt?: string }>(join(DATA, 'meta.json'));
  const previousTotal = previousEvents?.events.length ?? 0;
  const problems: string[] = [];
  for (const r of reports) if (!r.ok) problems.push(`${r.id}: ${r.error}`);
  // A failing source does not fail the run; on GitHub it shows as a warning on the run page.
  if (process.env.GITHUB_ACTIONS) for (const r of reports) if (!r.ok) console.log(`::warning title=Source ${r.id} failed::${r.error}`);
  const requiredDown = reports.filter((r) => r.required && !r.ok).map((r) => r.id);
  // "ok" = this run's data is published (single source errors are listed in problems);
  // "partial"/"failed" = the previous events were kept.
  let status: 'ok' | 'partial' | 'failed' = 'ok';
  let publish = true;
  if (reports.every((r) => !r.ok)) {
    status = 'failed';
    publish = false;
    problems.push('Every source failed; the previous events are kept.');
  } else if (requiredDown.length) {
    status = 'partial';
    publish = false;
    problems.push(`Required source failed (${requiredDown.join(', ')}); the previous events are kept.`);
  } else if (!gate.ok) {
    status = 'partial';
    publish = false;
    problems.push(`Quality gate failed (${gate.failures.length}): ${gate.failures.slice(0, 5).join(' | ')}; the previous events are kept.`);
  } else if (previousTotal > 0 && events.length < previousTotal * MIN_SHARE) {
    status = 'partial';
    publish = false;
    problems.push(`Only ${events.length} events found (previous run: ${previousTotal}); the previous events are kept.`);
  }

  await mkdir(DATA, { recursive: true });
  const now = new Date().toISOString();
  let fetchedAt = previousMeta?.fetchedAt ?? now;
  let changed = false;
  if (publish) {
    const eventsBody = JSON.stringify({ version: 2, timeZone: 'Europe/Ljubljana', events }, null, 2) + '\n';
    const specialsBody = JSON.stringify({ version: 1, timeZone: 'Europe/Ljubljana', specials }, null, 2) + '\n';
    for (const [file, body] of [
      ['events.json', eventsBody],
      ['specials.json', specialsBody],
      // The app applies the same blocked rules again before display (UPDATES-2 §5.1).
      ['rules.json', RULES_TEXT],
    ] as const) {
      const target = join(DATA, file);
      if ((await readFile(target, 'utf8').catch(() => '')) !== body) {
        await writeFile(target, body);
        changed = true;
      }
    }
    // Visit Ljubljana's December pages refuse GitHub Actions; keep the last good parse for those runs.
    if (snapshotToSave) {
      const previous = JSON.parse(await readFile(VL_SNAPSHOT, 'utf8').catch(() => 'null')) as typeof snapshotToSave | null;
      const same = previous && JSON.stringify({ ...previous, savedAt: '' }) === JSON.stringify({ ...snapshotToSave, savedAt: '' });
      if (!same) await writeFile(VL_SNAPSHOT, JSON.stringify(snapshotToSave, null, 2) + '\n');
    }
    // fetchedAt = when the published data last changed; the app downloads events only when it moves.
    if (changed) fetchedAt = now;
  }
  const meta = {
    schemaVersion: SCHEMA_VERSION,
    rulesVersion: rules.version,
    rulesHash,
    status,
    fetchedAt,
    checkedAt: now,
    // Written by the hourly Book clubs job (UPDATES-5 §1.5); kept here so this rewrite does not drop it.
    ...(previousMeta?.bookclubsCheckedAt ? { bookclubsCheckedAt: previousMeta.bookclubsCheckedAt } : null),
    window,
    total: publish ? events.length : previousTotal,
    found: events.length,
    byCategory,
    excludedByRule,
    // Every run rebuilds events.json and specials.json from scratch (no merging with earlier output).
    rebuilt: true,
    gate: { ok: gate.ok, counts: gate.counts, failures: gate.failures.slice(0, 50) },
    specials: { total: specials.length, runningNow: specials.filter((s) => s.start <= today && s.end >= today).length, ...skipped },
    problems,
    // Short status lines for things that are fine but worth knowing, e.g. "mol-december: curated fallback (…)".
    notices: decemberStatus ? [`mol-december: ${decemberStatus.status}`] : [],
    coverage: coverage ? { mklj: coverage } : {},
    sources: reports,
  };
  await writeFile(join(DATA, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  console.log(
    publish
      ? changed
        ? 'wrote data/events.json, data/specials.json and data/meta.json'
        : 'events and specials unchanged; updated data/meta.json (checkedAt)'
      : `kept the previous events (${status}); updated data/meta.json`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
