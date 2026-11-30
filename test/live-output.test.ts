import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { qualityGate } from '../src/gate.ts';
import { ljubljanaToday } from '../src/rules.ts';
import type { NormalizedEvent, Special } from '../src/types.ts';

/**
 * Live assertion (UPDATES-2 §5.3) on this run's generated output (.cache/candidate, written by
 * `npm run scrape`), or on data/ when there is no candidate (e.g. locally). In GitHub Actions it
 * runs after the scrape and before data/ is committed.
 */
const root = new URL('../', import.meta.url);
const pick = (name: string) => {
  const candidate = new URL(`.cache/candidate/${name}`, root);
  return existsSync(candidate) ? candidate : new URL(`data/${name}`, root);
};
const read = <T>(name: string): T => JSON.parse(readFileSync(pick(name), 'utf8')) as T;

describe('generated output', () => {
  const events = read<{ events: NormalizedEvent[] }>('events.json').events;
  const specials = read<{ specials: Special[] }>('specials.json').specials;
  const gateFile = new URL('.cache/candidate/gate.json', root);
  const { sourceIds, today } = existsSync(gateFile)
    ? (JSON.parse(readFileSync(gateFile, 'utf8')) as { sourceIds: Record<string, string>; today: string })
    : { sourceIds: undefined, today: ljubljanaToday() };
  const gate = qualityGate(events, specials, today, sourceIds);

  it(`has no event or special matching a blocked keyword, series, type or audience (${pick('events.json').pathname.split('/').slice(-2).join('/')})`, () => {
    const blocked = gate.failures.filter((f) => f.startsWith('blocked'));
    assert.deepEqual(blocked, []);
  });

  it('reaches the per-source minimums in rules.json', () => {
    const short = gate.failures.filter((f) => !f.startsWith('blocked'));
    assert.deepEqual(short, [], `counts: ${JSON.stringify(gate.counts)}`);
  });
});
