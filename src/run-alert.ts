/**
 * GitHub Actions health (UPDATES-3 §2.3), run as the last steps of scrape.yml and bookclubs.yml.
 *
 *   node src/run-alert.ts alert --remind-every 4
 *     After a failed scheduled run: if the previous scheduled run of this workflow failed too
 *     (two in a row), push "NAIO scraper failed: <reason>" through ntfy (same topic as the book
 *     clubs). A success in between resets the streak, so there is no state file. While it keeps
 *     failing, it reminds every N failed runs (scrape: every 4 = once a day).
 *
 *   node src/run-alert.ts watchdog --workflow scrape.yml --max-age-hours 8
 *     GitHub may delay or drop scheduled runs under load (30 Nov 2026: Book clubs never ran on
 *     schedule; two of four Scrape runs were dropped). Each workflow checks the other: if its
 *     latest run started longer ago than allowed and none is queued, it starts one
 *     (workflow_dispatch from GITHUB_TOKEN does create runs). That heals itself, so it only logs;
 *     ntfy is used only when the run cannot be started.
 *
 * Needs GITHUB_TOKEN (permissions: actions: write), GITHUB_REPOSITORY, GITHUB_RUN_ID; NTFY_TOPIC optional.
 */
import { fileURLToPath } from 'node:url';
import { sendNtfy } from './ntfy.ts';

export type Run = { id: number; status: string; conclusion: string | null; event: string; created_at: string; html_url?: string };

/** Consecutive failed scheduled runs, counting the current one (which is still "in progress"). */
export function failureStreak(runs: Run[], currentId: number): number {
  let streak = 1;
  for (const run of runs) {
    if (run.id === currentId || run.event !== 'schedule' || run.status !== 'completed') continue;
    if (run.conclusion === 'failure' || run.conclusion === 'timed_out') streak += 1;
    else if (run.conclusion === 'success') break;
    // cancelled / skipped runs neither break nor extend the streak.
  }
  return streak;
}

/** Alert on the second failure in a row, then every `remindEvery` further failures. */
export const shouldAlert = (streak: number, remindEvery: number) =>
  streak >= 2 && (streak - 2) % Math.max(1, remindEvery) === 0;

/** True when the newest run started more than `maxHours` ago and nothing is queued or running. */
export function isStale(runs: Run[], now: Date, maxHours: number): boolean {
  if (runs.some((r) => r.status !== 'completed')) return false;
  const newest = runs[0];
  if (!newest) return true;
  return now.getTime() - Date.parse(newest.created_at) > maxHours * 3_600_000;
}

/** "step 'Scrape' (exit code 1)": the first failed step of the current run, for the notification. */
export function failedStep(jobs: { name: string; steps?: { name: string; conclusion: string | null }[] }[]): string {
  for (const job of jobs) {
    const step = job.steps?.find((s) => s.conclusion === 'failure');
    if (step) return `step "${step.name}"`;
  }
  return 'unknown step';
}

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
};

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GITHUB_TOKEN is not set');
  const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...init.headers },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`GitHub API ${path}: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
  return (response.status === 204 ? null : await response.json()) as T;
}

async function alert() {
  const runId = Number(process.env.GITHUB_RUN_ID);
  const current = await api<Run & { workflow_id: number; name: string }>(`/actions/runs/${runId}`);
  const { workflow_runs } = await api<{ workflow_runs: Run[] }>(`/actions/workflows/${current.workflow_id}/runs?event=schedule&per_page=30`);
  const streak = failureStreak(workflow_runs, runId);
  const { jobs } = await api<{ jobs: { name: string; steps?: { name: string; conclusion: string | null }[] }[] }>(`/actions/runs/${runId}/jobs`);
  const reason = `${current.name} · ${failedStep(jobs)} · ${streak} scheduled runs in a row`;
  console.log(`failed scheduled runs in a row: ${streak} (${reason})`);
  if (!shouldAlert(streak, Number(arg('remind-every', '4')))) return console.log('no notification (first failure, or between reminders)');
  const result = await sendNtfy({ title: 'NAIO scraper failed', message: `NAIO scraper failed: ${reason}`, click: current.html_url, tags: ['warning'] });
  console.log(`ntfy: ${result}`);
}

async function watchdog() {
  const workflow = arg('workflow', 'scrape.yml');
  const maxHours = Number(arg('max-age-hours', '8'));
  const { workflow_runs } = await api<{ workflow_runs: Run[] }>(`/actions/workflows/${workflow}/runs?per_page=10`);
  const newest = workflow_runs[0];
  const age = newest ? ((Date.now() - Date.parse(newest.created_at)) / 3_600_000).toFixed(1) : '∞';
  if (!isStale(workflow_runs, new Date(), maxHours)) return console.log(`${workflow}: newest run ${age} h ago (limit ${maxHours} h) · ok`);
  console.log(`::warning::${workflow}: newest run ${age} h ago (limit ${maxHours} h): GitHub skipped the schedule; starting a run`);
  try {
    await api(`/actions/workflows/${workflow}/dispatches`, { method: 'POST', body: JSON.stringify({ ref: process.env.GITHUB_REF_NAME || 'main' }) });
    console.log(`${workflow}: run started`);
  } catch (error) {
    const result = await sendNtfy({
      title: 'NAIO scraper failed',
      message: `NAIO scraper failed: no ${workflow} run for ${age} h, and starting one failed (${(error as Error).message.slice(0, 120)})`,
      tags: ['warning'],
    });
    console.log(`ntfy: ${result}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  (mode === 'alert' ? alert() : mode === 'watchdog' ? watchdog() : Promise.reject(new Error('usage: run-alert.ts alert|watchdog'))).catch((error) => {
    // A broken alert must not hide the real failure, and a watchdog problem must not fail a good run.
    console.error(`run-alert: ${(error as Error).message}`);
    process.exit(0);
  });
}
