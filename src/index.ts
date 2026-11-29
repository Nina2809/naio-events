import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { http, USER_AGENT } from './http.ts';
import { addDays, dedupe, ljubljanaToday, normalize, WINDOW_DAYS, type Rejection } from './rules.ts';
import { adapters } from './sources.ts';
import type { Category, NormalizedEvent } from './types.ts';

const DATA = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
const verbose = process.argv.includes('--verbose');
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');

type SourceReport = {
  id: string;
  name: string;
  url: string;
  ok: boolean;
  found: number;
  kept: number;
  rejected: Partial<Record<Rejection, number>>;
  error?: string;
  ms: number;
};

async function main() {
  const today = ljubljanaToday();
  const window = { from: today, to: addDays(today, WINDOW_DAYS) };
  console.log(`naio-events · ${window.from} → ${window.to} · ${USER_AGENT}`);
  const all: NormalizedEvent[] = [];
  const reports: SourceReport[] = [];
  for (const adapter of adapters.filter((a) => !only || only.includes(a.id))) {
    const started = Date.now();
    const report: SourceReport = { id: adapter.id, name: adapter.name, url: adapter.homepage, ok: true, found: 0, kept: 0, rejected: {}, ms: 0 };
    try {
      const raw = await adapter.fetch(http, window);
      report.found = raw.length;
      for (const event of raw) {
        const result = normalize(event, adapter, window);
        if (typeof result === 'string') report.rejected[result] = (report.rejected[result] ?? 0) + 1;
        else {
          if (verbose) console.log(`    + [${result.category}] ${result.start.slice(0, 16)} ${result.priceText} · ${result.title}`);
          all.push(result);
          report.kept += 1;
        }
      }
    } catch (error) {
      // A failing source is logged and skipped; the others still publish.
      report.ok = false;
      report.error = (error as Error).message;
    }
    report.ms = Date.now() - started;
    reports.push(report);
    console.log(
      `${report.ok ? '✓' : '✗'} ${adapter.id.padEnd(17)} found ${String(report.found).padStart(3)} · kept ${String(report.kept).padStart(3)}` +
        (report.ok ? ` · rejected ${JSON.stringify(report.rejected)}` : ` · ${report.error}`),
    );
  }
  const events = dedupe(all);
  const byCategory = Object.fromEntries(
    (['creative', 'culinary', 'reading'] as Category[]).map((c) => [c, events.filter((e) => e.category === c).length]),
  );
  const bySource = Object.fromEntries(reports.map((r) => [r.id, events.filter((e) => e.source === r.name).length]));
  console.log(`\n${events.length} events after de-duplication`);
  console.log('per category:', byCategory);
  console.log('per source:', bySource);

  if (only) return console.log('(--only run: data/ not written)');
  if (reports.every((r) => !r.ok)) throw new Error('Every source failed; keeping the previous data.');
  const body = JSON.stringify({ version: 1, timeZone: 'Europe/Ljubljana', events }, null, 2) + '\n';
  const target = join(DATA, 'events.json');
  const previous = await readFile(target, 'utf8').catch(() => '');
  if (previous === body) return console.log('events.json unchanged; nothing written.');
  await mkdir(DATA, { recursive: true });
  await writeFile(target, body);
  const meta = {
    fetchedAt: new Date().toISOString(),
    window,
    total: events.length,
    byCategory,
    sources: reports.map((r) => ({ ...r, published: bySource[r.id] ?? 0 })),
  };
  await writeFile(join(DATA, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  console.log(`wrote data/events.json and data/meta.json`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
