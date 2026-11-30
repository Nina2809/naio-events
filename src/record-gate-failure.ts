import { readFile, writeFile } from 'node:fs/promises';

/**
 * Called by scrape.yml when `npm run test:relevance` fails: data/events.json and specials.json are
 * restored from git by the workflow, and meta.json says why, so the app keeps the previous data.
 */
const file = new URL('../data/meta.json', import.meta.url);
const meta = JSON.parse(await readFile(file, 'utf8')) as { status?: string; problems?: string[] };
meta.status = 'failed';
meta.problems = [
  ...(meta.problems ?? []),
  `Quality gate (npm run test:relevance) failed at ${new Date().toISOString()}; the previous events are kept. See the workflow log.`,
];
await writeFile(file, JSON.stringify(meta, null, 2) + '\n');
console.log('meta.json: status failed (quality gate)');
