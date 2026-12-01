import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { failedStep, failureStreak, isStale, shouldAlert, type Run } from '../src/run-alert.ts';

const run = (id: number, conclusion: string | null, extra: Partial<Run> = {}): Run => ({
  id,
  status: conclusion === null ? 'in_progress' : 'completed',
  conclusion,
  event: 'schedule',
  created_at: `2026-12-01T${String(id).padStart(2, '0')}:00:00Z`,
  ...extra,
});

describe('run alerts (UPDATES-3 §2.3)', () => {
  it('counts failed scheduled runs in a row; one success resets the streak', () => {
    // Newest first, as the GitHub API lists them; 9 is the current (failing) run.
    assert.equal(failureStreak([run(9, null), run(8, 'success'), run(7, 'failure')], 9), 1);
    assert.equal(failureStreak([run(9, null), run(8, 'failure'), run(7, 'success')], 9), 2);
    assert.equal(failureStreak([run(9, null), run(8, 'failure'), run(7, 'cancelled'), run(6, 'failure'), run(5, 'success')], 9), 3);
    // Manual runs do not count.
    assert.equal(failureStreak([run(9, null), run(8, 'failure', { event: 'workflow_dispatch' }), run(7, 'success')], 9), 1);
  });

  it('alerts on the second failure, then every N failures', () => {
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((n) => shouldAlert(n, 4)), [false, true, false, false, false, true, false]);
  });

  it('sees a skipped schedule, but not while a run is queued', () => {
    const now = new Date('2026-12-01T12:00:00Z');
    assert.equal(isStale([run(3, 'success')], now, 8), true);
    assert.equal(isStale([run(5, 'success')], now, 8), false);
    assert.equal(isStale([run(11, null), run(3, 'success')], now, 8), false);
    assert.equal(isStale([], now, 8), true);
  });

  it('names the failed step', () => {
    assert.equal(failedStep([{ name: 'scrape', steps: [{ name: 'Install', conclusion: 'success' }, { name: 'Unit tests', conclusion: 'failure' }] }]), 'step "Unit tests"');
  });
});
